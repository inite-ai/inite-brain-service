import type { LocalNerService } from '../local-ner.service';
import { parseWith, type HostedModel } from './hosted-model';
import { NerRequest, type ModelStatus, type NerResponse } from './model-service.protocol';

/** ner: spans filtered by the minimum score, uncached. */
export class NerHostedModel implements HostedModel {
  readonly kind = 'ner' as const;
  readonly parse = parseWith<NerRequest>(NerRequest);

  constructor(
    private readonly ner: LocalNerService,
    readonly maxConcurrent: number,
  ) {}

  status(): ModelStatus {
    const stats = this.ner.stats();
    return { enabled: stats.enabled, ready: stats.enabled && stats.ready, model: stats.model };
  }

  load(): Promise<void> {
    return this.ner.load();
  }

  unload(): Promise<void> {
    return this.ner.unload();
  }

  loadBlocked(): boolean {
    return this.ner.loadBlocked();
  }

  async serve(request: unknown): Promise<NerResponse | null> {
    const req = request as NerRequest;
    if (!this.status().ready) return null;
    const entities = await this.ner.extractUncached(req.text);
    return entities === null ? null : { entities };
  }
}
