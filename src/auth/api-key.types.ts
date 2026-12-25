export type BrainScope =
  | 'brain:read'
  | 'brain:write'
  | 'brain:admin'
  | 'brain:read_pii'
  // Erase ONE end-user's personal memory and nothing else: user forget
  // (POST /v1/users/:userId/forget), affect erase (DELETE
  // /v1/users/:userId/affect) and consent withdrawal (DELETE
  // /v1/users/:userId/consents/:purpose). Lets a product backend answer a
  // GDPR erasure request without holding brain:admin. Grants no read, no
  // write and no admin: those routes accept it through RequireAnyScope
  // next to their usual scope, and no other route names it. A user-bound
  // token holding it still erases only its own user (pinUserScope).
  | 'brain:erase'
  // Forget any entity or any person in the credential's OWN tenant: entity
  // forget (POST /v1/entities/:id/forget) and user forget (POST
  // /v1/users/:userId/forget). Wider than brain:erase (one end-user's
  // personal memory, affect and consents) because it erases tenant-global
  // entities too, so the two stay separate: a product backend answering
  // "forget me" keeps brain:erase and never gains entity forget. For an
  // operator service that cleans up named entities without brain:admin.
  // Grants no read, no write, no other admin route, no MCP tool; the
  // tenant is the credential's own (crossing tenants needs
  // brain:platform_admin, which this scope never implies).
  | 'brain:forget'
  // Read and set the tenant's retention rule (GET/PUT /v1/admin/retention)
  // and nothing else, in the credential's OWN tenant. Lets an operator
  // service apply the family retention window without brain:admin.
  | 'brain:retention'
  // Act for this credential's CHILD tenants (src/auth/child-tenant.ts, ADR
  // docs/adr/0001-child-tenants.md): with the X-Brain-Child-Tenant header a
  // request runs in `<own companyId>__<child>`, created on first use, and
  // DELETE /v1/tenants/children/:childId drops a child whole. Reaches only children of the credential's own tenant, never
  // another tenant: the parent half of the id is derived, not asserted.
  | 'brain:tenants'
  // Media/biometric evidence access (faces, voices, ID documents — see
  // src/common/media-pii.ts). A STRICTER regime than brain:read_pii, not
  // an extension of it: read_pii opens text rows whose piiClass is set,
  // read_media opens media rows whose piiClasses gate would otherwise
  // fail closed (unclassified AND classified states). Deliberately a NEW
  // scope rather than reusing read_pii — conflating the tiers would
  // silently grant every existing read_pii holder biometric access.
  // Hosting-operator only: granted via env-key config like
  // brain:platform_admin, deliberately NOT added to the jwks
  // VALID_SCOPES set (never mintable through the token path).
  | 'brain:read_media'
  // Cross-tenant (company-level) operator authority — distinct from and
  // strictly HIGHER than brain:admin ("operate MY tenant"). Required for
  // any admin op that addresses a tenant other than the credential's own
  // (with BRAIN_TENANT_OVERRIDE_ENABLED). Hosting-operator only: granted
  // via env-key config like registry:curate, deliberately NOT added to
  // the jwks VALID_SCOPES set (never mintable through the token path).
  | 'brain:platform_admin'
  // Publish/yank in the GLOBAL pack registry — distinct from brain:admin
  // ("operate my tenant") because it mutates the catalogue shared across all
  // tenants. Discovery reads use brain:read; installing from the registry into
  // a tenant uses brain:admin.
  | 'registry:publish'
  // Hosting-operator curation of the GLOBAL registry (feature/unfeature) —
  // distinct from registry:publish: publishers manage their own packs,
  // curation ranks everyone's. Env-key-only like registry:publish —
  // deliberately NOT added to the jwks VALID_SCOPES set.
  | 'registry:curate'
  // Stage candidates for a document as an EXTERNAL indexer — deliberately
  // narrower than brain:write: the key can propose hypotheses
  // (POST /v1/documents/:id/candidates), never commit facts directly.
  // Granted per external-indexer integration.
  | 'indexer:write';

