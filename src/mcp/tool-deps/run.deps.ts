import { Injectable } from '@nestjs/common';
import { RunPromotionService } from '../../runs/run-promotion.service';
import { RunStoreService } from '../../runs/run-store.service';

/** What the run tools and the per-call run gate use (#1043): the run table and promotion. */
@Injectable()
export class RunDeps {
  constructor(
    readonly runs: RunStoreService,
    readonly promotion: RunPromotionService,
  ) {}
}
