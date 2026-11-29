import { Body, Controller, Get, HttpCode, Param, Post, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ModelHostService } from './model-host.service';
import { ModelHostAuthGuard } from './model-host-auth.guard';
import type { ModelHostReadiness } from './model-service.protocol';

/**
 * The model host's whole HTTP surface (PROCESS_ROLE=models). Registered
 * only by src/model-host.module.ts — AppModule never serves these routes —
 * and never routed by the edge proxy. The model routes take memory
 * content, so they require MODEL_SERVICE_TOKEN when it is set
 * (model-host-auth.guard.ts); the rest carry none.
 *
 *   GET  /health          liveness (the container healthcheck)
 *   GET  /ready           every enabled model warm → 200, else 503;
 *                         the body is the per-model report either way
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
  serve(@Param('kind') kind: string, @Body() body: unknown): Promise<unknown> {
    return this.host.serve(kind, body);
  }
}
