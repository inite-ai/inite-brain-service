import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Surreal, StringRecordId } from 'surrealdb';
import OpenAI from 'openai';
import {
  chatCallParams,
  offlineServiceTier,
  chatModel,
  createOpenAiClient,
} from '../ai/openai-client';
import { Semaphore } from '../common/semaphore';
import { withGenAiCall } from '../common/gen-ai-observability';
import { MetricsService } from '../metrics/metrics.service';
import { withSpan } from '../common/tracing';
import { envFlagNotDisabled } from '../common/env-validation';
import { derivedVersionFence } from '../episodes/read-pin.service';
import { alreadyJudged, loadPairMemo, pairSignature, recordPairVerdict } from './pair-memo';
import { isoDay, isoString } from '../common/surreal-date';
import { serverModelsRefused } from '../common/model-source';
import { runFence } from '../auth/run-scope';

/**
 * DreamsResolverService — auto-resolve competing fact pairs that
 * have aged past a threshold without human action.
 *
 * Brain's conflict resolver writes facts to status='competing' when
 * two contradicting facts arrive at near-identical confidence (the
 * margin gate doesn't fire). That status keeps both visible to
 * search by design — the operator decides which is true. But pairs
 * that linger for weeks usually mean the operator forgot, not that
 * the data is genuinely ambiguous. This service finds those, asks
 * an LLM to pick the winner using surrounding context, and either:
 *   - marks the loser as superseded with reason='dreams_resolution', or
 *   - leaves both alone and logs an unsure verdict for ops.
 *
 * Bounded by DREAMS_RESOLVE_MAX_PAIRS per run. Min-age gate
 * (DREAMS_RESOLVE_MIN_AGE_DAYS) means freshly created competing
 * pairs aren't auto-resolved before the operator can.
 *
 * Failure modes are explicit. LLM outage on a pair → log + continue.
 * The optimistic update keeps the loser fact intact on any DB error
 * — there is no "partial state" branch.
 */
interface ResolverResolution {
  winnerFactId: string;
  loserFactId: string;
  predicate: string;
  entityId: string;
  winnerObject: string;
  loserObject: string;
}

export interface ResolverResult {
  pairsConsidered: number;
  llmJudgements: number;
  resolutionsApplied: number;
  unsurePairs: number;
  /** Per-resolution detail for the admin UI drill-down. */
  resolutions: ResolverResolution[];
  /** Pairs skipped: the judge already answered this pair and its context (0173). */
  memoSkipped?: number;
}

/** Pairs gathered per judged pair, so memoized `unsure` pairs do not starve the rest. */
const CANDIDATE_OVERFETCH = 4;

interface ResolveTask {
  pair: { a: CompetingFactRow; b: CompetingFactRow };
  ctxFacts: string;
  pairKey: string;
  signature: string;
}

export interface CompetingFactRow {
  id: unknown;
  entityId: unknown;
  predicate: string;
  object: string;
  confidence: number;
  validFrom: string;
  recordedAt: string;
  source: unknown;
  /** The memory slice the fact belongs to — absent for tenant-global. */
  userId?: string | null;
}

/** The contradiction judge's instructions — the server model's and the harness agent's. */
export const RESOLVE_JUDGE_SYSTEM = `You resolve a CONTRADICTION between two facts in a knowledge graph.

Both facts share the same entity and the same predicate but disagree on the object value (e.g. status=active vs status=churned). Decide which is more likely TRUE based on:
- recency (newer fact > older when there's no other signal)
- source trust (human_declared > inbox_extraction > voice_transcript)
- coherence with surrounding context facts about the same entity

Verdict:
- "a_wins": fact A is more likely true; fact B should be marked superseded
- "b_wins": vice versa
- "unsure": evidence does not disambiguate; leave both for human review

Be conservative — pick "unsure" when there's no clear signal. Better to leave a competing pair than to silently drop the wrong one.

Output strictly the JSON shape requested.`;

