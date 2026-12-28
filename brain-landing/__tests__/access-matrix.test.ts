/**
 * The access policy's matrix (lib/access-policy.ts), driven through the
 * real gates: every caller the policy can tell apart, by every section, by
 * read and write. The cases are generated from the policy, never listed
 * here: a hand-written "who opens what" would be a second policy.
 *
 * Three gates answer each case and must agree with the policy:
 *   - `access.requireSection`, the one decision;
 *   - `access.route`, as a BFF route answers a request (the session comes
 *     from the request's token, as in production);
 *   - `access.page`, as a page's first statement answers (reads only).
 */
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { ROLES, SECTIONS, SECTION_NAMES, may, sectionsFor, type Caller, type Section } from '@/lib/access-policy'
import { DEMO_ORG_ID, DEMO_ORG_ROLES } from '@/lib/demo-tenant'

vi.mock('server-only', () => ({}))

/** The verified claims of whoever is signed in for the case at hand; null is nobody. */
let claims: Record<string, unknown> | null = null
vi.mock('@/lib/jwt-verify', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/jwt-verify')>()
  return { ...real, verifyAccessToken: vi.fn(async () => claims) }
})
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === 'access_token' ? { value: 'TOKEN' } : undefined) }),
}))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
  notFound: () => {
    throw new Error('notFound')
  },
}))

/** Every caller the policy tells apart: each role in its own organisation and as a demo persona, nobody's role, the operator. */
const CALLERS: Array<{ name: string; caller: Caller }> = [
  ...ROLES.map((role) => ({ name: role, caller: { operator: false, role, demo: false } })),
  ...ROLES.map((role) => ({ name: `a demo ${role}`, caller: { operator: false, role, demo: true } })),
  { name: 'a signed-in person with no role', caller: { operator: false, role: null, demo: false } },
  { name: 'the platform operator', caller: { operator: true, role: null, demo: false } },
]

/** The token such a caller carries (the auth service's claims). */
function tokenOf(caller: Caller): Record<string, unknown> {
  return {
    sub: 'someone',
    iat: Math.floor(Date.now() / 1000),
    ...(caller.operator ? { platform_role: 'superadmin' } : {}),
    ...(caller.demo ? { demo: true, org: 'demo', org_id: DEMO_ORG_ID } : { org: 'acme', org_id: 'org-acme' }),
    ...(caller.role ? { org_role: caller.role } : {}),
  }
}

const request = (method: string) =>
  new NextRequest('https://brain.test/api/x', { method, headers: { cookie: 'access_token=TOKEN' } })

beforeEach(() => {
  claims = null
  vi.stubEnv('ADMIN_DEV_BYPASS', '')
})

describe('the access matrix, through the real gates', () => {
  for (const { name, caller } of CALLERS) {
    for (const section of SECTION_NAMES) {
      for (const action of ['read', 'write'] as const) {
        const allowed = may(section, caller, action)
        it(`${name} ${allowed ? 'may' : 'may not'} ${action} ${section}`, async () => {
          claims = tokenOf(caller)
          const { access } = await import('@/lib/access')
          const { pageSession } = await import('@/lib/server-auth')

          const session = await pageSession()
          const decided = (() => {
            try {
              access.requireSection(session, section, action)
              return true
            } catch {
              return false
            }
          })()
          expect(decided).toBe(allowed)

          let ran = false
          const res = await access.route(section, async () => {
            ran = true
            return NextResponse.json({ ok: true })
          })(request(action === 'read' ? 'GET' : 'POST'))
          expect(ran).toBe(allowed)
          expect(res.status).toBe(allowed ? 200 : 403)

          if (action === 'read') {
            const opened = await access.page(section).then(() => true, () => false)
            expect(opened).toBe(allowed)
          }
        })
      }
    }
  }

  it('nobody signed in is 401 from a route, as a problem, and sent to sign in by a page', async () => {
    const { access } = await import('@/lib/access')
    for (const section of SECTION_NAMES) {
      const res = await access.route(section, async () => NextResponse.json({}))(request('GET'))
      expect(res.status).toBe(401)
      expect(res.headers.get('content-type')).toContain('application/problem+json')
      expect(((await res.json()) as { code?: string }).code).toBe('not_authenticated')
      await expect(access.page(section)).rejects.toThrow('redirect:/api/auth/login')
    }
  })

  it('a refused role gets a problem with a fixed code, and a page answers not found', async () => {
    const { access } = await import('@/lib/access')
    for (const { caller } of CALLERS) {
      if (caller.demo) continue // a demo session keeps the demo's own two answers
      claims = tokenOf(caller)
      for (const section of SECTION_NAMES) {
        if (may(section, caller)) continue
        const res = await access.route(section, async () => NextResponse.json({}))(request('GET'))
        expect(res.headers.get('content-type')).toContain('application/problem+json')
        const body = (await res.json()) as { code?: string; status?: number; error?: unknown }
        expect(body.code).toBe(sectionsFor(caller).length === 0 ? 'not_a_member' : 'insufficient_role')
        expect(body.status).toBe(403)
        expect(typeof body.error).toBe('string')
        await expect(access.page(section)).rejects.toThrow('notFound')
      }
    }
  })
})

