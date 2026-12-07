import { Injectable } from '@nestjs/common';
import { RunPromotionService } from '../../runs/run-promotion.service';
import { RunStoreService } from '../../runs/run-store.service';
import { ExperienceService } from '../../strategy/experience.service';

/**
 * What the run tools, the per-call run gate (#1043) and the experience
 * tools (#1059) use: the memory a client agent keeps about its own work —
 * the run table and promotion, and its recorded experiences and the
 * strategies distilled from them.
 */
@Injectable()
export class RunDeps {
  constructor(
    readonly runs: RunStoreService,
    readonly promotion: RunPromotionService,
    readonly experience: ExperienceService,
  ) {}
}
