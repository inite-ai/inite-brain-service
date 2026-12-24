import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  SetMetadata,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CredentialResolverService } from './credential-resolver.service';
import { PolicyGateService } from '../policy/policy-gate.service';
import { POLICY_ACTION_KEY } from '../policy/action-registry';
import { getRequestContext } from '../common/request-context';
import { CHALLENGE_SCOPE, resourceMetadataUrl } from './resource-metadata';
import { BrainScope, AuthenticatedRequest, ApiKeyRecord } from './api-key.types';
import { envFlagEnabled } from '../common/env-validation';
import { PLATFORM_TENANT_SCOPE } from './tenant-scope';
import {
  PLATFORM_OPERATOR_KEY,
  assertPlatformOperator,
  isPlatformOperator,
} from './platform-operator';
import { resolveChildTenant } from './child-tenant';
import { resolveRetrievalProfileFor } from '../search/retrieval-profile';
import { MembershipService } from './membership.service';
import { rememberScopeTags } from './scope-principal';
import { scopeTagsEnabled } from './scope-visibility';

/**
 * Tenant override (BRAIN_TENANT_OVERRIDE_ENABLED, default off): a
 * PLATFORM-operator key may address another tenant via X-Brain-Tenant —
 * the per-call pinning the sink interfaces anticipated. Built for eval
 * harnesses that need per-question tenant isolation (e.g. LongMemEval:
 * one haystack per question) without minting hundreds of keys; never
 * enable in multi-tenant prod without a policy review.
 *
 * Reaching another tenant requires the dedicated `brain:platform_admin`
 * scope (NOT plain `brain:admin`) AND the gate — the same two-key rule
 * the body/query path enforces via resolvePlatformTenant(). A plain
 * `brain:admin` key can never cross tenants through this header.
 */
function resolveTenantOverride(
  record: ApiKeyRecord,
  request: { headers?: Record<string, unknown> },
): string {
  if (!envFlagEnabled(process.env.BRAIN_TENANT_OVERRIDE_ENABLED)) {
    return record.companyId;
  }
  const requested = String(request.headers?.['x-brain-tenant'] ?? '').trim();
  const allowed =
    requested !== '' &&
    requested !== record.companyId &&
    record.scopes.includes(PLATFORM_TENANT_SCOPE) &&
    /^[a-z0-9_-]{2,64}$/.test(requested);
  return allowed ? requested : record.companyId;
}

const REQUIRED_SCOPES_KEY = 'requiredScopes';
const ANY_OF_SCOPES_KEY = 'anyOfScopes';
/** All-of: the credential must hold EVERY listed scope. */
export const RequireScopes = (...scopes: BrainScope[]) => SetMetadata(REQUIRED_SCOPES_KEY, scopes);
/**
 * Any-of: the credential must hold AT LEAST ONE listed scope. For a route
 * that a narrow scope opens next to the broad one (user forget takes
 * brain:admin or brain:erase), so the narrow scope never needs an
 * implication rule ("admin implies erase") inside the guard. Combines
 * with RequireScopes: both gates must pass.
 */
export const RequireAnyScope = (...scopes: BrainScope[]) => SetMetadata(ANY_OF_SCOPES_KEY, scopes);

/**
 * 401 with RFC 9728 discovery: WWW-Authenticate names the protected-
 * resource metadata document so an MCP client can find the authorization
 * server and self-onboard instead of failing opaquely. Header is
 * best-effort — unit fixtures without a response object just get the 401.
 */
function unauthorized(context: ExecutionContext, message: string): UnauthorizedException {
  const httpCtx = context.switchToHttp();
  const req = httpCtx.getRequest();
  // Unit fixtures mock only getRequest — degrade to a plain 401 there.
  const res = typeof httpCtx.getResponse === 'function' ? httpCtx.getResponse() : undefined;
  const metadata = resourceMetadataUrl(req);
  if (metadata && typeof res?.setHeader === 'function') {
    res.setHeader(
      'WWW-Authenticate',
      `Bearer resource_metadata="${metadata}", scope="${CHALLENGE_SCOPE}"`,
    );
  }
  return new UnauthorizedException(message);
}

