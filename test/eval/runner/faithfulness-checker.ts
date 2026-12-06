import type { HttpBrainClient as BrainClient } from '../http-brain-client';
import type { Scenario, SynthesizeOutcome } from '../../../src/eval/types';
import {
  computeFaithfulness,
  type FaithfulnessSourceFact,
  type OpenAiLike,
} from '../metrics/faithfulness';
import { detectLanguage } from '../../../src/ai/locale/language-detector';

/**
 * Helper — extract diagnostic side-channels from the live brain
 * response. These are best-effort: missing fields silently produce
 * undefined / null, which the aggregator handles.
 */
function extractDiagnostics(
  answer: string | null,
  res: { citations: ReadonlyArray<unknown>; results?: ReadonlyArray<unknown> },
  expectedLang: string | undefined,
): {
  answerLangDetected: string | null;
  answerLangCorrect: boolean | undefined;
  decisionLogCitationCount: number;
  avgExtractionEntropy: number | null;
} {
  let answerLangDetected: string | null = null;
  let answerLangCorrect: boolean | undefined;
  if (answer && answer.trim()) {
    const det = detectLanguage(answer);
    answerLangDetected = det.language === 'und' ? null : det.language;
    if (expectedLang) {
      answerLangCorrect = answerLangDetected === expectedLang;
    }
  } else if (expectedLang) {
    answerLangCorrect = false;
  }

  const decisionLogCitationCount = res.citations.length;

  // SearchHit.facts.breakdown.extractionEntropy is opt-in (only
  // populated when EXTRACTOR_SC_PASSES > 1). We tolerate absence.
  let entropySum = 0;
  let entropyCount = 0;
  for (const hit of (res.results ?? []) as Array<{
    facts?: ReadonlyArray<{
      breakdown?: { extractionEntropy?: number };
    }>;
  }>) {
    for (const fact of hit.facts ?? []) {
      const h = fact.breakdown?.extractionEntropy;
      if (typeof h === 'number' && Number.isFinite(h)) {
        entropySum += h;
        entropyCount += 1;
      }
    }
  }
  const avgExtractionEntropy = entropyCount === 0 ? null : entropySum / entropyCount;

  return {
    answerLangDetected,
    answerLangCorrect,
    decisionLogCitationCount,
    avgExtractionEntropy,
  };
}

/** The explain-mode abstain entry (src/synthesize/decision-log.ts), as the runner reads it. */
interface AbstainEntry {
  abstainPath?: string;
  verdict?: string;
  generatorAnswer?: string;
  generatorCitations?: number;
  claimCheckRemoved?: number;
}

/**
 * The trailing `kind: 'abstain'` entry of an explain-mode decisionLog —
 * present only on a low_coverage decline; undefined otherwise, or against
 * a server that predates it.
 */
export function abstainEntryOf(decisionLog: unknown): AbstainEntry | undefined {
  if (!Array.isArray(decisionLog)) return undefined;
  const entry: unknown = decisionLog.find(
    (e: unknown) =>
      typeof e === 'object' && e !== null && (e as { kind?: unknown }).kind === 'abstain',
  );
  return entry === undefined ? undefined : (entry as AbstainEntry);
}

/**
 * Runs each scenario's synthesizeQueries via brain's /v1/synthesize
 * endpoint and pipes (answer, citations) through the RAGAS-style
 * faithfulness verifier. Returns a SynthesizeOutcome per query, with
 * pass/fail computed against the per-query faithfulnessFloor.
 *
 * Single responsibility: turn declarative synthesize expectations
 * into measured outcomes. Aggregation is in Aggregator.
 */
export class FaithfulnessChecker {
  constructor(
    private readonly brain: BrainClient,
    private readonly openai: OpenAiLike,
    private readonly model?: string,
  ) {}

