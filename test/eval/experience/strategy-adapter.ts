/**
 * In-battery `ExperienceMemory`: the #1059 contract with a deterministic
 * distiller standing in for the LLM one, so `scripted` mode measures the
 * lifecycle (verified-only distill, merge-not-rewrite, candidate until
 * nSupport ≥ 2, k ≤ 2 above a floor, harmful − helpful ≥ 2 deprecates)
 * without a model. Semantics mirror src/strategy/:
 *
 *  - recall: status 'active' only, cosine ≥ floor, top-k, k clamped to
 *    [1, STRATEGY_RETRIEVAL_MAX_K = 2] (strategy-memory.service.ts);
 *  - distill: a new lesson merges into the item that already holds it
 *    (counters add, `mergeEvidence`) instead of growing the table
 *    (strategy-distill.service.ts, Mem0 ADD/UPDATE);
 *  - render: `[DO] title — applies when: situation. strategy`
 *    (renderStrategyNote).
 *
 * What the deterministic distiller does that an LLM would do with words:
 * a cluster is (agentRole, polarity, key named by the lesson), and its
 * situation is the content words every member task shares, so it
 * generalises from "repo ledger-api unit tests after the X change" to the
 * words that stay. Unverified experiences (`verified.by: 'none'`) are
 * stored and never distilled.
 */
import { similarity, vectorize, words } from './lexical';
import { readKeys, slotPhrase } from './slots';
import type {
  DistillResult,
  ExperienceMemory,
  RateStrategyInput,
  RecallStrategiesInput,
  RecalledStrategy,
  RecallStrategiesResult,
  RecordExperienceInput,
  RecordExperienceResult,
  Slot,
} from './types';

/** src/strategy/strategy-memory.service.ts: k hard-capped at 2. */
export const STRATEGY_MAX_K = 2;
/** STRATEGY_SIMILARITY_FLOOR default in src/strategy (0.4), here over lexical cosine. */
export const STRATEGY_FLOOR = 0.4;
/** #1059: a candidate becomes active at nSupport ≥ 2. */
export const ACTIVATE_AT_SUPPORT = 2;
/** #1059: deprecated when harmful − helpful ≥ 2. */
export const DEPRECATE_AT_NET_HARM = 2;

const SLOTS: Slot[] = ['env', 'header', 'channel'];

interface StoredExperience {
  id: string;
  input: RecordExperienceInput;
  distilled: boolean;
}

export interface StoredStrategy {
  strategyId: string;
  agentRole: string;
  polarity: 'do' | 'avoid';
  /** The slot phrase the lesson names ("env var LEDGER_DB_URL"). */
  phrase: string;
  situationWords: string[];
  status: 'candidate' | 'active' | 'deprecated';
  nSupport: number;
  nHelpful: number;
  nHarmful: number;
  experienceIds: string[];
}

interface Lesson {
  polarity: 'do' | 'avoid';
  phrase: string;
}

/** The do/avoid lessons a record states, read the same way the solver reads advice. */
export function lessonsOf(record: RecordExperienceInput): Lesson[] {
  const text = record.lesson ?? '';
  const out: Lesson[] = [];
  for (const slot of SLOTS) {
    const { advised, banned } = readKeys(text, slot);
    for (const key of advised) out.push({ polarity: 'do', phrase: slotPhrase(slot, key) });
    for (const key of banned) out.push({ polarity: 'avoid', phrase: slotPhrase(slot, key) });
  }
  return out;
}

/** Words of `base` (in order) that also occur in `other`; `base` when nothing would remain. */
export function sharedWords(base: string[], other: string[]): string[] {
  const keep = new Set(other);
  const shared = base.filter((w) => keep.has(w));
  return shared.length > 0 ? shared : base;
}

/** One advisory line per served item: src/strategy renderStrategyNote's shape. */
export function renderStrategyLine(
  s: Pick<RecalledStrategy, 'polarity' | 'title' | 'situation' | 'strategy'>,
): string {
  const tag = s.polarity === 'avoid' ? 'AVOID' : 'DO';
  return `[${tag}] ${s.title} — applies when: ${s.situation}. ${s.strategy}`;
}

