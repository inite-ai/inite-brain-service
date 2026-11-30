/**
 * Embeds that DECIDE a write without being persisted themselves must take
 * the write lane (`embed(text, 'write')`). With the model host unloading
 * an idle embedder, a query-lane embed waits ~2 s and then fails — and at
 * these sites a failed embed silently becomes durable damage: the entity
 * name scan misses and mints a duplicate entity, predicate
 * canonicalization registers a near-duplicate predicate, the slot gate
 * skips supersession, extraction ranks no predicates, routing drops the
 * document's indexer. The write lane waits for the load like a write.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PredictScoringService } from '../src/ingest/predict-scoring.service';

const SITES: Array<[file: string, call: RegExp]> = [
  [
    'src/ingest/entity-candidates.service.ts',
    /this\.embedder\.embed\(`name: \$\{name\}`, 'write'\)/,
  ],
  ['src/ai/predicate-registry.service.ts', /this\.embedder\.embed\(contextText, 'write'\)/],
  [
    'src/ingest/predict-scoring.service.ts',
    /this\.embedder\.embed\(`\$\{predicate\}: \$\{object\}`, 'write'\)/,
  ],
  ['src/ai/local-predicate-selector.service.ts', /this\.embedder\.embed\(trimmed, 'write'\)/],
  ['src/indexers/indexer-router.service.ts', /ROUTER_HEAD_CHARS\), 'write'\)/],
  ['src/indexers/indexer-router.service.ts', /description!, 'write'\)/],
];

describe('write-deciding embeds take the write lane', () => {
  it.each(SITES)('%s', (file, call) => {
    const src = readFileSync(join(__dirname, '..', file), 'utf8');
    expect(src).toMatch(call);
  });

  it('the slot gate asks for a write-lane vector', async () => {
    const embed = jest.fn(async () => [0.1]);
    const svc = new PredictScoringService({ get: () => undefined } as never, { embed } as never);
    await svc.embedCandidate('works_at', 'Acme');
    expect(embed).toHaveBeenCalledWith('works_at: Acme', 'write');
  });
});
