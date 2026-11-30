/**
 * #1002 step 6 replaced private helper copies with shared ones. Each block
 * keeps the removed copy verbatim as the reference and checks the shared
 * helper answers the same on every input shape the callers see: strings,
 * Dates (valid and not), numbers, null/undefined, and the driver's own
 * DateTime. A shared helper that drifts from a copy it replaced fails here.
 */
import { DateTime } from 'surrealdb';
import { idTailOf, externalRefKey, scopedRefKey } from '../src/common/record-ref';
import { redactPii, redactPiiWithReport } from '../src/common/pii-redaction';
import { isoInstant, isoOrNow, isoOrNull, isoString } from '../src/common/surreal-date';
import { cosineOrNull, cosineSimilarity } from '../src/common/vector-math';
import * as ingestUtils from '../src/ingest/ingest-utils';

const DATE_INPUTS: unknown[] = [
  null,
  undefined,
  '',
  '2026-11-30T10:20:30.123Z',
  '2026-11-30',
  '2026-11-30 10:20:30',
  'not a date',
  new Date('2026-11-30T10:20:30.123Z'),
  new Date(Number.NaN),
  0,
  1_764_498_030_123,
  Number.NaN,
  new DateTime(new Date('2026-11-30T10:20:30.123Z')),
  true,
  {},
];

/** Same outcome: equal value, or both threw the same error class. */
function outcome(fn: () => unknown): unknown {
  try {
    return { value: fn() };
  } catch (e) {
    return { threw: (e as Error).constructor.name };
  }
}

describe('isoString replaces the communities and strategy-memory toIso', () => {
  // community.service.ts and strategy-memory.service.ts, identical copies.
  function removed(v: unknown): string {
    if (v == null) return '';
    if (v instanceof Date) return v.toISOString();
    if (typeof v === 'string') return v;
    if (typeof (v as { toDate?: () => Date }).toDate === 'function') {
      return (v as { toDate: () => Date }).toDate().toISOString();
    }
    return String(v);
  }

  it.each(DATE_INPUTS.map((v) => [v]))('agrees on %p', (v) => {
    expect(outcome(() => isoString(v))).toEqual(outcome(() => removed(v)));
  });
});

