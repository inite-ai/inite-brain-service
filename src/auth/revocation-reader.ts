/**
 * The reading side of INITE Auth's revocation feed.
 *
 * A signed access token is good until its `exp`, whatever happened to the
 * account since. Auth publishes the other half at
 * `GET <issuer>/v1/oauth/revocations`: "not valid before" moments by subject
 * and by client (an account disabled, its sessions ended, a client
 * suspended). A reader keeps that list in memory, refreshes it every few
 * seconds, and refuses a token signed before the moment listed for its
 * `sub`, its `client_id` (or `azp`), or the client acting in `act`:
 *
 *     refused when  iat < nbf        (seconds; a token with no `iat` is
 *                                     older than every entry)
 *
 * An entry names `sha256("<kind>:<identifier>")`, never the identifier.
 *
 * Freshness. The list is refreshed on demand, with no timer, so it works the
 * same in a long-lived server and in a function that lives for one request:
 * a check finds the list older than `poll_seconds` (5 by default, told by
 * the feed) and starts a refresh in the background; older than twice that,
 * it waits for the refresh. A change at Auth therefore reaches a reader that
 * is serving requests within about 2 × poll_seconds.
 *
 * When Auth cannot be reached the list goes stale, and a reader has to say
 * which way it fails:
 *
 *   - an ordinary check stays OPEN: the token is admitted on the list as it
 *     was last read, and `onStale` is called (by default one line on stderr
 *     a minute). An outage at Auth does not sign everyone out;
 *   - a check marked `sensitive` (an operator's session, money) stays open
 *     for `fail_closed_after_seconds` (60 by default, told by the feed) and
 *     then is CLOSED: refused with `feed_unavailable` until a refresh
 *     succeeds. A process that has never read the list counts the grace from
 *     its first attempt;
 *   - an issuer that answers 404 publishes no feed (an Auth older than the
 *     feed, a development IdP): there is nothing to wait for, so every check
 *     stays open and it is reported. Any other failure is an outage.
 *
 * No dependency: `fetch` and WebCrypto, so the same file runs in Node, in an
 * edge runtime and in a browser-less worker. This file is kept identical in
 * `@inite/auth-resource` (inite-auth-service) and `@inite/auth`
 * (inite-shared); the vectors in `revocation.vectors.json` hold every port.
 */

export type RevocationKind = 'sub' | 'client';

export interface RevocationEntry {
  k: RevocationKind;
  h: string;
  nbf: number;
  reason?: string;
}

interface FeedPage {
  epoch?: string;
  cursor?: string;
  reset?: boolean;
  more?: boolean;
  poll_seconds?: number;
  fail_closed_after_seconds?: number;
  entries?: RevocationEntry[];
}

export interface StaleFeed {
  /** How long since the list was last read (or since the first attempt, if never). */
  staleForMs: number;
  /** True when this check was refused for it. */
  closed: boolean;
  /** The last failure, in a word: `timeout`, `network`, or an HTTP status. */
  cause: string;
}

export interface RevocationReaderOptions {
  /** The token issuer; the feed is `<issuer>/v1/oauth/revocations`. */
  issuer: string;
  /** Sent as HTTP Basic when given. Needed only when Auth's REVOCATION_FEED_REQUIRES_CLIENT is on. */
  credentials?: { clientId: string; clientSecret: string };
  /** Called for a check made on a stale list. Default: one line on stderr a minute. */
  onStale?: (stale: StaleFeed) => void;
  /** How long one request to the feed may take. Default 2000. */
  timeoutMs?: number;
  fetch?: typeof fetch;
  /** The clock, in ms (tests). */
  now?: () => number;
}

export interface RevocationVerdict {
  /** True: do not admit this token. */
  refused: boolean;
  /** `revoked`: the list says so. `feed_unavailable`: a sensitive check on a list stale past the grace. */
  why?: 'revoked' | 'feed_unavailable';
  /** The list was stale when this was decided. */
  stale: boolean;
}

/** The claims a check reads. */
export interface RevocableClaims {
  sub?: unknown;
  iat?: unknown;
  client_id?: unknown;
  azp?: unknown;
  act?: unknown;
}

const DEFAULT_POLL_S = 5;
const DEFAULT_FAIL_CLOSED_S = 60;
const MAX_PAGES = 50;

