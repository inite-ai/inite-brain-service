/**
 * remember_conversation (#1055): raw conversation turns over MCP, one
 * mention per turn through the mention ingest path.
 *
 * Pinned here: the user comes from the credential (no userId input, and
 * the duplicate read is fenced to that user); every turn carries its own
 * time, the conversation and its messageId; the recorder is the acting
 * agent; a turn already captured (or repeated in the batch) is skipped
 * before ingest; the per-credential mention rate defers the rest of a
 * batch instead of exceeding it; the answer is counts only.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ConversationIngestService } from '../src/ingest/conversation-ingest.service';
import { EpisodeStoreService } from '../src/ingest/episode-store.service';
import { SurrealThrottlerStorage } from '../src/common/surreal-throttler.storage';
import { registerCaptureTools } from '../src/mcp/capture-tools';
import { runWithRequestContext } from '../src/common/request-context';
import type { IngestMentionDto } from '../src/ingest/dto/ingest-mention.dto';

type Lookup = { userId: string | undefined; conversationId: string; keys: string[] };

function harness(opts: { captured?: string[]; ingestReply?: unknown; limit?: string } = {}) {
  const mentions: IngestMentionDto[] = [];
  const lookups: Lookup[] = [];
  const ingest = {
    ingestMention: async (_c: string, dto: IngestMentionDto) => {
      mentions.push(dto);
      return opts.ingestReply ?? { skipped: false, extractedEntityIds: [], extractedFactIds: [] };
    },
  };
  // The real key derivation; only the database read is faked.
  const store = new EpisodeStoreService({} as never);
  const episodes = {
    turnKey: (dto: IngestMentionDto) => store.turnKey(dto),
    capturedTurnKeys: async (_c: string, q: Lookup) => {
      lookups.push(q);
      return new Set(opts.captured ?? []);
    },
  };
  const svc = new ConversationIngestService(
    ingest as never,
    episodes as never,
    new SurrealThrottlerStorage(),
  );
  return { svc, mentions, lookups };
}

const T = (n: number) => `2026-12-01T10:0${n}:00.000Z`;

describe('ConversationIngestService.remember', () => {
  const env = { ...process.env };
  beforeEach(() => {
    delete process.env.THROTTLE_DISABLED;
    delete process.env.INGEST_MENTION_VIA_DOCUMENT;
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('turns each turn into its own mention with its time, conversation, messageId and the agent recorder', async () => {
    const { svc, mentions } = harness();
    const out = await svc.remember(
      'co_1',
      {
        conversationId: 'sess-1',
        timezone: 'Europe/Berlin',
        turns: [
          { text: 'I moved to Lisbon', at: T(1), messageId: 'm1' },
          { text: 'Noted.', at: T(2), messageId: 'm2' },
        ],
      },
      { actorId: 'dcr_agent', trackerKey: 'k1' },
    );
    expect(out).toEqual({ accepted: 2, duplicates: 0, deferred: 0 });
    expect(mentions.map((m) => [m.text, m.emittedAt, m.contextRef])).toEqual([
      [
        'I moved to Lisbon',
        T(1),
        {
          vertical: 'chat',
          conversationId: 'sess-1',
          messageId: 'm1',
          recorder: 'mcp_agent:dcr_agent',
        },
      ],
      [
        'Noted.',
        T(2),
        {
          vertical: 'chat',
          conversationId: 'sess-1',
          messageId: 'm2',
          recorder: 'mcp_agent:dcr_agent',
        },
      ],
    ]);
    expect(mentions[0]!.timezone).toBe('Europe/Berlin');
    // No userId on the mention: the mention entry pins the credential's own.
    expect(mentions[0]!.userId).toBeUndefined();
  });

  it('reads duplicates in the credential user slice only', async () => {
    const { svc, lookups } = harness();
    await runWithRequestContext({ correlationId: 'c', authUserId: 'u-7' }, () =>
      svc.remember(
        'co_1',
        { conversationId: 'sess-1', turns: [{ text: 'hello there', at: T(1), messageId: 'm1' }] },
        { trackerKey: 'k1' },
      ),
    );
    expect(lookups).toEqual([{ userId: 'u-7', conversationId: 'sess-1', keys: ['m1'] }]);
  });

  it('skips turns already captured and turns repeated in the batch, before ingest', async () => {
    const { svc, mentions } = harness({ captured: ['m1'] });
    const out = await svc.remember(
      'co_1',
      {
        conversationId: 'sess-1',
        turns: [
          { text: 'old turn', at: T(1), messageId: 'm1' },
          { text: 'new turn', at: T(2), messageId: 'm2' },
          { text: 'new turn', at: T(2), messageId: 'm2' },
        ],
      },
      { trackerKey: 'k1' },
    );
    expect(out).toEqual({ accepted: 1, duplicates: 2, deferred: 0 });
    expect(mentions.map((m) => m.contextRef.messageId)).toEqual(['m2']);
  });

  it('keys a turn without a messageId the way the episode store does (time + text)', async () => {
    const store = new EpisodeStoreService({} as never);
    const key = store.turnKey({ contextRef: { vertical: 'chat' }, emittedAt: T(1), text: 'same' });
    const { svc, mentions } = harness({ captured: [key] });
    const out = await svc.remember(
      'co_1',
      { conversationId: 'sess-1', turns: [{ text: 'same', at: T(1) }] },
      { trackerKey: 'k1' },
    );
    expect(out).toEqual({ accepted: 0, duplicates: 1, deferred: 0 });
    expect(mentions).toHaveLength(0);
  });

  it('counts a turn the document path recognised as a replay as a duplicate', async () => {
    const { svc } = harness({
      ingestReply: { skipped: true, reason: 'duplicate', extractedEntityIds: [] },
    });
    const out = await svc.remember(
      'co_1',
      { conversationId: 'sess-1', turns: [{ text: 'again', at: T(1) }] },
      { trackerKey: 'k1' },
    );
    expect(out).toEqual({ accepted: 0, duplicates: 1, deferred: 0 });
  });

  it('defers the rest of a batch once the mention rate is spent (direct path: 10/min)', async () => {
    const { svc, mentions } = harness();
    const turns = Array.from({ length: 12 }, (_, i) => ({
      text: `turn ${i}`,
      at: T(1),
      messageId: `m${i}`,
    }));
    const out = await svc.remember('co_1', { conversationId: 's', turns }, { trackerKey: 'k2' });
    expect(out).toEqual({ accepted: 10, duplicates: 0, deferred: 2 });
    expect(mentions).toHaveLength(10);
    // The bucket is the credential's, across calls.
    const again = await svc.remember(
      'co_1',
      { conversationId: 's', turns: turns.slice(10) },
      { trackerKey: 'k2' },
    );
    expect(again).toEqual({ accepted: 0, duplicates: 0, deferred: 2 });
  });

  it('names the agent as the speaker of an assistant turn, the user as its addressee', async () => {
    const { svc, mentions } = harness();
    await runWithRequestContext({ correlationId: 'c', authUserId: 'u-7' }, () =>
      svc.remember(
        'co_1',
        {
          conversationId: 's',
          turns: [
            { text: 'I will refactor the parser', at: T(1), role: 'assistant' },
            { text: 'Thanks', at: T(2), role: 'user' },
          ],
          anchors: [{ vertical: 'repo', id: 'brain' }],
        },
        { actorId: 'dcr_agent', trackerKey: 'k3' },
      ),
    );
    expect(mentions[0]!.knownEntities).toEqual([
      { vertical: 'agent', id: 'mcp_agent:dcr_agent', role: 'speaker', name: 'assistant' },
      { vertical: 'user', id: 'u-7', role: 'addressee' },
      { vertical: 'repo', id: 'brain' },
    ]);
    // A user turn carries the anchors alone; the mention path makes the user the speaker.
    expect(mentions[1]!.knownEntities).toEqual([{ vertical: 'repo', id: 'brain' }]);
  });
});

describe('remember_conversation tool', () => {
  function register(conversation: unknown) {
    const handlers: Record<string, (args: unknown) => Promise<unknown>> = {};
    const configs: Record<string, { inputSchema: Record<string, unknown> }> = {};
    const server = {
      registerTool: (
        name: string,
        cfg: { inputSchema: Record<string, unknown> },
        cb: (args: unknown) => Promise<unknown>,
      ) => {
        handlers[name] = cb;
        configs[name] = cfg;
        return { remove: () => undefined };
      },
    } as unknown as McpServer;
    registerCaptureTools({
      server,
      companyId: 'co_1',
      actorKeyHash: 'sha256:key',
      actorId: 'dcr_agent',
      deps: { conversation: conversation as never },
    });
    return { handlers, configs };
  }

  it('takes no userId and no recorder from the caller', () => {
    const { configs } = register({});
    const keys = Object.keys(configs['remember_conversation']!.inputSchema);
    // `run` (#1043) names a run the turns belong to, never a user or recorder.
    expect(keys.sort()).toEqual(['anchors', 'conversationId', 'run', 'timezone', 'turns']);
  });

  it('passes the credential identity through and answers counts only', async () => {
    const calls: unknown[][] = [];
    const conversation = {
      remember: async (...args: unknown[]) => {
        calls.push(args);
        return { accepted: 1, duplicates: 0, deferred: 0 };
      },
    };
    const { handlers } = register(conversation);
    const res = (await handlers['remember_conversation']!({
      conversationId: 's',
      turns: [{ text: 'a private sentence', at: T(1), messageId: 'm1' }],
    })) as { content: Array<{ text: string }>; structuredContent: unknown };
    expect(calls[0]![0]).toBe('co_1');
    expect(calls[0]![1]).toEqual({
      conversationId: 's',
      turns: [{ text: 'a private sentence', at: T(1), messageId: 'm1' }],
    });
    expect(calls[0]![2]).toEqual({ actorId: 'dcr_agent', trackerKey: 'sha256:key' });
    expect(res.structuredContent).toEqual({ accepted: 1, duplicates: 0, deferred: 0 });
    expect(res.content[0]!.text).not.toContain('private');
  });
});
