/**
 * `evidence_dispatch` (#1005): the post-upload processor dispatch as a
 * queued job, so a PDF parse or a transcription runs where the worker loop
 * claims it (the worker role), not in the API process that took the bytes.
 * Pinned: the handler registration, the routing rule (JOBS_QUEUE_MODE, no
 * switch of its own), the enqueue shape (no dedupKey, so a re-upload can
 * still retry a failed run), and what the handler does when the world
 * changed between the upload and the claim.
 */
import { NotFoundException } from '@nestjs/common';
import { EvidenceDispatchQueueService } from '../src/evidence/evidence-dispatch-queue.service';
import type { EvidenceProcessorBrokerService } from '../src/evidence/processor-broker.service';
import type { JobClaimService } from '../src/jobs/job-claim.service';
import type { JobContext, WorkerLoopService } from '../src/jobs/worker-loop.service';

type Handler = (ctx: JobContext) => Promise<Record<string, unknown>>;

function setup(dispatch?: () => Promise<unknown>) {
  const registered: Array<{ type: string; handler: Handler; opts: unknown }> = [];
  const workerLoop = {
    register: (type: string, handler: Handler, opts: unknown) =>
      registered.push({ type, handler, opts }),
  } as unknown as WorkerLoopService;
  const enqueued: unknown[] = [];
  const claim = {
    enqueue: (row: unknown) => {
      enqueued.push(row);
      return Promise.resolve({ runId: 'run-1', created: true });
    },
  } as unknown as JobClaimService;
  const dispatched: unknown[] = [];
  const broker = {
    dispatchForPack: (companyId: string, req: unknown) => {
      dispatched.push({ companyId, req });
      return dispatch
        ? dispatch()
        : Promise.resolve({
            runs: [{ status: 'succeeded' }],
            denied: [{ capability: 'asr', reason: 'no consent' }],
            outcome: { failed: [] },
          });
    },
  } as unknown as EvidenceProcessorBrokerService;
  const service = new EvidenceDispatchQueueService(broker, workerLoop, claim);
  service.onModuleInit();
  const handler = registered[0]!.handler;
  const ctx = (payload: Record<string, unknown>): JobContext =>
    ({ companyId: 'co1', payload, abortSignal: new AbortController().signal }) as JobContext;
  return { service, registered, enqueued, dispatched, handler, ctx };
}

const ENV = ['JOBS_QUEUE_MODE', 'EVIDENCE_PROCESSOR_BROKER', 'EVIDENCE_SUBSTRATE_ENABLED'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('EvidenceDispatchQueueService', () => {
  it('registers the evidence_dispatch handler', () => {
    const { registered } = setup();
    expect(registered.map((r) => r.type)).toEqual(['evidence_dispatch']);
  });

  it('routes through the queue in enqueue mode (the default), not inline or queue-less', () => {
    const { service } = setup();
    delete process.env.JOBS_QUEUE_MODE;
    expect(service.routesThroughQueue()).toBe(true);
    process.env.JOBS_QUEUE_MODE = 'inline';
    expect(service.routesThroughQueue()).toBe(false);
    delete process.env.JOBS_QUEUE_MODE;
    const broker = {} as EvidenceProcessorBrokerService;
    expect(new EvidenceDispatchQueueService(broker).routesThroughQueue()).toBe(false);
  });

  it('enqueues one job per upload with the asset and pack, and no dedupKey', async () => {
    const { service, enqueued } = setup();
    await service.enqueue('co1', { assetId: 'evidence_asset:a1', packId: 'p1' });
    expect(enqueued).toEqual([
      {
        jobType: 'evidence_dispatch',
        companyId: 'co1',
        triggeredBy: 'manual',
        payload: { assetId: 'evidence_asset:a1', packId: 'p1' },
      },
    ]);
  });

  it('the handler runs the broker dispatch and reports counts only', async () => {
    process.env.EVIDENCE_PROCESSOR_BROKER = '1';
    process.env.EVIDENCE_SUBSTRATE_ENABLED = '1';
    const { handler, ctx, dispatched } = setup();
    const out = await handler(ctx({ assetId: 'evidence_asset:a1', packId: 'p1' }));
    expect(dispatched).toEqual([
      { companyId: 'co1', req: { packId: 'p1', assetId: 'evidence_asset:a1' } },
    ]);
    expect(out).toEqual({ runs: 1, denied: 1, failed: 0 });
  });

  it('skips without retrying when the broker was switched off since the upload', async () => {
    process.env.EVIDENCE_PROCESSOR_BROKER = '0';
    const { handler, ctx, dispatched } = setup();
    await expect(handler(ctx({ assetId: 'a', packId: 'p' }))).resolves.toEqual({
      skipped: 'broker_off',
    });
    expect(dispatched).toHaveLength(0);
  });

  it('a forgotten asset or uninstalled pack is a skip; any other failure is retried', async () => {
    process.env.EVIDENCE_PROCESSOR_BROKER = '1';
    process.env.EVIDENCE_SUBSTRATE_ENABLED = '1';
    const gone = setup(() => Promise.reject(new NotFoundException('asset a not found')));
    await expect(gone.handler(gone.ctx({ assetId: 'a', packId: 'p' }))).resolves.toEqual({
      skipped: 'not_found',
    });
    const down = setup(() => Promise.reject(new Error('db down')));
    await expect(down.handler(down.ctx({ assetId: 'a', packId: 'p' }))).rejects.toThrow('db down');
    await expect(down.handler(down.ctx({}))).resolves.toEqual({ skipped: 'missing_payload' });
  });
});
