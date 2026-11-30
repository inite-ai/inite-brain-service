import { Injectable } from '@nestjs/common';
import { KnowledgeDeps } from './knowledge.deps';
import { WorkspaceDeps } from './workspace.deps';
import { PackDeps } from './pack.deps';

/** The tool families beside the core read and write ones: knowledge, workspace, packs. */
@Injectable()
export class CatalogueFamilyDeps {
  constructor(
    readonly knowledge: KnowledgeDeps,
    readonly workspace: WorkspaceDeps,
    readonly packs: PackDeps,
  ) {}
}
