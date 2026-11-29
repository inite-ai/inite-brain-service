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
import { MODEL_PRIORITY_HEADER, type ModelHostReadiness } from './model-service.protocol';

/**
 * The model host's whole HTTP surface (PROCESS_ROLE=models). Registered
 * only by src/model-host.module.ts — AppModule never serves these routes —
 * and never routed by the edge proxy. The model routes take memory
 * content, so they require MODEL_SERVICE_TOKEN when it is set
 * (model-host-auth.guard.ts); the rest carry none.
 *
 *   GET  /health          liveness (the container healthcheck)
 *   GET  /ready           the embedder warm → 200, else 503 (NLI, NER and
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

  @Post('internal/:kind')
  @HttpCode(200)
  @UseGuards(ModelHostAuthGuard)
  serve(
    @Param('kind') kind: string,
    @Body() body: unknown,
    @Headers(MODEL_PRIORITY_HEADER) priority: string | undefined,
  ): Promise<unknown> {
    // Unlabelled callers are served as request traffic, as before priorities.
    return this.host.serve(kind, body, priority === 'background' ? 'background' : 'request');
  }
}
