/**
 * Unit-test for the N-pass self-consistency driver inside
 * ExtractorService. We exercise the multi-pass clustering / agreement
 * path without standing up a real OpenAI client — the LLM call is
 * mocked to return scripted JSON responses, one per pass.
 *
 * Closes the Phase 3.B audit gap: the semantic-entropy module shipped
 * + extractionEntropy column existed in migration 0019, but nothing
 * produced the entropy because the extractor only ran N=1.
 */
import { Logger } from '@nestjs/common';
import { ExtractorService } from '../src/ai/extractor.service';
import { ExtractorRunnerService } from '../src/ai/extractor-runner.service';
import { ExtractorLlmService } from '../src/ai/extractor-llm.service';
import { ExtractorLocalService } from '../src/ai/extractor-local.service';
import { ExtractorRefineService } from '../src/ai/extractor-refine.service';

function mkExtractor(scPasses: number, scripted: any[], decisions?: any): ExtractorService {
  const config = {
    get: (k: string, def?: string) => {
      if (k === 'EXTRACTOR_SC_PASSES') return String(scPasses);
      if (k === 'OPENAI_CHAT_MODEL') return 'gpt-test';
      if (k === 'OPENAI_API_KEY') return 'sk-test-stub';
      if (k === 'OPENAI_CONCURRENCY') return '8';
      return def;
    },
    getOrThrow: (k: string) => {
      if (k === 'OPENAI_API_KEY') return 'sk-test-stub';
      throw new Error(`getOrThrow missing: ${k}`);
    },
  } as any;
  const registry = {
    getSnapshot: async () => ({
      versionHash: 'h',
      active: [],
    }),
  } as any;
  const localPredicates = {
    selectForExtraction: async () => null,
  } as any;
  const extractionCache = {
    computeKey: () => 'k',
    get: () => undefined,
    set: () => {},
  } as any;
  const localNer = {
    isEnabled: () => false,
    extract: async () => [],
  } as any;
  const extractionPatterns = {
    lookup: async () => undefined,
    record: async () => {},
  } as any;

  const llm = new ExtractorLlmService(config);
  // Replace the private callLlm with a scripted stub. The driver
  // calls callLlm once per pass; scripted[i] is returned on pass i.
  let call = 0;
  (llm as any).callLlm = async () => scripted[call++ % scripted.length];
  const local = new ExtractorLocalService(localNer, extractionPatterns);
  // Short-circuit trySkip so the test exercises the LLM / multi-pass
  // branch directly.
  (local as any).trySkip = async () => null;
  const refine = new ExtractorRefineService(registry, localPredicates);
  const runner = new ExtractorRunnerService(llm, local, refine, decisions);
  return new ExtractorService(extractionCache, registry, runner);
}

