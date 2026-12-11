import { ModuleRef } from '@nestjs/core';
import { HttpException, Injectable, Logger, Optional } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ZodRawShape } from 'zod';
import { BrainScope } from '../auth/api-key.types';
import { registerCommunityTools } from './community-tools';
import { mcpToolMetrics, type ToolCallOutcome } from '../metrics/http-metrics';
import { registerReadTools, READ_RESOURCE_ACTIONS, type ReadToolDeps } from './read-tools';
import { registerProceduralReadTools } from './procedural-tools';
import { registerWriteTools, registerAdminTools } from './write-tools';
import { registerCodeMemoryReadTools, registerCodeMemoryWriteTools } from './code-memory-tools';
import {
  RELATIONSHIP_PACK_ID,
  RELATIONSHIP_RESOURCE_ACTIONS,
  registerRelationshipTools,
} from './relationship-tools';
import { registerSourceReadTools } from './source-tools';
import { registerOnboardingTools } from './onboarding-tools';
import { registerPublicTools } from './public-tools';
import { registerMetaTools, type CatalogueEntry } from './meta-tools';
import { registerChatGptTools } from './chatgpt-tools';
import { applyToolAnnotations } from './tool-annotations';
import { registerGatedCatalogue } from './gated-catalogue';
import { CHATGPT_TOOLS, META_TOOLS, resolveToolProfile, type ToolProfile } from './tool-profiles';
import { evaluateAction } from '../policy/policy-engine';
import { ACTIONS } from '../policy/action-registry';
import { ActionKind, PolicyContext } from '../policy/policy.types';
import { envFlagEnabled } from '../common/env-validation';
import { SERVICE_VERSION } from '../common/service-version';
import { PACK_NAMESPACE_SEP } from '../ai/domain-packs';
import { type PackToolBinding } from './pack-tools-reader.service';
import { registerPackTools } from './pack-tools';
import { toolObservationsEnabled } from '../common/tool-observation-flags';
import { AffectReadingWorkService } from '../affect/affect-reading-work.service';
import { registerHarnessWorkTools } from './harness-work-tools';
import { registerCaptureTools } from './capture-tools';
import { applyRunContext } from './run-context';
import { registerRunReadTools, registerRunWriteTools } from './run-tools';
import { registerExperienceReadTools, registerExperienceWriteTools } from './experience-tools';
import { ClientStrategyDistillService } from '../strategy/client-strategy-distill.service';
import { MediaReadingWorkService } from '../evidence/media-reading-work.service';
import { registerMediaReadTools, registerMediaWriteTools, type MediaToolDeps } from './media-tools';
import { EvidenceUploadService } from '../evidence/evidence-upload.service';
import { EvidenceReadService } from '../evidence/evidence-read.service';
import {
  EVIDENCE_STORAGE_ADAPTERS,
  type EvidenceStorageRegistry,
} from '../evidence/storage/storage-adapter';
import { SceneSummaryWorkService } from '../scenes/scene-summary-work.service';
import { IntentClassifierService } from '../ai/intent-classifier.service';
import { BeliefStatementWorkService } from '../beliefs/belief-statement-work.service';
import { CatalogueFamilyDeps, McpGateDeps, ReadFamilyDeps, WriteFamilyDeps } from './tool-deps';

/**
 * What `initialize` reports as serverInfo.version: the release itself.
 * It was a hand-kept '0.3.0' that nobody bumped while the product went
 * to 2.x, so a client logging serverInfo could not tell one deployed
 * brain from another. The tool surface is versioned with the release
 * (breaking changes ride a major, see AGENTS.md "Evolving data and
 * contracts"), so the release number is the honest one.
 */
export const MCP_SERVER_VERSION = SERVICE_VERSION;

/**
 * Registration methods whose surface the resource/prompt gates patch.
 * registerTool has its own dedicated gates (byte-identical, above); this
 * covers registerResource today and a future registerPrompt with no code
 * change beyond an action map + a call site.
 */
type RegistrationMethod = 'registerResource' | 'registerPrompt';

/** A patched registration call returns a handle exposing remove(). */
type RemovableRegistrar = (...args: unknown[]) => { remove(): void };