/** One competing pair as the judge reads it. */
export function resolveJudgeUserContent(
  pair: { a: CompetingFactRow; b: CompetingFactRow },
  ctxFacts: string,
): string {
  return (
    `Entity context:\n${ctxFacts}\n\n` +
    `Fact A: ${pair.a.predicate} = "${pair.a.object}" ` +
    `(confidence=${pair.a.confidence.toFixed(2)}, validFrom=${isoDay(pair.a.validFrom)}, recordedAt=${isoDay(pair.a.recordedAt)})\n` +
    `Fact B: ${pair.b.predicate} = "${pair.b.object}" ` +
    `(confidence=${pair.b.confidence.toFixed(2)}, validFrom=${isoDay(pair.b.validFrom)}, recordedAt=${isoDay(pair.b.recordedAt)})`
  );
}

@Injectable()
export class DreamsResolverService {
  private readonly logger = new Logger(DreamsResolverService.name);
  private readonly openai: OpenAI;
  private readonly enabled: boolean;
  private readonly model: string;
  private readonly minAgeDays: number;
  private readonly maxPairs: number;
  private readonly limiter: Semaphore;

  constructor(
    private readonly configService: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
  ) {
    this.enabled = envFlagNotDisabled(this.configService.get<string>('DREAMS_RESOLVE_ENABLED'));
    this.openai = createOpenAiClient(this.configService) ?? (undefined as unknown as OpenAI);
    this.model = this.configService.get<string>(
      'DREAMS_RESOLVE_MODEL',
      chatModel(this.configService),
    );
    this.minAgeDays = parseInt(
      this.configService.get<string>('DREAMS_RESOLVE_MIN_AGE_DAYS', '7'),
      10,
    );
    this.maxPairs = parseInt(this.configService.get<string>('DREAMS_RESOLVE_MAX_PAIRS', '20'), 10);
    this.limiter = new Semaphore(
      parseInt(this.configService.get<string>('DREAMS_RESOLVE_CONCURRENCY', '4'), 10),
    );
  }

  isEnabled(): boolean {
    // Harness mode: the nightly pass asks nothing — an unsure verdict from
    // a refused call would be memoized and the pair never asked again; the
    // connected agent judges it instead (kind fact_conflict).
    return this.enabled && !!this.openai && !serverModelsRefused();
  }

  /** Configured on, whoever judges (the harness work reads this). */
  configured(): boolean {
    return this.enabled;
  }

