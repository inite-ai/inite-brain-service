import { restFactRecorder, withRestRecorder } from '../src/ingest/rest-recorder';
import { groundingStatusOf } from '../src/common/grounding-status';

/**
 * POST /v1/ingest/fact names the authenticated credential as the recorder
 * when the caller names none (src/ingest/ingest.controller.ts) — the same
 * rule MCP record_fact applies — so a REST-written fact is grounded and
 * the serving gate answers from it.
 */
describe('REST fact recorder', () => {
  it('stamps the acting client as recorder, which grounds the fact', () => {
    const source = withRestRecorder({ vertical: 'shop' }, 'crm-sync');
    expect(source).toEqual({ vertical: 'shop', recorder: 'api_client:crm-sync' });
    expect(groundingStatusOf(source)).toBe('grounded');
    expect(groundingStatusOf({ vertical: 'shop' })).toBe('ungrounded');
  });

  it('a static key with no actor is still named as the recorder', () => {
    expect(restFactRecorder(undefined)).toBe('api_client');
    expect(withRestRecorder({ vertical: 'shop' }, undefined).recorder).toBe('api_client');
  });

  it('keeps a recorder the caller names itself', () => {
    expect(withRestRecorder({ vertical: 'shop', recorder: 'indexer:git' }, 'x').recorder).toBe(
      'indexer:git',
    );
  });

  it('a blank recorder is replaced, not kept', () => {
    expect(withRestRecorder({ vertical: 'shop', recorder: '  ' }, 'x').recorder).toBe(
      'api_client:x',
    );
  });

  it('leaves a non-object source for the service to reject', () => {
    expect(withRestRecorder(null, 'x')).toBeNull();
    expect(withRestRecorder('nope', 'x')).toBe('nope');
  });
});
