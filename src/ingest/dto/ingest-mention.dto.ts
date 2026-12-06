import { IsString, IsOptional, IsArray, IsObject, IsISO8601, MaxLength } from 'class-validator';

export interface MentionContextRef {
  vertical: string;
  conversationId?: string;
  messageId?: string;
  eventId?: string;
  // Provenance of the recorder that produced this mention. Flows into the
  // fact `source.recorder`, which keys source-trust via fn::source_key_of
  // (`vertical:recorder`). When omitted, the ingest path defaults it to the
  // extraction model id so LLM-extracted facts get a per-model trust bucket
  // instead of collapsing to the recorder-less `vertical:_`.
  recorder?: string;
}

export interface KnownEntity {
  vertical: string;
  id: string;
  /**
   * Participant role in this turn. `speaker` = who is talking (first-person
   * "I/me/my" resolves here); `addressee` = who they address (second-person
   * "you/your" resolves here). Absent = a plain entity anchor with no
   * coreference role.
   */
  role?: string;
  /**
   * Display name of the participant, when known. Lets the ingest path
   * resolve a third-person self-mention ("Caroline said …" spoken BY
   * Caroline) to the same entity as the first-person path, and lets the
   * extractor be told who is speaking. Optional — absent falls back to
   * pronoun-only coreference.
   */
  name?: string;
}

/** The mention text cap, shared with the MCP batch door (remember_conversation). */
export const MENTION_TEXT_MAX = 16_000;

export class IngestMentionDto {
  // Hard ceiling on mention text. A 16 000-char mention chunks to
  // ~4 000 tokens for the extractor — well above any realistic chat
  // message or doc paragraph, but small enough that a malicious 1 MB
  // payload can't blow the OpenAI bill. Service-side truncation in
  // ExtractorService is the defence-in-depth backstop.
  @IsString()
  @MaxLength(MENTION_TEXT_MAX)
  text!: string;

  /**
   * Where the text came from. Optional since the two-line quickstart:
   * an agent capturing a conversation has a `text` and a user, and
   * nothing else it can honestly fill in. Absent means the `chat`
   * vertical, which is what a conversational mention is.
   *
   * The default is a property initializer rather than a service-side
   * `??`: the global ValidationPipe runs with `transform: true`, so
   * class-transformer constructs the DTO (running initializers) and
   * then assigns the supplied keys over it. An absent key keeps the
   * default, a supplied one wins, and every downstream reader still
   * sees a required field — no optionality leaks past the surface.
   */
  @IsObject()
  contextRef: MentionContextRef = { vertical: 'chat' };

  @IsOptional()
  @IsArray()
  knownEntities?: KnownEntity[];

  /**
   * Per-user scope (migration 0055; audit 2026-08-21 P0). Stamps the
   * captured episode turn AND every extracted fact with this end-user —
   * invisible to other users of the tenant and to requests that don't
   * assert a userId (fail-closed reads). Caller-asserted for M2M
   * credentials; a user-bound token pins it to the token's own user
   * (mismatch = 403) at the service entry. NOTE: entities minted by
   * mention extraction stay tenant-global (name/type nodes only — the
   * personal CONTENT lives on the fenced facts and episodes; same model
   * as a bare-entityId direct fact ingest).
   */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  userId?: string | undefined;

  /**
   * Event time of the mention. Optional: "now" is right for anything
   * captured live, and a caller replaying history — the case where this
   * genuinely matters — always knows the timestamp and passes it.
   * Evaluated per request, at DTO construction.
   */
  @IsISO8601()
  emittedAt: string = new Date().toISOString();

  /**
   * IANA timezone of the speaker's session (e.g. 'Asia/Tokyo'). When
   * event-time extraction resolves a relative expression ("yesterday", "3
   * days ago"), this anchors it to the speaker's LOCAL calendar day so a
   * message near a UTC day boundary isn't shifted. Absent or unknown ⇒
   * UTC-day behavior — never rejects the ingest.
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string | undefined;

  /**
   * Caller meta: operator vocabulary about the turn (an inbox's
   * `conversation_id`, `channel`, `direction`, `author`). The same rule
   * as document `meta` and fact `metadata` (src/common/caller-meta-gate.ts):
   * snake_case keys, scalar values ≤256 chars, ≤16 keys, 400
   * `invalid_meta` on anything else unless SOURCE_META_STRICT=0. Kept on
   * the stored document (or, on the direct path, each fact's
   * `source.meta`), so ABAC source rules match it and the user's forget
   * erases it with the turn.
   */
  @IsOptional()
  @IsObject()
  meta?: Record<string, unknown>;
}
