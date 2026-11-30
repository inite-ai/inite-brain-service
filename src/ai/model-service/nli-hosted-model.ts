import { parseWith, type HostedModel, type NliRuntime } from './hosted-model';
import {
  NliRequest,
  type ModelStatus,
  type NliClassifyResponse,
  type NliEntailResponse,
} from './model-service.protocol';

/** nli: zero-shot classification and entailment, uncached. */
export class NliHostedModel implements HostedModel {
  readonly kind = 'nli' as const;
  readonly parse = parseWith<NliRequest>(NliRequest);

  constructor(
    private readonly nli: NliRuntime,
    readonly maxConcurrent: number,
  ) {}

  status(): ModelStatus {
    const stats = this.nli.stats();
    const lastError = this.nli.warmupStatus().lastError;
    return {
      enabled: stats.enabled,
      ready: stats.enabled && this.nli.isReady(),
      model: stats.model,
      ...(lastError !== undefined ? { lastError } : {}),
    };
  }

  load(): Promise<void> {
    return this.nli.load();
  }

  unload(): Promise<void> {
    return this.nli.unload();
  }

  loadBlocked(): boolean {
    return this.nli.loadBlocked();
  }

  async serve(request: unknown): Promise<NliClassifyResponse | NliEntailResponse | null> {
    const req = request as NliRequest;
    if (!this.status().ready) return null;
    if (req.op === 'classify') {
      const r = await this.nli.zeroShot(req.text, req.labels, req.hypothesisTemplate);
      return { labels: r.labels, scores: r.scores };
    }
    const labels = await this.nli.nli(req.premise, req.hypotheses);
    if (labels.every((l) => l === undefined)) return null;
    return { labels: labels.map((l) => l ?? null) };
  }
}
