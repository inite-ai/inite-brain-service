/**
 * brain:forget and brain:retention against a real database: each opens its
 * routes in the credential's OWN tenant and never in another one, even
 * with the tenant override switched on and the other tenant named in
 * X-Brain-Tenant (crossing tenants needs brain:platform_admin, which
 * neither scope implies).
 *
 * Tenant A is the fixture's own (its admin key seeds the data); tenant B
 * holds the narrow keys.
 */
import { AppFixture, createApp } from './app-fixture';
import { SurrealService } from '../src/db/surreal.service';

jest.setTimeout(180_000);

const TENANT_A = 'co_narrow_scopes_a_e2e';
const TENANT_B = 'co_narrow_scopes_b_e2e';

describe('brain:forget / brain:retention stay in their own tenant', () => {
  let f: AppFixture;
  let previousOverride: string | undefined;
  const adminA = () => ({ Authorization: `Bearer ${f.apiKey}` });
  // extraApiKeys order: [forget for A, forget for B, retention for A, retention for B]
  const forgetA = () => ({ Authorization: `Bearer ${f.extraApiKeys[0]}` });
  const forgetB = () => ({ Authorization: `Bearer ${f.extraApiKeys[1]}` });
  const retentionA = () => ({ Authorization: `Bearer ${f.extraApiKeys[2]}` });
  const retentionB = () => ({ Authorization: `Bearer ${f.extraApiKeys[3]}` });

  beforeAll(async () => {
    previousOverride = process.env.BRAIN_TENANT_OVERRIDE_ENABLED;
    process.env.BRAIN_TENANT_OVERRIDE_ENABLED = '1';
    f = await createApp({
      companyId: TENANT_A,
      extraKeys: [
        { scopes: ['brain:forget'] },
        { scopes: ['brain:forget'], companyId: TENANT_B },
        { scopes: ['brain:retention'] },
        { scopes: ['brain:retention'], companyId: TENANT_B },
      ],
    });
  });

  afterAll(async () => {
    if (previousOverride === undefined) delete process.env.BRAIN_TENANT_OVERRIDE_ENABLED;
    else process.env.BRAIN_TENANT_OVERRIDE_ENABLED = previousOverride;
    if (f) await f.close();
  });

  const entityOf = async (externalId: string): Promise<string> => {
    const res = await f.http
      .post('/v1/ingest/fact')
      .set(adminA())
      .send({
        entityRef: { vertical: 'rent', id: externalId },
        predicate: 'name',
        object: `Entity ${externalId}`,
        validFrom: '2026-01-01',
        confidence: 0.9,
        source: { vertical: 'rent', recorder: 'bot' },
      });
    expect([200, 201]).toContain(res.status);
    const tail = String(res.body.factId).split(':')[1];
    const entityId = await f.app.get(SurrealService).withCompany(TENANT_A, async (db) => {
      const [rows] = await db.query<[Array<{ entityId: unknown }>]>(
        `SELECT entityId FROM type::record('knowledge_fact', $tail)`,
        { tail },
      );
      return String(rows?.[0]?.entityId ?? '');
    });
    expect(entityId).toMatch(/^knowledge_entity:/);
    return entityId;
  };

  const entityExistsInA = (entityId: string) =>
    f.app.get(SurrealService).withCompany(TENANT_A, async (db) => {
      const [rows] = await db.query<[unknown[]]>(
        `SELECT id FROM type::record('knowledge_entity', $rid)`,
        { rid: entityId.slice('knowledge_entity:'.length) },
      );
      return (rows ?? []).length > 0;
    });

  const forgetBody = { reason: 'operator_request', requestId: 'narrow-scopes-e2e' };

  it("a brain:forget key for tenant B cannot forget tenant A's entity", async () => {
    const entityId = await entityOf('narrow_scope_keep');

    const plain = await f.http
      .post(`/v1/entities/${encodeURIComponent(entityId)}/forget`)
      .set(forgetB())
      .send({ ...forgetBody, requestId: 'narrow-b-plain' });
    expect(plain.status).toBe(404);

    // Naming A in the override header changes nothing without brain:platform_admin.
    const viaHeader = await f.http
      .post(`/v1/entities/${encodeURIComponent(entityId)}/forget`)
      .set(forgetB())
      .set('X-Brain-Tenant', TENANT_A)
      .send({ ...forgetBody, requestId: 'narrow-b-header' });
    expect(viaHeader.status).toBe(404);

    expect(await entityExistsInA(entityId)).toBe(true);
  });

  it("a brain:forget key for tenant A forgets tenant A's entity", async () => {
    const entityId = await entityOf('narrow_scope_drop');
    const res = await f.http
      .post(`/v1/entities/${encodeURIComponent(entityId)}/forget`)
      .set(forgetA())
      .send({ ...forgetBody, requestId: 'narrow-a-own' });
    expect([200, 201]).toContain(res.status);
    expect(await entityExistsInA(entityId)).toBe(false);
  });

  it('brain:forget opens no read, write or other admin route', async () => {
    const read = await f.http.get('/v1/admin/retention').set(forgetA());
    expect(read.status).toBe(403);
    const write = await f.http
      .post('/v1/ingest/fact')
      .set(forgetA())
      .send({
        entityRef: { vertical: 'rent', id: 'x' },
        predicate: 'name',
        object: 'x',
        validFrom: '2026-01-01',
        source: { vertical: 'rent' },
      });
    expect(write.status).toBe(403);
  });

  it("a brain:retention key for tenant B sets B's rule and never A's", async () => {
    const setB = await f.http
      .put('/v1/admin/retention')
      .set(retentionB())
      .set('X-Brain-Tenant', TENANT_A)
      .send({ userInactiveDays: 365 });
    expect(setB.status).toBe(200);
    expect(setB.body).toMatchObject({ companyId: TENANT_B, userInactiveDays: 365 });

    const readA = await f.http.get('/v1/admin/retention').set(retentionA());
    expect(readA.status).toBe(200);
    expect(readA.body).toMatchObject({ companyId: TENANT_A, userInactiveDays: null });

    const readB = await f.http.get('/v1/admin/retention').set(retentionB());
    expect(readB.body).toMatchObject({ companyId: TENANT_B, userInactiveDays: 365 });
  });

  it('brain:retention opens no forget', async () => {
    const entityId = await entityOf('narrow_scope_retention_cannot_forget');
    const res = await f.http
      .post(`/v1/entities/${encodeURIComponent(entityId)}/forget`)
      .set(retentionA())
      .send({ ...forgetBody, requestId: 'narrow-retention' });
    expect(res.status).toBe(403);
    const user = await f.http.post('/v1/users/u_someone/forget').set(retentionA());
    expect(user.status).toBe(403);
  });
});