describe('ExtractorService N-pass driver', () => {
  it('single-pass (default) does NOT attach extractionEntropy', async () => {
    // Single fact, identical predicate+object. With scPasses=1 we hit
    // the single-pass branch and the field stays absent.
    const svc = mkExtractor(1, [
      {
        entities: [{ name: 'A', type: 'customer' }],
        facts: [
          {
            entityIndex: 0,
            clauseIndex: 0,
            predicate: 'name',
            valueSpan: 'A',
            confidence: 0.9,
          },
        ],
        clauses: [{ index: 0, span: 'A' }],
        edges: [],
      },
    ]);
    const res = await svc.extract('hello A', 'co_test');
    expect(res.facts).toHaveLength(1);
    expect(res.facts[0]!.extractionEntropy).toBeUndefined();
    expect(res.facts[0]!.extractionAgreement).toBeUndefined();
  });

  it('one sample is checked against the text too (the document check drops what it does not state)', async () => {
    const asked: string[] = [];
    const decisions = {
      enabled: (lane: string) => lane === 'extraction_check',
      confident: () => true,
      decide: async (_lane: string, req: { questions: Record<string, unknown> }) => {
        asked.push(...Object.keys(req.questions));
        return {
          model: 'stub',
          usage: { inputTokens: 0, outputTokens: 0 },
          answers: Object.fromEntries(
            Object.keys(req.questions).map((q) => [q, { type: 'noul', noul: 0.02 }]),
          ),
        };
      },
    };
    const svc = mkExtractor(
      1,
      [
        {
          entities: [{ name: 'A', type: 'customer' }],
          facts: [
            {
              entityIndex: 0,
              clauseIndex: 0,
              predicate: 'name',
              valueSpan: 'A',
              confidence: 0.9,
            },
          ],
          clauses: [{ index: 0, span: 'A' }],
          edges: [],
        },
      ],
      decisions,
    );
    const res = await svc.extract('hello A', 'co_test');
    expect(asked.length).toBeGreaterThan(0);
    expect(res.facts).toHaveLength(0);
  });

  it('three-pass consensus → entropy ≈ 0, agreement = 1', async () => {
    const allAgree = {
      entities: [{ name: 'A', type: 'customer' }],
      facts: [
        {
          entityIndex: 0,
          clauseIndex: 0,
          predicate: 'name',
          valueSpan: 'A',
          confidence: 0.9,
        },
      ],
      clauses: [{ index: 0, span: 'A' }],
      edges: [],
    };
    const svc = mkExtractor(3, [allAgree, allAgree, allAgree]);
    const res = await svc.extract('hello A', 'co_test');
    expect(res.facts).toHaveLength(1);
    expect(res.facts[0]!.extractionEntropy).toBeCloseTo(0, 3);
    expect(res.facts[0]!.extractionAgreement).toBe(1);
  });

  it('three-pass disagreement → positive entropy + agreement = 1/3', async () => {
    // valueSpan must exist verbatim in the text so applyGroundingGate
    // doesn't drop the rows. We use a text that contains every variant.
    // Entity name must also be span-grounded now, so use a name that
    // appears verbatim in the input ('Anna') rather than a bare 'A'.
    const make = (val: string) => ({
      entities: [{ name: 'Anna', type: 'customer' }],
      facts: [
        {
          entityIndex: 0,
          clauseIndex: 0,
          predicate: 'name',
          valueSpan: val,
          confidence: 0.9,
        },
      ],
      clauses: [{ index: 0, span: val }],
      edges: [],
    });
    const svc = mkExtractor(3, [make('Anna'), make('Boris'), make('Carla')]);
    const res = await svc.extract('Anna Boris Carla', 'co_test');
    // Three distinct clusters → entropy = log(3) nats. We expect three
    // facts (one exemplar per cluster) after the merge dedupe.
    expect(res.facts.length).toBe(3);
    for (const fact of res.facts) {
      expect(fact.extractionEntropy ?? 0).toBeGreaterThan(0.9);
      expect(fact.extractionAgreement).toBeCloseTo(1 / 3, 3);
    }
  });
});

/**
 * Ground rule 6: a dropped fact's claimed value and a dropped entity's name
 * are memory content. The span-grounding warnings once quoted both.
 */
describe('ExtractorService — grounding drops log no memory content', () => {
  it('names the predicate, the reason and the entity type, never the value or the name', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const svc = mkExtractor(1, [
        {
          entities: [
            { name: 'Anna', type: 'customer' },
            { name: 'Mxyzptlk Secretname', type: 'person' },
          ],
          facts: [
            {
              entityIndex: 0,
              clauseIndex: 0,
              predicate: 'lives_in',
              valueSpan: 'Zxqv-private-42',
              confidence: 0.9,
            },
          ],
          clauses: [{ index: 0, span: 'Anna lives somewhere' }],
          edges: [],
        },
      ]);
      await svc.extract('Anna lives somewhere', 'co_test');
      const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).toContain('span-grounding');
      expect(logged).not.toContain('Zxqv-private-42');
      expect(logged).not.toContain('Mxyzptlk');
    } finally {
      warn.mockRestore();
    }
  });
});

/**
 * A dry key (2026-10-29, local stand): every pass answered 429 "no credits",
 * the runner folded it into a status-less "transient failure", and the batch
 * reader halved the group down to single turns — 1238 refused passes in one
 * run. The refusal now keeps its status on the background path.
 */
describe('ExtractorService — every pass refused by the provider', () => {
  const dry = () =>
    Object.assign(new Error('429 You have no credits remaining'), {
      status: 429,
      code: 'insufficient_quota',
    });

  function refusing(): ExtractorService {
    const svc = mkExtractor(3, [{ entities: [], facts: [], clauses: [], edges: [] }]);
    (svc as any).runner.llm.callLlm = async () => {
      throw dry();
    };
    return svc;
  }

  it('a background read throws the refusal itself, status intact', async () => {
    await expect(
      refusing().extractBackground({ text: 'hello A', companyId: 'co_test' }),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('the request path keeps its contract: an empty result, no throw', async () => {
    await expect(refusing().extract('hello A', 'co_test')).resolves.toMatchObject({
      facts: [],
    });
  });
});
