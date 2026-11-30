import { Injectable } from '@nestjs/common';
import { SearchService } from '../../search/search.service';
import { EntitiesService } from '../../entities/entities.service';
import { FactsService } from '../../facts/facts.service';

/**
 * The three services nearly every tool family reads with: the read tools,
 * the pack tools, the ChatGPT facade, code memory, relationships and the
 * admin forget tool. One bundle so McpService's constructor names tool
 * families rather than every service behind them (#1002).
 */
@Injectable()
export class McpCoreDeps {
  constructor(
    readonly search: SearchService,
    readonly entities: EntitiesService,
    readonly facts: FactsService,
  ) {}
}
