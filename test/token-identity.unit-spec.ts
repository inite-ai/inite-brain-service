import {
  isMachineToken,
  isPersonWithoutOrganisation,
  resolveTokenIdentity,
} from '../src/auth/claim-parsers';

/**
 * Which token is a tenant. Shapes as the auth-service mints them
 * (test/triad-token-contract.socket-spec.ts runs the same through the
 * verifier): a person's token carries userId / email / email_verified /
 * name / picture / roles and the `scope` string; a client's own token
 * carries none of them and the `scopes` array.
 */
const person = {
  sub: 'did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK',
  client_id: 'inite-cli',
  userId: '5f0c7a8e-3b7e-4d0a-9c55-2d3f1f6b9e10',
  email: 'ana@example.com',
  email_verified: true,
  name: 'Ana',
  picture: null,
  roles: ['user'],
  scope: 'brain:read brain:write',
};
const machine = {
  sub: 'co_acme',
  client_id: 'acme-backend',
  scopes: ['brain:read', 'brain:write'],
  scope: 'brain:read brain:write',
};

describe('resolveTokenIdentity: a person token without an organisation is not a tenant', () => {
  it('a person token without org has no tenant', () => {
    expect(resolveTokenIdentity(person)).toBeNull();
    expect(isPersonWithoutOrganisation(person)).toBe(true);
  });

  it('whatever its subject looks like', () => {
    for (const sub of [person.userId, 'co_acme', 'user_1']) {
      expect(resolveTokenIdentity({ ...person, sub })).toBeNull();
    }
  });

  it.each(['userId', 'email', 'email_verified', 'name', 'picture', 'roles'] as const)(
    'one person claim is enough: %s',
    (claim) => {
      const token = { ...machine, [claim]: person[claim] };
      expect(isMachineToken(token)).toBe(false);
      expect(resolveTokenIdentity(token)).toBeNull();
      expect(isPersonWithoutOrganisation(token)).toBe(true);
    },
  );

  it('a machine token without org is its tenant, with no end-user', () => {
    expect(isMachineToken(machine)).toBe(true);
    expect(resolveTokenIdentity(machine)).toEqual({ companyId: 'co_acme' });
    expect(isPersonWithoutOrganisation(machine)).toBe(false);
  });

  it('a machine token whose subject is not a tenant id has no tenant', () => {
    const selfAgent = { ...machine, sub: 'did:web:auth.example:agents:a1' };
    expect(resolveTokenIdentity(selfAgent)).toBeNull();
    expect(isPersonWithoutOrganisation(selfAgent)).toBe(false);
  });

  it('a token of neither shape is not a machine token', () => {
    const bare = { sub: 'co_acme', scope: 'brain:read' };
    expect(isMachineToken(bare)).toBe(false);
    expect(resolveTokenIdentity(bare)).toBeNull();
    // Not a person either: the verifier answers it as any unknown credential.
    expect(isPersonWithoutOrganisation(bare)).toBe(false);
  });

  it('a person token with org is unchanged: tenant = org, end-user = sub', () => {
    const withOrg = { ...person, org: 'co_acme', org_id: '9a1b2c3d-0000-4000-8000-000000000001' };
    expect(resolveTokenIdentity(withOrg)).toEqual({ companyId: 'co_acme', userId: person.sub });
    expect(isPersonWithoutOrganisation(withOrg)).toBe(false);
  });

  it('an empty org is no organisation', () => {
    expect(resolveTokenIdentity({ ...person, org: '' })).toBeNull();
    expect(isPersonWithoutOrganisation({ ...person, org: '' })).toBe(true);
  });
});
