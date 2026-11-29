/**
 * The linked lane asks its connections concurrently (bounded), and the
 * outcome reads exactly as the sequential loop's did: `results` and
 * `degraded` in connection order, a failed connection named in
 * `degraded` and skipped, a connector without `search` degraded by name.
 */
import { SourceLinkedService } from '../src/source-plane/source-linked.service';
import type { SourceConnectionService } from '../src/source-plane/source-connection.service';
import type { ToolObservationService } from '../src/outcomes/tool-observation.service';
import type { LinkedHit } from '../src/source-plane/connector';

interface Row {
  id: string;
  kind: string;
}

function harness(opts: {
  rows: Row[];
  /** Per-connection search behaviour. */
  search: Record<string, (release: Promise<void>) => Promise<LinkedHit[]>>;
}) {
  const live = { now: 0, max: 0 };
  let releaseAll!: () => void;
  const gate = new Promise<void>((r) => (releaseAll = r));
  const connections = {
    linked: async () => opts.rows,
    resolveConnector: (row: Row) => {
      const fn = opts.search[row.id];
      if (!fn) return { kind: row.kind };
      return {
        kind: row.kind,
        search: async () => {
          live.now += 1;
          live.max = Math.max(live.max, live.now);
          try {
            return await fn(gate);
          } finally {
            live.now -= 1;
          }
        },
      };
    },
    connectorUnavailable: () => 'unavailable',
    credentialFor: async () => null,
    sourceContext: async () => ({}),
    grantHints: async () => undefined,
    toConnectorView: (row: Row) => ({ id: row.id }),
  } as unknown as SourceConnectionService;
  let obs = 0;
  const observations = {
    recordCited: async () => `tool_observation:o${++obs}`,
  } as unknown as ToolObservationService;
  return { service: new SourceLinkedService(connections, observations), live, releaseAll };
}

const hit = (id: string): LinkedHit => ({ externalId: id, title: `t-${id}` });

describe('SourceLinkedService.search — bounded concurrent fan-out', () => {
  const saved = process.env.SOURCE_LINKED;
  beforeAll(() => {
    process.env.SOURCE_LINKED = '1';
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.SOURCE_LINKED;
    else process.env.SOURCE_LINKED = saved;
  });

  it('keeps connection order in results and degraded, skipping failures as before', async () => {
    const rows = ['c1', 'c2', 'c3', 'c4'].map((id) => ({ id, kind: 'gitlab' }));
    const { service, releaseAll } = harness({
      rows,
      search: {
        // c1 finishes LAST; order must still follow the connection list.
        c1: async (g) => {
          await g;
          await new Promise((r) => setTimeout(r, 5));
          return [hit('a')];
        },
        c2: async () => {
          throw new Error('c2 down');
        },
        c4: async (g) => {
          await g;
          return [hit('d')];
        },
        // c3 has no search → degraded by name.
      },
    });
    const run = service.search('co1', { query: 'q', k: 3 });
    releaseAll();
    const out = await run;
    expect(out.results.map((r) => [r.connectionId, r.hits.map((h) => h.externalId)])).toEqual([
      ['c1', ['a']],
      ['c4', ['d']],
    ]);
    expect(out.degraded).toEqual([
      { connectionId: 'c2', reason: 'c2 down' },
      {
        connectionId: 'c3',
        reason: 'gitlab: this connector cannot be asked a question (no search)',
      },
    ]);
  });

  it('asks connections at once, never more than four in flight', async () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({ id: `c${i}`, kind: 'gitlab' }));
    const search = Object.fromEntries(
      rows.map((r) => [
        r.id,
        async (g: Promise<void>) => {
          await g;
          return [hit(r.id)];
        },
      ]),
    );
    const { service, live, releaseAll } = harness({ rows, search });
    const run = service.search('co1', { query: 'q', k: 3 });
    // Let the first wave reach the connectors before releasing them.
    await new Promise((r) => setTimeout(r, 10));
    expect(live.now).toBe(4);
    releaseAll();
    const out = await run;
    expect(live.max).toBe(4);
    expect(out.results.map((r) => r.connectionId)).toEqual(rows.map((r) => r.id));
    expect(out.degraded).toEqual([]);
  });
});