export interface ApiKeyRecord {
  /** SHA-256 hex hash of the plaintext key (never store plaintext). */
  keyHash: string;
  companyId: string;
  scopes: BrainScope[];
  /**
   * End-user identity for user-bound tokens: the auth-service stamps
   * `org` (tenant) + `sub` (user did) on user-flow and token-exchange
   * tokens, and this field carries the sub. Absent for M2M credentials
   * (client_credentials, static keys), where sub IS the tenant. Drives
   * per-user memory scoping — see pinUserScope().
   */
  userId?: string;
  /**
   * Plan/tier entitlements from the token's `entitlements` claim —
   * feeds tier-aware throttling. Absent = default tier.
   */
  entitlements?: string[];
  /**
   * Identity of the ACTING client (the agent): RFC 8693 `act`, falling
   * back to the token's `client_id`. Drives provenance attribution
   * (source.meta.actor / mcp_agent:<id> recorder) and `agent:<id>`
   * policy bindings. Absent for static keys.
   */
  actorId?: string;
  /**
   * RFC 9396 inite_mcp_resource grant — the union of MCP actions the
   * user consented to for this deployment. undefined = no grant claim,
   * gate inactive (scopes/ABAC only); empty = granted nothing (every
   * tool removed) — foreign-location grants fail closed this way.
   */
  mcpGrantedActions?: string[];
  /**
   * When the credential was signed, in seconds: a JWT's `iat`. Absent for
   * keys. The revocation deny-list refuses what was signed before a
   * subject's revocation and admits what was signed after it.
   */
  issuedAt?: number;
  /** Optional human label. */
  name?: string;
  /**
   * ABAC policy set names this key carries directly — from the optional
   * `policies` field of a BRAIN_API_KEYS entry or the `policy` claim of
   * a JWT. Unioned with policy_binding rows by PolicyResolverService.
   */
  policyNames?: string[];
  /**
   * Optional per-pack binding for `indexer:write` keys — from the
   * `packIds` field of a BRAIN_API_KEYS entry or the `packs` claim of a
   * JWT. A bound key can poll/claim/read/submit ONLY for these packs;
   * absent = every external pack installed for the tenant (pre-binding
   * behavior). Hardening: one integration's leaked key can't stage
   * candidates as another integration's identity.
   */
  packIds?: string[];
  /**
   * The trust circle this credential acts in (auth/circle-scope.ts) —
   * from the `circle` field of a BRAIN_API_KEYS entry or of a stored key.
   * Its writes are scoped to the circle and its reads bound to it.
   * Absent = no circle: the credential behaves exactly as before.
   */
  circle?: string;
}

export interface AuthenticatedRequest {
  brainAuth: {
    companyId: string;
    scopes: BrainScope[];
    keyHash: string;
    /** End-user of a user-bound token; absent for M2M credentials. */
    userId?: string;
    /** Acting client (agent) identity; see ApiKeyRecord.actorId. */
    actorId?: string;
    /** Trust circle the credential acts in; see ApiKeyRecord.circle. */
    circle?: string;
    /** RFC 9396 MCP grant; see ApiKeyRecord.mcpGrantedActions. */
    mcpGrantedActions?: string[];
    /** Per-pack binding of an indexer key; absent = all external packs. */
    packIds?: string[];
    /**
     * Whether the credential is the platform operator's
     * (auth/platform-operator.ts), judged by the guard on the credential's
     * OWN tenant — `companyId` above may be a child or an override. For a
     * handler that fences one case of a tenant route (the `fs` connector).
     */
    platformOperator?: boolean;
    /**
     * Resolved+compiled ABAC context; undefined when ABAC is disabled
     * or the key references no policy sets (= pre-ABAC behavior).
     */
    policy?: import('../policy/policy.types').PolicyContext;
  };
}
