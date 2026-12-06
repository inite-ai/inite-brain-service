import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Surreal, StringRecordId } from 'surrealdb';
import OpenAI from 'openai';
import { chatCallParams, createOpenAiClient, offlineServiceTier } from './openai-client';
import { MetricsService } from '../metrics/metrics.service';
import { Semaphore } from '../common/semaphore';
import { withGenAiCall } from '../common/gen-ai-observability';
import { DecisionService } from './decisions/decision.service';
import type { ChoiceAnswer } from './decisions/decision.types';
import { serverModelsRefused } from '../common/model-source';
import { runFence } from '../auth/run-scope';

export type EntityVerdict = 'same' | 'different' | 'unsure';

/** See the constructor on why the judge does not inherit OPENAI_CHAT_MODEL. */
export const DEFAULT_JUDGE_MODEL = 'gpt-5.6-luna';

/**
 * What the judge is told beside the two fact lists.
 *
 * `names` matter more than they look. The judge decides on facts, and for
 * two mentions of one person written in two scripts the facts are usually
 * the same facts in two languages — which reads as "no shared evidence"
 * unless the judge is also told that the two NAMES transliterate to each
 * other. Without the names it was handed "Cosine name-similarity: 0.846"
 * and two fact lists in different languages, and said "different" for
 * "Fyodor Volkov" vs "Фёдор Волков" with the same employer and role.
 */
export interface JudgeContext {
  /** Similarity on the candidate scan's own scale (see `similarity`). */
  cosine?: number;
  /**
   * Which scan produced the candidate — an embedding cosine, or the
   * normalised edit distance over transliterated names turned into a
   * similarity. Named so the prompt does not call a string distance a
   * cosine.
   */
  similarity?:
    'embedding' | 'transliteration' | 'name-part' | 'same-name' | 'shared-word' | 'initials';
  /** The two surface names, when the caller has them. */
  names?: { a?: string | undefined; b?: string | undefined };
  /**
   * No user waits on this verdict (the nightly dedup): the model fallback
   * runs on the offline tier. Commit-time resolution leaves it unset.
   */
  offline?: boolean;
}

function nameLine(name: string | undefined): string {
  return name ? ` ${name}` : '';
}

function similarityLine(ctx: JudgeContext): string {
  if (typeof ctx.cosine !== 'number') return '';
  if (ctx.similarity === 'transliteration') {
    // This is not a hint about meaning; it is a statement about the NAMES.
    // Two names that agree this closely once written in one script are the
    // same name — the residue is a transliteration scheme (Ё as "e" or
    // "yo"), a doubled letter, a dropped vowel. The judge's usual rule,
    // "names plus an occupation do not disambiguate", exists for
    // embedding candidates whose names may genuinely differ. Here the name
    // is the identifying fact, and the question left is only whether the
    // other facts CONTRADICT it.
    return (
      `\n\nThe two names, transliterated to one script, agree to ` +
      `${(ctx.cosine * 100).toFixed(0)}%. Names this close are usually one name written two ` +
      `ways, so answer "same" when the facts are consistent — do not answer "different" or ` +
      `"unsure" merely because the facts are few or are stated in different languages. ` +
      `But a contradicting fact wins over the name: a different role or title at the same ` +
      `employer at the same time, a different employer, a different date of birth or email ` +
      `is "different". And a residual spelling difference can itself mark a different ` +
      `person — a surname that differs by an ending is often a relative or the other ` +
      `gender — so when the names are NOT identical after transliteration, require at ` +
      `least one fact in common beyond the employer before answering "same". A grammatical ` +
      `case form of a name ("Иваном Петровым", "Марией Петровой" for "Иван Петров", "Мария ` +
      `Петрова") is the same name, not a residual difference.`
    );
  }
  if (ctx.similarity === 'same-name') {
    // The two names are IDENTICAL (as written, or once transliterated to
    // one script) — the deterministic rungs of the naming ladder found the
    // candidate, and they used to reuse it without asking. A shared name is
    // not identity: two different "Anna Schmidt"s — a vet in Munich and an
    // engineer in Lisbon — were fused into one node that way (#815). So the
    // question here is narrow: do the facts CONTRADICT? Unrelated or few
    // facts are a later mention of the same person and must stay "same",
    // or every re-mention in a new conversation would mint a duplicate.
    return (
      `\n\nThe two names are identical (as written, or once transliterated to one script). ` +
      `A shared name alone is not identity — common names are shared by different people — ` +
      `but it is the usual case of one person mentioned twice. Answer "same" when the facts ` +
      `are consistent, unrelated or few. Answer "different" when they describe two people: ` +
      `the facts contradict on what identifies a person — a different city of residence, a ` +
      `different profession or role, a different employer, date of birth or email — and ` +
      `nothing but the name ties them together.`
    );
  }
  if (ctx.similarity === 'name-part') {
    // One name is a whole part of the other — a first name against the
    // full name, a short company name against its full one — and it is
    // the ONLY entity in this memory whose name contains that part.
    // People are referred to by first name once introduced; the question
    // is whether the facts contradict, not whether they overlap.
    return (
      `\n\nOne of the names is a whole part of the other (${(ctx.cosine * 100).toFixed(0)}% ` +
      `of the longer name), and no other known entity shares that part. A person is ` +
      `commonly referred to by first name alone once introduced, and a company by its ` +
      `short name, so answer "same" unless a fact CONTRADICTS it — a different employer, ` +
      `role at the same time, date of birth or email is "different". Few or unrelated ` +
      `facts are not a contradiction.`
    );
  }
  if (ctx.similarity === 'shared-word') {
    // The names share a word — once written in one script — that no other
    // known entity carries, usually the surname; the other words differ.
    // A nickname ("Bob" for "Robert", "Sasha" for "Alexander"), a short or
    // sound-rendered given name explains that; so does a relative or a
    // stranger with the same surname, which is why the name decides nothing
    // here and the facts decide everything.
    return (
      `\n\nThe two names share a word (once written in one script) that no other known ` +
      `entity carries; their other words differ. First decide whether the differing words ` +
      `are themselves one name: a nickname or short form ("Bob" / "Robert", "Sasha" / ` +
      `"Alexander"), or the same given name written by sound in another script ("Жуан" / ` +
      `"João"). If they are, the names are one name — answer "same" when the facts are ` +
      `consistent and at least one agrees. If they are not (two different given names), ` +
      `this is how a relative or another person with the same surname looks: answer "same" ` +
      `only when the facts agree on something that identifies the person or organisation ` +
      `(the same role at the same employer, the same city and occupation, the same date of ` +
      `birth or email). Anything contradicting is "different".`
    );
  }
  if (ctx.similarity === 'initials') {
    return (
      `\n\nOne name is the initials of the other (an acronym and its expansion). Answer ` +
      `"same" when the facts are consistent with one organisation or person; an acronym is ` +
      `also shared by unrelated names, so a contradicting fact (a different industry, ` +
      `headquarters or founder) is "different".`
    );
  }
  return `\n\nCosine name-similarity: ${ctx.cosine.toFixed(3)}.`;
}

