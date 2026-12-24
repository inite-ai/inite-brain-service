import {
  DEMO_ORG_ID,
  DEMO_ORG_NAME,
  DEMO_ORG_SLUG,
  isDemoCompanyId,
  isDemoTokenPayload,
} from '../src/demo/demo-tenant';
import { resolveTokenIdentity } from '../src/auth/claim-parsers';

/**
 * The demo tenant's ids are the family's (inite-auth-service
 * src/organizations/demo-tenant.ts, inite-shared @inite/auth/demo). This
 * repo is public and imports neither, so the value is pinned here: a drift
 * would point the demo workspace and the seed at a tenant nobody signs in to.
 * The landing's copy (brain-landing/lib/demo-tenant.ts) is checked against
 * this file by brain-landing/__tests__/demo-tenant.test.ts.
 */
describe('demo tenant pin', () => {
  it('is the family demo org', () => {
    expect(DEMO_ORG_ID).toBe('a7a71c00-de00-4000-8000-000000000001');
    expect(DEMO_ORG_SLUG).toBe('demo');
    expect(DEMO_ORG_NAME).toBe('Atlântica Group (demo)');
  });

  it('is a valid Brain companyId (the co_<id> database name)', () => {
    // Through the guard's own parser: the id is within the tenant charset.
    // (The verifier itself refuses a demo session: auth-guard.socket-spec.)
    expect(resolveTokenIdentity({ org: DEMO_ORG_ID, sub: 'demo:owner' })).toEqual({
      companyId: DEMO_ORG_ID,
      userId: 'demo:owner',
    });
  });

  it('matches only itself', () => {
    expect(isDemoCompanyId(DEMO_ORG_ID)).toBe(true);
    expect(isDemoCompanyId('demo')).toBe(false);
    expect(isDemoCompanyId(`${DEMO_ORG_ID} `)).toBe(false);
    expect(isDemoCompanyId(undefined)).toBe(false);
  });

  it('reads a demo session from the claim or from the organisation', () => {
    expect(isDemoTokenPayload({ sub: 'u', org: 'co_acme', demo: true })).toBe(true);
    expect(isDemoTokenPayload({ sub: 'u', org: DEMO_ORG_ID })).toBe(true);
    expect(isDemoTokenPayload({ sub: 'u', org: 'co_acme', org_id: DEMO_ORG_ID })).toBe(true);
    expect(isDemoTokenPayload({ sub: 'u', org: 'co_acme' })).toBe(false);
    expect(isDemoTokenPayload({ sub: 'u', org: 'co_acme', demo: 'true' })).toBe(false);
    expect(isDemoTokenPayload({ sub: 'co_m2m' })).toBe(false);
  });
});
