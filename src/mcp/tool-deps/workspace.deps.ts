import { Injectable, Optional } from '@nestjs/common';
import { SourcesService } from '../../sources/sources.service';
import { WorkspaceStatusService } from '../workspace-status.service';
import { ModelServiceClient } from '../../ai/model-service/model-service.client';

/** The source tools and the onboarding tools. */
@Injectable()
export class WorkspaceDeps {
  constructor(
    readonly sources: SourcesService,
    // @Optional: a deployment without it simply serves no onboarding
    // tools — nothing else changes.
    @Optional() readonly workspaceStatus?: WorkspaceStatusService,
    // The model host, when this deployment has one: warmed when an agent's
    // session starts, and its per-model state reported by workspace_status.
    @Optional() readonly models?: ModelServiceClient,
  ) {}
}
