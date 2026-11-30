import { Injectable, Optional } from '@nestjs/common';
import { ExtractionWorkService } from '../../documents/extraction-work.service';
import { FactResolutionService } from '../../dreams/fact-resolution.service';
import { PredicateSemanticsWorkService } from '../../ai/predicate-semantics-work.service';

/**
 * Harness work (#819) handed to the connected agent: extraction, fact
 * resolution, predicate semantics. Its tools register only under
 * EXTRACTION_SOURCE=harness; @Optional for hand-built fixtures.
 */
@Injectable()
export class HarnessWorkDeps {
  constructor(
    @Optional() readonly extraction?: ExtractionWorkService,
    @Optional() readonly resolution?: FactResolutionService,
    @Optional() readonly predicates?: PredicateSemanticsWorkService,
  ) {}
}
