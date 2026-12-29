import type { Surreal } from 'surrealdb';
import type { RetractFactDto } from './dto/retract.dto';

/**
 * Withdraw the root, its derived closure and their votes together. A
 * corroborates pointer can also mean a restatement. Only retain origins
 * already counted and backed by a live independent witness in this slice.
 * Use the entity index for each distinct affected incumbent.
 */
export async function withdrawWithSupport(
  db: Surreal,
  { rid, dto, now }: { rid: string; dto: RetractFactDto; now: Date },
): Promise<string[]> {
  const [rows] = await db.query<[unknown[]]>(
    `IF type::record('knowledge_fact', $rid).id IS NOT NONE AND type::record('knowledge_fact', $rid).retractedAt IS NONE {
        LET $root = type::record('knowledge_fact', $rid);
        LET $children = fn::cascade_retract([$root], $reason, $now);
        UPDATE $root SET status = 'retracted', retractedAt = $now,
          retractedBy = $by, retractionReason = $reason, validUntil = validUntil ?? $now;
        LET $removed = array::append($children, $root);
        LET $targets = SELECT VALUE corroborates FROM $removed
          WHERE corroborates IS NOT NONE
            AND [entityId, userId, runId, runAgent] =
                [corroborates.entityId, corroborates.userId, corroborates.runId, corroborates.runAgent];
        FOR $target IN array::distinct($targets) {
          LET $prior = $target.corroboration.originKeys ?? [];
          IF array::len($prior) > 0 {
            LET $entity = $target.entityId;
            LET $owner = [$target.userId, $target.runId, $target.runAgent];
            LET $own = fn::origin_key_of($target.source);
            LET $live = SELECT fn::origin_key_of(source) AS origin,
                               fn::source_key_of(source) AS recorder
              FROM knowledge_fact WHERE entityId = $entity AND corroborates = $target
              AND [userId, runId, runAgent] = $owner
              AND status = 'corroborating' AND retractedAt IS NONE AND staleAt IS NONE
              AND array::len(derivedFrom ?? []) = 0
              AND fn::origin_key_of(source) != $own AND fn::origin_key_of(source) IN $prior;
            LET $origins = array::distinct($live.origin);
            UPDATE $target SET corroboration.count = array::len($origins),
              corroboration.originKeys = $origins,
              corroboration.sourceKeys = array::distinct($live.recorder);
          };
        };
        RETURN $children;
      } ELSE { RETURN []; };`,
    { rid, reason: dto.reason, by: dto.retractedBy.source, now },
  );
  return ((rows as unknown[]) ?? []).map((r) => String(r));
}
