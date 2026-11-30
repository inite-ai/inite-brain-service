import { Injectable } from '@nestjs/common';
import { ProceduralMemoryService } from '../../procedural/procedural-memory.service';
import { CommunityService } from '../../communities/community.service';
import { CodeMemorySearchService } from '../../code-memory/code-memory-search.service';

/** The procedural, community and code-memory tool families. */
@Injectable()
export class KnowledgeDeps {
  constructor(
    readonly procedural: ProceduralMemoryService,
    readonly communities: CommunityService,
    readonly codeSearch: CodeMemorySearchService,
  ) {}
}
