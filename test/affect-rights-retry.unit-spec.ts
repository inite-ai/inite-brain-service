import { AffectPlaneService, affectStatementHash } from '../src/affect/affect-plane.service';
import type { SurrealService } from '../src/db/surreal.service';
import type { PredicateRegistryService } from '../src/ai/predicate-registry.service';
import type { ConsentService } from '../src/affect/consent.service';

/**
 * #1019: a contest (and an erase) answered 500 when SurrealDB said
 * "Transaction conflict: Resource busy. This transaction can be retried".
 * Each statement of the rights writes is retried on that conflict — and only
 * on it — so the contest row is written once and the erase completes.
 */

const BUSY = 'Transaction conflict: Resource busy. This transaction can be retried';
const OBS = 'affect_observation:o1';

interface Call {
  sql: string;
  params: Record<string, unknown> | undefined;
}

/** A tenant connection that fails the first statement matching `failOn` once. */
function fakeDb(failOn: string, error: Error) {
  const calls: Call[] = [];
  let failed = false;
  const db = {
    calls,
    query(sql: string, params?: Record<string, unknown>): Promise<unknown[]> {
      calls.push({ sql, params });
      if (!failed && sql.includes(failOn)) {
        failed = true;
        return Promise.reject(error);
      }
      if (sql.includes('FROM semantic_belief')) return Promise.resolve([[]]);
      if (sql.includes('FROM affect_observation') && sql.trim().startsWith('SELECT')) {
        return Promise.resolve([[{ id: OBS, quote: 'I feel  Tired', confidence: 0.8 }]]);
      }
      if (sql.includes('DELETE $obs')) return Promise.resolve([null, [{ id: OBS }]]);
      if (sql.includes('DELETE $risks')) return Promise.resolve([null, []]);
      return Promise.resolve([[]]);
    },
  };
  return db;
}

function service(db: ReturnType<typeof fakeDb>): AffectPlaneService {
  const surreal = {
    withCompany: (_c: string, fn: (d: unknown) => Promise<unknown>) => fn(db),
  } as unknown as SurrealService;
  const registry = {
    getSnapshot: () => Promise.resolve({ byId: new Map() }),
    rowPolicyLookup: () => Promise.resolve(() => ({})),
  } as unknown as PredicateRegistryService;
  return new AffectPlaneService(surreal, registry, {} as ConsentService);
}

const creates = (db: ReturnType<typeof fakeDb>) =>
  db.calls.filter((c) => c.sql.startsWith('CREATE affect_contest'));

describe('affect rights retry a SurrealDB transaction conflict (#1019)', () => {
  it('contest: the conflict is retried, the contest row written once, the inference erased', async () => {
    const db = fakeDb('CREATE affect_contest', new Error(BUSY));
    const res = await service(db).contest({ companyId: 'c1', userId: 'u1', id: OBS });

    expect(res).toEqual({
      contested: OBS,
      erased: {
        userId: 'u1',
        scope: 'inferred',
        factsDeleted: 0,
        beliefsDeleted: 0,
        derivedDeleted: 0,
        observationsDeleted: 1,
        riskSignalsDeleted: 0,
      },
    });
    // One rejected attempt, one committed: the row is not written twice.
    expect(creates(db)).toHaveLength(2);
    expect(creates(db)[1]!.params).toEqual({ u: 'u1', h: affectStatementHash('i feel tired') });
    expect(db.calls.filter((c) => c.sql === 'DELETE $id')).toHaveLength(1);
  });

  it('contest: a conflict on the erase step retries that step, not the contest row', async () => {
    const db = fakeDb('DELETE $id', new Error(BUSY));
    await service(db).contest({ companyId: 'c1', userId: 'u1', id: OBS });
    expect(creates(db)).toHaveLength(1);
    expect(db.calls.filter((c) => c.sql === 'DELETE $id')).toHaveLength(2);
  });

  it('contest: a non-retryable error is not retried', async () => {
    const db = fakeDb('CREATE affect_contest', new Error('Found field statementHash: bad type'));
    await expect(service(db).contest({ companyId: 'c1', userId: 'u1', id: OBS })).rejects.toThrow(
      'bad type',
    );
    expect(creates(db)).toHaveLength(1);
    expect(db.calls.some((c) => c.sql === 'DELETE $id')).toBe(false);
  });

  it('erase: a conflict on a step is retried and the erase completes', async () => {
    const db = fakeDb('DELETE $obs', new Error(BUSY));
    const res = await service(db).erase({ companyId: 'c1', userId: 'u1', scope: 'all' });
    expect(res.observationsDeleted).toBe(1);
    expect(res.riskSignalsDeleted).toBe(0);
    expect(db.calls.filter((c) => c.sql.includes('DELETE $obs'))).toHaveLength(2);
    expect(db.calls.filter((c) => c.sql.includes('DELETE $risks'))).toHaveLength(1);
  });

  it('erase: a non-retryable error is not retried', async () => {
    const db = fakeDb('DELETE $obs', new Error('Parse error: unexpected token'));
    await expect(
      service(db).erase({ companyId: 'c1', userId: 'u1', scope: 'all' }),
    ).rejects.toThrow('Parse error');
    expect(db.calls.filter((c) => c.sql.includes('DELETE $obs'))).toHaveLength(1);
    expect(db.calls.some((c) => c.sql.includes('DELETE $risks'))).toBe(false);
  });
});
