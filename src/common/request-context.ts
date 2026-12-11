/**
 * AsyncLocalStorage-backed request context. The HTTP request handler
 * mints a UUID per inbound request (or reuses an `x-request-id` /
 * `x-correlation-id` header from an upstream proxy), and stores it
 * in the per-request context. Every Logger call inside that request
 * can then look up the current correlationId without threading it
 * through every signature.
 *
 * Why this exists: the audit flagged that service-level log lines
 * (logger.warn / logger.error fired deep in extractor / search /
 * synthesize / dreams) carry no request identifier outside debug-
 * mode. Operators tracking down a specific 500 had no way to stitch
 * a service-level warn back to the request-logger line. With ALS,
 * `getCorrelationId()` returns the active id and a custom logger
 * formatter (or a JSON log shipper enrichment) folds it in.
 *
 * Pure module — no NestJS coupling. Imported from the request
 * middleware AND from common/tracing.ts, which sets the OTel span
 * attribute `request.id` from the same source so the gen_ai.* spans
 * and the structured log lines reconcile.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestContext {
  correlationId: string;
  /**
   * AbortSignal that fires when the underlying HTTP request closes
   * (client disconnect, request timeout). Long-running pipelines
   * (extractor, synthesize, multi-hop, search) thread this into
   * their OpenAI / fetch calls so a cancelled request stops burning
   * tokens. Undefined for background contexts (cron, startup).
   */
  abortSignal?: AbortSignal | undefined;
  /**
   * ABAC policy context for the authenticated key, stamped by
   * ApiKeyGuard after credential + action gating. Read surfaces pick
   * it up via getPolicyContext() so row-level filtering needs no
   * signature threading. Undefined = no policies attached (or the
   * request never passed the guard) → pre-ABAC behavior.
   */
  policy?: import('../policy/policy.types').PolicyContext;
  /**
   * Recorder for aggregated row-decision summaries, bound by the guard
   * to PolicyGateService (which owns the decision sink + metrics).
   * Kept as a closure so pure modules (policy/row-filter) never touch
   * DI. Set iff `policy` is set.
   */
  recordPolicyRows?: (summary: import('../policy/row-filter').RowDecisionSummary) => void;
  /**
   * End-user identity of a user-bound access token (auth-service `sub`
   * when the token carries an `org` claim), stamped by ApiKeyGuard.
   * Per-user memory surfaces pin caller-asserted userId to this value
   * via pinUserScope() — no signature threading. Undefined for M2M
   * credentials (tenant-wide authority, caller may assert any userId).
   */
  authUserId?: string;
  /**
   * The scope tags the request's principal holds, expanded once by the
   * guard (G6 step 3) so the synchronous read fences never have to.
   * Absent = nothing was resolved, and the fences fall back to the
   * single `user:<id>` tag — narrower, never wider.
   */
  scopeTags?: import('../auth/scope-principal').ScopeTagMemo;
  /**
   * Acting client (agent) identity from the token (`act`/`client_id`),
   * stamped by ApiKeyGuard. Fact ingest attributes writes to it via
   * source.meta.actor — provenance without signature threading.
   */
  authActorId?: string;
  /**
   * The circle the credential acts in (trust circles, auth/circle-scope.ts),
   * stamped by ApiKeyGuard from the key's `circle`. Writes are scoped to it
   * and reads are bound to it. Absent = no circle, today's behaviour.
   */
  actingCircle?: string;
  /**
   * The run the connection acts in (#1043, auth/acting-run.ts): from
   * `?run=&agent=` or the Brain-Run / Brain-Agent headers, set by the
   * run-context interceptor only after the run was found open and owned
   * by the caller. Absent = no run, today's behaviour.
   */
  actingRun?: import('../auth/acting-run').RunAct;
  /**
   * Per-tenant retrieval profile, resolved once by ApiKeyGuard next to
   * brainAuth. Entry points hand it down by argument; the ALS slot
   * exists so old no-argument call sites resolve the same object
   * instead of re-reading env. Undefined outside a guarded request.
   */
  retrievalProfile?: import('../search/retrieval-profile').RetrievalProfile;
  /**
   * The tenant the credential belongs to, stamped by ApiKeyGuard. The model
   * budget (tenant-context.ts) attributes a call made outside a tenant
   * connection — a generator call after retrieval — to it.
   */
  companyId?: string;
  /**
   * The cross-encoder stage budget this request's reads run under, the
   * way a gRPC deadline rides the call context. An answer read
   * (synthesize) sets the longer answer budget so the local reranker can
   * score its whole window; a hit list leaves it unset and keeps the
   * stage default.
   */
  crossEncoderBudgetMs?: number;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithRequestContext<T>(ctx: RequestContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

/**
 * Active correlation id, or undefined when called outside a request
 * (background cron, boot, etc.). Pure read; never throws.
 */
export function getCorrelationId(): string | undefined {
  return storage.getStore()?.correlationId;
}

/**
 * Same shape as RequestContext for forward compatibility — any fields
 * we add later (companyId, scopes, tenant tier) get a single getter
 * without bumping every call site.
 */
export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

/**
 * Current request's abort signal, or undefined when outside a
 * request. Service-level code uses this to pass through to OpenAI /
 * fetch / Surreal — no signature changes needed.
 */
export function getAbortSignal(): AbortSignal | undefined {
  return storage.getStore()?.abortSignal;
}

/** Active ABAC policy context, or undefined outside a policied request. */
export function getPolicyContext(): import('../policy/policy.types').PolicyContext | undefined {
  return storage.getStore()?.policy;
}

/** Row-decision recorder bound by the guard; undefined without a policy. */
export function getPolicyRowRecorder():
  ((summary: import('../policy/row-filter').RowDecisionSummary) => void) | undefined {
  return storage.getStore()?.recordPolicyRows;
}

/** The cross-encoder budget the current request set, if any. */
export function getCrossEncoderBudgetMs(): number | undefined {
  return storage.getStore()?.crossEncoderBudgetMs;
}

/**
 * Run `fn` with a cross-encoder budget on the request context, keeping
 * everything else the request already carries.
 */
export function withCrossEncoderBudget<T>(budgetMs: number, fn: () => T): T {
  const outer = storage.getStore();
  return storage.run(
    { ...(outer ?? { correlationId: 'internal' }), crossEncoderBudgetMs: budgetMs },
    fn,
  );
}
