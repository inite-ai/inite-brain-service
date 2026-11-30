/**
 * Record-id and external-ref key helpers. Pure and I/O-free; they lived in
 * ingest/ingest-utils.ts, and evidence/, episodes/, documents/,
 * source-plane/ and entities/ imported the ingest module for them (#1002).
 */

/** Strip the `table:` prefix off a SurrealDB record id, leaving the tail. */
export function idTailOf(rid: string): string {
  const i = rid.indexOf(':');
  return i === -1 ? rid : rid.slice(i + 1);
}

/**
 * Build a SurrealDB-safe externalRefs key. SurrealQL CONTENT treats dots
 * inside object keys as nested-path separators, so a key like
 * "rent.cust_42" silently expands into nested fields and is then dropped
 * by the schemafull `externalRefs: object` constraint. Replace dots with
 * a double underscore — the original `vertical.entityId` form is
 * recoverable but stored unambiguously as a single property.
 */
export function externalRefKey(vertical: string, id: string): string {
  const safe = (s: string) => s.replace(/\./g, '__');
  return `${safe(vertical)}__${safe(id)}`;
}

/**
 * The external-ref key of a (vertical, id) reference under a per-user
 * scope (migration 0055). The UNIQUE key is the dedup axis, so a
 * user-scoped ref must never collide with the tenant-global one — or
 * another user's — for the same (vertical, id): the scope is folded into
 * the key. The separator MUST be a byte externalRefKey never emits, or a
 * dotted id folds into the marker and a tenant-global ref collides with
 * a user-scoped one (global "x.u.bob" → "x__u__bob" == scoped ("x", user
 * "bob") under the old "__u__" marker — no crafted input needed).
 * externalRefKey only ever produces [word]/`__`, never a colon, so
 * "::u::" cannot be forged from the (vertical, id) side. No userId → the
 * plain tenant-global key.
 */
export function scopedRefKey(vertical: string, id: string, userId: string | undefined): string {
  const base = externalRefKey(vertical, id);
  return userId ? `${base}::u::${userId}` : base;
}
