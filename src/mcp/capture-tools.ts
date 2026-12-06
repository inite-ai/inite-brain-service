import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { isoDateTime } from './iso-datetime';
import { asStructuredContent } from './structured';
import { MENTION_TEXT_MAX } from '../ingest/dto/ingest-mention.dto';
import type { ConversationIngestService } from '../ingest/conversation-ingest.service';
import type { MetricsService } from '../metrics/metrics.service';
import { RUN_ARG } from './run-context';

/** The most turns one call carries (#1055): a hook's flush, not an archive import. */
export const REMEMBER_CONVERSATION_MAX_TURNS = 50;

/**
 * remember_conversation input. No `userId`: the turns belong to the
 * credential's own user (pinned at the mention entry), so a batch can
 * never be filed under somebody else. No recorder either: it is the
 * acting agent, stamped server-side.
 */
const REMEMBER_CONVERSATION_INPUT = {
  conversationId: z.string().min(1).max(512),
  turns: z
    .array(
      z.object({
        text: z.string().min(1).max(MENTION_TEXT_MAX),
        at: isoDateTime().describe('When it was said'),
        role: z.enum(['user', 'assistant']).optional(),
        messageId: z.string().min(1).max(512).optional(),
      }),
    )
    .min(1)
    .max(REMEMBER_CONVERSATION_MAX_TURNS)
    .describe('Oldest first'),
  anchors: z
    .array(
      z.object({
        vertical: z.string().min(1).max(200),
        id: z.string().min(1).max(512),
        role: z.string().max(64).optional(),
        name: z.string().max(200).optional(),
      }),
    )
    .max(20)
    .optional()
    .describe('Known entities; role speaker/addressee'),
  timezone: z.string().max(64).optional().describe('IANA'),
  run: RUN_ARG,
};

/**
 * The capture door over MCP: raw conversation turns into memory, the
 * batch twin of POST /v1/ingest/mention (#1055). An OAuth-only client
 * holds no API key, so before this it could recall a session and never
 * write one. Registered under brain:write; not in the `core` profile
 * (hooks call it, a model need not see it).
 */
export function registerCaptureTools({
  server,
  companyId,
  deps,
  actorKeyHash,
  actorId,
}: {
  server: McpServer;
  companyId: string;
  deps: { conversation: ConversationIngestService; metrics?: MetricsService | undefined };
  /** The credential's rate-limit identity (caller key hash). */
  actorKeyHash: string;
  /** Acting client (agent) identity — the turns' recorder. */
  actorId?: string | undefined;
}): void {
  server.registerTool(
    'remember_conversation',
    {
      title: 'Remember conversation turns',
      description:
        'Stores raw conversation turns, each as a mention at its own time. Idempotent per conversationId + messageId. Returns counts: accepted, duplicates, deferred (rate-limited; resendable).',
      inputSchema: REMEMBER_CONVERSATION_INPUT,
      annotations: { idempotentHint: true },
    },
    async (args) => {
      // G9 write-anomaly signal, the `mcp` origin overlay (record_fact's
      // idiom); each turn also counts on the `mention` path.
      deps.metrics?.countIngestWrite('mcp');
      const out = await deps.conversation.remember(
        companyId,
        {
          conversationId: args.conversationId,
          turns: args.turns.map(({ text, at, role, messageId }) => ({
            text,
            at,
            ...(role !== undefined ? { role } : {}),
            ...(messageId !== undefined ? { messageId } : {}),
          })),
          ...(args.anchors !== undefined
            ? {
                anchors: args.anchors.map(({ vertical, id, role, name }) => ({
                  vertical,
                  id,
                  ...(role !== undefined ? { role } : {}),
                  ...(name !== undefined ? { name } : {}),
                })),
              }
            : {}),
          ...(args.timezone !== undefined ? { timezone: args.timezone } : {}),
        },
        { actorId, trackerKey: actorKeyHash },
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(out) }],
        structuredContent: asStructuredContent(out),
      };
    },
  );
}