export function renderStrategy(s: StoredStrategy): {
  title: string;
  situation: string;
  strategy: string;
} {
  const title = `${s.polarity === 'do' ? 'Use' : 'Avoid'} ${s.phrase}`;
  const situation = s.situationWords.join(' ');
  const strategy =
    s.polarity === 'do'
      ? `Use ${s.phrase} in this situation.`
      : `Do not use ${s.phrase} in this situation.`;
  return { title, situation, strategy };
}

export class InBatteryExperienceMemory implements ExperienceMemory {
  private readonly experiences: StoredExperience[] = [];
  private readonly strategies: StoredStrategy[] = [];

  constructor(
    private readonly opts: { floor: number; k: number } = {
      floor: STRATEGY_FLOOR,
      k: STRATEGY_MAX_K,
    },
  ) {}

  recordExperience(input: RecordExperienceInput): Promise<RecordExperienceResult> {
    const id = `exp-${this.experiences.length + 1}`;
    this.experiences.push({ id, input, distilled: false });
    return Promise.resolve({ experienceId: id });
  }

  distill(): Promise<DistillResult> {
    const result: DistillResult = { distilled: 0, created: 0, merged: 0 };
    for (const exp of this.experiences) {
      if (exp.distilled || exp.input.verified.by === 'none') continue;
      exp.distilled = true;
      result.distilled += 1;
      const taskWords = words(exp.input.task);
      for (const lesson of lessonsOf(exp.input)) {
        const hit = this.strategies.find(
          (s) =>
            s.status !== 'deprecated' &&
            s.agentRole === exp.input.agentRole &&
            s.polarity === lesson.polarity &&
            s.phrase === lesson.phrase,
        );
        if (hit !== undefined) {
          hit.nSupport += 1;
          hit.experienceIds.push(exp.id);
          hit.situationWords = sharedWords(hit.situationWords, taskWords);
          if (hit.status === 'candidate' && hit.nSupport >= ACTIVATE_AT_SUPPORT)
            hit.status = 'active';
          result.merged += 1;
          continue;
        }
        this.strategies.push({
          strategyId: `str-${this.strategies.length + 1}`,
          agentRole: exp.input.agentRole,
          polarity: lesson.polarity,
          phrase: lesson.phrase,
          situationWords: taskWords,
          status: ACTIVATE_AT_SUPPORT <= 1 ? 'active' : 'candidate',
          nSupport: 1,
          nHelpful: 0,
          nHarmful: 0,
          experienceIds: [exp.id],
        });
        result.created += 1;
      }
    }
    return Promise.resolve(result);
  }

  recallStrategies(input: RecallStrategiesInput): Promise<RecallStrategiesResult> {
    const query = vectorize(input.task);
    const k = Math.max(1, Math.min(Math.floor(this.opts.k), STRATEGY_MAX_K));
    const scored = this.strategies
      .filter(
        (s) =>
          s.status === 'active' &&
          (input.agentRole === undefined || s.agentRole === input.agentRole),
      )
      .map((s) => ({ s, sim: similarity(query, vectorize(s.situationWords.join(' '))) }))
      .filter((x) => x.sim >= this.opts.floor)
      .sort((a, b) => b.sim - a.sim || a.s.strategyId.localeCompare(b.s.strategyId))
      .slice(0, k);
    return Promise.resolve({
      strategies: scored.map(({ s, sim }) => {
        const r = renderStrategy(s);
        return {
          strategyId: s.strategyId,
          polarity: s.polarity,
          title: r.title,
          situation: r.situation,
          strategy: r.strategy,
          similarity: sim,
        };
      }),
    });
  }

  rateStrategy(input: RateStrategyInput): Promise<void> {
    const s = this.strategies.find((x) => x.strategyId === input.strategyId);
    if (s === undefined) return Promise.resolve();
    if (input.helpful) s.nHelpful += 1;
    else s.nHarmful += 1;
    if (s.nHarmful - s.nHelpful >= DEPRECATE_AT_NET_HARM) s.status = 'deprecated';
    return Promise.resolve();
  }

  /** Read-only view for the report and the unit test. */
  snapshot(): readonly StoredStrategy[] {
    return this.strategies;
  }
}
