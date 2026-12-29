import type { Surreal } from 'surrealdb';
import { distillTakerCondition, experienceReadFence } from '../auth/experience-scope';

export function requiresRoots(role = '') {
  return role.startsWith('ev1.');
}

interface Evidence {
  id: unknown;
  userId?: string;
  verifiedRef?: string;
  agentRole?: string;
  outcome?: string;
}

interface Lesson {
  userId?: string | null;
  agentRole?: string;
  sourceExperienceIds?: unknown[];
  textExperienceIds?: unknown[];
  nContradict?: number;
}

// A task key, retry id, strategy or summary is never a primary source.
// Each root is a product-local pseudonymous source or a full UTC day.
function root(e: Evidence | undefined, role: string) {
  if (
    !e ||
    typeof e.userId === 'string' ||
    e.agentRole !== role ||
    !e.verifiedRef ||
    !['success', 'failure'].includes(e.outcome ?? '')
  )
    return;
  if (!/^ev1[.][sd][.][a-f0-9]{32}$/.test(role)) return;
  const prefix = role.replaceAll('.', ':') + ':';
  if (!e.verifiedRef.startsWith(prefix)) return;
  const day = e.verifiedRef.slice(prefix.length);
  if (role.startsWith('ev1.s.')) return /^[a-f0-9]{32}$/.test(day) ? day : undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
  const stamp = Date.parse(day!);
  if (
    Number.isFinite(stamp) &&
    stamp + 86400000 <= Date.now() &&
    new Date(stamp).toISOString().startsWith(day!)
  )
    return day;
}

export function independent(lesson: Lesson, evidence: Map<string, Evidence>, vote?: string) {
  const role = lesson.agentRole ?? '';
  const roots = new Set<string>();
  if (lesson.nContradict || !lesson.textExperienceIds?.length) return false;
  for (const id of lesson.sourceExperienceIds ?? []) {
    const key = root(evidence.get(String(id)), role);
    if (!key) return false;
    roots.add(key);
  }
  if (roots.size < 2) return false;
  // Every record that contributed to the wording must remain eligible.
  for (const id of lesson.textExperienceIds) {
    const key = root(evidence.get(String(id)), role);
    if (!key) return false;
    roots.add(key);
  }
  if (vote === undefined) return true;
  const fresh = root(evidence.get(vote), role);
  return !!fresh && !roots.has(fresh);
}

export async function supported<T extends Lesson>(db: Surreal, rows: T[], vote?: unknown) {
  // A legacy lesson can mix human and machine inputs. Check every contributor,
  // projecting only eligible ids under the tenant's distillation fence.
  const legacy = rows.filter((r) => !r.userId && !requiresRoots(r.agentRole));
  if (legacy.length) {
    const lineage = (r: Lesson) => [
      ...(r.sourceExperienceIds ?? []),
      ...(r.textExperienceIds ?? []),
    ];
    const fence = distillTakerCondition(undefined);
    const [authors] = await db.query<[unknown[]]>(
      `SELECT VALUE id FROM $ids WHERE ${fence.clause} AND userId IS NOT NONE`,
      { ids: legacy.flatMap(lineage), ...fence.params },
    );
    const eligible = new Set((authors ?? []).map(String));
    rows = rows.filter(
      (r) =>
        !!r.userId ||
        requiresRoots(r.agentRole) ||
        (!!r.sourceExperienceIds?.length &&
          !!r.textExperienceIds?.length &&
          lineage(r).every((id) => eligible.has(String(id)))),
    );
  }
  const protectedRows = rows.filter((r) => requiresRoots(r.agentRole));
  if (!protectedRows.length) return rows;
  const ids = protectedRows.flatMap((r) => [
    ...(r.sourceExperienceIds ?? []),
    ...(r.textExperienceIds ?? []),
  ]);
  if (vote) ids.push(vote);
  const fence = experienceReadFence();
  const [data] = await db.query<[Evidence[]]>(
    `SELECT id, userId, agentRole, verifiedRef, outcome FROM $ids WHERE ${fence.clause}
      AND share='tenant' AND verifiedBy='checker'`,
    { ids, ...fence.params },
  );
  const byId = new Map((data ?? []).map((r) => [String(r.id), r]));
  return rows.filter(
    (r) => !requiresRoots(r.agentRole) || independent(r, byId, vote ? String(vote) : undefined),
  );
}
