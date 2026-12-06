import type { HttpBrainClient } from './eval/http-brain-client';
import { SetupApplier } from './eval/runner/setup-applier';
import type { Scenario } from '../src/eval/types';

/**
 * The quality eval's extraction read-back. The nightly scored the content
 * briefing's predicate recall 0.00 with 10 facts extracted: the anchored
 * entity was not in the top 5 of a search over the text's first 80
 * characters, so nothing was read back. The profiles of the entities the
 * mention touched are the fallback.
 */
describe('quality eval extraction read-back', () => {
  const anchor = { vertical: 'content', id: 'acme' };
  const scenario = {
    id: 'content-brand',
    vertical: 'cross',
    setup: [
      {
        kind: 'mention',
        text: 'A briefing that names the brand only at the end.',
        knownEntities: [{ ...anchor, role: 'subject' }],
        expectedPredicates: ['brand_voice', 'tone_of_voice'],
      },
    ],
    queries: [],
  } as unknown as Scenario;

  function fakeBrain(opts: { searchHit: boolean; profileRefs: Record<string, string> }) {
    const profile = jest.fn((id: string) =>
      Promise.resolve(
        id === 'e2'
          ? {
              externalRefs: opts.profileRefs,
              facts: [{ predicate: 'brand_voice' }, { predicate: 'tone_of_voice' }],
            }
          : { externalRefs: {}, facts: [{ predicate: 'name' }] },
      ),
    );
    const brain = {
      ingest: {
        mention: jest
          .fn()
          .mockResolvedValue({ extractedEntityIds: ['e1', 'e2'], extractedFactIds: ['f1'] }),
      },
      drainExtraction: jest.fn().mockResolvedValue(undefined),
      search: jest.fn().mockResolvedValue({
        results: opts.searchHit
          ? [{ externalRefs: { content__acme: 'acme' }, facts: [{ predicate: 'brand_voice' }] }]
          : [{ externalRefs: { other__x: 'x' }, facts: [{ predicate: 'name' }] }],
      }),
      entities: { profile },
    };
    return { brain: brain as unknown as HttpBrainClient, profile };
  }

  let log: jest.SpyInstance;
  beforeEach(() => {
    log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => log.mockRestore());

  it('reads the anchored entity from the search hit when search finds it, without profile calls', async () => {
    const { brain, profile } = fakeBrain({ searchHit: true, profileRefs: {} });
    const { extractions } = await new SetupApplier(brain).apply(scenario);
    expect(extractions[0]?.observedPredicates).toEqual(['brand_voice']);
    expect(profile).not.toHaveBeenCalled();
  });

  it('falls back to the profiles of the extracted entities when search misses the anchor', async () => {
    const { brain } = fakeBrain({ searchHit: false, profileRefs: { content__acme: 'acme' } });
    const { extractions } = await new SetupApplier(brain).apply(scenario);
    expect(extractions[0]?.observedPredicates).toEqual(['brand_voice', 'tone_of_voice']);
    expect(extractions[0]?.predicateRecall).toBe(1);
  });

  it('on a miss, reports the read-back path and the refs it saw', async () => {
    const { brain } = fakeBrain({ searchHit: false, profileRefs: { content__other: 'other' } });
    const { extractions } = await new SetupApplier(brain).apply(scenario);
    expect(extractions[0]?.predicateRecall).toBe(0);
    const line = String(
      log.mock.calls
        .map((c: unknown[]) => c[0])
        .find((l) => String(l).includes('[extraction-debug]')),
    );
    expect(line).toContain('readback=miss');
    expect(line).toContain('refsSeen=["content__other"]');
  });
});
