/**
 * The ingest preflight's bitemporal cosine gate runs on a score SurrealDB
 * computes (cosineSimilaritySql … AS sim) instead of on the prior vectors
 * shipped to JS. These pins hold the decision identical:
 *
 *  - the priors SELECT projects `sim` (bound to `$cand`) and no
 *    `embedding` column; non-bitemporal reads project neither and bind
 *    no `$cand` (the policy-first skip is unchanged);
 *  - sameSlot keeps exactly the priors the old JS gate kept — a score at
 *    the threshold passes, below fails, a width-mismatched prior (NONE)
 *    never shares the slot — so wouldOutcome is unchanged.
 */
import type { ConfigService } from '@nestjs/config';
import { IngestPredictionService } from '../src/ingest/ingest-predictor.service';
import { PredictScoringService } from '../src/ingest/predict-scoring.service';
import type { PriorRow } from '../src/ingest/predictor-internals';
import type { SurrealService } from '../src/db/surreal.service';
import type { EmbedderService } from '../src/ai/embedder.service';
import type { PredicateRegistryService } from '../src/ai/predicate-registry.service';
import { cosineSimilarity, cosineSimilaritySql } from '../src/common/vector-math';

const THRESHOLD = 0.85;

function scoring(): PredictScoringService {
  const config = {
    get: (key: string) => (key === 'CONFLICT_SIMILARITY_THRESHOLD' ? String(THRESHOLD) : undefined),
  } as unknown as ConfigService;
  const embedder = { embed: async () => [1, 0] } as unknown as EmbedderService;
  return new PredictScoringService(config, embedder);
}

/** The pre-change JS gate, verbatim in meaning. */
function oldGate(cand: number[], embedding: number[] | undefined): boolean {
  return (
    Array.isArray(embedding) &&
    embedding.length === cand.length &&
    cosineSimilarity(cand, embedding) >= THRESHOLD
  );
}

/** What cosineSimilaritySql(..., 'NONE') yields for a stored vector. */
function dbSim(cand: number[], embedding: number[] | undefined): number | null {
  if (!Array.isArray(embedding) || embedding.length !== cand.length) return null;
  return cosineSimilarity(cand, embedding);
}

describe('PredictScoringService.sameSlot — score computed in SurrealDB', () => {
  const cand = [1, 0];
  const vectors: Array<[string, number[] | undefined]> = [
    ['identical', [1, 0]],
    ['near', [0.95, 0.31]],
    ['far', [0.6, 0.8]],
    ['orthogonal', [0, 1]],
    ['wider', [1, 0, 0]],
    ['zero', [0, 0]],
    ['none', undefined],
  ];

  it('keeps exactly the priors the JS gate kept', () => {
    const priors = vectors.map(
      ([id, emb]) =>
        ({
          id,
          predicate: 'p',
          object: id,
          validFrom: '2026-01-01',
          recordedAt: '2026-01-01',
          sim: dbSim(cand, emb),
        }) as PriorRow,
    );
    const kept = scoring()
      .sameSlot(priors)
      .map((p) => p.id);
    expect(kept).toEqual(vectors.filter(([, emb]) => oldGate(cand, emb)).map(([id]) => id));
    expect(kept).toEqual(['identical', 'near']);
  });

  it('a score exactly at the threshold passes; NONE and below fail', () => {
    const at = (sim: number | null) =>
      ({ id: 'x', predicate: 'p', object: 'o', validFrom: '', recordedAt: '', sim }) as PriorRow;
    const s = scoring();
    expect(s.sameSlot([at(THRESHOLD)])).toHaveLength(1);
    expect(s.sameSlot([at(THRESHOLD - 1e-9)])).toHaveLength(0);
    expect(s.sameSlot([at(null)])).toHaveLength(0);
  });
});

describe('IngestPredictionService — priors read projects the score, not the vectors', () => {
  function harness(semantics: string) {
    const calls: Array<{ sql: string; params?: Record<string, unknown> }> = [];
    const db = {
      query: async (sql: string, params?: Record<string, unknown>) => {
        calls.push({ sql, ...(params ? { params } : {}) });
        if (sql.includes('FROM type::record')) return [[{ id: 'knowledge_entity:e1' }]];
        if (sql.includes('FROM knowledge_fact')) {
          return [
            [
              {
                id: 'knowledge_fact:f1',
                predicate: 'lives_in',
                object: 'Paris',
                validFrom: '2025-01-01T00:00:00.000Z',
                recordedAt: '2025-01-01T00:00:00.000Z',
                source: { vertical: 'chat' },
                status: 'active',
                sim: 0.97,
              },
            ],
          ];
        }
        return [[]];
      },
    };
    const surreal = {
      withScopedCompany: async (_c: string, _s: unknown, fn: (d: unknown) => unknown) => fn(db),
    } as unknown as SurrealService;
    const registry = {
      getSnapshot: async () => ({}),
      policyFor: () => ({ semantics }),
      rowPolicyLookup: async () => () => ({ semantics }),
    } as unknown as PredicateRegistryService;
    return { svc: new IngestPredictionService(surreal, registry, scoring()), calls };
  }

  const args = {
    entityRef: { entityId: 'knowledge_entity:e1' },
    predicate: 'lives_in',
    object: 'Berlin',
    validFrom: '2026-01-01T00:00:00.000Z',
    source: { vertical: 'chat' },
  };

  it('bitemporal: `sim` bound to $cand, no embedding column; the gate decides on it', async () => {
    const { svc, calls } = harness('bitemporal');
    const out = await svc.predict('co1', args, ['brain:read', 'brain:read_pii']);
    const priors = calls.find((c) => c.sql.includes('FROM knowledge_fact'))!;
    expect(priors.sql).toContain(`${cosineSimilaritySql('embedding', '$cand', 'NONE')} AS sim`);
    expect(priors.sql).not.toMatch(/recordedAt,\s*embedding,/);
    expect(priors.params?.cand).toEqual([1, 0]);
    // sim 0.97 ≥ 0.85, the prior started earlier → it would be superseded.
    expect(out.wouldOutcome).toBe('SUPERSEDED');
  });

  it('single_active: no score projected, no $cand bound', async () => {
    const { svc, calls } = harness('single_active');
    await svc.predict('co1', args, ['brain:read', 'brain:read_pii']);
    const priors = calls.find((c) => c.sql.includes('FROM knowledge_fact'))!;
    expect(priors.sql).not.toContain('AS sim');
    expect(priors.sql).not.toContain('embedding');
    expect(priors.params).not.toHaveProperty('cand');
  });
});
