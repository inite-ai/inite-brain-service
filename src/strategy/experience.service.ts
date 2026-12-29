import { Injectable } from '@nestjs/common';
import type {
  RatedStrategy,
  RateStrategyRequest,
  RecallStrategiesRequest,
  RecallStrategiesResponse,
  RecordExperienceRequest,
  RecordedExperience,
} from '../contracts/experience/experience.schema';
import { ClientStrategyStoreService } from './client-strategy-store.service';
import { ExperienceStoreService } from './experience-store.service';

/**
 * Experience memory for client agents (#1059 N+1): what the
 * record_experience / recall_strategies / rate_strategy tools and the
 * /v1/experience routes call. One surface over the two stores, so the MCP
 * and REST doors stay one dependency each.
 */
@Injectable()
export class ExperienceService {
  constructor(
    private readonly experiences: ExperienceStoreService,
    private readonly strategies: ClientStrategyStoreService,
  ) {}

  record(companyId: string, input: RecordExperienceRequest): Promise<RecordedExperience> {
    return this.experiences.record(companyId, input);
  }

  recall(companyId: string, input: RecallStrategiesRequest): Promise<RecallStrategiesResponse> {
    return this.strategies.recall(companyId, input);
  }

  /**
   * One served outcome. A named experience must be one the caller can see
   * (its user, and its run when acting in one): a rating cannot cite
   * somebody else's task.
   */
  async rate(
    companyId: string,
    args: { strategyId: string; body: RateStrategyRequest },
  ): Promise<RatedStrategy> {
    const { body } = args;
    if (body.experienceId !== undefined) {
      await this.experiences.assertVisible(companyId, {
        experienceId: body.experienceId,
        userId: body.userId,
      });
    }
    return this.strategies.rate(companyId, {
      strategyId: args.strategyId,
      helpful: body.helpful,
      experienceId: body.experienceId,
      userId: body.userId,
    });
  }
}
