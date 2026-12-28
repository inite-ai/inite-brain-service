/**
 * The server side of the access policy (lib/access-policy.ts): the gate of
 * every signed-in page and the guard of every BFF route.
 *
 *   // a page's first statement
 *   await access.page('ops')
 *
 *   // a route handler: the path names its section, the method its action
 *   export const GET = access.route(asked, forward)
 *
 * Both end in `requireSection`, the one decision; the matrix test
 * (__tests__/access-matrix.test.ts) drives both with every role.
 *
 * A refusal has one shape. From a route it is application/problem+json
 * (RFC 9457) with a fixed `code`: no session 401 `not_authenticated`; a
 * session with no listed role in its organisation 403 `not_a_member`; a
 * role without the section 403 `insufficient_role`. A page sends a visitor
 * with no session to sign in and answers every other refusal "not found",
 * so a section's address says nothing to a caller who may not open it.
 */
import 'server-only'
import { notFound, redirect } from 'next/navigation'
import { NextRequest, NextResponse } from 'next/server'
import { actionOf, may, roleOf, sectionsFor, type Action, type Caller, type Section } from './access-policy'
import { pageSession, withSession, type UserSession } from './server-auth'

type RefusalCode = 'not_authenticated' | 'not_a_member' | 'insufficient_role'

const REFUSALS: Record<RefusalCode, { status: 401 | 403; type: string; title: string; detail: string }> = {
  not_authenticated: { status: 401, type: 'unauthorized', title: 'Sign in required', detail: 'Sign in to continue.' },
  not_a_member: { status: 403, type: 'forbidden', title: 'Forbidden', detail: 'You hold no role here.' },
  insufficient_role: { status: 403, type: 'forbidden', title: 'Forbidden', detail: 'Your role does not have this section.' },
}

/** Thrown by `requireSection`; a page and a route each turn it into their own answer. */
export class AccessDenied extends Error {
  constructor(
    readonly code: RefusalCode,
    readonly section: Section,
  ) {
    super(`${code}: ${section}`)
    this.name = 'AccessDenied'
  }
}

/** The refusal as an RFC 9457 problem. `error` repeats the detail: the panels read `body.error`. */
function problem(code: RefusalCode, request: NextRequest, section?: Section): NextResponse {
  const { status, type, title, detail } = REFUSALS[code]
  return NextResponse.json(
    {
      type: `https://inite.ai/api/problems/${type}`,
      title,
      status,
      detail,
      code,
      error: detail,
      instance: request.nextUrl.pathname,
      // Named only to a role that lacks it: nobody else learns the section's name.
      ...(section && code === 'insufficient_role' ? { section } : {}),
    },
    { status, headers: { 'content-type': 'application/problem+json' } },
  )
}

/** Who a session is to the policy: the operator claim, and the role in the token's own organisation. */
export function callerOf(session: UserSession): Caller {
  return {
    operator: session.isAdmin,
    role: session.orgId ? roleOf(session.orgRole) : null,
    demo: session.demo,
  }
}

/** What a guard hands the code it lets through. */
export interface Scope {
  session: UserSession
  /** The platform's operator. */
  operator: boolean
  /** For a link or a button beside the section: is that one open to this caller too? */
  may(section: Section, action?: Action): boolean
}

/** The one decision. Throws AccessDenied; answers the scope of a caller let through. */
function requireSection(session: UserSession | null, section: Section, action: Action = 'read'): Scope {
  if (!session) throw new AccessDenied('not_authenticated', section)
  const caller = callerOf(session)
  if (!may(section, caller, action)) {
    // No role that opens anything at all is "not a member"; a role that
    // opens other sections lacks this one.
    throw new AccessDenied(sectionsFor(caller).length === 0 ? 'not_a_member' : 'insufficient_role', section)
  }
  return { session, operator: caller.operator, may: (other, how = 'read') => may(other, caller, how) }
}

/**
 * A page's first statement, before anything is read. The layout above a
 * page is not rendered again on a navigation inside it, so each page asks
 * for itself; the layout and the edge guard stay as outer lines.
 */
async function page(section: Section): Promise<Scope> {
  let refused: AccessDenied
  try {
    return requireSection(await pageSession(), section, 'read')
  } catch (error) {
    if (!(error instanceof AccessDenied)) throw error
    refused = error
  }
  if (refused.code === 'not_authenticated') redirect('/api/auth/login')
  notFound()
}

/** What a request asks of the policy: the section its path belongs to, and the action when the method does not say it. */
export interface Asked {
  section: Section
  action?: Action
}

/**
 * A route handler behind a section. `section` is the section itself, or
 * reads it off the request (a proxy's path); null means the path is not
 * offered at all. A GET or HEAD reads and the rest write, unless `section`
 * says otherwise. A demo session in front of anything but the demo
 * workspace keeps the demo's own two answers.
 *
 * Over `withSession`, so a session renewed for this request has its cookies
 * set on whatever is answered, a refusal included.
 */
function route(
  section: Section | ((request: NextRequest) => Asked | null),
  handler: (scope: Scope, request: NextRequest) => Promise<NextResponse>,
) {
  return withSession(async (session, request) => {
    const asked = typeof section === 'function' ? section(request) : { section }
    const action = asked?.action ?? actionOf(request.method)
    if (session?.demo && asked?.section !== 'demo') {
      return NextResponse.json(
        action === 'write'
          ? { error: 'The demo is read-only', code: 'demo_read_only' }
          : { error: 'The demo reads the demo workspace only', code: 'demo_workspace_only' },
        { status: 403 },
      )
    }
    if (!asked) {
      // A path nobody offers: said only to a caller who is signed in.
      if (!session) return problem('not_authenticated', request)
      return NextResponse.json(
        { error: `'${request.nextUrl.pathname}' is not in this proxy's allow-list`, code: 'path_not_allowed' },
        { status: 403 },
      )
    }
    let scope: Scope
    try {
      scope = requireSection(session, asked.section, action)
    } catch (error) {
      if (error instanceof AccessDenied) return problem(error.code, request, error.section)
      throw error
    }
    return handler(scope, request)
  })
}

export const access = { page, route, requireSection }