const HEALTH_TOOLS = [
  'search_knowledge',
  'search_multi_hop',
  'graph_retrieve',
  'synthesize',
  'memory_diff',
  'get_entity_profile',
  'get_entity_timeline',
  'summarize_entity',
  'get_competing_facts',
  'detect_contradiction',
  'find_related_entities',
  'match_procedure',
  'list_procedures',
  'search_communities',
  'list_communities',
  'find_entity_communities',
  'why',
  'recall_decisions',
  'get_source_reputation',
  'workspace_status',
];

/**
 * Builds an MCP server instance bound to a single tenant + scope set.
 *
 * One McpServer per request — Streamable HTTP is request-scoped in stateless
 * mode, which suits multi-tenant per-request handling. We don't reuse server
 * instances across companies; that would require careful per-call swizzling
 * of the companyId, and the cost of constructing one is small relative to
 * the database round-trips inside each tool call.
 *
 * The per-scope tool registrations live in sibling modules
 * (read-tools / procedural-tools / community-tools / write-tools), each a
 * `registerXxxTools(server, companyId, deps)` free function. This file owns
 * the DI seam, the health probe, and the scope-gated wiring in buildServer.
 */
/** The models an agent's first read needs warm: query embedding and rerank. */
const SESSION_MODELS = ['embed', 'rerank'] as const;

@Injectable()
export class McpService {
  private readonly logger = new Logger(McpService.name);

