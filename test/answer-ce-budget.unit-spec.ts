import { ConfigService } from '@nestjs/config';
import { CrossEncoderService } from '../src/ai/cross-encoder.service';
import {
  getCrossEncoderBudgetMs,
  runWithRequestContext,
  withCrossEncoderBudget,
} from '../src/common/request-context';
import { resolveStageBudgets } from '../src/search/internals/stage-budget';
import { scoreRpcTimeoutMs } from '../src/ai/cross-encoder/local-cross-encoder.provider';

/**
 * An answer read gives the local cross-encoder the answer budget: 2 s
 * scored ~18 of the 64-fact window on a 2-vCPU host, and LongMemEval-S
 * went 58/70 → 63/70 once the window was scored. A hit list keeps 2 s.
 */

describe('answer cross-encoder budget', () => {
  it('defaults to 8 s for answers and 2 s for hit lists; env overrides each', () => {
    expect(resolveStageBudgets({})).toMatchObject({ crossEncoder: 2000, crossEncoderAnswer: 8000 });
    expect(
      resolveStageBudgets({ SEARCH_STAGE_BUDGET_CROSS_ENCODER_ANSWER_MS: '5000' })
        .crossEncoderAnswer,
    ).toBe(5000);
  });

  it('rides the request context and keeps what the request already carried', () => {
    runWithRequestContext({ correlationId: 'c1', companyId: 'co' }, () => {
      expect(getCrossEncoderBudgetMs()).toBeUndefined();
      withCrossEncoderBudget(8000, () => {
        expect(getCrossEncoderBudgetMs()).toBe(8000);
      });
      expect(getCrossEncoderBudgetMs()).toBeUndefined();
    });
    expect(withCrossEncoderBudget(5000, () => getCrossEncoderBudgetMs())).toBe(5000);
  });

  describe('local scoring deadline', () => {
    const deadlines: number[] = [];
    const local = {
      warmup: jest.fn(async () => undefined),
      terminate: jest.fn(),
      isReady: () => true,
      score: jest.fn(async (_q: string, docs: string[], deadlineAt?: number) => {
        deadlines.push((deadlineAt ?? 0) - Date.now());
        return docs.map(() => 1);
      }),
    };
    const cfg = {
      get: <T>(key: string, dflt?: T) =>
        (key === 'SEARCH_STAGE_BUDGET_CROSS_ENCODER_MS' ? '2000' : dflt) as T,
    } as unknown as ConfigService;
    const svc = new CrossEncoderService(cfg, local as never);
    const cands = [
      { label: 'a', body: '' },
      { label: 'b', body: '' },
    ];

    beforeEach(() => (deadlines.length = 0));

    it('a hit list scores against the 2 s stage default', async () => {
      await svc.relevance('q', cands);
      expect(deadlines[0]).toBeLessThanOrEqual(2000);
      expect(deadlines[0]).toBeGreaterThan(1500);
    });

    it('an answer read scores against the budget on the request context', async () => {
      await withCrossEncoderBudget(8000, () => svc.relevance('q', cands));
      expect(deadlines[0]).toBeGreaterThan(7500);
    });

    it("the caller's explicit budget wins over the context", async () => {
      await withCrossEncoderBudget(8000, () => svc.relevance('q', cands, 3000));
      expect(deadlines[0]).toBeLessThanOrEqual(3000);
      expect(deadlines[0]).toBeGreaterThan(2500);
    });
  });

  it("the worker liveness check scales with the score's own deadline, not the 2 s default", () => {
    // A late chunk is not a wedge: twice the span plus a fixed margin.
    expect(scoreRpcTimeoutMs(2000, 1_000 + 8000, 1_000)).toBe(21_000);
    expect(scoreRpcTimeoutMs(2000, 1_000 + 500, 1_000)).toBe(9_000);
    expect(scoreRpcTimeoutMs(2000, undefined, 1_000)).toBe(9_000);
  });
});