  async run(db: Surreal, derivedVersion: string | null = null): Promise<ResolverResult> {
    const result: ResolverResult = {
      pairsConsidered: 0,
      llmJudgements: 0,
      resolutionsApplied: 0,
      unsurePairs: 0,
      resolutions: [],
    };
    if (!this.isEnabled()) return result;

    const pairs = await withSpan(
      'dreams.resolve.find_pairs',
      () => this.findCompetingPairs(db, derivedVersion),
      { 'resolve.min_age_days': this.minAgeDays },
    );
    result.pairsConsidered = pairs.length;
    if (pairs.length === 0) return result;

    // Judge in parallel under the semaphore, apply serially. The old
    // per-iteration await never let the Semaphore hold more than one
    // task, so DREAMS_RESOLVE_CONCURRENCY was a no-op and the nightly
    // leg ran at 1× LLM latency per pair.
    // An `unsure` pair asked again on the same facts and context answers
    // `unsure` again: it is not paid for twice (0173).
    const memo = await loadPairMemo(db, 'resolve');
    const tasks: ResolveTask[] = [];
    for (const pair of pairs) {
      if (tasks.length >= this.maxPairs) break;
      const ctxFacts = await this.fetchEntityContext(
        db,
        { entityId: String(pair.a.entityId), userId: pair.a.userId ?? undefined },
        derivedVersion,
      );
      const pairKey = `${String(pair.a.id)}|${String(pair.b.id)}`;
      const signature = pairSignature(pair.a.object, pair.b.object, ctxFacts);
      if (alreadyJudged(memo, { pairKey, signature })) {
        result.memoSkipped = (result.memoSkipped ?? 0) + 1;
        continue;
      }
      tasks.push({ pair, ctxFacts, pairKey, signature });
    }

    const judged = await Promise.all(
      tasks.map((task) =>
        withSpan('dreams.resolve.judge', () => this.limiter.run(() => this.judge(task))).then(
          (verdict) => ({ task, pair: task.pair, verdict }),
        ),
      ),
    );

    for (const { task, pair, verdict } of judged) {
      result.llmJudgements++;
      if (verdict.kind === 'unsure') {
        result.unsurePairs++;
        await recordPairVerdict(db, {
          kind: 'resolve',
          pairKey: task.pairKey,
          signature: task.signature,
          verdict: 'unsure',
        });
        this.logger.warn(
          // Ids only: the two values are memory content.
          `[dreams.resolve] unsure: entity=${String(pair.a.entityId)} predicate=${pair.a.predicate} a=${String(pair.a.id)} b=${String(pair.b.id)}`,
        );
        continue;
      }
      const loserId = verdict.kind === 'a_wins' ? String(pair.b.id) : String(pair.a.id);
      const winnerId = verdict.kind === 'a_wins' ? String(pair.a.id) : String(pair.b.id);
      const winner = verdict.kind === 'a_wins' ? pair.a : pair.b;
      const loser = verdict.kind === 'a_wins' ? pair.b : pair.a;
      await this.markSuperseded(db, loserId, winnerId);
      result.resolutionsApplied++;
      result.resolutions.push({
        winnerFactId: winnerId,
        loserFactId: loserId,
        predicate: winner.predicate,
        entityId: String(winner.entityId),
        winnerObject: winner.object,
        loserObject: loser.object,
      });
    }

    return result;
  }

  /**
   * Find competing fact pairs aged past the min-age gate. Group by
   * (entityId, predicate); only return pairs (exactly 2 per group).
   * If a group has 3+ competing facts, skip — that's a multi-way
   * disagreement that needs operator attention, not auto-resolution.
   */
  async findCompetingPairs(
    db: Surreal,
    derivedVersion: string | null,
  ): Promise<Array<{ a: CompetingFactRow; b: CompetingFactRow }>> {
    const cutoff = new Date(Date.now() - this.minAgeDays * 24 * 60 * 60 * 1000);
    const fence = derivedVersionFence(derivedVersion);
    // Fetch ALL competing facts (no age filter in the query). The group-size
    // check that follows decides what's a 2-way pair vs a 3+-way disagreement,
    // so it must see every competing member. Filtering by age here would hide a
    // recent member of a genuine 3-way group and make it look like a clean pair
    // we could auto-resolve — exactly the multi-way case we must NOT touch.
    // The version fence is NOT an age-style filter hazard: worlds are
    // disjoint namespaces, so scoping to one world never hides a member
    // of that world's group — it hides the SAME fact re-derived into
    // other worlds, which used to masquerade as a 3-way disagreement.
    const [rows] = await db.query<[CompetingFactRow[]]>(
      `SELECT id, entityId, predicate, object, confidence, validFrom, recordedAt, source, userId
       FROM knowledge_fact
       WHERE status = 'competing'
         AND retractedAt IS NONE
         ${fence.clause}
       ORDER BY entityId, predicate, recordedAt ASC`,
      fence.params,
    );
    const all = (rows as CompetingFactRow[]) ?? [];

    // Group by (scope, entityId, predicate). A disagreement lives inside one
    // memory slice: the tenant's, or one user's. This pass used to read the
    // tenant-global slice only (`userId IS NONE`), so on a deployment whose
    // memory is personal — every fact a user-bound key writes — it never
    // saw a single competing pair. Two users' facts are never one pair.
    const byKey = new Map<string, CompetingFactRow[]>();
    for (const r of all) {
      const key = `${r.userId ?? ''}::${String(r.entityId)}::${r.predicate}`;
      const arr = byKey.get(key);
      if (arr) arr.push(r);
      else byKey.set(key, [r]);
    }

    const cutoffMs = cutoff.getTime();
    const pairs: Array<{ a: CompetingFactRow; b: CompetingFactRow }> = [];
    for (const group of byKey.values()) {
      // Exactly two competing facts = a resolvable pair. One = nothing to do;
      // three or more = a multi-way disagreement that needs operator review,
      // never auto-resolution.
      if (group.length !== 2) continue;
      // Min-age gate is now an eligibility condition on the pair: both members
      // must have settled past the cutoff before we let the LLM adjudicate.
      const aged = group.every((r) => new Date(isoString(r.recordedAt)).getTime() <= cutoffMs);
      if (!aged) continue;
      pairs.push({ a: group[0]!, b: group[1]! }); // group.length === 2 (checked)
      if (pairs.length >= this.maxPairs * CANDIDATE_OVERFETCH) break;
    }
    return pairs;
  }

