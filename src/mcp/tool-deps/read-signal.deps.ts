import { Injectable } from '@nestjs/common';
import { MemoryDiffService } from '../../diff/memory-diff.service';
import { IngestPredictionService } from '../../ingest/ingest-predictor.service';
import { EmbedderService } from '../../ai/embedder.service';

/** The read tools' change and prediction views, and the embedder they describe. */
@Injectable()
export class ReadSignalDeps {
  constructor(
    readonly memoryDiff: MemoryDiffService,
    readonly predictor: IngestPredictionService,
    readonly embedder: EmbedderService,
  ) {}

  /**
   * Short human-readable embedding-model hint surfaced in MCP tool
   * descriptions + the health probe. The reverse — picking which
   * embedder a tenant uses based on the description string — is NOT
   * supported; this is purely informational.
   */
  embedderDescription(): string {
    try {
      const stats = this.embedder.cacheStats();
      return `${stats.provider} (${this.embedder.getDimensions()}d)`;
    } catch {
      return 'unknown';
    }
  }
}
