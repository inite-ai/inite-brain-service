/**
 * Builds a McpService by hand for unit specs and scripts/mcp-schemas.ts.
 *
 * McpService takes its dependencies as per-tool-family bundles
 * (src/mcp/tool-deps/, #1002). Specs name only the services they stub;
 * this assembles the bundle tree. A service a spec does not name is `{}`
 * when the bundle requires it (present, so families that register on its
 * presence still do) and absent when the bundle marks it @Optional — the
 * same defaults the old positional fixtures spelled out.
 */
import { McpService } from '../src/mcp/mcp.service';
import {
  CatalogueFamilyDeps,
  HarnessWorkDeps,
  KnowledgeDeps,
  McpCoreDeps,
  McpGateDeps,
  PackDeps,
  ReadAnswerDeps,
  ReadContextDeps,
  ReadFamilyDeps,
  ReadFocusDeps,
  ReadGistDeps,
  ReadSignalDeps,
  RunDeps,
  WorkspaceDeps,
  WriteCaptureDeps,
  WriteFamilyDeps,
  WriteRecordDeps,
} from '../src/mcp/tool-deps';

export interface McpServiceStubs {
  // Required by their bundle: `{}` when not given.
  search?: unknown;
  entities?: unknown;
  ingest?: unknown;
  facts?: unknown;
  multiHop?: unknown;
  synth?: unknown;
  memoryDiff?: unknown;
  predictor?: unknown;
  summarizer?: unknown;
  procedural?: unknown;
  communities?: unknown;
  codeSearch?: unknown;
  sources?: unknown;
  embedder?: unknown;
  documents?: unknown;
  feedback?: unknown;
  conversation?: unknown;
  runs?: unknown;
  runPromotion?: unknown;
  experience?: unknown;
  policyGate?: unknown;
  packToolsReader?: unknown;
  packToolProxy?: unknown;
  // @Optional in their bundle: absent when not given.
  metrics?: unknown;
  toolObservations?: unknown;
  workspaceStatus?: unknown;
  extractionWork?: unknown;
  dreamsWork?: unknown;
  predicateWork?: unknown;
  factResolution?: unknown;
  sourceTurns?: unknown;
  beliefLane?: unknown;
  crossEncoder?: unknown;
  beliefsRead?: unknown;
  scenesRead?: unknown;
  moduleRef?: unknown;
}

export function mcpServiceWith(s: McpServiceStubs = {}): McpService {
  const req = (v: unknown): never => (v ?? {}) as never;
  const opt = (v: unknown): never => v as never;
  const core = new McpCoreDeps(req(s.search), req(s.entities), req(s.facts));
  const read = new ReadFamilyDeps(
    core,
    new ReadAnswerDeps(req(s.multiHop), req(s.synth), req(s.summarizer)),
    new ReadContextDeps(
      new ReadSignalDeps(req(s.memoryDiff), req(s.predictor), req(s.embedder)),
      new ReadFocusDeps(opt(s.sourceTurns), opt(s.beliefLane), opt(s.crossEncoder)),
      new ReadGistDeps(opt(s.beliefsRead), opt(s.scenesRead)),
    ),
  );
  const write = new WriteFamilyDeps(
    new WriteCaptureDeps(
      req(s.ingest),
      req(s.documents),
      new WriteRecordDeps(
        req(s.feedback),
        req(s.conversation),
        new RunDeps(req(s.runs), req(s.runPromotion), req(s.experience)),
      ),
    ),
    new HarnessWorkDeps(opt(s.extractionWork), opt(s.factResolution), opt(s.predicateWork)),
    opt(s.dreamsWork),
  );
  const catalogue = new CatalogueFamilyDeps(
    new KnowledgeDeps(req(s.procedural), req(s.communities), req(s.codeSearch)),
    new WorkspaceDeps(req(s.sources), opt(s.workspaceStatus)),
    new PackDeps(req(s.packToolsReader), req(s.packToolProxy)),
  );
  const gates = new McpGateDeps(req(s.policyGate), opt(s.metrics), opt(s.toolObservations));
  return new McpService(read, write, catalogue, gates, opt(s.moduleRef));
}
