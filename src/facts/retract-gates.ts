import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { actingRun } from '../auth/acting-run';
import { visibleUnderRun, type RunScopedRow } from '../auth/run-scope';

/**
 * Predicate-class allowlist that requires `brain:admin` for retract,
 * not just `brain:write`. Retracting a fact in any of these classes
 * cascades — `billing_event` rows reach downstream invoicing audits,
 * `human_declared` rows represent operator-attested ground truth, and
 * anything emitted by `source.kind === 'legal'` is regulator-visible.
 * A leaked write-only key shouldn't be able to delete-by-cascade
 * across those surfaces.
 */
export const RETRACT_ADMIN_PREDICATES = new Set<string>(['billing_event', 'human_declared']);

export function retractRequiresAdmin(fact: { predicate?: unknown; source?: unknown }): boolean {
  const predicate = typeof fact.predicate === 'string' ? fact.predicate : '';
  if (RETRACT_ADMIN_PREDICATES.has(predicate)) return true;
  const source = fact.source as { kind?: unknown } | undefined;
  if (source && typeof source.kind === 'string' && source.kind === 'legal') {
    return true;
  }
  return false;
}

/**
 * The run fence on retract (#1043): a run's fact is a 404 to anyone not
 * acting in that run (as on every read), and a caller acting in a run
 * retracts only that run's own facts — scratch work never mutates
 * durable memory; its findings reach it only by promotion.
 */
export function assertRetractableInRun(row: RunScopedRow, factId: string): void {
  const run = actingRun();
  if (!visibleUnderRun(row, run)) throw new NotFoundException(`Fact ${factId} not found`);
  if (run && row.runId !== run.runId) {
    throw new ForbiddenException(
      "a call acting in a run retracts only that run's facts; promote a finding to change durable memory",
    );
  }
}
