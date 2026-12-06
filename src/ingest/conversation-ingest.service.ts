import { Injectable, Logger, Optional } from '@nestjs/common';
import { pinUserScope } from '../auth/user-scope';
import { envFlagEnabled } from '../common/env-validation';
import { mentionIngestLimit } from '../common/ingest-throttle';
import { SurrealThrottlerStorage } from '../common/surreal-throttler.storage';
import type { IngestMentionDto, KnownEntity } from './dto/ingest-mention.dto';
import { EpisodeStoreService } from './episode-store.service';
import { IngestService } from './ingest.service';
import { mcpAgentRecorder } from './rest-recorder';
import { userEntityRef } from './user-entity';

/** One turn of a conversation, as an agent that holds the transcript sends it. */
export interface ConversationTurn {
  text: string;
  /** When the turn was said (ISO 8601): the turn's event time. */
  at: string;
  /** Absent = the user's own turn, as on POST /v1/ingest/mention. */
  role?: 'user' | 'assistant' | undefined;
  /** The client's id for the turn; the idempotency key with the conversation. */
  messageId?: string | undefined;
}

export interface RememberConversationInput {
  conversationId: string;
  /** Oldest first. */
  turns: ConversationTurn[];
  anchors?: KnownEntity[] | undefined;
  timezone?: string | undefined;
}

/** Who is writing: the agent behind the credential and its rate-limit identity. */
export interface ConversationCaller {
  actorId?: string | undefined;
  /** The credential's bucket key (the caller key hash), never the token itself. */
  trackerKey: string;
}

/** Counts only: a capture answer never carries the content it stored. */
export interface RememberConversationResult {
  /** Turns handed to the mention ingest path. */
  accepted: number;
  /** Turns this user already had in this conversation (or repeated within the batch). */
  duplicates: number;
  /** Turns not taken because the per-credential mention rate was spent; resend them. */
  deferred: number;
}

/** The mention route's window (src/ingest/ingest.controller.ts `@Throttle`). */
const MENTION_WINDOW_MS = 60_000;

/**
 * A batch of conversation turns into memory, one mention per turn.
 *
 * The MCP surface had no way to capture raw turns: an OAuth-only client
 * (the Claude Code plugin's default install, a directory connector) could
 * recall but not write a session, because capture needed the REST key
 * path (#1055). This is POST /v1/ingest/mention for a batch, and nothing
 * else: every turn goes through IngestService.ingestMention, so the caps,
 * the episode substrate, background extraction, the user's pinned scope
 * and the forget cascade are the mention path's own.
 *
 * Idempotent on (conversation, messageId) for the user: the episode store
 * already keeps the TURN single (INSERT IGNORE on its unique key), but
 * the extraction behind it would run again, so turns whose key is already
 * captured are skipped before ingest, read-only. A turn without a
 * messageId is keyed the way the episode store keys it (time + text).
 *
 * Rate: one MCP request carries up to 50 turns, so the request-level
 * throttle alone would let a batch writer exceed what the mention route
 * allows. Each new turn takes one hit from a per-credential bucket with
 * the mention route's own limit (mentionIngestLimit) and window; once it
 * is spent the rest of the batch is returned as `deferred`, which an
 * idempotent resend picks up.
 */
@Injectable()
export class ConversationIngestService {
  private readonly logger = new Logger(ConversationIngestService.name);

  constructor(
    private readonly ingest: IngestService,
    private readonly episodes: EpisodeStoreService,
    @Optional() private readonly throttle?: SurrealThrottlerStorage,
  ) {}

  async remember(
    companyId: string,
    input: RememberConversationInput,
    caller: ConversationCaller,
  ): Promise<RememberConversationResult> {
    // The same pin the mention path applies at its entry, taken here too
    // because the duplicate check reads this user's slice only.
    const userId = pinUserScope(undefined);
    const recorder = mcpAgentRecorder(caller.actorId);
    const dtos = input.turns.map((turn) => this.mentionOf(input, turn, { recorder, userId }));
    const keys = dtos.map((dto) => this.episodes.turnKey(dto));
    const captured = await this.episodes.capturedTurnKeys(companyId, {
      userId,
      conversationId: input.conversationId,
      keys: [...new Set(keys)],
    });

    const out: RememberConversationResult = { accepted: 0, duplicates: 0, deferred: 0 };
    const seen = new Set<string>();
    let spent = false;
    for (const [i, dto] of dtos.entries()) {
      const key = keys[i]!;
      if (captured.has(key) || seen.has(key)) {
        out.duplicates += 1;
        continue;
      }
      seen.add(key);
      // Once the bucket is spent, the rest of the batch waits for a resend
      // (no further hits are taken, so a deferred turn costs nothing).
      spent = spent || !(await this.takeTurn(caller.trackerKey));
      if (spent) {
        out.deferred += 1;
        continue;
      }
      const res = (await this.ingest.ingestMention(companyId, dto)) as {
        skipped?: boolean;
        reason?: string;
      };
      // The document path keys a turn on its content hash: a replayed
      // text is recognised there even without a messageId.
      if (res?.skipped === true && res.reason === 'duplicate') out.duplicates += 1;
      else out.accepted += 1;
    }
    this.logger.log(
      `remember_conversation companyId=${companyId} turns=${dtos.length} ` +
        `accepted=${out.accepted} duplicates=${out.duplicates} deferred=${out.deferred}`,
    );
    return out;
  }

  /**
   * The mention one turn becomes. An assistant turn names the agent as its
   * speaker (and the user, when there is one, as the addressee): without
   * that, the mention path makes the user the speaker of every turn and
   * the assistant's "I will refactor X" would be filed as the user's own.
   * A speaker the caller anchored itself always wins.
   */
  private mentionOf(
    input: RememberConversationInput,
    turn: ConversationTurn,
    ctx: { recorder: string; userId: string | undefined },
  ): IngestMentionDto {
    const anchors = input.anchors ?? [];
    const declaresSpeaker = anchors.some((a) => a.role === 'speaker');
    const roles: KnownEntity[] =
      turn.role === 'assistant' && !declaresSpeaker
        ? [
            { vertical: 'agent', id: ctx.recorder, role: 'speaker', name: 'assistant' },
            ...(ctx.userId ? [{ ...userEntityRef(ctx.userId), role: 'addressee' }] : []),
          ]
        : [];
    const knownEntities = [...roles, ...anchors];
    return {
      text: turn.text,
      contextRef: {
        vertical: 'chat',
        conversationId: input.conversationId,
        recorder: ctx.recorder,
        ...(turn.messageId !== undefined ? { messageId: turn.messageId } : {}),
      },
      emittedAt: turn.at,
      ...(knownEntities.length > 0 ? { knownEntities } : {}),
      ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
    };
  }

  /** One hit from the credential's mention bucket; false once it is spent. */
  private async takeTurn(trackerKey: string): Promise<boolean> {
    if (!this.throttle) return true;
    // The guard's own test switch (TenantThrottlerGuard.shouldSkip), inert
    // in production for the same reason.
    if (envFlagEnabled(process.env.THROTTLE_DISABLED) && process.env.NODE_ENV !== 'production') {
      return true;
    }
    const hit = await this.throttle.increment(
      `remember_conversation:${trackerKey}`,
      MENTION_WINDOW_MS,
      mentionIngestLimit(),
      MENTION_WINDOW_MS,
      'expensive',
    );
    return !hit.isBlocked;
  }
}
