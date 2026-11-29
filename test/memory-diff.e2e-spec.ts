/**
 * MemoryDiffService — integration smoke
 *
 * Acceptance from the roadmap brief:
 *   Plant ingest 5 facts at T1, retract 1 + add 1 at T2, diff(T1, T2)
 *   shows 1 retract + 1 add.
 *
 * We compress the timeline by stamping recordedAt + retractedAt
 * directly via SurrealService — relying on wall-clock between
 * ingest/retract is flaky on a fast machine. The ingest path tests
 * already cover the wire shape; this spec covers the diff window math
 * end-to-end against a real database.
 */
import type { AppFixture } from './app-fixture';
import { createApp } from './app-fixture';
import { SurrealService } from '../src/db/surreal.service';
import { retryingQueries } from '../src/db/surreal-retry';
import { MemoryDiffService } from '../src/diff/memory-diff.service';

const ENT = 'md_subj';
const ENT_FULL = `knowledge_entity:${ENT}`;
const ENT_BYSTANDER = 'md_bystander';
const ENT_BYSTANDER_FULL = `knowledge_entity:${ENT_BYSTANDER}`;

const T0 = new Date('2026-04-01T00:00:00Z');
const T1 = new Date('2026-04-10T00:00:00Z');
const T2 = new Date('2026-04-20T00:00:00Z');
const T3 = new Date('2026-04-30T00:00:00Z');