describe('isoOrNull replaces the source-inspect, source-run-history and evidence-grant copies', () => {
  // source-inspect.service.ts and source-run-history.service.ts, identical.
  function removedSource(v: unknown): string | null {
    if (v === null || v === undefined) return null;
    const d = new Date(v as string | number | Date);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  // evidence-grant.service.ts (typed string | Date | null | undefined).
  function removedGrant(value: string | Date | null | undefined): string | null {
    if (value == null) return null;
    const d = value instanceof Date ? value : new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  it.each(DATE_INPUTS.map((v) => [v]))('agrees with the source-plane copy on %p', (v) => {
    expect(outcome(() => isoOrNull(v))).toEqual(outcome(() => removedSource(v)));
  });

  const grantInputs = DATE_INPUTS.filter(
    (v) => v == null || typeof v === 'string' || v instanceof Date || v instanceof DateTime,
  );
  it.each(grantInputs.map((v) => [v]))('agrees with the evidence-grant copy on %p', (v) => {
    expect(outcome(() => isoOrNull(v))).toEqual(
      outcome(() => removedGrant(v as string | Date | null | undefined)),
    );
  });
});

describe('isoOrNow replaces the source-doors and records-door toIso', () => {
  // source-doors.service.ts and records-door.service.ts, identical.
  function removed(v: string | undefined): string {
    if (v) {
      const d = new Date(v);
      if (!Number.isNaN(d.getTime())) return d.toISOString();
    }
    return new Date().toISOString();
  }

  beforeAll(() => jest.useFakeTimers({ now: new Date('2026-12-01T00:00:00.000Z') }));
  afterAll(() => jest.useRealTimers());

  const inputs = [undefined, '', '2026-11-30T10:20:30.123Z', '2026-11-30', 'garbage'];
  it.each(inputs.map((v) => [v]))('agrees on %p', (v) => {
    expect(isoOrNow(v)).toBe(removed(v));
  });
});

describe('isoInstant replaces the episodes, user-profile and memory-decisions copies', () => {
  // episodes.controller.ts, user-profile.service.ts, memory-decisions-read.service.ts.
  function removed(v: Date | string | number): string {
    return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
  }
  // episode-subscription.service.ts (inline arrow).
  function removedInline(v: Date | string): string {
    return new Date(v as string).toISOString();
  }

  const inputs = DATE_INPUTS.filter(
    (v) => typeof v === 'string' || typeof v === 'number' || v instanceof Date,
  ) as Array<Date | string | number>;
  it.each(inputs.map((v) => [v]))('agrees on %p, throwing where the copies threw', (v) => {
    expect(outcome(() => isoInstant(v))).toEqual(outcome(() => removed(v)));
    if (typeof v !== 'number') {
      expect(outcome(() => isoInstant(v))).toEqual(outcome(() => removedInline(v)));
    }
  });
});

describe('cosineOrNull replaces the dreams corroboration cosine', () => {
  // corroborate.service.ts, before #1002.
  function removed(a: number[], b: number[]): number {
    if (!a?.length || !b?.length || a.length !== b.length) return -1;
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < a.length; i++) {
      const ai = a[i]!;
      const bi = b[i]!;
      dot += ai * bi;
      na += ai * ai;
      nb += bi * bi;
    }
    if (na === 0 || nb === 0) return -1;
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
  }
  /** What corroborate.service.ts now computes. */
  function now(a: number[], b: number[]): number {
    if (!a?.length || !b?.length) return -1;
    return cosineOrNull(a, b) ?? -1;
  }

  // A fixed-seed generator, so a failure reproduces.
  let seed = 1002;
  const rand = (): number => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648 - 0.5;
  };
  const vec = (n: number): number[] => Array.from({ length: n }, rand);

  it('is bit-identical on random vectors', () => {
    for (let i = 0; i < 200; i++) {
      const a = vec(64);
      const b = vec(64);
      expect(Object.is(now(a, b), removed(a, b))).toBe(true);
    }
  });

  it.each([
    ['orthogonal', [1, 0], [0, 1]],
    ['opposite', [1, 2], [-1, -2]],
    ['identical', [0.3, 0.4], [0.3, 0.4]],
    ['zero vector', [0, 0], [1, 1]],
    ['empty', [], [1]],
    ['width mismatch', [1, 2, 3], [1, 2]],
  ])('agrees on %s', (_name, a, b) => {
    expect(Object.is(now(a, b), removed(a, b))).toBe(true);
  });

  it('agrees on a missing embedding', () => {
    const missing = undefined as unknown as number[];
    expect(now(missing, [1])).toBe(removed(missing, [1]));
  });

  it('leaves cosineSimilarity unchanged: 0 wherever cosineOrNull says null', () => {
    expect(cosineSimilarity([], [1])).toBe(0);
    expect(cosineSimilarity([1, 2], [1])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
    expect(cosineSimilarity([1, 1], [1, 1], 0)).toBe(0);
    const a = vec(32);
    const b = vec(32);
    expect(cosineSimilarity(a, b)).toBe(cosineOrNull(a, b));
  });
});

describe('ingest-utils re-exports the helpers that moved to common/', () => {
  it('is the same function, not a copy', () => {
    expect(ingestUtils.idTailOf).toBe(idTailOf);
    expect(ingestUtils.externalRefKey).toBe(externalRefKey);
    expect(ingestUtils.scopedRefKey).toBe(scopedRefKey);
    expect(ingestUtils.redactPii).toBe(redactPii);
    expect(ingestUtils.redactPiiWithReport).toBe(redactPiiWithReport);
  });
});
