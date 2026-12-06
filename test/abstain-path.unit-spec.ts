/**
 * Which gate returned the "not in my memory" decline. Every low_coverage
 * branch of verdict.ts counts its own `path` on brain_abstain_path_total
 * (the outcome series keeps its single 'low_coverage' tag), and in explain
 * mode the decisionLog ends with one `kind: 'abstain'` entry naming it.
 * Without explain the response carries no log at all — the same bytes as
 * before the path existed. Born of the nightly quality eval, whose
 * low_coverage declines over on-point facts could not be told apart.
 */
import {
  coverageAbstention,
  finalizeVerdict,
  type AbstainContext,
  type VerdictDeps,
} from '../src/synthesize/verdict';
import { NOT_IN_MEMORY_ANSWER } from '../src/synthesize/abstention';
import {
  buildDecisionLog,
  type AbstainDecisionLogEntry,
  type DecisionLogEntry,
} from '../src/synthesize/decision-log';
import { resolveRetrievalProfile } from '../src/search/retrieval-profile';
import type { SearchHit } from '../src/search/search.types';
import type { Citation } from '../src/synthesize/fact-index';
import type { SynthesizeResult } from '../src/synthesize/synthesize.types';
import { abstainEntryOf } from './eval/runner/faithfulness-checker';

const results: SearchHit[] = [
  {
    entityId: 'knowledge_entity:anya',
    entityType: 'person',
    canonicalName: 'Anya Kovac',
    externalRefs: {},
    score: 0.8,
    facts: [
      {
        factId: 'knowledge_fact:offer1',
        predicate: 'interacted_with',
        object: 'submitted an offer of €710k on 14 Birch Lane',
        confidence: 0.9,
        validFrom: '2026-12-04T00:00:00.000Z',
        status: 'active' as const,
        score: 0.8,
      },
    ],
  },
];

const citation: Citation = {
  factId: 'knowledge_fact:offer1',
  entityId: 'knowledge_entity:anya',
  canonicalName: 'Anya Kovac',
  predicate: 'interacted_with',
  slot: 'interacted_with',
  object: 'submitted an offer of €710k on 14 Birch Lane',
};

const generated = 'Anya Kovac submitted an offer of €710k on 14 Birch Lane (as of 2026-12-04).';

function recorder() {
  const outcomes: string[] = [];
  const paths: string[] = [];
  const deps: VerdictDeps = {
    metrics: {
      countSynthesize: (o) => void outcomes.push(o),
      countAbstainPath: (p) => void paths.push(p),
      countPlausibilityDowngrade: () => undefined,
      countCitationGuardAbstain: () => undefined,
      countEvidenceCapability: () => undefined,
      countUngroundedDowngrade: () => undefined,
    },
  };
  return { deps, outcomes, paths };
}

type VerdictArgs = Parameters<typeof finalizeVerdict>[1];

function lenientVerifier(over: Partial<VerdictArgs>): VerdictArgs {
  return {
    verdict: 'supported',
    answer: generated,
    citations: [citation],
    results,
    guardrails: 'lenient',
    abstention: 'verifier',
    ...over,
  };
}

const context: AbstainContext = {
  generatorAnswer: generated,
  generatorCitations: 1,
  claimCheckRemoved: 0,
};

function abstainOf(out: SynthesizeResult): AbstainDecisionLogEntry | undefined {
  const last: DecisionLogEntry | undefined = out.decisionLog?.at(-1);
  return last && 'kind' in last ? last : undefined;
}