describe('MemoryDiffService.diff — window math', () => {
  let f: AppFixture;

  beforeAll(async () => {
    f = await createApp({ companyId: 'co_memdiff_e2e' });

    const surreal = f.app.get(SurrealService);
    await surreal.withCompany(f.companyId, async (raw) => {
      const db = retryingQueries(raw);
      // Two entities: target + bystander. Created at T0.
      await db.query(
        `CREATE type::record('knowledge_entity', $eid) CONTENT {
            type: 'customer',
            canonicalName: 'Diff Target',
            externalRefs: { rent: 'md_subj' },
            createdAt: $t0
         }`,
        { eid: ENT, t0: T0 },
      );
      // Bystander created INSIDE the window — should appear in newEntities.
      await db.query(
        `CREATE type::record('knowledge_entity', $eid) CONTENT {
            type: 'customer',
            canonicalName: 'Diff Bystander',
            externalRefs: { rent: 'md_bystander' },
            createdAt: $t2
         }`,
        { eid: ENT_BYSTANDER, t2: T2 },
      );

      // 5 facts at T1 on the target.
      for (let i = 1; i <= 5; i++) {
        await db.query(
          `CREATE type::record('knowledge_fact', $rid) CONTENT {
              entityId: type::record('knowledge_entity', $eid),
              predicate: 'tag',
              object: $obj,
              confidence: 0.9,
              validFrom: $vf,
              recordedAt: $ra,
              status: 'active',
              source: { vertical: 'rent' }
           }`,
          {
            rid: `md_t1_${i}`,
            eid: ENT,
            obj: `tag_${i}`,
            vf: T1,
            ra: T1,
          },
        );
      }

      // At T2: retract md_t1_1 (pure retract — no successor).
      await db.query(
        `UPDATE type::record('knowledge_fact', 'md_t1_1') SET
            status = 'retracted',
            retractedAt = $t2,
            retractionReason = 'operator',
            retractedBy = 'system'`,
        { t2: T2 },
      );
      // At T2: add md_t2_new — net-new active fact on target.
      await db.query(
        `CREATE type::record('knowledge_fact', $rid) CONTENT {
            entityId: type::record('knowledge_entity', $eid),
            predicate: 'tag',
            object: 'tag_added_in_t2',
            confidence: 0.95,
            validFrom: $vf,
            recordedAt: $ra,
            status: 'active',
            source: { vertical: 'rent' }
         }`,
        {
          rid: 'md_t2_new',
          eid: ENT,
          vf: T2,
          ra: T2,
        },
      );
      // At T2: a superseded transition — md_t1_2 is replaced by md_t2_replacement.
      await db.query(
        `CREATE type::record('knowledge_fact', $rid) CONTENT {
            entityId: type::record('knowledge_entity', $eid),
            predicate: 'tier',
            object: 'platinum',
            confidence: 0.95,
            validFrom: $vf,
            recordedAt: $ra,
            status: 'active',
            source: { vertical: 'rent' }
         }`,
        {
          rid: 'md_t2_replacement',
          eid: ENT,
          vf: T2,
          ra: T2,
        },
      );
      await db.query(
        `UPDATE type::record('knowledge_fact', 'md_t1_2') SET
            status = 'superseded',
            retractedAt = $t2,
            retractionReason = 'superseded',
            supersededBy = type::record('knowledge_fact', 'md_t2_replacement')`,
        { t2: T2 },
      );
    });
  });

  afterAll(async () => {
    if (f) await f.close();
  });

  it('reports created + retracted + changed inside the window', async () => {
    const diff = f.app.get(MemoryDiffService);
    const out = await diff.diff(
      f.companyId,
      {
        from: T1.toISOString(),
        to: T3.toISOString(),
      },
      ['brain:read', 'brain:read_pii'],
    );

    expect(out.from).toBe(T1.toISOString());
    expect(out.to).toBe(T3.toISOString());

    // Created = 5 T1 facts + md_t2_new + md_t2_replacement = 7
    // minus md_t1_2 which was superseded → counted as changed, not
    // double-counted as create.
    expect(out.createdFacts.map((f) => f.factId).sort()).toEqual(
      [
        'knowledge_fact:md_t1_1',
        'knowledge_fact:md_t1_3',
        'knowledge_fact:md_t1_4',
        'knowledge_fact:md_t1_5',
        'knowledge_fact:md_t2_new',
        'knowledge_fact:md_t2_replacement',
      ].sort(),
    );

    // Retracted (without successor) = md_t1_1.
    expect(out.retractedFacts.map((f) => f.factId)).toEqual(['knowledge_fact:md_t1_1']);

    // Changed = md_t1_2 → md_t2_replacement.
    expect(out.changedFacts).toHaveLength(1);
    const [changed] = out.changedFacts;
    expect(changed!.factId).toBe('knowledge_fact:md_t1_2');
    expect(changed!.replacedBy).toBe('knowledge_fact:md_t2_replacement');
    expect(changed!.before.predicate).toBe('tag');
    expect(changed!.before.object).toBe('tag_2');
    expect(changed!.after).toBeDefined();
    expect(changed!.after?.predicate).toBe('tier');
    expect(changed!.after?.object).toBe('platinum');

    // newEntities = bystander created at T2.
    expect(out.newEntities.map((e) => e.entityId)).toContain(ENT_BYSTANDER_FULL);

    // Target entity was created at T0 → NOT in newEntities.
    expect(out.newEntities.map((e) => e.entityId)).not.toContain(ENT_FULL);
  });

  it('a supersede with no retraction (the resolver shape) is a change, learned when its winner was recorded', async () => {
    // fn::resolve_fact / markSuperseded close the loser's valid time and
    // stamp no retractedAt; before, the pair surfaced as two creates.
    const m1 = new Date('2026-05-01T00:00:00Z');
    const m2 = new Date('2026-05-10T00:00:00Z');
    const m3 = new Date('2026-05-20T00:00:00Z');
    await f.app.get(SurrealService).withCompany(f.companyId, async (raw) => {
      const db = retryingQueries(raw);
      const make = (rid: string, object: string, at: Date) =>
        db.query(
          `CREATE type::record('knowledge_fact', $rid) CONTENT {
              entityId: type::record('knowledge_entity', $eid), predicate: 'queue', object: $object,
              confidence: 0.9, validFrom: $at, recordedAt: $at, status: 'active',
              source: { vertical: 'rent' } }`,
          { rid, eid: ENT, object, at },
        );
      await make('md_m_old', 'redis', m1);
      await make('md_m_new', 'nats', m2);
      await db.query(
        `UPDATE type::record('knowledge_fact', 'md_m_old') SET status = 'superseded',
            retractionReason = 'superseded', retractedBy = 'system', validUntil = $m2,
            supersededBy = type::record('knowledge_fact', 'md_m_new')`,
        { m2 },
      );
    });
    const diff = f.app.get(MemoryDiffService);
    const scopes = ['brain:read' as const, 'brain:read_pii' as const];
    const both = await diff.diff(
      f.companyId,
      { from: m1.toISOString(), to: m3.toISOString(), predicates: ['queue'] },
      scopes,
    );
    expect(both.changedFacts.map((c) => [c.factId, c.after?.object])).toEqual([
      ['knowledge_fact:md_m_old', 'nats'],
    ]);
    expect(both.createdFacts.map((c) => c.factId)).toEqual(['knowledge_fact:md_m_new']);
    // Before the winner was recorded, nothing had changed yet.
    const before = await diff.diff(
      f.companyId,
      { from: m1.toISOString(), to: m2.toISOString(), predicates: ['queue'] },
      scopes,
    );
    expect(before.changedFacts).toEqual([]);
    expect(before.createdFacts.map((c) => c.factId)).toEqual(['knowledge_fact:md_m_old']);
  });

  it('window before any activity returns empty buckets', async () => {
    const diff = f.app.get(MemoryDiffService);
    const out = await diff.diff(
      f.companyId,
      {
        from: new Date('2025-01-01T00:00:00Z').toISOString(),
        to: new Date('2025-12-31T00:00:00Z').toISOString(),
      },
      ['brain:read', 'brain:read_pii'],
    );
    expect(out.createdFacts).toHaveLength(0);
    expect(out.retractedFacts).toHaveLength(0);
    expect(out.changedFacts).toHaveLength(0);
    expect(out.newEntities).toHaveLength(0);
  });

  it('rejects from >= to', async () => {
    const diff = f.app.get(MemoryDiffService);
    await expect(
      diff.diff(
        f.companyId,
        {
          from: T2.toISOString(),
          to: T1.toISOString(),
        },
        ['brain:read', 'brain:read_pii'],
      ),
    ).rejects.toThrow(/strictly before/);
  });

  it('scopes by predicates: tier-only excludes tag activity', async () => {
    const diff = f.app.get(MemoryDiffService);
    const out = await diff.diff(
      f.companyId,
      {
        from: T1.toISOString(),
        to: T3.toISOString(),
        predicates: ['tier'],
      },
      ['brain:read', 'brain:read_pii'],
    );
    expect(out.createdFacts.map((f) => f.factId)).toEqual(['knowledge_fact:md_t2_replacement']);
    expect(out.retractedFacts).toHaveLength(0);
    expect(out.changedFacts).toHaveLength(0);
  });

  it('gates PII-predicate facts for a caller without brain:read_pii', async () => {
    const surreal = f.app.get(SurrealService);
    await surreal.withCompany(f.companyId, async (raw) => {
      const db = retryingQueries(raw);
      await db.query(
        `CREATE type::record('knowledge_fact', $rid) CONTENT {
            entityId: type::record('knowledge_entity', $eid),
            predicate: 'address',
            object: $obj,
            confidence: 0.95,
            validFrom: $vf,
            recordedAt: $ra,
            status: 'active',
            source: { vertical: 'rent' }
         }`,
        {
          rid: 'md_pii_1',
          eid: ENT,
          obj: '42 Secret Lane',
          vf: T1,
          ra: T1,
        },
      );
    });

    const diff = f.app.get(MemoryDiffService);
    const window = { from: T0.toISOString(), to: T3.toISOString() };

    // With read_pii the address is visible.
    const privileged = await diff.diff(f.companyId, window, ['brain:read', 'brain:read_pii']);
    expect(privileged.createdFacts.some((fa) => fa.object === '42 Secret Lane')).toBe(true);

    // Without read_pii the PII-predicate fact never enters the result —
    // the DB-level fence is inert for the system user, so the JS gate is
    // the only thing standing between brain:read and the raw address.
    const restricted = await diff.diff(f.companyId, window, ['brain:read']);
    expect(restricted.createdFacts.some((fa) => fa.predicate === 'address')).toBe(false);
    expect(JSON.stringify(restricted)).not.toContain('42 Secret Lane');
  });
});
