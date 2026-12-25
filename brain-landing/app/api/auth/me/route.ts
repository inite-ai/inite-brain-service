import { NextResponse } from 'next/server'
import { withSession } from '@/lib/server-auth'
import { callerOf } from '@/lib/access'
import { sectionsFor } from '@/lib/access-policy'
import { demoEnabled } from '@/lib/demo-tenant'

/**
 * GET /api/auth/me
 *
 * Returns the current session (verified via JWT). Used by the client
 * `useAuth` hook + Header.tsx to decide whether to show the "Admin" nav
 * link, and by the end-user app shell to gate on "is logged in".
 *
 * Resolves via `withSession` (a user session, not an admin one) so a logged-in non-admin is
 * distinguishable from an anonymous visitor: anonymous →
 * `{ isAuthenticated: false, isAdmin: false }`, logged-in user →
 * `{ isAuthenticated: true, isAdmin: <bool> }`. Always 200 (never 401)
 * so the hook can branch cleanly. `demo` marks a demo persona's session;
 * `demoEnabled` says whether the «Try the demo» button may show.
 * `sections` is what the access policy opens to this session (lib/access.ts):
 * the two shells draw their menus from it, so a link is shown exactly when
 * the server would serve its page.
 *
 * Through `withSession`, not the bare getter: this route is the first
 * thing an open tab calls once the access token has expired, so it is
 * the one most likely to renew — and a renewal whose cookies are not
 * set leaves the browser holding a refresh token the provider has just
 * revoked (see withSession).
 */
export const GET = withSession(async (session) => {
  if (!session) {
    return NextResponse.json(
      { isAuthenticated: false, isAdmin: false, demo: false, demoEnabled: demoEnabled(), sections: [] },
      { status: 200 },
    )
  }
  return NextResponse.json({
    isAuthenticated: true,
    userId: session.userId,
    email: session.email,
    isAdmin: session.isAdmin,
    demo: session.demo,
    demoEnabled: demoEnabled(),
    sections: sectionsFor(callerOf(session)),
  })
})