export async function revocationHash(kind: RevocationKind, identifier: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${kind}:${identifier}`);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The one rule: a token is behind an entry when it was signed before it. */
export function issuedBefore(iat: unknown, nbf: number | undefined): boolean {
  if (nbf === undefined) return false;
  return (typeof iat === 'number' && Number.isFinite(iat) ? iat : 0) < nbf;
}

/** What a token names that an entry can refuse: its subject, its client, the client acting. */
export function revocableIdentities(claims: RevocableClaims): Array<[RevocationKind, string]> {
  const out: Array<[RevocationKind, string]> = [];
  const add = (kind: RevocationKind, value: unknown) => {
    if (typeof value === 'string' && value && !out.some(([k, v]) => k === kind && v === value))
      out.push([kind, value]);
  };
  add('sub', claims.sub);
  add('client', claims.client_id);
  add('client', claims.azp);
  if (claims.act && typeof claims.act === 'object') {
    const act = claims.act as { sub?: unknown; client_id?: unknown };
    add('client', act.client_id);
    add('client', act.sub);
  }
  return out;
}

export interface RevocationReader {
  /** Whether to refuse a verified token. Never throws. */
  check(claims: RevocableClaims, how?: { sensitive?: boolean }): Promise<RevocationVerdict>;
  /** Apply one entry at once: a pushed security event, a back-channel logout. */
  note(kind: RevocationKind, identifier: string, nbf: number): Promise<void>;
  /** Read the feed now. True when it answered. */
  refresh(): Promise<boolean>;
  /** For a health page: when the list was last read (ms), and how many entries it holds. */
  state(): {
    lastReadAt: number | null;
    entries: number;
    pollSeconds: number;
    failClosedAfterSeconds: number;
  };
}

export function createRevocationReader(options: RevocationReaderOptions): RevocationReader {
  let base = options.issuer;
  while (base.endsWith('/')) base = base.slice(0, -1);
  const url = `${base}/v1/oauth/revocations`;
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => Date.now());
  const timeoutMs = options.timeoutMs ?? 2000;
  const entries = new Map<string, number>();
  let cursor: string | undefined;
  let pollS = DEFAULT_POLL_S;
  let failClosedS = DEFAULT_FAIL_CLOSED_S;
  let lastReadAt: number | null = null;
  let firstAttemptAt: number | null = null;
  let lastCause = 'never read';
  let lastFailedAt: number | null = null;
  let noFeed = false;
  let inFlight: Promise<boolean> | null = null;
  let lastWarnedAt = 0;

  // Named: the issuer sits behind a proxy that refuses some default agents.
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'inite-revocation-reader/1',
  };
  if (options.credentials) {
    const { clientId, clientSecret } = options.credentials;
    const pair = `${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`;
    headers.Authorization = `Basic ${btoa(pair)}`;
  }

  function apply(page: FeedPage): void {
    if (page.reset) entries.clear();
    for (const entry of page.entries ?? []) {
      if (
        (entry.k !== 'sub' && entry.k !== 'client') ||
        typeof entry.h !== 'string' ||
        typeof entry.nbf !== 'number'
      )
        continue;
      const key = `${entry.k}:${entry.h}`;
      entries.set(key, Math.max(entries.get(key) ?? 0, entry.nbf));
    }
    if (typeof page.cursor === 'string') cursor = page.cursor;
    if (typeof page.poll_seconds === 'number' && page.poll_seconds > 0) pollS = page.poll_seconds;
    if (typeof page.fail_closed_after_seconds === 'number' && page.fail_closed_after_seconds > 0) {
      failClosedS = page.fail_closed_after_seconds;
    }
  }

  async function readOnce(): Promise<boolean> {
    firstAttemptAt ??= now();
    try {
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const target = cursor ? `${url}?since=${encodeURIComponent(cursor)}` : url;
        const res = await doFetch(target, {
          headers,
          cache: 'no-store',
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          lastCause = `HTTP ${res.status}`;
          lastFailedAt = now();
          noFeed = res.status === 404;
          return false;
        }
        const body = (await res.json()) as FeedPage;
        apply(body);
        if (!body.more) break;
      }
      lastReadAt = now();
      lastFailedAt = null;
      noFeed = false;
      return true;
    } catch (error) {
      lastCause = error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'network';
      lastFailedAt = now();
      noFeed = false;
      return false;
    }
  }

  function refresh(): Promise<boolean> {
    inFlight ??= readOnce().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  /** Returns how stale the list is after doing what freshness asks, 0 when fresh. */
  async function freshen(): Promise<number> {
    const age = lastReadAt === null ? Number.POSITIVE_INFINITY : now() - lastReadAt;
    if (age <= pollS * 1000) return 0;
    if (age <= 2 * pollS * 1000) {
      void refresh();
      return 0;
    }
    const staleFor = () => Math.max(1, now() - (lastReadAt ?? firstAttemptAt ?? now()));
    // A feed that just failed is not asked again by every request: one
    // attempt per poll interval, and the requests in between do not wait.
    if (lastFailedAt !== null && now() - lastFailedAt < pollS * 1000) return staleFor();
    if (await refresh()) return 0;
    return staleFor();
  }

  function report(stale: StaleFeed): void {
    if (options.onStale) return options.onStale(stale);
    if (now() - lastWarnedAt < 60_000) return;
    lastWarnedAt = now();
    console.error(
      `[inite-auth] revocation feed unavailable (${stale.cause}) for ${Math.round(stale.staleForMs / 1000)}s: ` +
        (stale.closed
          ? 'sensitive checks are refused'
          : 'tokens are admitted on the last list read'),
    );
  }

  async function check(
    claims: RevocableClaims,
    how: { sensitive?: boolean } = {},
  ): Promise<RevocationVerdict> {
    const staleForMs = await freshen();
    const stale = staleForMs > 0 || lastReadAt === null;
    for (const [kind, identifier] of revocableIdentities(claims)) {
      const nbf = entries.get(`${kind}:${await revocationHash(kind, identifier)}`);
      if (issuedBefore(claims.iat, nbf)) return { refused: true, why: 'revoked', stale };
    }
    if (!stale) return { refused: false, stale: false };
    const closed = how.sensitive === true && !noFeed && staleForMs > failClosedS * 1000;
    report({ staleForMs, closed, cause: lastCause });
    return closed
      ? { refused: true, why: 'feed_unavailable', stale: true }
      : { refused: false, stale: true };
  }

  async function note(kind: RevocationKind, identifier: string, nbf: number): Promise<void> {
    const key = `${kind}:${await revocationHash(kind, identifier)}`;
    entries.set(key, Math.max(entries.get(key) ?? 0, nbf));
  }

  return {
    check,
    note,
    refresh,
    state: () => ({
      lastReadAt,
      entries: entries.size,
      pollSeconds: pollS,
      failClosedAfterSeconds: failClosedS,
    }),
  };
}