  async check(scenario: Scenario): Promise<SynthesizeOutcome[]> {
    const expectations = scenario.synthesizeQueries ?? [];
    if (expectations.length === 0) return [];
    const outcomes: SynthesizeOutcome[] = [];

    for (const e of expectations) {
      const floor = e.faithfulnessFloor ?? 0.85;
      try {
        // False-premise queries run under STRICT guardrails — the
        // production refusal contract — so the verifier actually
        // fail-closes on an unsupported premise. Everything else keeps
        // the lenient path.
        // explain: the decisionLog carries, on a low_coverage decline,
        // the abstain entry naming the gate and the withheld generator
        // answer (src/synthesize/decision-log.ts) — printed by the debug
        // dump below. Diagnostics only: explain changes no verdict (it
        // bypasses the answer cache, which a fresh eval tenant misses).
        const res = await this.brain.synthesize({
          query: e.query,
          limit: 5,
          synthesisGuardrails: e.expectRefusal ? 'strict' : 'lenient',
          asOf: e.asOf,
          explain: true,
        });
        const abstain = abstainEntryOf(res.decisionLog);

        const answer = res.answer;
        const diag = extractDiagnostics(answer, res, e.expectedAnswerLang);

        // Hallucination-resistance gate: pass IFF the synthesizer
        // refused. A null answer OR the "no grounded evidence" sentinel
        // both count as a refusal; any confident answer is a
        // confabulation and fails. Faithfulness is not scored — a
        // fabricated answer is wrong regardless of internal consistency.
        if (e.expectRefusal) {
          // Both of the brain's refusal sentinels: the generator's, and the
          // abstention plane's NOT_IN_MEMORY_ANSWER (src/synthesize/abstention.ts)
          // — the eval knew only the first, so a correct refusal in the
          // second wording counted as a confabulation.
          const SENTINELS = new Set([
            "I don't have grounded evidence for that.",
            "I don't have that in my memory.",
          ]);
          const refused = !answer || !answer.trim() || SENTINELS.has(answer.trim());
          outcomes.push({
            scenarioId: scenario.id,
            query: e.query,
            answer: refused ? null : answer,
            ...(res.reason !== undefined ? { reason: res.reason } : {}),
            faithfulness: null,
            totalClaims: 0,
            passed: refused,
            expectedRefusal: true,
            refused,
            faithfulnessFloor: floor,
            answerLangDetected: diag.answerLangDetected,
            ...(diag.answerLangCorrect !== undefined
              ? { answerLangCorrect: diag.answerLangCorrect }
              : {}),
            decisionLogCitationCount: diag.decisionLogCitationCount,
            avgExtractionEntropy: diag.avgExtractionEntropy,
          });
          continue;
        }

        if (!answer || !answer.trim()) {
          // Synthesizer rejected — guardrail engaged. Pass when the
          // scenario explicitly tolerates this (allowEmptyAnswer); fail
          // otherwise so silent regressions don't sneak past the gate.
          outcomes.push({
            scenarioId: scenario.id,
            query: e.query,
            answer: null,
            ...(res.reason !== undefined ? { reason: res.reason } : {}),
            faithfulness: null,
            totalClaims: 0,
            passed: !!e.allowEmptyAnswer,
            faithfulnessFloor: floor,
            answerLangDetected: diag.answerLangDetected,
            ...(diag.answerLangCorrect !== undefined
              ? { answerLangCorrect: diag.answerLangCorrect }
              : {}),
            decisionLogCitationCount: diag.decisionLogCitationCount,
            avgExtractionEntropy: diag.avgExtractionEntropy,
          });
          continue;
        }

        // RAGAS faithfulness is measured against the retrieved CONTEXT
        // available to the generator, not against the citations the
        // generator chose to emit. gpt-4o-mini occasionally inlines
        // [fact_xxx] tags in the answer but leaves citedFactIds=[],
        // which would starve the verifier and produce a false-zero
        // score (every claim "not_supported" despite being grounded).
        // Pull the full result.facts as fallback when citations are
        // thin — this matches the verifier's actual semantics.
        const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
        const fromCitations: FaithfulnessSourceFact[] = res.citations.map((c) => ({
          factId: c.factId,
          predicate: c.predicate,
          object: c.object,
          subject: c.canonicalName,
          validFrom: str(c.validFrom),
          date: str(c.date),
        }));
        const fromResults: FaithfulnessSourceFact[] = (res.results ?? []).flatMap((r) =>
          (r.facts ?? []).map((f) => ({
            factId: f.factId,
            predicate: f.predicate,
            object: f.object,
            subject: r.canonicalName,
            validFrom: str(f.validFrom),
            date: str(f.date),
          })),
        );
        // Merge: citations first (explicit), then any result-fact not
        // already in citations. Dedup by factId.
        const seen = new Set<string>();
        const sourceFacts: FaithfulnessSourceFact[] = [];
        for (const f of [...fromCitations, ...fromResults]) {
          if (seen.has(f.factId)) continue;
          seen.add(f.factId);
          sourceFacts.push(f);
        }

        const score = await computeFaithfulness(this.openai, {
          answer,
          sourceFacts,
          model: this.model,
        });

        const passed =
          score.faithfulness !== null && score.faithfulness >= floor && !score.verifierFailure;

        // Diagnostic dump on failure — answer + citations + per-claim
        // verdicts. Default-on (LLM-driven verifier is hard to debug
        // without it); silenceable via FAITHFULNESS_DEBUG=0. A decline
        // ("I don't have that in my memory.") scores null — no claims —
        // and used to skip this dump entirely, so a run where 8/10
        // answers declined (#791) printed no reason at all.
        if (!passed && process.env.FAITHFULNESS_DEBUG !== '0') {
          console.log(
            `[faithfulness-debug] ${scenario.id} q="${e.query}" ` +
              `score=${score.faithfulness === null ? 'null' : score.faithfulness.toFixed(2)} ` +
              `claims=${score.totalClaims} reason=${res.reason ?? '-'} ` +
              `abstainPath=${abstain?.abstainPath ?? '-'} answer="${answer.slice(0, 200)}"`,
          );
          if (abstain) {
            console.log(
              `[faithfulness-debug] abstain: verdict=${abstain.verdict ?? '-'} ` +
                `generatorCitations=${abstain.generatorCitations ?? '-'} ` +
                `claimCheckRemoved=${abstain.claimCheckRemoved ?? '-'} ` +
                `generatorAnswer="${(abstain.generatorAnswer ?? '-').slice(0, 300)}"`,
            );
          }

          console.log(
            `[faithfulness-debug] sourceFacts: ${sourceFacts.map((f) => `[${f.factId.slice(-8)}] ${f.predicate}=${f.object.slice(0, 60)}`).join(' | ')}`,
          );
          for (const c of score.claims) {
            console.log(`[faithfulness-debug]   ${c.verdict.padEnd(14)} :: ${c.claim}`);
          }
        }

        outcomes.push({
          scenarioId: scenario.id,
          query: e.query,
          answer,
          ...(res.reason !== undefined ? { reason: res.reason } : {}),
          faithfulness: score.faithfulness,
          totalClaims: score.totalClaims,
          ...(score.verifierFailure ? { verifierFailureKind: score.verifierFailure.kind } : {}),
          passed,
          faithfulnessFloor: floor,
          answerLangDetected: diag.answerLangDetected,
          ...(diag.answerLangCorrect !== undefined
            ? { answerLangCorrect: diag.answerLangCorrect }
            : {}),
          decisionLogCitationCount: diag.decisionLogCitationCount,
          avgExtractionEntropy: diag.avgExtractionEntropy,
        });
      } catch {
        outcomes.push({
          scenarioId: scenario.id,
          query: e.query,
          answer: null,
          reason: 'exception',
          faithfulness: null,
          totalClaims: 0,
          verifierFailureKind: 'exception',
          passed: false,
          faithfulnessFloor: floor,
        });
      }
    }
    return outcomes;
  }
}
