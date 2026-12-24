/**
 * What a verified token's claims say about its holder. Pure, no I/O, so the
 * edge guard (middleware.ts) and the Node handlers (lib/server-auth.ts)
 * decide on the same lines.
 */
import { isDemoOrgId } from './demo-tenant'

/**
 * The claims read here, out of whatever else a verified payload carries:
 * `demo` (auth's demo grant), `org_id` / `org` (the organisation) and
 * `platform_role` (the platform-wide role; not `roles`, not `metadata`).
 */
export type SessionClaims = Record<string, unknown>

/**
 * A demo persona's token: `demo: true` from auth's demo grant, or any token
 * of the demo tenant, with or without the claim. Read-only everywhere and
 * never an admin, whatever else it carries.
 */
export function isDemoToken(decoded: SessionClaims): boolean {
  return decoded.demo === true || isDemoOrgId(decoded.org_id) || isDemoOrgId(decoded.org)
}

/** A demo token of the family's demo tenant: the only one the demo door accepts. */
export function isDemoTenantToken(decoded: SessionClaims): boolean {
  return decoded.demo === true && isDemoOrgId(decoded.org_id)
}

/**
 * Admin is the explicit `platform_role: "superadmin"` claim and nothing
 * else: `roles` and `metadata` name what a person is inside one product or
 * organisation, and a demo persona is never an admin.
 */
export function isAdminFromToken(decoded: SessionClaims): boolean {
  if (isDemoToken(decoded)) return false
  return decoded.platform_role === 'superadmin'
}