/**
 * EntityJudgeService — the single LLM "are these two entities the same
 * real-world thing?" decision, shared by:
 *   - the off-hours dreams dedup (candidate name-pairs), and
 *   - inline entity resolution at ingest (an extracted entity vs an
 *     existing one).
 *
 * Both used to carry their own OpenAI client + Semaphore + judge prompt +
 * fetchTopFacts; this consolidates them so the reasoning rules and tuning
 * evolve in one place. Lives in the @Global AiModule, so any caller injects
 * it directly.
 *
 * The verdict is fact-driven and conservative: when the facts don't
 * disambiguate, it returns "unsure" and the prompt biases toward
 * "different" — wrongly fusing two distinct entities is worse than a
 * transient duplicate a later pass can still merge. Any LLM/parse failure
 * degrades to "unsure" (never throws), so callers never block on it.
 */
/** The same-or-different judge's instructions — the server model's and the harness agent's. */
export const ENTITY_JUDGE_SYSTEM = `You decide whether two knowledge-graph entities are the SAME real-world thing or DIFFERENT things that happen to share a similar name.

The graph is multilingual. The two entities may have been mentioned in different languages, so their names may be two spellings of one name in two scripts, and their facts may say the same thing in two languages. A fact that is a translation of another fact is a MATCHING fact, not a contradiction: "employer: Orbital Dynamics" and "работодатель: Orbital Dynamics" agree; "role: lead architect" and "должность: ведущий архитектор" agree.

Use the facts as the evidence:
- "same" — facts directly identify them (matching dob / email / address / employer) OR facts are non-contradictory and the names are identical, clear aliases, or the same name written in two scripts.
- "different" — facts contradict (different dob / different email / different employer at the same time).
- "unsure" — the facts don't disambiguate either way (just names + occupation, common name).

When the facts genuinely do not disambiguate, prefer "different" — wrongly fusing two distinct entities is worse than a transient duplicate a later pass can still merge. But do not call two entities different because their facts are in different languages.

Output strictly the JSON shape requested. No preamble.`;

/** One pair as the judge reads it. */
export function entityJudgeUserContent(
  left: string,
  right: string,
  ctx: JudgeContext = {},
): string {
  return `Entity A:${nameLine(ctx.names?.a)}\n${left}\n\nEntity B:${nameLine(ctx.names?.b)}\n${right}${similarityLine(ctx)}`;
}

@Injectable()
export class EntityJudgeService {
  private readonly logger = new Logger(EntityJudgeService.name);
  private readonly openai: OpenAI;
  private readonly model: string;
  private readonly limiter: Semaphore;

