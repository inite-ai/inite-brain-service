/**
 * Pure read-path helpers extracted from EntitiesService.
 *
 * These functions carry no DB handle and no I/O — they are the
 * deterministic logic that used to live inline inside the
 * `withScopedCompany` closures (entity-id normalisation, the PII scope
 * gate, and the bitemporal "active fact" WHERE-clause builder). Pulling
 * them out makes the rules unit-testable without a live SurrealDB, and
 * removes the copy-paste of the bitemporal clause set between
 * `getProfile` and `freshnessWatermark`.
 */
import { PREDICATE_POLICIES } from '../ai/predicate-policy';
import { BrainScope } from '../auth/api-key.types';
import { principalScopeTags, scopeFenceActive, visibleUnderScope } from '../auth/scope-visibility';
import { visibleUnderRun, type RunScopedRow } from '../auth/run-scope';
import { actingRun } from '../auth/acting-run';

/**
 * Split a raw entity reference into the bare record id and the full
 * `table:id` form. Accepts either `knowledge_entity:foo` or bare `foo`
 * and is idempotent — passing an already-prefixed id does not double it.
 */
export function normalizeEntityId(raw: string): { id: string; full: string } {
  const id = raw.startsWith('knowledge_entity:') ? raw.slice('knowledge_entity:'.length) : raw;
  return { id, full: `knowledge_entity:${id}` };
}

/**
 * DB-side equivalent of the row filter's predicate scope gate
 * (makeRowPolicyFilter) for the watermark probe, which never
 * materialises rows: the set of known predicates the caller may NOT
 * see, pushed into a `predicate NOT IN $blocked` clause. Derived from
 * the same seed policy table so the two gates stay in lockstep for
 * CORE predicates — a predicate is blocked here iff it is invisible
 * there. Known limitation: tenant-authored registry predicates with
 * requiresScope are not in this static list, so they influence the
 * watermark timestamps (never row content — the row surfaces apply the
 * registry-aware filter).
 */
export function blockedPredicates(scopes: BrainScope[]): string[] {
  return Object.entries(PREDICATE_POLICIES)
    .filter(([, p]) => p.requiresScope && !scopes.includes(p.requiresScope))
    .map(([predicate]) => predicate);
}

/**
 * Bitemporal "active fact" predicates for a `knowledge_fact` read.
 *
 * Without `asOf`, "active" means the full believed-and-valid-now
 * closure — the same set search's where-builder applies. The previous
 * `retractedAt IS NONE`-only shape leaked three classes of rows into
 * profile/summarize/why surfaces: naturally-superseded facts (a
 * supersede sets NO retractedAt — migration 0014 convention), expired
 * facts (validUntil in the past), and compacted skeletons. Two
 * consumers had grown local JS re-filters to patch around it; raw
 * profile consumers got the leak. The future-gap supersede rule is
 * mirrored from where-builder: a superseded fact whose interval still
 * covers now (its successor is future-dated) IS the current value.
 *
 * With `asOf`, it is VALID TIME ONLY — not yet retracted as of then, and
 * valid across the event-time window — byte-for-byte the closure search's
 * where-builder applies. `recordedAt` is deliberately NOT bounded here:
 * the documented per-surface contract (docs/bitemporal-semantics.md,
 * docs/agents-using-brain.md) promises the profile the same `asOf` closure as search, and
 * bounding knowledge time made a BACKDATED fact appear in search and
 * vanish from the profile for the very same `asOf` (round-2 review F11).
 * Knowledge time keeps its own parameter — `recordedAt` below.
 *
 * With `recordedAt` (transaction-time travel), the closure replays what
 * the graph BELIEVED at tx-time T: recorded by T, not yet retracted as
 * of T, and — since a supersede has no timestamp of its own — a fact
 * whose successor was recorded after T counts as still believed active,
 * with its validity window read from the pre-supersede snapshot
 * (`priorValidUntil`, written by fn::resolve_fact since migration 0021).
 * The validity window is evaluated at `asOf` when given, else at T
 * itself (belief at T about the world at T). Known approximation: an
 * explicit retract mutates `validUntil` in place with no snapshot, so a
 * fact retracted after T keeps the retract-written window rather than
 * the exact one believed at T.
 *
 * 'corroborating' rows (migration 0047) are audit records of a second
 * claim — the incumbent (which carries the corroboration counter) is
 * the fact to surface; all branches hide the duplicates. 'compacted'
 * skeletons are hidden in all branches, matching where-builder.
 *
 * Returns only the bitemporal clauses + their params; callers prepend the
 * `entityId = …` clause and its `$rid` param.
 */
export function activeFactWhere(
  asOf: Date | null,
  recordedAt?: Date | null,
): {
  clauses: string[];
  params: Record<string, unknown>;
} {
  if (recordedAt) {
    const evalAt = asOf ?? recordedAt;
    return {
      clauses: [
        `recordedAt <= $txAt`,
        `(retractedAt IS NONE OR retractedAt > $txAt)`,
        `validFrom <= $evalAt`,
        // Supersede-aware window: a successor recorded after T had not
        // happened yet at T — the fact was believed active with its
        // priorValidUntil window. Once the successor is recorded (<= T),
        // the supersede-written validUntil applies; this doubles as the
        // future-gap rule (a superseded fact whose window still covers
        // the evaluation moment IS the value believed then).
        `((supersededBy IS NOT NONE AND supersededBy.recordedAt > $txAt` +
          ` AND (priorValidUntil IS NONE OR priorValidUntil > $evalAt))` +
          ` OR ((supersededBy IS NONE OR supersededBy.recordedAt <= $txAt)` +
          ` AND (validUntil IS NONE OR validUntil > $evalAt)))`,
        `status != 'compacted'`,
        `status != 'corroborating'`,
      ],
      params: { txAt: recordedAt, evalAt },
    };
  }
  if (asOf) {
    return {
      clauses: [
        `(retractedAt IS NONE OR retractedAt > $asOf)`,
        `validFrom <= $asOf`,
        `(validUntil IS NONE OR validUntil > $asOf)`,
        `status != 'compacted'`,
        `status != 'corroborating'`,
      ],
      params: { asOf },
    };
  }
  return {
    clauses: [
      `retractedAt IS NONE`,
      `validFrom <= time::now()`,
      `(validUntil IS NONE OR validUntil > time::now())`,
      `status != 'compacted'`,
      `status != 'corroborating'`,
      `(status != 'superseded' OR validUntil > time::now())`,
    ],
    params: {},
  };
}

/**
 * Whether the entity ROW itself (its name, type, externalRefs) is visible
 * to the reader the userId fence resolved: a personal entity (userId
 * set, migration 0055) only to that user, and — with the scope-tag fence
 * on — a scope-tagged entity only to a principal holding its tags. The
 * fact fences already kept another user's facts out of the profile and
 * timeline; the entity row read by id did not, so another user's
 * personal entity answered with its name and externalRefs.
 */
export function entityRowVisible(
  entity: { userId?: unknown; scope?: unknown } & RunScopedRow,
  readerUserId: string | undefined,
): boolean {
  const owner = typeof entity.userId === 'string' && entity.userId !== '' ? entity.userId : null;
  if (owner !== null && owner !== readerUserId) return false;
  // Run scope (#1043): a run's entity is invisible outside the run.
  if (!visibleUnderRun(entity, actingRun())) return false;
  if (!scopeFenceActive() || !Array.isArray(entity.scope)) return true;
  return visibleUnderScope(entity.scope.map(String), principalScopeTags());
}
