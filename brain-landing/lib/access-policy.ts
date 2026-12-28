/**
 * Who opens what in the landing's two signed-in surfaces: the one statement
 * (the INITE family's access model: one policy, asked on the server by every
 * page and every route, and drawn by the menu).
 *
 * Pure: no session, no request, no Next. The page gates and the BFF guards
 * (lib/access.ts), `/api/auth/me`, the two shells' menus and the matrix test
 * (__tests__/access-matrix.test.ts) all read this file, and nothing else
 * lists a role.
 *
 * A caller is read from two claims of the verified token (the auth
 * service's ROLES-CLAIMS contract):
 *
 *   - the platform's operator, `platform_role: "superadmin"`. Said apart
 *     from the roles below and opens every section;
 *   - the person's role in the one organisation the token names (`org_role`
 *     with `org`): the workspace whose memory the engine serves that token.
 *
 * A storefront `customer`, an organisation's own custom role and a token
 * that names no organisation are not listed, so they open nothing: a
 * section, a role or a caller the policy does not have is refused.
 */

/** The organisation roles that open something here, most privileged first. */
export const ROLES = ['owner', 'admin', 'member', 'viewer'] as const
export type Role = (typeof ROLES)[number]

/** A GET, a HEAD and a page read; everything else writes. */
export type Action = 'read' | 'write'

/**
 * What a section's data belongs to:
 *
 *   console    the engine itself, across tenants: no organisation role
 *              holds anything there;
 *   workspace  the organisation the caller's own token names;
 *   demo       the family's demo organisation, read by a demo persona.
 */
type Realm = 'console' | 'workspace' | 'demo'

interface SectionRule {
  in: Realm
  read: readonly Role[]
  /** Default: the same as `read`. */
  write?: readonly Role[]
}

/** No organisation role: the platform operator's alone. */
const OPERATOR_ONLY: readonly Role[] = []
const EVERYONE: readonly Role[] = ROLES
/** A viewer reads the workspace and changes nothing in it. */
const WRITERS: readonly Role[] = ['owner', 'admin', 'member']

export const SECTIONS = {
  // ── The operator console, /[lang]/admin/** and /api/admin/** ────────────
  // Engine-wide data (every tenant's jobs, audit trail, PII inventory,
  // policies and credentials), so no organisation role reaches it.
  ops: { in: 'console', read: OPERATOR_ONLY },
  platform: { in: 'console', read: OPERATOR_ONLY },
  policies: { in: 'console', read: OPERATOR_ONLY },
  compliance: { in: 'console', read: OPERATOR_ONLY },
  infra: { in: 'console', read: OPERATOR_ONLY },
  evals: { in: 'console', read: OPERATOR_ONLY },
  dev: { in: 'console', read: OPERATOR_ONLY },
  demoDeck: { in: 'console', read: OPERATOR_ONLY },

  // ── The workspace, /[lang]/app/** and /api/app/proxy/** ─────────────────
  // The caller's own organisation's memory.
  memory: { in: 'workspace', read: EVERYONE, write: WRITERS },
  // The developer console: it runs searches and ingests by hand.
  playground: { in: 'workspace', read: WRITERS },
  // A key carries `brain:write`, so only a role that may write holds one.
  keys: { in: 'workspace', read: WRITERS },
  usage: { in: 'workspace', read: EVERYONE },

  // ── The demo workspace, /[lang]/app/demo and /api/app/demo/** ───────────
  // Read by a demo persona in the demo organisation; no role writes it.
  demo: { in: 'demo', read: WRITERS, write: OPERATOR_ONLY },
} as const satisfies Record<string, SectionRule>

export type Section = keyof typeof SECTIONS
export const SECTION_NAMES = Object.keys(SECTIONS) as Section[]

/** Who is asking, as the verified token says it. */
export interface Caller {
  /** The platform's operator, never an organisation role. */
  operator: boolean
  /** The role in the organisation the token names; null when it names none or the role is not listed. */
  role: Role | null
  /** A demo persona's session: its organisation is the demo one, and only that. */
  demo: boolean
}

/** A token's `org_role` as a role of this policy, or null. */
export function roleOf(orgRole: string | null | undefined): Role | null {
  return (ROLES as readonly string[]).includes(orgRole ?? '') ? (orgRole as Role) : null
}

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

/**
 * May this caller do this to this section? False for a section the policy
 * does not have, a role it does not list and a caller with no role. The
 * role counts only in the organisation the section's data belongs to: a
 * demo persona holds its role in the demo organisation and nowhere else,
 * and nobody else holds one there.
 */
export function may(section: string, caller: Caller | null | undefined, action: Action = 'read'): boolean {
  if (!caller || !own(SECTIONS, section)) return false
  if (caller.operator) return true
  const rule: SectionRule = SECTIONS[section as Section]
  if (!caller.role || caller.demo !== (rule.in === 'demo')) return false
  return (action === 'write' ? (rule.write ?? rule.read) : rule.read).includes(caller.role)
}

/** The sections a caller may read, in the policy's order: what the menus draw. */
export function sectionsFor(caller: Caller | null | undefined): Section[] {
  return SECTION_NAMES.filter((section) => may(section, caller))
}

/** A request's method as an action. */
export function actionOf(method: string | null | undefined): Action {
  return ['GET', 'HEAD', 'OPTIONS'].includes((method ?? 'GET').toUpperCase()) ? 'read' : 'write'
}
