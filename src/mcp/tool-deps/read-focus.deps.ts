import { Injectable, Optional } from '@nestjs/common';
import { FactSourceTurnsService } from '../../facts/fact-source-turns.service';
import { BeliefLaneService } from '../../synthesize/belief-lane.service';
import { CrossEncoderService } from '../../ai/cross-encoder.service';
import type { ReadToolDeps } from '../read-tools';

/**
 * search_knowledge's focus view: the turns behind facts, the beliefs a
 * query reaches (its coarse level) and the relevance scorer. Each is
 * @Optional so hand-built fixtures stay valid; absent = facts only.
 */
@Injectable()
export class ReadFocusDeps {
  constructor(
    @Optional() readonly sourceTurns?: FactSourceTurnsService,
    @Optional() readonly beliefLane?: BeliefLaneService,
    @Optional() readonly crossEncoder?: CrossEncoderService,
  ) {}

  beliefs(): ReadToolDeps['beliefs'] {
    const lane = this.beliefLane;
    return lane ? (opts) => lane.candidates(opts) : undefined;
  }

  /** Read per server build: a cross-encoder switched off offers no scorer. */
  relevance(): ReadToolDeps['relevance'] {
    const ce = this.crossEncoder;
    return ce?.isEnabled() ? (query, candidates) => ce.relevance(query, candidates) : undefined;
  }
}
