import { Injectable, Optional } from '@nestjs/common';
import { BeliefsService, BELIEFS_LIST_MAX } from '../../beliefs/beliefs.service';
import { ScenesService } from '../../scenes/scenes.service';
import type { ReadToolDeps } from '../read-tools';

/** The coarse level of profile / timeline: an entity's beliefs and the scenes of its facts. */
@Injectable()
export class ReadGistDeps {
  constructor(
    @Optional() readonly beliefs?: BeliefsService,
    @Optional() readonly scenes?: ScenesService,
  ) {}

  /** Undefined unless both halves are wired: a gist is beliefs AND scenes. */
  gist(): ReadToolDeps['gist'] {
    const beliefs = this.beliefs;
    const scenes = this.scenes;
    if (!beliefs || !scenes) return undefined;
    return {
      beliefsAbout: async ({ companyId, scopes, userId, subject }) =>
        (
          await beliefs.listBeliefs({
            companyId,
            scopes,
            userId,
            subject,
            status: 'active',
            limit: BELIEFS_LIST_MAX,
          })
        ).beliefs,
      scenesOf: (opts) => scenes.scenesOfEpisodes(opts),
    };
  }
}
