import {
  ForbiddenException,
  Injectable,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { ApiKeyRecord, BrainScope } from './api-key.types';
import { RevocationCacheService } from './revocation-cache.service';
import { createRevocationReader, type RevocationReader, type StaleFeed } from './revocation-reader';
import { isDemoCompanyId, isDemoTokenPayload } from '../common/demo-tenant';
import {
  extractActorId,
  extractEntitlements,
  extractMcpGrantedActions,
  extractPackIds,
  extractPolicyNames,
  extractScopes,
  isPersonWithoutOrganisation,
  resolveTokenIdentity,
} from './claim-parsers';
import { acceptedAudiences, acceptedIssuers, audienceAccepted } from './token-audience';

const VALID_SCOPES: ReadonlySet<BrainScope> = new Set([
  'brain:read',
  'brain:write',
  'brain:admin',
  'brain:read_pii',
  // Narrow erasure of one end-user (api-key.types.ts) — a product
  // backend's M2M token carries it instead of brain:admin.
  'brain:erase',
  // Operator-ish narrow scopes (api-key.types.ts): forget entities and
  // people, and the retention rule, in the token's own tenant only.
  'brain:forget',
  'brain:retention',
  // A B2B product's machine client acting for its client companies'
  // child tenants (child-tenant.ts, ADR 0001).
  'brain:tenants',
]);

/**
 * Scopes that operate a tenant or destroy what it holds. A token carrying
 * one is not admitted on a guess: when the revocation feed has been
 * unreachable past its grace, it is refused until the feed answers.
 */
const SENSITIVE_SCOPES: ReadonlySet<BrainScope> = new Set([
  'brain:admin',
  'brain:erase',
  'brain:forget',
  'brain:retention',
  'brain:tenants',
]);

/** What a sensitive token is told while the revocation feed is unreachable. */
export const FEED_UNAVAILABLE_MESSAGE =
  'The auth-service revocation feed is unreachable, so this credential cannot be confirmed. Retry shortly.';

/** What a person in no organisation is told: who they are is known, a tenant is not. */
export const NO_TENANT_MESSAGE =
  'This account belongs to no organisation, so it has no Brain tenant. ' +
  'Create or join an organisation, then sign in again.';

/**
 * JWT verification against the @inite/auth-service JWKS endpoint.
 *
 * When AUTH_SERVICE_JWKS_URL is set, Bearer tokens shaped like JWTs are
 * verified against that URL's keys. Tenant = `org` (user-bound token,
 * end-user = `sub`) or `sub` (a machine token, no `org`); a person token
 * without `org` has no tenant and is refused. Scopes come from
 * `scopes` (array) or `scope` (space-delimited string). `iss` and `aud`
 * follow the INITE Triad token contract (see token-audience.ts).
 *
 * A verified token is then checked against the auth-service's revocation
 * feed (`<AUTH_SERVICE_URL>/v1/oauth/revocations`, revocation-reader.ts):
 * a token signed before the moment listed for its `sub`, its client or
 * the client acting in `act` is refused. The feed is read on demand, at
 * the interval the feed itself states. When it cannot be reached, a
 * token is admitted on the list as last read; one carrying a
 * SENSITIVE_SCOPES scope is admitted for the grace the feed states (60 s
 * by default) and then answered 503. An auth-service with no feed
 * (404) refuses nothing.
 *
 * In development, leaving JWKS_URL unset disables this verifier and the
 * guard falls back to the static BRAIN_API_KEYS map (sha256 lookup).
 */
@Injectable()
export class JwksService implements OnModuleInit {
  private readonly logger = new Logger(JwksService.name);
  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
  /** Accepted `iss` values; empty = unvalidated (dev only). */
  private issuers: string[] = [];
  /**
   * Every audience this deployment answers to. More than one, because a
   * token can be addressed at us in more than one way: the vertical name
   * the auth-service stamps by default (`brain`), and — for a client
   * that asked with RFC 8707 `resource=` — the URL it named. An MCP
   * client discovering us through OAuth does exactly the latter, so
   * accepting only the vertical name meant every correctly-issued
   * connector token was rejected.
   */
  private audiences: string[] = [];
  private algorithms: string[] = ['RS256'];
  /** Canonical deployment URL — matches RFC 9396 grant `locations`. */
  private publicUrl?: string | undefined;
  /** The revocation feed's reader; null when no auth-service address is known. */
  private feed: RevocationReader | null = null;
  private feedWarnedAt = 0;

  constructor(
    private readonly configService: ConfigService,
    private readonly revocations: RevocationCacheService,
  ) {}

  onModuleInit() {
    const url = this.configService.get<string>('AUTH_SERVICE_JWKS_URL');
    if (!url) {
      this.logger.warn(
        'AUTH_SERVICE_JWKS_URL not set — JWT verification disabled, static keys only',
      );
      return;
    }
    this.jwks = createRemoteJWKSet(new URL(url));
    this.issuers = acceptedIssuers(this.configService.get<string>('AUTH_SERVICE_ISSUER'));
    this.publicUrl = this.configService.get<string>('BRAIN_PUBLIC_URL');
    this.audiences = acceptedAudiences((key) => this.configService.get<string>(key));
    // Pin the accepted signature algorithms. Without this, jwtVerify accepts
    // ANY alg advertised in the JWKS, which is the classic algorithm-confusion
    // surface (e.g. a symmetric key smuggled into the key set). Configurable
    // for issuers that sign with ES256/EdDSA, but default to RS256.
    this.algorithms = (this.configService.get<string>('AUTH_SERVICE_JWT_ALGS', 'RS256') ?? 'RS256')
      .split(',')
      .map((a) => a.trim())
      .filter(Boolean);
    // In production an unvalidated issuer means a token minted by ANY trusted
    // JWKS (e.g. another tenant's auth realm sharing the key infra) would pass.
    // Refuse to boot rather than fail open.
    if (this.configService.get<string>('NODE_ENV') === 'production' && this.issuers.length === 0) {
      throw new Error(
        'AUTH_SERVICE_ISSUER must be set in production when JWKS verification ' +
          'is enabled — without it the `iss` claim is not validated and any ' +
          'token signed by the JWKS keys is accepted.',
      );
    }
    this.feed = this.revocationFeed();
    this.logger.log(
      `JWKS verifier enabled — url=${url}, audiences=[${this.audiences.join(',')}], ` +
        `issuer=${this.issuers.length > 0 ? this.issuers.join(',') : '(unvalidated)'}, ` +
        `algs=[${this.algorithms.join(',')}]`,
    );
  }

  enabled(): boolean {
    return this.jwks !== null;
  }

  /**
   * The reader of the auth-service's revocation feed. Its address is the
   * auth-service's own (AUTH_SERVICE_URL), else the first accepted issuer;
   * neither set (an unvalidated-issuer dev setup) means there is nobody to
   * ask. The introspection client's credentials are sent when configured,
   * for an auth-service that serves the feed to registered clients only.
   */
  private revocationFeed(): RevocationReader | null {
    const issuer = this.configService.get<string>('AUTH_SERVICE_URL') || this.issuers[0];
    if (!issuer) return null;
    const clientId = this.configService.get<string>('AUTH_SERVICE_INTROSPECTION_CLIENT_ID');
    const clientSecret = this.configService.get<string>('AUTH_SERVICE_INTROSPECTION_CLIENT_SECRET');
    return createRevocationReader({
      issuer,
      ...(clientId && clientSecret ? { credentials: { clientId, clientSecret } } : {}),
      onStale: (stale) => this.reportStaleFeed(stale),
    });
  }

  /** One line a minute while the feed is unreachable. */
  private reportStaleFeed(stale: StaleFeed): void {
    const now = Date.now();
    if (now - this.feedWarnedAt < 60_000) return;
    this.feedWarnedAt = now;
    this.logger.error(
      `Revocation feed unavailable (${stale.cause}) for ${Math.round(stale.staleForMs / 1000)}s: ` +
        (stale.closed
          ? 'tokens with an admin or erasure scope are refused'
          : 'tokens are admitted on the last list read'),
    );
  }

  /**
   * The auth-service's revocation signal (CAEP deny-list, fed by the SSF
   * receiver): true when `subject` was revoked. Owned here next to the
   * key material because CredentialResolverService applies it to every
   * source — a signature is not the only thing the auth-service says
   * about a token.
   */
  subjectDenied(subject: string, issuedAt?: number): Promise<boolean> {
    return this.revocations.isDenied(subject, issuedAt);
  }

  /**
   * `aud` names this service. Without a tenant only the deployment-wide
   * audiences count: the per-tenant resource belongs to its own tenant.
   */
  private audienceOk(aud: unknown, companyId?: string): boolean {
    if (this.audiences.length === 0) return true;
    return audienceAccepted(aud, {
      accepted: this.audiences,
      publicUrl: companyId === undefined ? undefined : this.publicUrl,
      companyId: companyId ?? '',
    });
  }

  /**
   * Verify a Bearer token as a JWT and return an ApiKeyRecord shape if it
   * passes signature, expiry, issuer, and audience checks. Returns null on
   * any verification failure — the guard then falls back to static lookup.
   * Two refusals are not a null: a verified person token that names no
   * organisation throws 403, because the caller is known and has no tenant;
   * and a token with a sensitive scope throws 503 while the revocation
   * feed has been unreachable past its grace.
   * The CAEP deny-list is NOT applied here: CredentialResolverService
   * applies it (subjectDenied) once, to every credential source.
   */
  async verify(token: string): Promise<ApiKeyRecord | null> {
    if (!this.jwks) return null;
    let payload: JWTPayload;
    try {
      // `aud` is checked below, once the tenant is known: the per-tenant
      // resource `<url>/mcp/<companyId>` is only valid for its own tenant.
      ({ payload } = await jwtVerify(token, this.jwks, {
        ...(this.issuers.length > 0 ? { issuer: this.issuers } : {}),
        algorithms: this.algorithms,
      }));
    } catch (e) {
      // Don't log token contents — only the error class/message
      this.logger.debug(`JWT verification failed: ${(e as Error).message}`);
      return null;
    }

    // A demo session never holds a credential here: the public demo is
    // served by the landing over its own service credential
    // (src/admin/demo-workspace.controller.ts).
    if (isDemoTokenPayload(payload)) {
      this.logger.debug('JWT rejected: demo session');
      return null;
    }

    // Tenant/user split (auth-service claim model):
    //   `org` present                 → user-bound token: tenant = org, end-user = sub
    //   `org` absent, a machine token → M2M token: tenant = sub, no end-user
    //   `org` absent, a person token  → no tenant (403 below)
    const identity = resolveTokenIdentity(payload);
    if (!identity) {
      // A person the issuer vouches for, on a token meant for this service,
      // but in no organisation: say so instead of "invalid credentials".
      if (isPersonWithoutOrganisation(payload) && this.audienceOk(payload.aud)) {
        this.logger.debug('JWT refused: a person token without an organisation');
        throw new ForbiddenException(NO_TENANT_MESSAGE);
      }
      this.logger.debug('JWT rejected: no valid tenant identity in org/sub');
      return null;
    }
    if (isDemoCompanyId(identity.companyId)) {
      this.logger.debug('JWT rejected: demo tenant');
      return null;
    }
    if (!this.audienceOk(payload.aud, identity.companyId)) {
      this.logger.debug('JWT verification failed: unexpected "aud" claim value');
      return null;
    }

    const scopes = extractScopes(payload).filter((s): s is BrainScope =>
      VALID_SCOPES.has(s as BrainScope),
    );
    if (scopes.length === 0) return null;

    if (this.feed) {
      const verdict = await this.feed.check(payload, {
        sensitive: scopes.some((s) => SENSITIVE_SCOPES.has(s)),
      });
      if (verdict.why === 'feed_unavailable') {
        throw new ServiceUnavailableException(FEED_UNAVAILABLE_MESSAGE);
      }
      if (verdict.refused) {
        this.logger.debug('JWT rejected: signed before a revocation of its subject or client');
        return null;
      }
    }

    const policyNames = extractPolicyNames(payload);
    const packIds = extractPackIds(payload);
    const entitlements = extractEntitlements(payload);
    const actorId = extractActorId(payload);
    // RFC 9396 per-tool grants; fail-closed for foreign-location entries
    // (see claim-parsers.ts). undefined = gate inactive.
    const mcpGrantedActions = extractMcpGrantedActions(payload, this.publicUrl);

    return {
      keyHash: `jwt:${payload.jti ?? payload.sub}`,
      companyId: identity.companyId,
      scopes,
      ...(typeof payload.iat === 'number' ? { issuedAt: payload.iat } : {}),
      ...(identity.userId ? { userId: identity.userId } : {}),
      ...(actorId ? { actorId } : {}),
      ...(mcpGrantedActions !== undefined ? { mcpGrantedActions } : {}),
      ...(entitlements.length > 0 ? { entitlements } : {}),
      ...(policyNames.length > 0 ? { policyNames } : {}),
      ...(packIds.length > 0 ? { packIds } : {}),
    };
  }
}