  // The DI seam for every MCP-exposed surface, one bundle per tool
  // family (src/mcp/tool-deps/, #1002): a new service joins the bundle of
  // the family that uses it, and this list stays short.
  /* eslint-disable-next-line max-params */
  constructor(
    private readonly read: ReadFamilyDeps,
    private readonly write: WriteFamilyDeps,
    private readonly catalogue: CatalogueFamilyDeps,
    private readonly gates: McpGateDeps,
    // The harness work services (scenes, beliefs, media, affect) and the
    // NLI service are resolved per call, not injected.
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  /** What the read tools read with — split out of buildServer for its complexity gate. */
  private readToolDeps(): ReadToolDeps {
    return this.read.deps(
      (premise, hypotheses) =>
        this.adminWork(IntentClassifierService)?.entails(premise, hypotheses) ??
        Promise.resolve(hypotheses.map(() => undefined)),
    );
  }

  /** The evidence services the media tools read and write with, resolved per call. */
  /**
   * The brain:write families (write, capture, code memory, media, harness
   * work), split out of buildServer for its line budget. Same deps, same
   * order of registration as before.
   */
  private registerWriteSurface(
    server: McpServer,
    ctx: {
      companyId: string;
      scopes: BrainScope[];
      actorKeyHash: string;
      actorId: string | undefined;
    },
  ): void {
    const { companyId, scopes, actorKeyHash, actorId } = ctx;
    const { core } = this.read;
    const { knowledge } = this.catalogue;
    const { capture, harness } = this.write;
    registerWriteTools({
      server,
      companyId,
      scopes,
      actorKeyHash,
      actorId,
      deps: {
        ingest: capture.ingest,
        facts: core.facts,
        procedural: knowledge.procedural,
        documents: capture.documents,
        feedback: capture.record.feedback,
        metrics: this.gates.metrics,
      },
    });
    registerCaptureTools({
      server,
      companyId,
      actorKeyHash,
      actorId,
      deps: { conversation: capture.record.conversation, metrics: this.gates.metrics },
    });
    registerRunWriteTools({ server, companyId, actorKeyHash, actorId, deps: capture.record.runs });
    registerExperienceWriteTools({
      server,
      companyId,
      deps: { experience: capture.record.runs.experience },
    });
    registerCodeMemoryWriteTools({
      server,
      companyId,
      deps: { ingest: capture.ingest },
    });
    registerMediaWriteTools({ server, companyId, deps: this.mediaDeps() });
    registerHarnessWorkTools({
      server,
      companyId,
      deps: {
        extraction: harness.extraction,
        resolution: harness.resolution,
        predicates: harness.predicates,
        dreams: this.write.dreams,
        scenes: () => this.adminWork(SceneSummaryWorkService),
        beliefs: () => this.adminWork(BeliefStatementWorkService),
        media: () => this.adminWork(MediaReadingWorkService),
        affect: () => this.adminWork(AffectReadingWorkService),
        experience: () => this.adminWork(ClientStrategyDistillService),
      },
    });
  }

  private mediaDeps(): MediaToolDeps {
    return {
      uploads: () => this.adminWork(EvidenceUploadService),
      reads: () => this.adminWork(EvidenceReadService),
      storage: () => {
        try {
          return this.moduleRef?.get<symbol, EvidenceStorageRegistry>(EVIDENCE_STORAGE_ADAPTERS, {
            strict: false,
          });
        } catch {
          return undefined;
        }
      },
    };
  }

  /** A harness work service of another module, resolved per call. */
  private adminWork<T>(token: new (...args: never[]) => T): T | undefined {
    try {
      return this.moduleRef?.get(token, { strict: false });
    } catch {
      return undefined;
    }
  }

  /**
   * ABAC tool gate: wraps server.registerTool so every subsequent
   * registration (all six tool families) is policy-checked without
   * touching the tool files. An enforce-denied tool is not registered
   * at all — it disappears from tools/list and a tools/call gets the
   * SDK's standard unknown-tool error. Allowed tools get a per-call
   * wrapper that emits allow/would_deny decisions (report_only
   * observability).
   */
  /**
   * Outermost handler wrapper — the MCP analogue of AllExceptionsFilter.
   * Without it a thrown error reaches the SDK, which serializes
   * error.message into the tool result verbatim: raw SurrealDB messages
   * carry record ids, index names, and (for type mismatches) FIELD
   * VALUES — data a brain:read key without read_pii must never see.
   *
   * Deliberate client-facing errors (HttpException < 500 — validation,
   * not-found, policy denials) pass through unchanged, matching what the
   * REST surface returns for the same inputs. Everything else is logged
   * in full with a correlation id and replaced by a generic message.
   *
   * Applied BEFORE applyPolicyToolGate patches registerTool, so the
   * error wrapper ends up outermost and also covers the gate itself.
   */
  private wrapToolErrors(server: McpServer): void {
    const raw = server.registerTool.bind(server);
    (server as unknown as { registerTool: unknown }).registerTool = (
      name: string,
      config: unknown,
      handler: (...args: unknown[]) => unknown,
    ) =>
      raw(
        name as never,
        config as never,
        (async (...args: unknown[]) => {
          const started = process.hrtime.bigint();
          const observe = (outcome: ToolCallOutcome) => {
            const labels = { tool: toolMetricName(name), outcome };
            const metrics = this.gates.metrics;
            const tools = metrics ? mcpToolMetrics(metrics.registry) : undefined;
            tools?.calls.inc(labels);
            tools?.duration.observe(labels, Number(process.hrtime.bigint() - started) / 1e9);
          };
          try {
            const result = await handler(...args);
            observe((result as { isError?: unknown } | undefined)?.isError ? 'tool_error' : 'ok');
            return result;
          } catch (e) {
            if (e instanceof HttpException && e.getStatus() < 500) {
              observe('client_error');
              throw e;
            }
            observe('internal_error');
            const ref = randomUUID().slice(0, 8);
            this.logger.error(`tool ${name} failed (ref ${ref}): ${(e as Error).stack ?? e}`);
            return {
              content: [
                {
                  type: 'text',
                  text: `internal error while running ${name} (ref ${ref})`,
                },
              ],
              isError: true,
            };
          }
        }) as never,
      );
  }

  /**
   * Tool-profile gate — applied FIRST in buildServer, which makes it the
   * innermost registration wrapper and therefore the one that sees each
   * handler already wrapped by every other gate (error masking, policy,
   * grant, observation). That ordering is the whole point: the closure
   * captured here is byte-for-byte the one a direct `tools/call` would
   * reach, so `run_tool` dispatching to it cannot skip a check.
   *
   * A `full` profile never calls this — no gate, no capture, no change.
   */
  private applyToolProfile(
    server: McpServer,
    listed: ReadonlySet<string>,
    catalogue: CatalogueEntry[],
  ): void {
    const raw = server.registerTool.bind(server);
    (server as unknown as { registerTool: unknown }).registerTool = (
      name: string,
      config: { title?: string; description?: string; inputSchema?: ZodRawShape },
      handler: (...args: unknown[]) => unknown,
    ) => {
      const tool = raw(name as never, config as never, handler as never);
      catalogue.push({
        name,
        title: config?.title,
        description: config?.description,
        inputShape: config?.inputSchema,
        handler,
      });
      // Unlisted tools leave tools/list but stay reachable through
      // run_tool — that is what makes a narrow profile a narrowing
      // rather than a loss of capability.
      if (!listed.has(name)) tool.remove();
      return tool;
    };
  }

  // `kinds` carries the explicit read/write classification for tool
  // names OUTSIDE the static action registry (pack-declared tools:
  // query=read, external=write); registry names resolve as before.
  private applyPolicyToolGate({
    server,
    policy,
    kinds,
    removed,
  }: {
    server: McpServer;
    policy: PolicyContext;
    kinds?: ReadonlyMap<string, ActionKind> | undefined;
    /**
     * Names this gate removed. run_tool consults it so a policy-denied
     * tool is as unreachable through dispatch as it is through
     * tools/list — the dispatch path must not become the way around the
     * gate that removed it.
     */
    removed?: Set<string> | undefined;
  }): void {
    const raw = server.registerTool.bind(server);
    (server as unknown as { registerTool: unknown }).registerTool = (
      name: string,
      config: unknown,
      handler: (...args: unknown[]) => unknown,
    ) => {
      const denied = evaluateAction(policy, name, kinds?.get(name)).decision === 'deny';
      if (denied) removed?.add(name);
      const tool = raw(
        name as never,
        config as never,
        ((...args: unknown[]) => {
          this.gates.policyGate.enforceToolAction(policy, name, kinds?.get(name));
          return handler(...args);
        }) as never,
      );
      // Enforce-denied tools unregister immediately: gone from
      // tools/list, and a blind tools/call gets the SDK's standard
      // unknown-tool error. Registered-then-removed (vs never
      // registered) only to keep the SDK's return type intact.
      if (denied) tool.remove();
      return tool;
    };
  }

  /**
   * RFC 9396 grant gate — the consent-time counterpart of the ABAC gate
   * above. Active only when the token carried inite_mcp_resource
   * entries: a tool stays registered iff its name is in the granted
   * union, or its kind is covered by a 'read'/'write' macro grant.
   * Applied AFTER the policy gate, and removals are independent, so
   * deny-overrides holds: a policy deny removes a tool the grant
   * allows, and a grant omission removes a tool the policy allows.
   *
   * Registration gates end here. A future pack tool that SERVES raw
   * media evidence must additionally call gateRawEvidence
   * (src/evidence/raw-evidence-gate.ts) per served fragment — same deny-overrides
   * discipline, applied per call rather than per registration.
   */
  private applyGrantToolGate({
    server,
    granted,
    kinds,
    removed,
  }: {
    server: McpServer;
    granted: readonly string[];
    kinds?: ReadonlyMap<string, ActionKind> | undefined;
    /** See applyPolicyToolGate — same reason, same consumer. */
    removed?: Set<string> | undefined;
  }): void {
    const grantSet = new Set(granted);
    const allows = (name: string): boolean => {
      if (grantSet.has(name)) return true;
      const kind = kinds?.get(name) ?? ACTIONS[name]?.kind;
      return kind !== undefined && grantSet.has(kind);
    };
    const raw = server.registerTool.bind(server);
    (server as unknown as { registerTool: unknown }).registerTool = (
      name: string,
      config: unknown,
      handler: (...args: unknown[]) => unknown,
    ) => {
      const tool = raw(name as never, config as never, handler as never);
      if (!allows(name)) {
        removed?.add(name);
        tool.remove();
      }
      return tool;
    };
  }

  /**
   * Tool observation recorder (0111) — applied LAST in buildServer, so
   * it is the INNERMOST wrapper at call time (earlier-applied patches
   * are outermost): it runs INSIDE the policy + grant gates and the
   * error wrapper. Consequences, by construction:
   *   * a policy/grant-denied call never reaches this wrapper — denied
   *     calls produce NO observation row;
   *   * durationMs times the RAW handler, not the gates;
   *   * a thrown handler error is recorded ok:false and RETHROWN, so the
   *     outer wrapToolErrors keeps the client-facing error shape.
   * The recorder is fire-and-forget and content-free (digests only) —
   * see ToolObservationService. Only patched when the master flag is on
   * at server build (per-request), so off = byte-identical.
   */
  private applyToolObservation(server: McpServer, companyId: string): void {
    const recorder = this.gates.toolObservations;
    if (!recorder) return;
    const raw = server.registerTool.bind(server);
    (server as unknown as { registerTool: unknown }).registerTool = (
      name: string,
      config: unknown,
      handler: (...args: unknown[]) => unknown,
    ) =>
      raw(
        name as never,
        config as never,
        (async (...args: unknown[]) => {
          const started = Date.now();
          try {
            const result = await handler(...args);
            recorder.record(companyId, {
              tool: name,
              args: args[0],
              result,
              ok: (result as { isError?: boolean } | undefined)?.isError !== true,
              durationMs: Date.now() - started,
            });
            return result;
          } catch (e) {
            recorder.record(companyId, {
              tool: name,
              args: args[0],
              ok: false,
              durationMs: Date.now() - started,
            });
            throw e;
          }
        }) as never,
      );
  }

  /**
   * Error wrapper for the resource surface (and any future
   * registerPrompt) — the analogue of wrapToolErrors for registration
   * methods whose handler is the LAST argument and whose result carries
   * NO isError channel. Without it a thrown handler error reaches the
   * SDK, which serializes error.message into the JSON-RPC error verbatim:
   * the same raw SurrealDB leak (record ids, index names, FIELD VALUES)
   * that wrapToolErrors closes for tools — the read-side gap this fix
   * shuts.
   *
   * Deliberate client-facing errors (HttpException < 500 — not-found,
   * validation, policy denials) pass through unchanged, matching the tool
   * wrapper and the REST surface. Everything else is logged in full with
   * a correlation id and replaced by a generic message.
   *
   * Applied BEFORE the policy/grant gates patch the same method, so the
   * error wrapper ends up outermost and also covers the gate's enforce
   * call (a policy deny surfaces as its ForbiddenException, never raw).
   */
  private wrapRegistrationErrors({
    server,
    method,
  }: {
    server: McpServer;
    method: RegistrationMethod;
  }): void {
    const surface = method === 'registerResource' ? 'resource' : 'prompt';
    const bag = server as unknown as Record<RegistrationMethod, RemovableRegistrar>;
    const raw = bag[method].bind(server);
    (server as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
      const name = args[0] as string;
      const handler = args[args.length - 1] as (...h: unknown[]) => unknown;
      const wrapped = async (...h: unknown[]): Promise<unknown> => {
        try {
          return await handler(...h);
        } catch (e) {
          if (e instanceof HttpException && e.getStatus() < 500) throw e;
          const ref = randomUUID().slice(0, 8);
          this.logger.error(`${surface} ${name} failed (ref ${ref}): ${(e as Error).stack ?? e}`);
          throw new Error(`internal error while reading ${surface} ${name} (ref ${ref})`);
        }
      };
      return raw(...args.slice(0, -1), wrapped);
    };
  }

  /**
   * ABAC gate for the resource surface (and any future registerPrompt) —
   * the exact analogue of applyPolicyToolGate. Resolves each
   * registration's policy action via `actionOf` (a resource reuses its
   * equivalent read tool's action), then mirrors the tool gate: an
   * enforce-denied registration is removed immediately (gone from
   * resources/list, a blind read gets the SDK's unknown-resource error),
   * and an allowed one gets a per-call wrapper that runs enforceToolAction
   * (emitting allow/would_deny decisions, throwing on an enforced deny)
   * before the handler.
   */
  private applyPolicyRegistrationGate({
    server,
    method,
    policy,
    actionOf,
  }: {
    server: McpServer;
    method: RegistrationMethod;
    policy: PolicyContext;
    actionOf: (name: string) => string;
  }): void {
    const bag = server as unknown as Record<RegistrationMethod, RemovableRegistrar>;
    const raw = bag[method].bind(server);
    (server as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
      const action = actionOf(args[0] as string);
      const handler = args[args.length - 1] as (...h: unknown[]) => unknown;
      const denied = evaluateAction(policy, action).decision === 'deny';
      const reg = raw(...args.slice(0, -1), (...h: unknown[]) => {
        this.gates.policyGate.enforceToolAction(policy, action);
        return handler(...h);
      });
      // Enforce-denied resources unregister immediately, mirroring the
      // tool gate: gone from resources/list, blind read → unknown-resource.
      if (denied) reg.remove();
      return reg;
    };
  }

  /**
   * RFC 9396 grant gate for the resource surface (and any future
   * registerPrompt) — the analogue of applyGrantToolGate. A registration
   * stays iff its resolved action is in the granted union or its kind is
   * covered by a read/write macro grant. Applied AFTER the policy gate;
   * the two removals are independent, so deny-overrides holds exactly as
   * for tools (a policy deny removes what a grant allows, and a grant
   * omission removes what a policy allows).
   */
  private applyGrantRegistrationGate({
    server,
    method,
    granted,
    actionOf,
  }: {
    server: McpServer;
    method: RegistrationMethod;
    granted: readonly string[];
    actionOf: (name: string) => string;
  }): void {
    const grantSet = new Set(granted);
    const allows = (action: string): boolean => {
      if (grantSet.has(action)) return true;
      const kind = ACTIONS[action]?.kind;
      return kind !== undefined && grantSet.has(kind);
    };
    const bag = server as unknown as Record<RegistrationMethod, RemovableRegistrar>;
    const raw = bag[method].bind(server);
    (server as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
      const reg = raw(...args);
      if (!allows(actionOf(args[0] as string))) reg.remove();
      return reg;
    };
  }

  /**
   * Unauthenticated health probe payload — surfaces version + the
   * read-baseline tool list so setup scripts can confirm the MCP
   * endpoint is reachable BEFORE the operator pastes the API key.
   * Write- and admin-scoped tools are NOT listed; callers verify those
   * exist by hitting the authenticated endpoint with the right scope.
   *
   * `version` is what `initialize` reports to a client and
   * `serviceVersion` the release /health names. They are the same number
   * now (MCP_SERVER_VERSION is the release); both fields stay because
   * setup scripts read either.
   */
  health(profile?: ToolProfile): {
    ok: boolean;
    version: string;
    serviceVersion: string;
    profile: string;
    tools: string[];
    embedder: string;
  } {
    const active = profile ?? resolveToolProfile();
    // The probe has to answer for the URL it was given, `?tools=` and
    // all: a setup script checking reachability should see the surface
    // it is about to get, not the one it would have got by default.
    const listed = active.listed;
    // The ChatGPT facade replaces the surface rather than narrowing it,
    // so its two tools are the answer outright — filtering the read
    // baseline would report an empty list for a perfectly working URL.
    const tools = active.chatgpt
      ? [...CHATGPT_TOOLS]
      : listed
        ? [
            ...HEALTH_TOOLS.filter((t) => listed.includes(t)),
            ...listed.filter((t) => META_TOOLS.includes(t as (typeof META_TOOLS)[number])),
          ]
        : [...HEALTH_TOOLS];
    return {
      ok: true,
      version: MCP_SERVER_VERSION,
      serviceVersion: SERVICE_VERSION,
      profile: active.name,
      tools,
      embedder: this.read.context.signal.embedderDescription(),
    };
  }

  /**
   * The anonymous surface: `initialize`, `tools/list` and the two
   * consultation tools, for a caller that has no key yet.
   *
   * Deliberately NOT a reduced buildServer. That method resolves a
   * tenant, loads policy, reads packs and binds every memory tool; a
   * "public mode" flag threaded through it would be one boolean between
   * an anonymous caller and the whole graph. This builds a separate
   * server whose only working tools are the public ones, so the
   * fence is the absence of the code rather than a branch inside it.
   * The memory tools are listed beside them as refusals with no service
   * behind them (gated-catalogue.ts) — listing is what lets a client
   * reach the 401 that starts its sign-in.
   */
  buildPublicServer(baseUrl: string, profile?: ToolProfile): McpServer {
    const server = new McpServer({
      name: 'inite-brain-service',
      version: MCP_SERVER_VERSION,
    });
    applyToolAnnotations(server);
    registerPublicTools({ server, options: { baseUrl } });
    registerGatedCatalogue(server, profile);
    return server;
  }

  async buildServer(
    companyId: string,
    scopes: BrainScope[],
    caller?: {
      /**
       * Caller key hash — the feedback tool's one-vote-per-(fact,
       * actor) fence. Falls back to a per-tenant sentinel for callers
       * that don't thread it (unit fixtures).
       */
      actorKeyHash?: string | undefined;
      /**
       * Resolved ABAC context from ApiKeyGuard; undefined = no
       * policies attached, tool surface identical to pre-ABAC.
       */
      policy?: PolicyContext | undefined;
      /**
       * Per-pack key binding (ApiKeyRecord.packIds): a bound key sees
       * only its packs' declared tools; absent = every consented pack.
       */
      packIds?: string[] | undefined;
      /** Acting client (agent) identity — provenance attribution. */
      actorId?: string | undefined;
      /**
       * RFC 9396 inite_mcp_resource grant (ApiKeyRecord.mcpGrantedActions):
       * undefined = gate inactive; [] = granted nothing (all tools removed).
       */
      mcpGrantedActions?: string[] | undefined;
      /** End-user behind a user-bound credential, for per-user status. */
      userId?: string | undefined;
      /**
       * How much of the surface to list. Absent = the operator default,
       * which is `full` unless MCP_TOOL_PROFILE_DEFAULT says otherwise.
       */
      toolProfile?: ToolProfile | undefined;
    },
  ): Promise<McpServer> {
    const actorKeyHash = caller?.actorKeyHash ?? `mcp:${companyId}`;
    const actorId = caller?.actorId;
    const policy = caller?.policy;
    const profile = caller?.toolProfile ?? resolveToolProfile();
    // Bindings are fetched BEFORE the wrappers so the ABAC gate knows
    // each pack tool's read/write kind at registration time.
    const packBindings = await this.packToolBindings(companyId, caller?.packIds);
    const packToolKinds = new Map<string, ActionKind>();
    for (const b of packBindings) {
      for (const t of b.tools) {
        packToolKinds.set(
          `${b.packId}${PACK_NAMESPACE_SEP}${t.name}`,
          t.kind === 'query' ? 'read' : 'write',
        );
      }
    }
    const server = new McpServer({
      name: 'inite-brain-service',
      version: MCP_SERVER_VERSION,
    });
    // An agent's session just started: load the idle-unloaded models now,
    // so its first query does not search lexical-only while the embedder
    // loads (~20 s on the model host after a 30-minute idle unload).
    server.server.oninitialized = () => this.catalogue.workspace.models?.warm(SESSION_MODELS);
    // A resource read resolves to its equivalent read tool's action, so a
    // grant/policy over get_entity_profile governs the brain://entity/<id>
    // resource identically. An unmapped resource name falls through to
    // itself → write-kind → fail-closed under any restriction.
    const resourceActionOf = (name: string): string =>
      READ_RESOURCE_ACTIONS.get(name) ?? RELATIONSHIP_RESOURCE_ACTIONS.get(name) ?? name;
    // Read before the wrappers, like the bindings: registration below is sync.
    const relationshipPack = await this.catalogue.packs.reader.isActive(
      companyId,
      RELATIONSHIP_PACK_ID,
    );
    // Applied BEFORE every other patch = innermost at registration =
    // it captures each handler with all the other gates already wrapped
    // around it. run_tool depends on exactly that; see applyToolProfile.
    const catalogue: CatalogueEntry[] = [];
    const removedByGates = new Set<string>();
    if (profile.listed) {
      this.applyToolProfile(server, new Set(profile.listed), catalogue);
    }
    this.wrapToolErrors(server);
    // Resources have no isError result channel; gate + error-wrap them
    // with the SAME machinery as tools so a grant/policy that strips the
    // entity-read tools also strips the entity resources, and a raw DB
    // error never leaks through a resource read.
    this.wrapRegistrationErrors({ server, method: 'registerResource' });
    if (policy) {
      this.applyPolicyToolGate({ server, policy, kinds: packToolKinds, removed: removedByGates });
      this.applyPolicyRegistrationGate({
        server,
        method: 'registerResource',
        policy,
        actionOf: resourceActionOf,
      });
    }
    if (caller?.mcpGrantedActions !== undefined) {
      this.applyGrantToolGate({
        server,
        granted: caller.mcpGrantedActions,
        kinds: packToolKinds,
        removed: removedByGates,
      });
      this.applyGrantRegistrationGate({
        server,
        method: 'registerResource',
        granted: caller.mcpGrantedActions,
        actionOf: resourceActionOf,
      });
    }
    // The run gate (#1043): inside the policy and grant gates, so a
    // denied call never reads agent_run; a call naming a run is verified
    // and runs inside it.
    applyRunContext(server, {
      companyId,
      runs: this.write.capture.record.runs.runs,
      actorId,
      keyHash: actorKeyHash,
    });
    // Applied LAST = INNERMOST: inside policy + grant gates (denied
    // calls record nothing) and inside wrapToolErrors (thrown errors are
    // recorded ok:false then rethrown to keep the client shape).
    if (toolObservationsEnabled()) {
      this.applyToolObservation(server, companyId);
    }
    // Applied AFTER every gate = OUTERMOST at registration, so the
    // config each inner wrapper and the SDK see already carries the
    // hints (and the catalogue run_tool lists from carries the title).
    applyToolAnnotations(server, packToolKinds);
    const { core } = this.read;
    const { knowledge, workspace, packs } = this.catalogue;
    const workspaceStatus = workspace.workspaceStatus;
    registerReadTools({
      server,
      companyId,
      scopes,
      deps: this.readToolDeps(),
    });
    registerRunReadTools({
      server,
      companyId,
      actorKeyHash,
      actorId,
      deps: this.write.capture.record.runs,
    });
    registerExperienceReadTools({
      server,
      companyId,
      deps: { experience: this.write.capture.record.runs.experience },
    });
    registerProceduralReadTools(server, companyId, {
      procedural: knowledge.procedural,
      scopes,
    });
    registerCommunityTools(server, companyId, {
      communities: knowledge.communities,
      scopes,
    });
    registerMediaReadTools({
      server,
      companyId,
      scopes,
      actorKeyHash,
      deps: this.mediaDeps(),
    });
    registerCodeMemoryReadTools({
      server,
      companyId,
      scopes,
      deps: { entities: core.entities, codeSearch: knowledge.codeSearch },
    });
    registerSourceReadTools({
      server,
      companyId,
      deps: { sources: workspace.sources },
    });
    registerRelationshipTools({
      server,
      companyId,
      scopes,
      enabled: relationshipPack,
      deps: { entities: core.entities },
    });
    if (workspaceStatus) {
      // `named` decides whether the rename tool is registered at all, so
      // the onboarding surface shrinks as onboarding completes.
      const named = await workspaceStatus.isNamed(companyId);
      registerOnboardingTools({
        server,
        ctx: {
          companyId,
          scopes,
          named,
          ...(caller?.userId !== undefined ? { userId: caller.userId } : {}),
        },
        deps: { workspaceStatus, models: this.catalogue.workspace.models },
      });
    }
    if (scopes.includes('brain:write')) {
      this.registerWriteSurface(server, {
        companyId,
        scopes,
        actorKeyHash,
        actorId,
      });
    }
    if (scopes.includes('brain:admin')) {
      registerAdminTools(server, companyId, {
        entities: core.entities,
        actorKeyHash,
      });
    }
    registerPackTools({
      server,
      companyId,
      scopes,
      bindings: packBindings,
      deps: {
        search: core.search,
        facts: core.facts,
        proxy: packs.proxy,
      },
    });
    // The ChatGPT facade is additive: the profile gate above already
    // removed every brain tool from the listing (none of them is named
    // `search` or `fetch`), so what a chatgpt connection sees is exactly
    // the two tools that product's contract allows.
    if (profile.chatgpt) {
      registerChatGptTools({
        server,
        companyId,
        scopes,
        deps: { search: core.search, entities: core.entities },
      });
    }
    // Last, so the catalogue it searches is complete — including the
    // pack-declared tools, which is where a narrow profile pays off most.
    if (profile.meta && profile.listed) {
      registerMetaTools({
        server,
        catalogue,
        removed: removedByGates,
        listed: new Set(profile.listed),
      });
    }
    return server;
  }

  /**
   * Consented pack tool bindings for this request — [] when the master
   * flag is off (no DB round-trip on the pre-existing surface), fenced
   * to the key's packIds binding when one is present.
   */
  private async packToolBindings(
    companyId: string,
    packIds?: string[],
  ): Promise<PackToolBinding[]> {
    if (!envFlagEnabled(process.env.MCP_PACK_TOOLS_ENABLED)) return [];
    const bindings = await this.catalogue.packs.reader.installedPackTools(companyId);
    return packIds ? bindings.filter((b) => packIds.includes(b.packId)) : bindings;
  }
}

/** A registry tool keeps its name; anything else (a pack's tool, run_tool) is `other`: bounded series. */
function toolMetricName(name: string): string {
  return Object.prototype.hasOwnProperty.call(ACTIONS, name) ? name : 'other';
}