  /**
   * Ask the LLM which fact in a competing pair is more likely true.
   * Verdict ∈ {a_wins, b_wins, unsure}. The strict-schema response
   * carries a one-sentence rationale we log on resolution apply for
   * audit, but never persist server-side.
   */
  /**
   * `ctxFacts`: a few neighbouring active facts on the same entity, read by
   * the caller — sometimes the resolution depends on what's around the
   * conflict (e.g. status: active vs churned, where a recent payment fact
   * tilts toward "active"), and the same text keys the memo.
   */
  private async judge({
    pair,
    ctxFacts,
  }: ResolveTask): Promise<{ kind: 'a_wins' | 'b_wins' | 'unsure' }> {
    const sys = RESOLVE_JUDGE_SYSTEM;
    const user = resolveJudgeUserContent(pair, ctxFacts);

    try {
      const res = await withGenAiCall(
        {
          kind: 'chat',
          spanName: 'gen_ai.chat.dreams_resolver',
          system: 'openai',
          model: this.model,
        },
        this.metrics,
        () =>
          this.openai.chat.completions.create({
            model: this.model,
            messages: [
              { role: 'system', content: sys },
              { role: 'user', content: user },
            ],
            response_format: {
              type: 'json_schema',
              json_schema: {
                name: 'resolve_verdict',
                strict: true,
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    verdict: {
                      type: 'string',
                      enum: ['a_wins', 'b_wins', 'unsure'],
                    },
                    rationale: { type: 'string' },
                  },
                  required: ['verdict', 'rationale'],
                },
              },
            },
            ...chatCallParams(this.model, {
              tier: offlineServiceTier(),
              temperature: 0,
              visibleCap: 200,
              reasoningEffort: 'none',
            }),
          }),
      );
      const content = res.choices[0]?.message?.content;
      if (!content) return { kind: 'unsure' };
      const parsed = JSON.parse(content) as {
        verdict: unknown;
        rationale: string;
      };
      if (parsed.verdict === 'a_wins') return { kind: 'a_wins' };
      if (parsed.verdict === 'b_wins') return { kind: 'b_wins' };
      return { kind: 'unsure' };
    } catch (err) {
      this.logger.warn(`Resolve judge failed: ${(err as Error).message}`);
      return { kind: 'unsure' };
    }
  }

  async fetchEntityContext(
    db: Surreal,
    subject: { entityId: string; userId?: string | undefined },
    derivedVersion: string | null,
  ): Promise<string> {
    const fence = derivedVersionFence(derivedVersion);
    type R = { predicate: string; object: string; recordedAt: string };
    // The judge reads what the pair's own slice can read: the tenant's
    // facts, plus the user's when the pair is personal.
    const scope = subject.userId ? '(userId IS NONE OR userId = $scopeUserId)' : 'userId IS NONE';
    const [rows] = await db.query<[R[]]>(
      `SELECT predicate, object, recordedAt FROM knowledge_fact
       WHERE entityId = $eid
         AND status = 'active'
         AND retractedAt IS NONE
         AND ${scope}
         ${runFence().clause}
         ${fence.clause}
       ORDER BY recordedAt DESC
       LIMIT 6`,
      {
        eid: new StringRecordId(subject.entityId),
        ...(subject.userId ? { scopeUserId: subject.userId } : {}),
        ...fence.params,
      },
    );
    const r = (rows as R[]) ?? [];
    if (r.length === 0) return '(no other active facts)';
    return r.map((f) => `- [${isoDay(f.recordedAt)}] ${f.predicate}: ${f.object}`).join('\n');
  }

  async markSuperseded(db: Surreal, loserId: string, winnerId: string): Promise<void> {
    const loser = new StringRecordId(loserId);
    const winner = new StringRecordId(winnerId);
    // Match fn::resolve_fact's supersede shape (migration 0033). The old
    // version set only {status, supersededBy, retractionReason} and left
    // the loser's validUntil OPEN. Default-now search hid it via
    // status='superseded', but the asOf path gates purely on the validity
    // axis (validFrom/validUntil) — so the loser kept resurfacing in
    // point-in-time / audit reads. We must CLOSE the interval like the
    // resolver does: validUntil = winner.validFrom, priorValidUntil =
    // loser's original validUntil. retractedBy='dreams' preserves the
    // "auto-resolved by the dreams cron" audit signal that the old
    // retractionReason='dreams_resolution' tag carried.
    type Bound = { validFrom: string; validUntil: string | null };
    const [winRows] = await db.query<[Array<{ validFrom: string }>]>(`SELECT validFrom FROM $w`, {
      w: winner,
    });
    const [loseRows] = await db.query<[Bound[]]>(`SELECT validFrom, validUntil FROM $l`, {
      l: loser,
    });
    const winnerValidFrom = (winRows as Array<{ validFrom: string }>)?.[0]?.validFrom;
    const loserRow = (loseRows as Bound[])?.[0];
    if (!winnerValidFrom || !loserRow) {
      // A row vanished between selection and here (concurrent forget /
      // compaction). Nothing safe to close — skip.
      return;
    }
    // Never produce an inverted interval: for a same-instant dedup the
    // winner's validFrom can equal/precede the loser's, so close no earlier
    // than the loser's own start.
    const closeAt =
      new Date(winnerValidFrom).getTime() > new Date(loserRow.validFrom).getTime()
        ? new Date(winnerValidFrom)
        : new Date(loserRow.validFrom);
    // option<datetime> rejects NULL, so only assign priorValidUntil when the
    // loser actually had a bounded interval to snapshot.
    const priorClause = loserRow.validUntil != null ? 'priorValidUntil = $priorValidUntil,' : '';
    await db.query(
      `UPDATE $loser SET
         status = 'superseded',
         retractionReason = 'superseded',
         retractedBy = 'dreams',
         supersededBy = $winner,
         ${priorClause}
         validUntil = $closeAt`,
      {
        loser,
        winner,
        closeAt,
        ...(loserRow.validUntil != null ? { priorValidUntil: new Date(loserRow.validUntil) } : {}),
      },
    );
    // The pair was the whole disagreement (exactly two competing facts,
    // findCompetingPairs): with the loser closed the winner is the value,
    // not one side of a dispute. It used to stay `competing` forever —
    // every read kept hedging an answer the pass had already settled
    // (key-less stand, 2026-10-29).
    await db.query(`UPDATE $winner SET status = 'active' WHERE status = 'competing'`, {
      winner,
    });
  }
}
