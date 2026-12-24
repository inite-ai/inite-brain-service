/**
 * What a verified token's claims say about its holder. Pure, no I/O, so the
 * edge guard (middleware.ts) and the Node handlers (lib/server-auth.ts)
 * decide on the same lines.
 */
import { demoSessionExpired, isDemoOrgId } from './demo-tenant'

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
  const org = decoded.org
  return (
    decoded.demo === true ||
    isDemoOrgId(decoded.org_id) ||
    isDemoOrgId(org) ||
    (typeof org === 'object' && org !== null && isDemoOrgId((org as { id?: unknown }).id))
  )
}

/**
 * Do these verified claims make a session? A demo token does for
 * DEMO_SESSION_TTL_S from its `iat` and no longer, however long auth signed
 * it for; any other verified token does.
 */
export function isLiveSession(decoded: SessionClaims, nowS?: number): boolean {
  return !isDemoToken(decoded) || !demoSessionExpired(decoded.iat, nowS)
}

/**
 * Does this token SAY it is a demo token? Read without verifying, for one
 * decision only: a demo session is never renewed, so a refresh token found
 * beside such a cookie is not presented to auth. A forged claim can only
 * deny its own holder a renewal.
 */
export function claimsToBeDemo(token: string | null | undefined): boolean {
  const part = token?.split('.')[1]
  if (!part) return false
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/')
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    const claims: unknown = JSON.parse(new TextDecoder().decode(bytes))
    return typeof claims === 'object' && claims !== null && isDemoToken(claims as SessionClaims)
  } catch {
    return false
  }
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