describe('what the policy keeps apart', () => {
  it('a role unknown to the policy, and a role in no organisation, open nothing', async () => {
    const { callerOf } = await import('@/lib/access')
    const session = { userId: 'u', email: null, isAdmin: false, demo: false }
    for (const orgRole of ['customer', 'custom:auditor', 'superadmin', null]) {
      expect(sectionsFor(callerOf({ ...session, orgId: 'acme', orgRole }))).toEqual([])
    }
    expect(sectionsFor(callerOf({ ...session, orgId: null, orgRole: 'owner' }))).toEqual([])
  })

  it('no organisation role opens a console section', () => {
    const consoleSections = SECTION_NAMES.filter((s) => SECTIONS[s].in === 'console')
    expect(consoleSections.length).toBeGreaterThan(0)
    for (const { caller } of CALLERS) {
      if (caller.operator) continue
      for (const section of consoleSections) {
        expect(may(section, caller, 'read')).toBe(false)
        expect(may(section, caller, 'write')).toBe(false)
      }
    }
  })

  // The demo here is one read-only page over the demo organisation's graph,
  // not the back office: its personas hold the real organisation roles, and
  // each opens the demo section and nothing of a real workspace.
  it("the demo's personas hold real roles and open the demo workspace alone", () => {
    const roles = Object.values(DEMO_ORG_ROLES)
    expect(new Set(roles).size).toBe(roles.length)
    for (const role of roles) {
      expect((ROLES as readonly string[]).includes(role)).toBe(true)
      const persona: Caller = { operator: false, role, demo: true }
      expect(sectionsFor(persona)).toEqual(['demo'])
      for (const section of SECTION_NAMES) expect(may(section, persona, 'write')).toBe(false)
    }
  })
})

describe('every signed-in page asks the gate itself', () => {
  const pages = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', ':(literal)app/[lang]/admin', ':(literal)app/[lang]/app'], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter((f) => /(^|\/)page\.tsx$/.test(f))

  it('finds the pages', () => {
    expect(pages.length).toBeGreaterThanOrEqual(51)
  })

  for (const file of pages) {
    it(`${file} gates itself with a section of its own surface`, () => {
      const src = readFileSync(file, 'utf8')
      expect(src.startsWith("'use client'")).toBe(false)
      const asked = /export default async function \w+\([^)]*\) \{\n\s*(?:const \w+ = )?await access\.page\('(\w+)'\)/.exec(src)
      expect(asked, 'access.page(...) is the first statement').not.toBeNull()
      const section = asked![1] as Section
      const realm = SECTIONS[section]?.in
      if (file.includes('/admin/')) expect(realm).toBe('console')
      else expect(['workspace', 'demo']).toContain(realm)
    })
  }
})
