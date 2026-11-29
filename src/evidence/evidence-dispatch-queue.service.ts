import { Injectable, Logger, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { evidenceSubstrateEnabled, processorBrokerEnabled } from '../common/evidence-flags';
import { JobClaimService } from '../jobs/job-claim.service';
import { WorkerLoopService, type JobContext } from '../jobs/worker-loop.service';
import { EvidenceProcessorBrokerService } from './processor-broker.service';

export interface EvidenceDispatchRef {
  assetId: string;
  packId: string;
}

/**
 * The post-upload processor dispatch as a queued job, `evidence_dispatch`
 * (#1005).
 *
 * The upload fired dispatchForPack fire-and-forget IN THE PROCESS THAT
 * RECEIVED THE BYTES — with the API/worker split (#1004) that is the API
 * pod, so a PDF parse or a Whisper transcription ran beside request
 * handling. In queue mode the upload enqueues instead and the job runs
 * wherever the worker loop claims it: the worker role. The adapters then
 * run their decode in their own threads (parse-thread.ts), so it is off
 * the worker's event loop too.
 *
 * Routing needs no switch of its own: it follows JOBS_QUEUE_MODE, the same
 * rule compaction and the refits follow. `inline` (the operator kill
 * switch) and a queue-less boot keep the old in-process fire-and-forget.
 *
 * No dedupKey, deliberately. Every upload used to dispatch once; the runs
 * underneath are keyed and INSERT IGNORE'd, so a second dispatch replays
 * a succeeded run and retries a failed one. A permanent (jobType,
 * dedupKey) row would turn "re-upload to retry" into a silent no-op.
 *
 * ROLLBACK. Rows are plain job_run rows (no schema change). Code that
 * predates this type registers no handler for it, and the poller claims
 * only registered types, so after a rollback the rows wait pending — not
 * failed, not lost — and run when a release that knows them is back. The
 * dispatch sweep (POST /v1/admin/maintenance/evidence/dispatch) reaches the same
 * assets either way, idempotently.
 */
@Injectable()
export class EvidenceDispatchQueueService implements OnModuleInit {
  private readonly logger = new Logger(EvidenceDispatchQueueService.name);

  constructor(
    private readonly broker: EvidenceProcessorBrokerService,
    @Optional() private readonly workerLoop?: WorkerLoopService,
    @Optional() private readonly claim?: JobClaimService,
  ) {}

  onModuleInit(): void {
    this.workerLoop?.register('evidence_dispatch', (ctx) => this.executeFromQueue(ctx), {
      // The lease renews every ttl/3 while the handler runs, so this is a
      // liveness window, not a cap: a two-hour recording keeps its claim.
      ttlSeconds: 300,
      maxAttempts: 3,
    });
  }

  /** True when a dispatch should be enqueued rather than run here. */
  routesThroughQueue(): boolean {
    return !!this.claim && (process.env.JOBS_QUEUE_MODE ?? 'enqueue') === 'enqueue';
  }

  async enqueue(companyId: string, ref: EvidenceDispatchRef): Promise<{ runId: string }> {
    if (!this.claim) throw new Error('the jobs queue is not available');
    const { runId } = await this.claim.enqueue({
      jobType: 'evidence_dispatch',
      companyId,
      triggeredBy: 'manual',
      payload: { assetId: ref.assetId, packId: ref.packId },
    });
    return { runId };
  }

  private async executeFromQueue(ctx: JobContext): Promise<Record<string, unknown>> {
    const assetId = String(ctx.payload?.assetId ?? '');
    const packId = String(ctx.payload?.packId ?? '');
    if (!assetId || !packId) return { skipped: 'missing_payload' };
    // Switched off since the upload: nothing to do, and nothing to retry.
    if (!processorBrokerEnabled() || !evidenceSubstrateEnabled()) {
      return { skipped: 'broker_off' };
    }
    try {
      const res = await this.broker.dispatchForPack(ctx.companyId, { packId, assetId });
      for (const denial of res.denied) {
        this.logger.debug(`dispatch ${assetId}/${denial.capability} denied: ${denial.reason}`);
      }
      return {
        runs: res.runs.length,
        denied: res.denied.length,
        failed: res.outcome.failed.length,
      };
    } catch (e) {
      // The asset was forgotten or the pack uninstalled since the upload:
      // a retry would find the same absence.
      if (e instanceof NotFoundException) return { skipped: 'not_found' };
      throw e;
    }
  }
}