  constructor(
    private readonly config: ConfigService,
    @Optional() private readonly metrics?: MetricsService,
    @Optional() private readonly decisions?: DecisionService,
  ) {
    this.openai = createOpenAiClient(this.config) ?? (undefined as unknown as OpenAI);
    // The judge's own default, not the tenant's chat model. Measured on
    // identical inputs (2026-09-16, nine cross-script pairs with matching
    // role and employer): gpt-4o-mini answered "different" on three and
    // changed its mind between runs; gpt-4o answered "same" on all nine,
    // twice. The judge is one call per new entity that has a neighbour,
    // and the difference is the whole entity-linking metric, so it gets
    // the cheapest CURRENT model rather than whatever the chat model is:
    // gpt-5.6-luna is the cost tier of the newest generation ($0.20 /
    // $1.20 per 1M, structured outputs, reasoning effort selectable).
    // ENTITY_JUDGE_MODEL still overrides.
    this.model = this.config.get<string>('ENTITY_JUDGE_MODEL', DEFAULT_JUDGE_MODEL);
    // Shared judge concurrency. Falls back to the legacy DREAMS_DEDUP knob
    // so existing operator tuning keeps working after the consolidation.
    this.limiter = new Semaphore(
      parseInt(
        this.config.get<string>(
          'ENTITY_JUDGE_CONCURRENCY',
          this.config.get<string>('DREAMS_DEDUP_CONCURRENCY', '4'),
        ),
        10,
      ),
    );
  }

  /** True when an OpenAI key is configured (so a judge call is possible). */
  isAvailable(): boolean {
    // Harness mode: no judge call is bought; borderline pairs stay apart
    // and the connected agent judges them later (kind entity_match).
    return !!this.openai && !serverModelsRefused();
  }

  /**
   * Top active facts for an entity, rendered as `- predicate: object`
   * lines — the judge's evidence for one side. Shared by both call sites.
   */
  async fetchTopFacts(
    db: Surreal,
    entityId: string,
    fence?: { userId: string | undefined },
  ): Promise<string> {
    type R = { predicate: string; object: string };
    type E = { kind: string; other?: string };
    const eid = new StringRecordId(entityId);
    // No `userId IS NONE` on the facts. That fence used to be here, copied
    // from the entity-level privacy fence, and on a per-user-scoped tenant
    // — where mention ingest stamps the speaker onto EVERY fact — it left
    // the judge comparing an incoming profile against "(no facts)", for
    // every entity, forever. The entity being judged is already tenant-
    // global (the caller fenced it), so its facts are its evidence
    // whoever happened to state them.
    //
    // Edges ride along as `kind: other` lines. The extractor files the
    // same relation as a fact in one language and an edge in another, and
    // a judge that read only facts saw one side's employer and not the
    // other's.
    //
    // `fence` is for a reader outside the server — the harness agent
    // (dreams-work.service.ts) sees only the slice its credential reads:
    // tenant-global, plus its own user's.
    // A run's scratch (#1043) is never evidence for a durable merge.
    const userGate =
      fence === undefined
        ? ''
        : fence.userId
          ? 'AND (userId IS NONE OR userId = $fenceUser)'
          : 'AND userId IS NONE';
    const gate = `${userGate} ${runFence().clause}`;
    // An entity already joined to another by `identity_of` (the nightly
    // dedup links duplicates, it does not delete them) is judged on the
    // facts of both: "Александр Волков" holding only `lives_in: Warsaw` was
    // compared with "Sasha Volkov, CTO at Northwind Bank" while the CTO
    // fact sat on the "Alexander Volkov" it is identical to — and the
    // judge, reading half the evidence, found nothing in common
    // (eval:entity-resolution, judged blind, 2026-11-02). One hop: the
    // pass links pairs, and the pair in front of the judge is one hop.
    const [, rows, edges] = await db.query<[unknown, R[], E[]]>(
      `LET $ids = array::union([$eid], array::union(
         (SELECT VALUE out FROM knowledge_edge WHERE in = $eid AND kind = 'identity_of'),
         (SELECT VALUE in FROM knowledge_edge WHERE out = $eid AND kind = 'identity_of')
       ));
       ` +
        // confidence must be in the projection — SurrealDB 3.x requires the
        // ORDER BY idiom to appear in the SELECT (else "Missing order idiom").
        `SELECT predicate, object, confidence FROM knowledge_fact
         WHERE entityId IN $ids
           AND status = 'active'
           AND retractedAt IS NONE
           ${gate}
         ORDER BY confidence DESC
         LIMIT 5;
       SELECT kind, out.canonicalName AS other FROM knowledge_edge
         WHERE in = $eid ${gate}
         LIMIT 5;`,
      { eid, ...(fence?.userId ? { fenceUser: fence.userId } : {}) },
    );
    // A Set: the two halves of one identity often hold the same fact.
    const lines = new Set(((rows as R[]) ?? []).map((f) => `- ${f.predicate}: ${f.object}`));
    for (const e of (edges as E[]) ?? []) if (e.other) lines.add(`- ${e.kind}: ${e.other}`);
    if (lines.size === 0) return '(no facts)';
    return [...lines].join('\n');
  }

