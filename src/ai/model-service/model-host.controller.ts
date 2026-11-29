import { Body, Controller, Get, HttpCode, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ModelHostService } from './model-host.service';
import type { ModelHostReadiness } from './model-service.protocol';

/**
 * The model host's whole HTTP surface (PROCESS_ROLE=models). Registered
 * only by src/model-host.module.ts — AppModule never serves these routes —
 * and reachable only on the project's internal network (no edge route,
 * not on the shared proxy network; deploy-brain.yml). No auth guard for
 * that reason: the same trust boundary as the worker_thread it replaces.
 *
 *   GET  /health          liveness (the container healthcheck)
 *   GET  /ready           every enabled model warm → 200, else 503;
 *                         the body is the per-model report either way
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
  serve(@Param('kind') kind: string, @Body() body: unknown): Promise<unknown> {
    return this.host.serve(kind, body);
  }
}
