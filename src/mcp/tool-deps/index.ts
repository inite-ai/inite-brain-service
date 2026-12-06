import { McpCoreDeps } from './core.deps';
import { ReadAnswerDeps } from './read-answer.deps';
import { ReadSignalDeps } from './read-signal.deps';
import { ReadFocusDeps } from './read-focus.deps';
import { ReadGistDeps } from './read-gist.deps';
import { ReadContextDeps } from './read-context.deps';
import { ReadFamilyDeps } from './read-family.deps';
import { WriteRecordDeps } from './write-record.deps';
import { RunDeps } from './run.deps';
import { WriteCaptureDeps } from './write-capture.deps';
import { HarnessWorkDeps } from './harness-work.deps';
import { WriteFamilyDeps } from './write-family.deps';
import { KnowledgeDeps } from './knowledge.deps';
import { WorkspaceDeps } from './workspace.deps';
import { PackDeps } from './pack.deps';
import { CatalogueFamilyDeps } from './catalogue-family.deps';
import { McpGateDeps } from './gate.deps';

export {
  McpCoreDeps,
  ReadAnswerDeps,
  ReadSignalDeps,
  ReadFocusDeps,
  ReadGistDeps,
  ReadContextDeps,
  ReadFamilyDeps,
  WriteRecordDeps,
  RunDeps,
  WriteCaptureDeps,
  HarnessWorkDeps,
  WriteFamilyDeps,
  KnowledgeDeps,
  WorkspaceDeps,
  PackDeps,
  CatalogueFamilyDeps,
  McpGateDeps,
};

/**
 * McpService's dependencies, grouped by tool family (#1002). Each bundle
 * takes at most three collaborators (the max-params cap), so a family that
 * needs more is a bundle of bundles. McpModule provides them all.
 */
export const MCP_TOOL_DEPS = [
  McpCoreDeps,
  ReadAnswerDeps,
  ReadSignalDeps,
  ReadFocusDeps,
  ReadGistDeps,
  ReadContextDeps,
  ReadFamilyDeps,
  WriteRecordDeps,
  RunDeps,
  WriteCaptureDeps,
  HarnessWorkDeps,
  WriteFamilyDeps,
  KnowledgeDeps,
  WorkspaceDeps,
  PackDeps,
  CatalogueFamilyDeps,
  McpGateDeps,
];
