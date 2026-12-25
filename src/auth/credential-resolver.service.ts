import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiKeyService } from './api-key.service';
import { JwksService } from './jwks.service';
import { IntrospectionClient } from './introspection.client';
import { ApiKeyRecord } from './api-key.types';

const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
/** Opaque auth-service API keys are ik_-prefixed — see auth admin panel. */
const OPAQUE_KEY_PREFIX = 'ik_';

/** Per-request memo slot: the throttler and the auth guard share one resolution. */
const CREDENTIAL_MEMO = Symbol('brain.credential');
interface MemoCarrier {
  [CREDENTIAL_MEMO]?: { token: string; record: Promise<ApiKeyRecord | null> };
}

/**
 * CredentialResolverService — turns a bearer token into an ApiKeyRecord.
 *
 * Owns the three-source credential policy:
 *   1. JWT-shaped tokens → JWKS verification (auth-service user/M2M tokens)
 *   2. ik_-prefixed opaque keys → RFC 7662 introspection at the
 *      auth-service (operator-issued long-lived API keys)
 *   3. static BRAIN_API_KEYS — dev fallback only
 * plus the production hardening that disables the static fallback when a
 * remote verifier is configured. Extracted from ApiKeyGuard so the guard
 * is left with just HTTP plumbing (header parsing + scope enforcement)
 * and keeps its injected-dep list ≤3; the introspection client is a plain
 * config-built helper, not a DI dependency, for the same reason.
 */
@Injectable()
export class CredentialResolverService {
  private readonly logger = new Logger(CredentialResolverService.name);
  private readonly staticAllowed: boolean;
  private readonly introspection: IntrospectionClient | null;

  constructor(
    private readonly apiKeys: ApiKeyService,
    private readonly jwks: JwksService,
    config: ConfigService,
  ) {
    this.introspection = IntrospectionClient.fromConfig(config);
    const env = config.get<string>('NODE_ENV', 'development');
    // In production with a remote verifier configured (JWKS and/or
    // introspection), static keys are off — operators must issue
    // credentials through the auth-service. Everywhere else (dev, test,
    // nothing configured) static keys are accepted as a fallback.
    const remoteConfigured = this.jwks.enabled() || this.introspection !== null;
    this.staticAllowed = !(env === 'production' && remoteConfigured);
    if (!this.staticAllowed) {
      this.logger.log(
        'Static BRAIN_API_KEYS disabled in production with a remote verifier enabled',
      );
    }
    if (this.introspection) {
      this.logger.log('Opaque API-key introspection enabled (RFC 7662)');
    }
  }

  /**
   * Resolve a bearer token to an authenticated record, or null when no
   * source recognises it. JWT-shaped tokens go to JWKS verification,
   * ik_-prefixed keys to introspection, then brain's own issued keys
   * (the system-DB store), then the static-key table when still allowed.
   * Pass the request as `memo` and the resolution is done once per
   * request however many guards ask (the throttler asks first, for the
   * verified tier; the auth guard asks next).
   *
   * The store sits BEFORE the static table and outside the
   * `staticAllowed` gate on purpose: env keys are a dev/bootstrap
   * fallback that production disables, while brain-issued keys are a
   * first-class production credential — the only self-serve one, and the
   * only one a self-hosted deployment can mint without an auth-service.
   */
  async resolve(token: string, memo?: object): Promise<ApiKeyRecord | null> {
    const carrier = memo as MemoCarrier | undefined;
    const hit = carrier?.[CREDENTIAL_MEMO];
    if (hit && hit.token === token) return hit.record;
    const record = this.resolveUncached(token);
    if (carrier) {
      carrier[CREDENTIAL_MEMO] = { token, record };
      // A rejected resolution is not an answer — let the next asker retry.
      record.catch(() => {
        delete carrier[CREDENTIAL_MEMO];
      });
    }
    return record;
  }

  private async resolveUncached(token: string): Promise<ApiKeyRecord | null> {
    let record: ApiKeyRecord | null = null;
    let verifiedUserToken = false;
    if (this.jwks.enabled() && JWT_SHAPE.test(token)) {
      record = await this.jwks.verify(token);
      verifiedUserToken = !!record?.userId;
    }
    if (!record && this.introspection && token.startsWith(OPAQUE_KEY_PREFIX)) {
      record = await this.introspection.resolve(token);
    }
    if (!record) {
      record = await this.apiKeys.resolveStored(token);
    }
    if (!record && this.staticAllowed) {
      record = this.apiKeys.resolve(token);
    }
    // CAEP deny-list, applied once for every source: the credential's
    // subject (the end-user when user-bound, else the tenant) revoked at
    // the auth-service is rejected even while a signature or a cached
    // introspection answer still says yes.
    if (
      record &&
      (await this.jwks.subjectDenied(record.userId ?? record.companyId, record.issuedAt))
    ) {
      this.logger.debug('Credential rejected: subject is deny-listed (CAEP revocation)');
      return null;
    }
    // A tenant the operator suspended is refused whole, whichever source
    // its credential came from: a JWT the auth-service still signs, an
    // introspected key and a stored key all stop here. A child tenant's
    // requests carry the parent's credential, so they stop with it.
    // The status is read from the registry first when this pod has not
    // learned it (just after a restart), so a suspension is never skipped.
    if (record) await this.apiKeys.ensureTenantStatusKnown?.(record.companyId);
    if (record && this.apiKeys.tenantSuspended(record.companyId)) {
      this.logger.debug('Credential rejected: tenant is suspended');
      // Still recorded as seen (lastSeen), never as active: touch() keeps a
      // suspended tenant out of the roster.
      this.apiKeys.noteResolvedTenant(record.companyId);
      return null;
    }
    if (record) {
      // Registration hook (R4): a resolved credential proves its tenant is
      // live — SEEN, not necessarily active: roster membership follows the
      // registry status (a suspended tenant's key may still verify), the
      // activity only bumps lastSeen. Routed through ApiKeyService (which
      // owns the roster) rather than injecting the registry here — this
      // service's DI list is capped at 3 by design. Throttled
      // fire-and-forget write; never blocks or fails the request. This is
      // how tenant_registry fills under a remote verifier (JWKS /
      // introspection), where the static key table is disabled and the
      // roster would otherwise be empty.
      // Only an Auth-signed user token speaks for the tenant's plan (#945
      // phase 2); no claim = free. M2M tokens, stored and static keys say
      // nothing and leave the remembered plan alone.
      this.apiKeys.noteResolvedTenant(
        record.companyId,
        verifiedUserToken ? (record.entitlements ?? []) : undefined,
      );
    }
    return record;
  }

  /**
   * A tenant this request proved live without being its credential's own:
   * a child tenant (child-tenant.ts). Lands in tenant_registry like any
   * resolved tenant, so background loops (the worker's job claims among
   * them) walk it.
   */
  noteTenant(companyId: string): void {
    this.apiKeys.noteResolvedTenant(companyId);
  }
}
