import { Injectable } from '@nestjs/common';
import { MultiHopService } from '../../multi-hop/multi-hop.service';
import { SynthesizeService } from '../../synthesize/synthesize.service';
import { SummarizeEntityService } from '../../summarize-entity/summarize-entity.service';

/** What the read tools answer with: multi-hop, synthesis and entity summaries. */
@Injectable()
export class ReadAnswerDeps {
  constructor(
    readonly multiHop: MultiHopService,
    readonly synth: SynthesizeService,
    readonly summarizer: SummarizeEntityService,
  ) {}
}
