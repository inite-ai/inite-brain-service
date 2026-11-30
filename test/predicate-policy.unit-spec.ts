/**
 * #1002: the seed predicate-policy lookup moved from the red-zone
 * src/ingest/conflict-resolver.ts to src/ai/predicate-policy.ts. The old
 * module re-exports it, so both paths must hand out the very same bindings.
 */
import * as moved from '../src/ai/predicate-policy';
import * as resolver from '../src/ingest/conflict-resolver';
import { CORE_PREDICATES } from '../src/ai/predicate-registry-internals/core-seed';

describe('predicate-policy', () => {
  it('conflict-resolver re-exports the moved bindings unchanged', () => {
    expect(resolver.policyFor).toBe(moved.policyFor);
    expect(resolver.PREDICATE_POLICIES).toBe(moved.PREDICATE_POLICIES);
    expect(resolver.DEFAULT_POLICY).toBe(moved.DEFAULT_POLICY);
  });

  it('a seed predicate reads its seed policy, an unknown one the default', () => {
    const seed = CORE_PREDICATES[0];
    expect(seed).toBeDefined();
    expect(moved.policyFor(seed!.predicateId)).toEqual(moved.PREDICATE_POLICIES[seed!.predicateId]);
    expect(moved.policyFor('no_such_predicate_1002')).toBe(moved.DEFAULT_POLICY);
  });
});