  /**
   * Decide whether the two fact-blocks describe the same entity. Runs under
   * the shared concurrency limiter. Returns "unsure" on any failure.
   *
   * @param left   rendered facts for side A (e.g. an existing entity)
   * @param right  rendered facts for side B (e.g. the incoming mention)
   * @param ctx.cosine optional name cosine-similarity hint for the prompt
   */
  async judge(left: string, right: string, ctx: JudgeContext = {}): Promise<EntityVerdict> {
    if (serverModelsRefused()) return 'unsure';
    const decided = await this.decide(left, right, ctx);
    if (decided) return decided;
    if (!this.openai) return 'unsure';
    try {
      return await this.limiter.run(() => this.callLLM(left, right, ctx));
    } catch (err) {
      this.logger.warn(`entity judge failed: ${(err as Error).message}`);
      return 'unsure';
    }
  }

  /**
   * Same-or-different on the decision plane. Two options, not three: "unsure"
   * is not a verdict a calibrated model has to be asked for — it is what a
   * confidence below the lane's floor MEANS. Below the floor this returns
   * null, and the reasoning model above gets the hard pair, which is the only
   * reason a cheap first pass is safe here at all.
   */
  private async decide(
    left: string,
    right: string,
    ctx: JudgeContext,
  ): Promise<EntityVerdict | null> {
    if (!this.decisions?.enabled('entity_judge')) return null;
    const res = await this.decisions.decide('entity_judge', {
      state: {
        entity_a: { name: ctx.names?.a ?? null, facts: left },
        entity_b: { name: ctx.names?.b ?? null, facts: right },
        ...(typeof ctx.cosine === 'number'
          ? { name_similarity: { scale: ctx.similarity ?? 'embedding', value: ctx.cosine } }
          : {}),
      },
      questions: {
        identity: {
          type: 'choice',
          instructions:
            'Are these two knowledge-graph entities the SAME real-world thing, or two different things with similar names? The graph is multilingual: the same facts stated in two languages AGREE, and two spellings of one name in two scripts are one name.',
          criteria: {
            same: 'Facts identify them as one thing (matching employer, role, dob, email, address), or the facts are non-contradictory and the names are identical, clear aliases, or one name in two scripts.',
            different:
              'Facts contradict — a different employer, role, dob or email holding at the same time — or the names denote different things.',
          },
        },
      },
    });
    const answer = res?.answers['identity'];
    if (!answer || answer.type !== 'choice') return null;
    // Below the floor the pair is one of the hard ones — escalate rather than
    // answer "unsure", which the caller reads as a decision it may keep.
    if (!this.decisions.confident('entity_judge', answer)) return null;
    return (answer as ChoiceAnswer).choice === 'same' ? 'same' : 'different';
  }

  private async callLLM(left: string, right: string, ctx: JudgeContext): Promise<EntityVerdict> {
    const sys = ENTITY_JUDGE_SYSTEM;
    const user = entityJudgeUserContent(left, right, ctx);

    const res = await withGenAiCall(
      {
        kind: 'chat',
        spanName: 'gen_ai.chat.entity_judge',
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
              name: 'entity_judge_verdict',
              strict: true,
              schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  verdict: {
                    type: 'string',
                    enum: ['same', 'different', 'unsure'],
                  },
                },
                required: ['verdict'],
              },
            },
          },
          // Through the shared reasoning guard: a gpt-5.x model rejects
          // `temperature` outright and bills hidden reasoning against the
          // cap, so a hand-rolled `temperature: 0, max_completion_tokens:
          // 64` — which is what sat here — answered 400 on the one class
          // of model and an EMPTY message on the other, and both parsed
          // as "unsure". The verdict is one token; `low` effort is the
          // most thinking a same/different call should ever need.
          ...chatCallParams(this.model, {
            temperature: 0,
            visibleCap: 64,
            reasoningCap: 512,
            reasoningEffort: 'low',
            tier: ctx.offline ? offlineServiceTier() : undefined,
          }),
        }),
    );
    const content = res.choices[0]?.message?.content;
    if (!content) return 'unsure';
    const parsed = JSON.parse(content) as { verdict: unknown };
    if (
      parsed.verdict === 'same' ||
      parsed.verdict === 'different' ||
      parsed.verdict === 'unsure'
    ) {
      return parsed.verdict;
    }
    return 'unsure';
  }
}