/** The request path for a log line: no query (it may carry a value), no control characters, bounded. */
function printablePath(request: { originalUrl?: string; url?: string }): string {
  const path = String(request.originalUrl ?? request.url ?? '').split('?')[0] ?? '';
  return path.replace(/[^\x21-\x7e]/g, '?').slice(0, 200);
}

@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly logger = new Logger(ApiKeyGuard.name);

  // eslint-disable-next-line max-params
  constructor(
    private readonly credentials: CredentialResolverService,
    private readonly reflector: Reflector,
    private readonly policyGate: PolicyGateService,
    private readonly membership: MembershipService,
  ) {}

  /**
   * Platform-wide routes: `brain:admin` is every tenant's own admin, so a
   * route that touches what tenants share names the operator instead
   * (platform-operator.ts). Judged on the credential's own tenant.
   */
  private assertOperatorRoute(context: ExecutionContext, record: ApiKeyRecord): void {
    const operatorOnly = this.reflector.getAllAndOverride<boolean>(PLATFORM_OPERATOR_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!operatorOnly || isPlatformOperator(record)) return;
    // Alerting hook: a tenant's credential asking for a platform route is
    // either a misconfigured operator list or someone probing. The tenant
    // and the route (which names the config key), never a body.
    const request = context.switchToHttp().getRequest();
    this.logger.warn(
      `platform operator refused: tenant=${record.companyId} ${String(request.method)} ${printablePath(request)}`,
    );
    assertPlatformOperator(record);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const header = request.headers['authorization'] as string | undefined;

    if (!header || !header.toLowerCase().startsWith('bearer ')) {
      throw unauthorized(context, 'Missing or malformed Authorization header');
    }

    const token = header.slice(7).trim();
    // Memoised on the request: the throttler guard already resolved it.
    const record: ApiKeyRecord | null = await this.credentials.resolve(token, request);
    if (!record) {
      throw unauthorized(context, 'Invalid credentials');
    }

    const required =
      this.reflector.getAllAndOverride<BrainScope[]>(REQUIRED_SCOPES_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    for (const s of required) {
      if (!record.scopes.includes(s)) {
        throw new ForbiddenException(`Scope ${s} required`);
      }
    }
    const anyOf =
      this.reflector.getAllAndOverride<BrainScope[]>(ANY_OF_SCOPES_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    if (anyOf.length > 0 && !anyOf.some((s) => record.scopes.includes(s))) {
      throw new ForbiddenException(`One of scopes ${anyOf.join(', ')} required`);
    }

    this.assertOperatorRoute(context, record);

    // ABAC action gate, after the scope gate. Decorated handlers carry
    // an action name; undecorated ones fall back to "<METHOD> <path>"
    // so a default-deny policy has no unnamed holes. Throws 403
    // policy_denied on an enforced deny; resolves to undefined when the
    // key carries no policies (pre-ABAC behavior).
    const action =
      this.reflector.getAllAndOverride<string>(POLICY_ACTION_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? `${request.method} ${request.route?.path ?? request.url}`;
    const policy = await this.policyGate.gate(
      record,
      action,
      request.id ?? request.headers['x-request-id'],
    );

    // Stamp the context into AsyncLocalStorage so read surfaces deep in
    // the pipeline (search fusion, graph_retrieve, competing facts,
    // entity reads) row-filter without signature threading. The
    // recorder closure gives the pure row-filter module a path to the
    // decision sink + metrics without DI. authUserId rides the same
    // store — per-user memory surfaces pin caller-asserted userId to
    // the token's end-user via pinUserScope().
    stampIdentity(record);
    if (policy) {
      const store = getRequestContext();
      if (store) {
        store.policy = policy;
        store.recordPolicyRows = (summary) => this.policyGate.recordRowSummary(policy, summary);
      } else {
        // Deliberately loud: without the correlation middleware's ALS
        // store the row-level gate is inactive (action gate above still
        // enforced). This only happens on a mis-wired bootstrap — every
        // real entrypoint mounts correlationIdMiddleware before routing.
        this.logger.warn(
          'Request context missing — ABAC row-level filtering inactive for this request',
        );
      }
    }

    const companyId = this.tenantOf(record, request);
    // Retrieval profile — resolved ONCE per request, next to brainAuth
    // (S3 of the platform directive). Everything below the boundary
    // takes this object; nothing re-reads the genre env keys.
    const retrievalProfile = resolveRetrievalProfileFor(companyId);
    {
      const store = getRequestContext();
      if (store) store.retrievalProfile = retrievalProfile;
    }

    // The scope tags this user holds — resolved ONCE, here, because the
    // read fences below are synchronous (scope-principal.ts). Inert
    // unless SCOPE_TAGS_ENABLED, and a failure to resolve leaves the
    // fences on the single `user:` tag, which is narrower.
    await this.warmScopeTags(companyId, record.userId);

    (request as AuthenticatedRequest).brainAuth = {
      ...(isPlatformOperator(record) ? { platformOperator: true } : {}),
      companyId,
      scopes: record.scopes,
      keyHash: record.keyHash,
      ...(record.userId ? { userId: record.userId } : {}),
      ...(record.actorId ? { actorId: record.actorId } : {}),
      ...(record.mcpGrantedActions !== undefined
        ? { mcpGrantedActions: record.mcpGrantedActions }
        : {}),
      ...(record.packIds ? { packIds: record.packIds } : {}),
      ...(record.circle ? { circle: record.circle } : {}),
      ...(policy ? { policy } : {}),
    };
    return true;
  }

  /**
   * The tenant the request runs in. A child tenant (X-Brain-Child-Tenant +
   * brain:tenants) is derived from the credential's own tenant, so it can
   * never name another product's children; without the header, the
   * platform override as before.
   */
  private tenantOf(record: ApiKeyRecord, request: { headers?: Record<string, unknown> }): string {
    const child = resolveChildTenant(record, request.headers);
    if (!child) return resolveTenantOverride(record, request);
    // Into the roster on first use, as a credential's own tenant is: the
    // worker claims a tenant's jobs (its extraction batches) only there.
    this.credentials.noteTenant(child);
    const store = getRequestContext();
    if (store) store.companyId = child;
    return child;
  }

  private async warmScopeTags(companyId: string, userId: string | undefined): Promise<void> {
    if (!userId || !scopeTagsEnabled()) return;
    try {
      rememberScopeTags(userId, await this.membership.tagsFor(companyId, userId));
    } catch (e) {
      // A membership lookup that fails must not fail the request AND
      // must not widen it: the fences stay on the single user tag.
      this.logger.warn(`scope-tag expansion failed for ${userId}: ${(e as Error).message}`);
    }
  }
}

/**
 * The credential's end-user and acting client, onto the request context
 * — per-user memory surfaces pin caller-asserted userId to the token's
 * end-user via pinUserScope(); fact ingest attributes writes to
 * authActorId. Identity here is the SUBJECT only: who the user is by
 * name is memory (ingest/user-entity.ts), never a token claim. No-op
 * outside the correlation middleware.
 */
function stampIdentity(record: ApiKeyRecord): void {
  const store = getRequestContext();
  if (!store) return;
  // The model budget charges a call made outside a tenant connection to it.
  store.companyId = record.companyId;
  if (record.userId) store.authUserId = record.userId;
  if (record.actorId) store.authActorId = record.actorId;
  // Trust circles: writes are scoped to it, reads bound to it (circle-scope.ts).
  if (record.circle) store.actingCircle = record.circle;
}
