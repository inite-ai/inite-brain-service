import { SetMetadata } from '@nestjs/common';
import { ActionKind, CompiledActionRule } from './policy.types';

/**
 * The flat action namespace ABAC policies gate. MCP tool names are used
 * verbatim; REST endpoints reuse the equivalent MCP tool name where one
 * exists (POST /v1/search and the search_knowledge tool are the same
 * action) and get `rest.*` names otherwise. Controllers opt in via
 * @PolicyAction('name'); undecorated guarded routes fall back to the
 * auto-name `"<METHOD> <path>"` with kind inferred from the HTTP verb
 * (GET → read, else write) so a default-deny posture has no holes.
 *
 * family is UI grouping only — the engine reads kind (readonly macro).
 */
export type ActionFamily =
  'mcp_read' | 'mcp_write' | 'mcp_community' | 'mcp_procedural' | 'mcp_source' | 'rest';

export interface ActionSpec {
  kind: ActionKind;
  family: ActionFamily;
  title?: string;
}

export const ACTIONS: Record<string, ActionSpec> = {
  // MCP read tools (also the REST search/entity surface)
  search_knowledge: { kind: 'read', family: 'mcp_read', title: 'Search knowledge' },
  search_multi_hop: { kind: 'read', family: 'mcp_read', title: 'Multi-hop search' },
  graph_retrieve: { kind: 'read', family: 'mcp_read', title: 'Graph-first retrieval' },
  synthesize: { kind: 'read', family: 'mcp_read', title: 'Synthesize answer' },
  agent_qa: { kind: 'read', family: 'mcp_read', title: 'Agent-in-loop answer' },
  memory_diff: { kind: 'read', family: 'mcp_read', title: 'Memory diff' },
  get_entity_profile: { kind: 'read', family: 'mcp_read', title: 'Entity profile' },
  get_entity_timeline: { kind: 'read', family: 'mcp_read', title: 'Entity timeline' },
  autocomplete_entities: {
    kind: 'read',
    family: 'mcp_read',
    title: 'Entity name autocomplete',
  },
  get_competing_facts: { kind: 'read', family: 'mcp_read', title: 'Competing facts' },
  // Listed only for a tenant with the relationship pack (relationship-tools.ts).
  relationship_context: { kind: 'read', family: 'mcp_read', title: 'Relationship context' },
  // Fact read + provenance API (trust surface). Tool-shaped names, not
  // rest.* — a future get_fact MCP tool reuses the same action, the
  // convention REST search / entity reads already follow.
  get_fact: { kind: 'read', family: 'mcp_read', title: 'Get fact' },
  get_fact_provenance: {
    kind: 'read',
    family: 'mcp_read',
    title: 'Fact provenance (grounding episodes)',
  },
  // Belief read API (Belief-B, semantic_belief substrate). Tool-shaped
  // names for the same reason as get_fact: the future MCP twins reuse
  // these actions (surface parity follow-up).
  get_belief: { kind: 'read', family: 'mcp_read', title: 'Get belief' },
  list_beliefs: { kind: 'read', family: 'mcp_read', title: 'List beliefs' },
  get_scene: { kind: 'read', family: 'mcp_read', title: 'Get scene' },
  list_scenes: { kind: 'read', family: 'mcp_read', title: 'List scenes' },
  summarize_entity: { kind: 'read', family: 'mcp_read', title: 'Summarize entity' },
  detect_contradiction: { kind: 'read', family: 'mcp_read', title: 'Detect contradiction' },
  why: { kind: 'read', family: 'mcp_read', title: 'Code-memory why' },
  recall_decisions: { kind: 'read', family: 'mcp_read', title: 'Recall decisions' },

  // MCP write tools
  record_fact: { kind: 'write', family: 'mcp_write', title: 'Record fact' },
  retract_fact: { kind: 'write', family: 'mcp_write', title: 'Retract fact' },
  link_entities: { kind: 'write', family: 'mcp_write', title: 'Link entities' },
  forget_entity: { kind: 'write', family: 'mcp_write', title: 'Forget entity' },
  ingest_document: { kind: 'write', family: 'mcp_write', title: 'Ingest document' },
  // Raw conversation turns over MCP (#1055): the batch twin of the mention route.
  remember_conversation: {
    kind: 'write',
    family: 'mcp_write',
    title: 'Remember conversation turns',
  },
  record_decision: { kind: 'write', family: 'mcp_write', title: 'Record decision' },
  // Per-run memory for orchestrated subagents (#1043); REST shares these names.
  start_run: { kind: 'write', family: 'mcp_write', title: 'Start a run' },
  end_run: { kind: 'write', family: 'mcp_write', title: 'End a run' },
  promote_finding: { kind: 'write', family: 'mcp_write', title: 'Promote run findings' },
  list_run_findings: { kind: 'read', family: 'mcp_read', title: 'List run findings' },
  // Experience memory for client agents (#1059); REST shares these names.
  record_experience: { kind: 'write', family: 'mcp_write', title: 'Record an experience' },
  recall_strategies: { kind: 'read', family: 'mcp_read', title: 'Recall strategies' },
  rate_strategy: { kind: 'write', family: 'mcp_write', title: 'Rate a strategy' },
  record_feedback: { kind: 'write', family: 'mcp_write', title: 'Record retrieval feedback' },
  // Harness extraction (#819): the connected agent reads pending documents.
  take_memory_work: { kind: 'write', family: 'mcp_write', title: 'Take memory work' },
  submit_memory_work: { kind: 'write', family: 'mcp_write', title: 'Submit memory work' },
  // Media (#900): the evidence blob door and the raw-evidence read, over MCP.
  upload_media: { kind: 'write', family: 'mcp_write', title: 'Upload media' },
  read_media: { kind: 'read', family: 'mcp_read', title: 'Read media' },

  // Communities / graph neighbourhood
  list_communities: { kind: 'read', family: 'mcp_community', title: 'List communities' },
  search_communities: { kind: 'read', family: 'mcp_community', title: 'Search communities' },
  find_entity_communities: { kind: 'read', family: 'mcp_community', title: 'Entity communities' },
  find_related_entities: { kind: 'read', family: 'mcp_community', title: 'Related entities' },

  // Procedural memory
  list_procedures: { kind: 'read', family: 'mcp_procedural', title: 'List procedures' },
  match_procedure: { kind: 'read', family: 'mcp_procedural', title: 'Match procedure' },
  record_procedure: { kind: 'write', family: 'mcp_procedural', title: 'Record procedure' },
  retire_procedure: { kind: 'write', family: 'mcp_procedural', title: 'Retire procedure' },

  // Sources
  get_source_reputation: { kind: 'read', family: 'mcp_source', title: 'Source reputation' },
  // Onboarding: what this connection is attached to, and naming it.
  workspace_status: { kind: 'read', family: 'mcp_read', title: 'Workspace status' },
  rename_workspace: { kind: 'write', family: 'mcp_write', title: 'Name the workspace' },
  // The meta, ChatGPT and public surfaces. They were classified only for
  // annotations, so the grant and ABAC gates — which read this table, and
  // treat an unknown name as a write — removed them under a read grant:
  // a ChatGPT connection saw no tools, a core one lost find_tool.
  find_tool: { kind: 'read', family: 'mcp_read', title: 'Find tool' },
  // Dispatches to any tool the profile hides, writes and forget included.
  run_tool: { kind: 'write', family: 'mcp_write', title: 'Run tool' },
  search: { kind: 'read', family: 'mcp_read', title: 'Search' },
  fetch: { kind: 'read', family: 'mcp_read', title: 'Fetch' },
  about_brain: { kind: 'read', family: 'mcp_read', title: 'About brain' },
  how_to_connect: { kind: 'read', family: 'mcp_read', title: 'How to connect' },

  // REST-only actions
  'rest.users.forget': { kind: 'write', family: 'rest', title: 'GDPR user forget' },
  // #909: a person's emotional data as a category, and their consents.
  'rest.users.affect.export': { kind: 'read', family: 'rest', title: 'Export emotional data' },
  'rest.users.affect.erase': { kind: 'write', family: 'rest', title: 'Erase emotional data' },
  'rest.users.affect.contest': { kind: 'write', family: 'rest', title: 'Contest an inference' },
  'rest.users.consents.list': { kind: 'read', family: 'rest', title: 'List consents' },
  'rest.users.consents.record': { kind: 'write', family: 'rest', title: 'Record consent' },
  'rest.users.consents.revoke': { kind: 'write', family: 'rest', title: 'Withdraw consent' },
  // #916: age assurance and guardians (operator-attested).
  'rest.users.age.get': { kind: 'read', family: 'rest', title: 'Get age assurance' },
  'rest.users.age.set': { kind: 'write', family: 'rest', title: 'Record age assurance' },
  'rest.users.guardian.set': { kind: 'write', family: 'rest', title: 'Record guardian' },
  'rest.users.guardian.remove': { kind: 'write', family: 'rest', title: 'Remove guardian' },
  // #916: the operator's safety protocol record.
  'rest.users.safety_events.record': {
    kind: 'write',
    family: 'rest',
    title: 'Record a safety event',
  },
  'rest.users.safety_events.list': { kind: 'read', family: 'rest', title: 'List safety events' },
  // #916: data residency directory.
  'rest.admin.residency.get': { kind: 'read', family: 'rest', title: 'Get tenant residency' },
  'rest.admin.residency.pin': { kind: 'write', family: 'rest', title: 'Pin tenant residency' },
  // ADR 0001: a product drops one of its child tenants (company offboarding).
  'rest.tenants.child.erase': {
    kind: 'write',
    family: 'rest',
    title: 'Erase a child tenant',
  },
  // Per-tenant retention: erase a person after a stretch without contact.
  'rest.admin.retention.get': { kind: 'read', family: 'rest', title: 'Get tenant retention' },
  'rest.admin.retention.set': { kind: 'write', family: 'rest', title: 'Set tenant retention' },
  // #945 phase 2: who pays for a tenant's server-side chat calls.
  'rest.admin.model_source.get': { kind: 'read', family: 'rest', title: 'Get tenant model source' },
  'rest.admin.model_source.set': {
    kind: 'write',
    family: 'rest',
    title: 'Set tenant model source',
  },
  'rest.admin.safety_report': {
    kind: 'read',
    family: 'rest',
    title: 'Safety report (no identifiers)',
  },
  'rest.ingest.mention': { kind: 'write', family: 'rest', title: 'Ingest mention' },
  'rest.ingest.evidence_asset': {
    kind: 'write',
    family: 'rest',
    title: 'Ingest evidence asset (metadata-only)',
  },
  // Byte custody is a STRICTER capability than metadata registration
  // (MM-7): the uploaded blob is what the raw-read gateway later serves
  // and what processor adapters read, so it gets its own action rather
  // than riding the metadata one — a policy may open registration
  // without opening upload.
  'rest.ingest.evidence_blob': {
    kind: 'write',
    family: 'rest',
    title: 'Upload evidence blob (bytes)',
  },
  'rest.documents.get': { kind: 'read', family: 'rest', title: 'Get document' },
  'rest.documents.candidates': { kind: 'read', family: 'rest', title: 'List candidates' },
  'rest.documents.commit': { kind: 'write', family: 'rest', title: 'Commit candidates' },
  'rest.documents.stage_candidates': {
    kind: 'write',
    family: 'rest',
    title: 'Stage external candidates',
  },
  'rest.documents.purge_content': {
    kind: 'write',
    family: 'rest',
    title: 'Purge document content',
  },
  'rest.indexer.work': { kind: 'read', family: 'rest', title: 'List indexer work' },
  'rest.indexer.claim': { kind: 'write', family: 'rest', title: 'Claim indexer work' },
  'rest.indexer.heartbeat': { kind: 'write', family: 'rest', title: 'Heartbeat indexer claim' },
  'rest.indexer.content': { kind: 'read', family: 'rest', title: 'Read work document content' },
  'rest.indexer.fail': { kind: 'write', family: 'rest', title: 'Release indexer work' },
  'rest.artifacts.get': { kind: 'read', family: 'rest', title: 'Get artifact' },
  'rest.artifacts.recompile': { kind: 'write', family: 'rest', title: 'Recompile artifact' },
  'rest.stats.overview': { kind: 'read', family: 'rest', title: 'Stats overview' },
  'rest.dreams.run': { kind: 'write', family: 'rest', title: 'Run dreams pass' },
  'rest.sources.list': { kind: 'read', family: 'rest', title: 'List source reputations' },

  // Registry marketplace (docs/domain-packs.md "Marketplace")
  'rest.registry.pricing.set': { kind: 'write', family: 'rest', title: 'Set pack pricing' },
  'rest.registry.pricing.clear': { kind: 'write', family: 'rest', title: 'Clear pack pricing' },
  'rest.registry.feature': { kind: 'write', family: 'rest', title: 'Feature pack' },
  'rest.registry.unfeature': { kind: 'write', family: 'rest', title: 'Unfeature pack' },
  'rest.registry.publisher.upsert': {
    kind: 'write',
    family: 'rest',
    title: 'Upsert publisher profile',
  },
  'rest.registry.publisher.get': { kind: 'read', family: 'rest', title: 'Get publisher page' },
  // Raw-substrate driver v1: the L0 episode substrate as a contract.
  'rest.episodes.list': { kind: 'read', family: 'rest', title: 'List episodes' },
  'rest.episodes.export': { kind: 'read', family: 'rest', title: 'Export episodes (NDJSON)' },
  'rest.projections.list': { kind: 'read', family: 'rest', title: 'List derived projections' },
  'rest.projections.rebuild': {
    kind: 'admin',
    family: 'rest',
    title: 'Rebuild a derived projection',
  },
  'rest.episodes.subscribe': {
    kind: 'admin',
    family: 'rest',
    title: 'Register an episode webhook',
  },
  'rest.episodes.subscriptions': { kind: 'read', family: 'rest', title: 'List episode webhooks' },
  // Self-serve credentials. Issuing is `admin`-kind even though any
  // authenticated caller may mint a key no wider than its own: the act
  // creates a long-lived credential, which is an administrative event
  // whether or not it escalates anything.
  // File-shaped memory (the Anthropic memory tool backend). Read and
  // write, not admin: a model editing its own notes is ordinary memory
  // traffic, and gating it behind admin would make the tool unusable
  // with the scoped keys everyone actually issues.
  'rest.memory_files.read': { kind: 'read', family: 'rest', title: 'Read file-shaped memory' },
  'rest.memory_files.write': { kind: 'write', family: 'rest', title: 'Write file-shaped memory' },
  'rest.keys.issue': { kind: 'admin', family: 'rest', title: 'Issue an API key' },
  'rest.keys.list': { kind: 'read', family: 'rest', title: 'List API keys' },
  'rest.keys.revoke': { kind: 'admin', family: 'rest', title: 'Revoke an API key' },
  'rest.episodes.unsubscribe': {
    kind: 'admin',
    family: 'rest',
    title: 'Delete an episode webhook',
  },
  'rest.registry.checkout': {
    kind: 'write',
    family: 'rest',
    title: 'Create pack checkout session',
  },
  // Raw-evidence read gateway (MM-3, EVIDENCE_RAW_READ_ENABLED). ONE
  // action for all four authenticated verbs (asset/fragment × stream/
  // mint) — a policy that may see the bytes may also mint a short-lived
  // URL to them; redeem is unauthenticated by design and gated by the
  // token itself, so it carries no action.
  'rest.evidence.raw': { kind: 'read', family: 'rest', title: 'Read raw evidence bytes' },
  // Sharing surface (MM-4, EVIDENCE_GRANTS_API_ENABLED). THREE actions,
  // not one: handing an asset to another principal, seeing who already
  // holds it, and taking access back are separable authorities — a
  // policy may keep revoke open as a safety valve while sharing is
  // closed, or open the owner list to an auditor who may not re-share.
  // All three additionally require the caller to pass the raw-read
  // gateway's own ownership + media-PII fences: ABAC opens the verb,
  // never the asset.
  'rest.evidence.grant': { kind: 'write', family: 'rest', title: 'Grant evidence access' },
  'rest.evidence.revoke': { kind: 'write', family: 'rest', title: 'Revoke an evidence grant' },
  'rest.evidence.grants': { kind: 'read', family: 'rest', title: 'List evidence grants' },
  // Rolling user profile v1 (USER_PROFILE_API_ENABLED). MCP-tool-style
  // name (the get_entity_profile precedent) so a future MCP surface
  // shares the action; REST-only today.
  get_user_profile: { kind: 'read', family: 'rest', title: 'Get user profile' },
};

/**
 * Kind of an action name. Registered names use their spec; auto-named
 * fallbacks ("GET /v1/...") infer from the verb. Unknown non-fallback
 * names are treated as write — the conservative bucket for the
 * readonly macro.
 */
export function actionKind(action: string): ActionKind {
  const spec = ACTIONS[action];
  if (spec) return spec.kind;
  if (action.startsWith('GET ')) return 'read';
  return 'write';
}

/** Does one compiled action rule cover this action? */
export function actionRuleMatches(
  rule: CompiledActionRule,
  action: string,
  kind: ActionKind,
): boolean {
  if (rule.names.has(action)) return true;
  if (rule.macros.has('@all')) return true;
  if (rule.macros.has('@readonly') && kind === 'read') return true;
  if (rule.macros.has('@write') && kind === 'write') return true;
  return false;
}

export const POLICY_ACTION_KEY = 'policyAction';

/**
 * Names a controller handler in the ABAC action namespace. Mirrors
 * RequireScopes (SetMetadata + reflector read in ApiKeyGuard).
 */
export const PolicyAction = (action: string) => SetMetadata(POLICY_ACTION_KEY, action);
