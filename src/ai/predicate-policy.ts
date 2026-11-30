/**
 * Seed predicate policies: the non-tenant-aware `policyFor` lookup and the
 * PREDICATE_POLICIES table, both derived from the CORE_PREDICATES seed.
 *
 * Extracted from src/ingest/conflict-resolver.ts (#1002), which re-exports
 * everything here unchanged: policy/ (row filter, meta union) and a dozen
 * read-side modules need only this pure lookup, not the conflict-resolution
 * file. The semantics classes are documented in conflict-resolver.ts.
 */

import { CORE_PREDICATES } from './predicate-registry-internals/core-seed';
import { type PiiClass, withClassScope } from './predicate-registry-internals/types';
import type { EvidenceCapability } from '../synthesize/synthesize.types';

export type Semantics = 'append_only' | 'single_active' | 'bitemporal';

export interface PredicatePolicy {
  semantics: Semantics;
  decayHalfLifeDays: number | null; // null = never decay
  piiClass: PiiClass;
  requiresScope?: 'brain:read_pii';
  /**
   * 0113 (FOVEA_EVIDENCE_CAPABILITY): the evidence capability claims
   * under this predicate REQUIRE to verify. Absent = 'text' =
   * unconstrained — every CORE seed predicate carries no value (all
   * text); only tenant registry rows (knowledge_predicate column) set
   * it. Consumed by the verdict-side evidence-capability gate.
   */
  requiredEvidenceCapability?: EvidenceCapability;
}

export const DEFAULT_POLICY: PredicatePolicy = {
  // W3 (audit 2026-08 #2): unknown predicate = open-vocabulary coinage →
  // append_only, mirroring DEFAULT_FALLBACK in the tenant registry
  // (predicate-registry-internals/types.ts) so display-only consumers
  // report the same semantics the write path applies.
  semantics: 'append_only',
  decayHalfLifeDays: 60,
  piiClass: 'none',
};

/** The read scope a seed predicate needs: its own, else its class's (#909). */
function scopeOf(p: { piiClass: string; requiresScope?: string }): {
  requiresScope?: 'brain:read_pii';
} {
  const scope = withClassScope(p).requiresScope;
  return scope ? { requiresScope: scope as 'brain:read_pii' } : {};
}

/**
 * Legacy non-tenant-aware policy lookup, kept for display-only consumers
 * (search result enrichment, artifact rendering, admin UI). The runtime
 * source of truth is the per-tenant `knowledge_predicate` registry via
 * PredicateRegistryService. This function falls back to the JS seed
 * (CORE_PREDICATES) so consumers that don't have a companyId in hand
 * still get sane defaults — they just won't see tenant-added predicates.
 *
 * Hot ingest / extraction paths SHOULD use PredicateRegistryService
 * .policyFor(companyId, predicate) instead.
 */
export function policyFor(predicate: string): PredicatePolicy {
  const seed = CORE_PREDICATES.find((p) => p.predicateId === predicate);
  if (!seed) return DEFAULT_POLICY;
  return {
    semantics: seed.semantics,
    decayHalfLifeDays: seed.decayHalfLifeDays,
    piiClass: seed.piiClass,
    ...scopeOf(seed),
    // 0113: no CORE seed sets it (all text) — threaded for shape parity
    // with the registry rows so a future seed value is not silently lost.
    ...(seed.requiredEvidenceCapability
      ? { requiredEvidenceCapability: seed.requiredEvidenceCapability }
      : {}),
  };
}

/**
 * Re-exported alias of the JS seed table for legacy consumers (e.g.
 * entities.service that iterates known predicates for display). The
 * canonical, tenant-aware list comes from
 * PredicateRegistryService.getSnapshot().
 */
export const PREDICATE_POLICIES: Record<string, PredicatePolicy> = Object.fromEntries(
  CORE_PREDICATES.map((p) => [
    p.predicateId,
    {
      semantics: p.semantics,
      decayHalfLifeDays: p.decayHalfLifeDays,
      piiClass: p.piiClass,
      ...scopeOf(p),
      ...(p.requiredEvidenceCapability
        ? { requiredEvidenceCapability: p.requiredEvidenceCapability }
        : {}),
    } as PredicatePolicy,
  ]),
);
