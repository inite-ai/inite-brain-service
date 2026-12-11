import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { ModelHostService } from './model-host.service';
import { ModelHostAuthGuard } from './model-host-auth.guard';
import {
  MODEL_COLD_WAIT_HEADER,
  MODEL_PRIORITY_HEADER,
  MODEL_PROBE_HEADER,
  type ModelHostReadiness,
} from './model-service.protocol';

/**
 * The model host's whole HTTP surface (PROCESS_ROLE=models). Registered
 * only by src/model-host.module.ts — AppModule never serves these routes —
 * and never routed by the edge proxy. The model routes take memory
 * content, so they require MODEL_SERVICE_TOKEN when it is set
 * (model-host-auth.guard.ts); the rest carry none.
 *
 *   GET  /health          liveness (the container healthcheck)
 *   GET  /ready           the embedder servable → 200 (warm, or cold after
 *                         it has loaded once), else 503 (NLI, NER and
 *                         rerank degrade instead); the body is the
 *                         per-model report either way
 *   GET  /metrics         process metrics (MetricsController, same module)
 *   POST /internal/:kind  embed | nli | ner | rerank (model-service.protocol.ts)
 */
@Controller()
export class ModelHostController {
  constructor(private readonly host: ModelHostService) {}

  @Get('health')
  health(): { status: 'ok'; role: 'models' } {
    return { status: 'ok', role: 'models' };
  }

  @Get('ready')
  ready(@Res({ passthrough: true }) res: Response): ModelHostReadiness {
    const report = this.host.readiness();
    res.status(report.ready ? 200 : 503);
    return report;
  }

  @Post('internal/:kind/warm')
  @HttpCode(200)
  @UseGuards(ModelHostAuthGuard)
  warm(@Param('kind') kind: string): unknown {
    return this.host.warm(kind);
  }

  @Post('internal/:kind')
  @HttpCode(200)
  @UseGuards(ModelHostAuthGuard)
  serve(
    @Param('kind') kind: string,
    @Body() body: unknown,
    @Headers() headers: Record<string, string | undefined>,
  ): Promise<unknown> {
    // Unlabelled callers are served as request traffic, as before priorities.
    const priority = headers[MODEL_PRIORITY_HEADER] === 'background' ? 'background' : 'request';
    const coldWait = Number(headers[MODEL_COLD_WAIT_HEADER]);
    return this.host.serve(kind, body, {
      priority,
      probe: headers[MODEL_PROBE_HEADER] === '1',
      ...(headers[MODEL_COLD_WAIT_HEADER] !== undefined && Number.isFinite(coldWait)
        ? { coldWaitMs: coldWait }
        : {}),
    });
  }
}
