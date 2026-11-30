import { Injectable, Optional } from '@nestjs/common';
import { SourcesService } from '../../sources/sources.service';
import { WorkspaceStatusService } from '../workspace-status.service';

/** The source tools and the onboarding tools. */
@Injectable()
export class WorkspaceDeps {
  constructor(
    readonly sources: SourcesService,
    // @Optional: a deployment without it simply serves no onboarding
    // tools — nothing else changes.
    @Optional() readonly workspaceStatus?: WorkspaceStatusService,
  ) {}
}
