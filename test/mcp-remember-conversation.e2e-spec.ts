/**
 * remember_conversation (#1055) — end-to-end on a real DB.
 *
 * Raw conversation turns over MCP land as episodes through the mention
 * path, each with the time it was said, its conversation and its
 * messageId, recorded by the acting agent; a resend is a no-op for the
 * turns already captured; the answer carries counts, never content.
 * Episode-only ingest keeps the run model-free.
 */
import type { AppFixture } from './app-fixture';
import { createApp } from './app-fixture';

describe('MCP remember_conversation (e2e)', () => {
  let f: AppFixture;
  const auth = () => ({ Authorization: `Bearer ${f.apiKey}` });
  const FLAGS = ['EPISODE_SUBSTRATE_ENABLED', 'INGEST_EPISODE_ONLY', 'EPISODES_API_ENABLED'];
  const saved: Record<string, string | undefined> = {};

  beforeAll(async () => {
    for (const k of FLAGS) {
      saved[k] = process.env[k];
      process.env[k] = '1';
    }
    f = await createApp({ companyId: 'co_mcp_remember_conversation_e2e' });
  }, 120_000);

  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (f) await f.close();
  });

  function parseSse(text: string): any {
    const events: any[] = [];
    for (const line of text.split('\n')) {
      if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)));
    }
    return events[events.length - 1];
  }

  async function rpc(body: Record<string, unknown>): Promise<any> {
    const res = await f.http
      .post(`/mcp/${f.companyId}`)
      .set({ ...auth(), Accept: 'application/json, text/event-stream' })
      .send(body);
    expect(res.status).toBe(200);
    const ct = String(res.headers['content-type'] ?? '');
    if (ct.includes('text/event-stream')) return parseSse(res.text ?? res.body.toString());
    return res.body;
  }

  const toolCall = (name: string, args: Record<string, unknown>): Promise<any> =>
    rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } });

  const episodes = async (): Promise<any[]> => {
    const res = await f.http.get('/v1/episodes?conversationId=cc-session-1&limit=50').set(auth());
    expect(res.status).toBe(200);
    return res.body.episodes;
  };

  const turns = [
    { text: 'We picked Postgres for the ledger.', at: '2026-11-01T09:00:00.000Z', messageId: 'u1' },
    {
      text: 'I will draft the schema next.',
      at: '2026-11-01T09:01:00.000Z',
      role: 'assistant',
      messageId: 'a1',
    },
    { text: 'Ship it before Friday.', at: '2026-11-01T09:05:00.000Z', messageId: 'u2' },
  ];

  it('is listed to a brain:write caller', async () => {
    const out = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    const names = (out.result?.tools ?? []).map((t: { name: string }) => t.name);
    expect(names).toContain('remember_conversation');
  });

  it('stores each turn as an episode with its own time, conversation and messageId', async () => {
    const out = await toolCall('remember_conversation', {
      conversationId: 'cc-session-1',
      turns,
      timezone: 'Europe/Lisbon',
    });
    expect(out.result.isError).toBeFalsy();
    expect(out.result.structuredContent).toEqual({ accepted: 3, duplicates: 0, deferred: 0 });
    // Counts only: none of the stored text comes back.
    expect(JSON.stringify(out.result)).not.toContain('Postgres');

    const rows = await episodes();
    expect(rows.map((e) => [e.messageId, e.occurredAt]).sort()).toEqual(
      turns.map((t) => [t.messageId, t.at]).sort(),
    );
    for (const e of rows) {
      expect(e.conversationId).toBe('cc-session-1');
      expect(String(e.source?.recorder)).toMatch(/^mcp_agent/);
    }
  });

  it('is idempotent on (conversationId, messageId): a resend stores only the new turn', async () => {
    const out = await toolCall('remember_conversation', {
      conversationId: 'cc-session-1',
      turns: [...turns, { text: 'Friday it is.', at: '2026-11-01T09:06:00.000Z', messageId: 'u3' }],
    });
    expect(out.result.isError).toBeFalsy();
    expect(out.result.structuredContent).toEqual({ accepted: 1, duplicates: 3, deferred: 0 });
    expect(await episodes()).toHaveLength(4);
  });

  it('refuses a batch over 50 turns at the schema', async () => {
    const many = Array.from({ length: 51 }, (_, i) => ({
      text: `turn ${i}`,
      at: '2026-11-01T10:00:00.000Z',
      messageId: `bulk${i}`,
    }));
    const out = await toolCall('remember_conversation', {
      conversationId: 'cc-session-2',
      turns: many,
    });
    expect(out.error ?? out.result?.isError).toBeTruthy();
  });
});
