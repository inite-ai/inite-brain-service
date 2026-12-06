import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiKeyGuard, RequireScopes } from '../auth/api-key.guard';
import type { AuthenticatedRequest } from '../auth/api-key.types';
import { PolicyAction } from '../policy/action-registry';
import {
  FindingsQuerySchema,
  PromoteRequestSchema,
  RunIdSchema,
  StartRunRequestSchema,
  type FindingsResponse,
  type PromoteResponse,
  type RunView,
} from '../contracts/runs/runs.schema';
import { RunCapable } from './run-capable.decorator';
import { runCallerOf } from './run-ref';
import { RunPromotionService } from './run-promotion.service';
import { RunStoreService } from './run-store.service';

function parse<T>(
  schema: { safeParse(v: unknown): { success: boolean; data?: T } },
  v: unknown,
  what: string,
): T {
  const out = schema.safeParse(v);
  if (!out.success || out.data === undefined) throw new BadRequestException(`invalid ${what}`);
  return out.data;
}

/**
 * Per-run memory for orchestrated subagents (#1043), over REST: the same
 * operations as the start_run / end_run / promote_finding /
 * list_run_findings MCP tools, under the same action names. A run belongs
 * to the credential that started it; every route below is a 404 for
 * anyone else's run.
 */
@Controller('v1/runs')
@UseGuards(ApiKeyGuard)
export class RunsController {
  constructor(
    private readonly runs: RunStoreService,
    private readonly promotion: RunPromotionService,
  ) {}

  @Post()
  @RequireScopes('brain:write')
  @PolicyAction('start_run')
  @RunCapable('read')
  async start(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<RunView> {
    const input = parse(StartRunRequestSchema, body ?? {}, 'run: purpose, ttlHours 1-168, userId');
    return this.runs.start(req.brainAuth.companyId, runCallerOf(req), input);
  }

  @Post(':runId/close')
  @HttpCode(200)
  @RequireScopes('brain:write')
  @PolicyAction('end_run')
  @RunCapable('read')
  async close(@Req() req: AuthenticatedRequest, @Param('runId') runId: string): Promise<RunView> {
    const id = parse(RunIdSchema, runId, 'run id');
    return this.runs.close(req.brainAuth.companyId, runCallerOf(req), id);
  }

  @Post(':runId/promote')
  @HttpCode(200)
  @RequireScopes('brain:write')
  @PolicyAction('promote_finding')
  @RunCapable('read')
  async promote(
    @Req() req: AuthenticatedRequest,
    @Param('runId') runId: string,
    @Body() body: unknown,
  ): Promise<PromoteResponse> {
    const id = parse(RunIdSchema, runId, 'run id');
    const input = parse(PromoteRequestSchema, body, 'promotion: factIds (1-50), note, target');
    return this.promotion.promote(req.brainAuth.companyId, runCallerOf(req), {
      runId: id,
      body: input,
    });
  }

  @Get(':runId/findings')
  @RequireScopes('brain:read')
  @PolicyAction('list_run_findings')
  async findings(
    @Req() req: AuthenticatedRequest,
    @Param('runId') runId: string,
    @Query() query: unknown,
  ): Promise<FindingsResponse> {
    const id = parse(RunIdSchema, runId, 'run id');
    const q = parse(FindingsQuerySchema, query ?? {}, 'findings filter');
    const findings = await this.runs.findings(req.brainAuth.companyId, runCallerOf(req), {
      runId: id,
      query: q,
    });
    return { runId: id, findings };
  }
}
