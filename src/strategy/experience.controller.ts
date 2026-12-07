import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiKeyGuard, RequireScopes } from '../auth/api-key.guard';
import type { AuthenticatedRequest } from '../auth/api-key.types';
import { PolicyAction } from '../policy/action-registry';
import { RunCapable } from '../runs/run-capable.decorator';
import {
  RateStrategyRequestSchema,
  RecallStrategiesRequestSchema,
  RecordExperienceRequestSchema,
  type RatedStrategy,
  type RecallStrategiesResponse,
  type RecordedExperience,
} from '../contracts/experience/experience.schema';
import { ExperienceService } from './experience.service';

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
 * Experience memory for client agents (#1059), over REST: the same
 * operations as the record_experience / recall_strategies / rate_strategy
 * MCP tools, under the same action names. The user is the token's; a
 * tenant-wide credential may name one (`userId`), as on every memory route.
 */
@Controller('v1/experience')
@UseGuards(ApiKeyGuard)
export class ExperienceController {
  constructor(private readonly experience: ExperienceService) {}

  @Post()
  @RequireScopes('brain:write')
  @PolicyAction('record_experience')
  @RunCapable('write')
  async record(
    @Req() req: AuthenticatedRequest,
    @Body() body: unknown,
  ): Promise<RecordedExperience> {
    const input = parse(
      RecordExperienceRequestSchema,
      body,
      'experience: task, agentRole, outcome, verified {by, ref?}, steps?, lesson?, share?',
    );
    return this.experience.record(req.brainAuth.companyId, input);
  }

  @Post('strategies/recall')
  @HttpCode(200)
  @RequireScopes('brain:read')
  @PolicyAction('recall_strategies')
  @RunCapable('read')
  async recall(
    @Req() req: AuthenticatedRequest,
    @Body() body: unknown,
  ): Promise<RecallStrategiesResponse> {
    const input = parse(RecallStrategiesRequestSchema, body, 'recall: task, agentRole?, k ≤ 2');
    return this.experience.recall(req.brainAuth.companyId, input);
  }

  @Post('strategies/:strategyId/rate')
  @HttpCode(200)
  @RequireScopes('brain:write')
  @PolicyAction('rate_strategy')
  @RunCapable('write')
  async rate(
    @Req() req: AuthenticatedRequest,
    @Param('strategyId') strategyId: string,
    @Body() body: unknown,
  ): Promise<RatedStrategy> {
    const input = parse(RateStrategyRequestSchema, body, 'rating: helpful, experienceId?');
    return this.experience.rate(req.brainAuth.companyId, { strategyId, body: input });
  }
}