describe('abstain path — every low_coverage branch names its gate', () => {
  const cases: Array<[string, Partial<VerdictArgs>, string]> = [
    [
      'unsupported verdict under verifier abstention',
      { verdict: 'unsupported' },
      'verifier_unsupported',
    ],
    [
      'partial verdict under minicheck abstention',
      { verdict: 'partial', abstention: 'minicheck' },
      'verifier_unsupported',
    ],
    [
      'a verdict the claim check forced (every sentence removed)',
      {
        verdict: 'unsupported',
        answer: '',
        citations: [],
        abstainContext: { ...context, claimCheckRemoved: 1 },
      },
      'claim_check',
    ],
    [
      'supported but the topic-coverage audit says unanswered',
      { questionAnswered: false },
      'topic_uncovered',
    ],
    ['the plausibility downgrade', { plausibilityDowngrade: true }, 'plausibility'],
    [
      'a supported answer with zero citations',
      { citations: [], requireCitations: true },
      'citation_guard',
    ],
  ];

  it.each(cases)('%s', (_name, over, path) => {
    const { deps, outcomes, paths } = recorder();
    const out = finalizeVerdict(deps, lenientVerifier(over));
    expect(out.answer).toBe(NOT_IN_MEMORY_ANSWER);
    expect(out.reason).toBe('low_coverage');
    expect(outcomes).toEqual(['low_coverage']);
    expect(paths).toEqual([path]);
  });

  it('the static and adaptive coverage floors keep their labels', () => {
    const profile = resolveRetrievalProfile({
      RETRIEVAL_ABSTENTION_CALIBRATION: 'coverage',
    } as NodeJS.ProcessEnv);
    const floor = { profile, guardrails: 'lenient' as const, results, explain: false };
    const s = recorder();
    coverageAbstention(s.deps, floor);
    const a = recorder();
    coverageAbstention(a.deps, { ...floor, adaptive: { confidence: 0.1, threshold: 0.5 } });
    expect(s.paths).toEqual(['static']);
    expect(a.paths).toEqual(['adaptive']);
  });

  it('an unsupported verdict without claim-check removals stays verifier_unsupported', () => {
    // Removals that left text behind did not force the verdict.
    const { deps, paths } = recorder();
    finalizeVerdict(
      deps,
      lenientVerifier({
        verdict: 'unsupported',
        abstainContext: { ...context, claimCheckRemoved: 1 },
      }),
    );
    expect(paths).toEqual(['verifier_unsupported']);
  });

  it('declines with their own reason, and served answers, count no abstain path', () => {
    for (const over of [
      {},
      { evidenceCapabilityUnmet: true },
      { ungroundedOnlySupport: true },
      { verdict: 'partial' as const, abstention: 'off' as const },
    ]) {
      const { deps, paths } = recorder();
      finalizeVerdict(deps, lenientVerifier(over));
      expect(paths).toEqual([]);
    }
  });
});

describe('abstain path — explain-mode decisionLog entry', () => {
  it('without explain there is no decisionLog: the response shape is unchanged', () => {
    const { deps } = recorder();
    const out = finalizeVerdict(
      deps,
      lenientVerifier({ citations: [], requireCitations: true, abstainContext: context }),
    );
    expect(out).toEqual({
      answer: NOT_IN_MEMORY_ANSWER,
      reason: 'low_coverage',
      citations: [],
      results,
    });
  });

  it('with explain the log ends in one abstain entry carrying the withheld answer', () => {
    const { deps } = recorder();
    const decisionLog = buildDecisionLog(results, new Set());
    const out = finalizeVerdict(
      deps,
      lenientVerifier({
        citations: [],
        requireCitations: true,
        decisionLog,
        abstainContext: context,
      }),
    );
    expect(out.decisionLog).toHaveLength(decisionLog.length + 1);
    expect(out.decisionLog?.slice(0, -1)).toEqual(decisionLog);
    expect(abstainOf(out)).toEqual({
      kind: 'abstain',
      abstainPath: 'citation_guard',
      verdict: 'supported',
      generatorAnswer: generated,
      generatorCitations: 1,
      claimCheckRemoved: 0,
    });
    // The caller's log array is not mutated.
    expect(decisionLog.every((e) => !('kind' in e))).toBe(true);
  });

  it('a pre-generation decline names its floor and carries no generator fields', () => {
    const profile = resolveRetrievalProfile({
      RETRIEVAL_ABSTENTION_CALIBRATION: 'coverage',
    } as NodeJS.ProcessEnv);
    const { deps } = recorder();
    const out = coverageAbstention(deps, { profile, guardrails: 'strict', results, explain: true });
    expect(out && abstainOf(out)).toEqual({ kind: 'abstain', abstainPath: 'static' });
  });

  it('a served answer carries no abstain entry', () => {
    const { deps } = recorder();
    const decisionLog = buildDecisionLog(results, new Set([citation.factId]));
    const out = finalizeVerdict(deps, lenientVerifier({ decisionLog, abstainContext: context }));
    expect(out.answer).toBe(generated);
    expect(out.decisionLog).toEqual(decisionLog);
  });

  it('the eval runner reads the entry back, and tolerates a log without one', () => {
    const { deps } = recorder();
    const out = finalizeVerdict(
      deps,
      lenientVerifier({
        verdict: 'unsupported',
        answer: '',
        citations: [],
        decisionLog: buildDecisionLog(results, new Set()),
        abstainContext: { ...context, claimCheckRemoved: 1 },
      }),
    );
    expect(abstainEntryOf(out.decisionLog)).toMatchObject({
      abstainPath: 'claim_check',
      verdict: 'unsupported',
      generatorAnswer: generated,
      claimCheckRemoved: 1,
    });
    expect(abstainEntryOf(buildDecisionLog(results, new Set()))).toBeUndefined();
    expect(abstainEntryOf(undefined)).toBeUndefined();
  });
});
