import { Surreal } from 'surrealdb';
import { decryptSecret, isEncrypted } from './secret-cipher';

/**
 * The operator's configuration, applied over `process.env` before NestJS
 * boots.
 *
 * Every knob this service has is an environment variable, and until now
 * the only way to change one was to edit `deploy-brain.yml` and ship a
 * release. That is fine for a decision the repository should record and
 * wrong for everything an operator alone can know — the OAuth app
 * registered at Google, a limit raised for an afternoon, a model pinned
 * for one deployment. `platform_setting` (migration 0161) holds those,
 * and this module is how they reach the process.
 *
 * The apply is deliberately crude and that is the point: writing the
 * value into `process.env` means EVERY existing reader sees it — the
 * call-time `process.env.X` of the source-plane flags, the
 * `config.get('X')` a service captured in its constructor, the env
 * validator itself — without one call site learning that a settings
 * store exists. It runs next to `applyProcessRole` in main.ts for the
 * same reason that one does.
 *
 * The environment stays the floor. A key with no row reads exactly what
 * the deploy set, and a store that cannot be read (first boot before the
 * migration, a database still starting) fails OPEN to the deploy's own
 * values rather than booting a service with half a configuration.
 */

/**
 * Keys that may never live in the store, however the catalogue describes
 * them. Two families: what is needed to READ the store (the database
 * connection, and the key its secrets are encrypted under — a key that
 * unlocks the store cannot live inside it), and what decides what this
 * process IS before any of it runs.
 */
export const SETTINGS_ENV_ONLY: ReadonlySet<string> = new Set([
  'SURREALDB_URL',
  'SURREALDB_USERNAME',
  'SURREALDB_PASSWORD',
  'SURREALDB_NAMESPACE',
  'SURREALDB_AUTH_LEVEL',
  'SURREALDB_SCOPED_USER',
  'SURREALDB_SCOPED_PASS',
  'SOURCE_CREDENTIAL_ENCRYPTION_KEY',
  'SOURCE_CREDENTIAL_ENCRYPTION_KEY_PREVIOUS',
  'PROCESS_ROLE',
  // The deploy's topology: whether this process loads models or calls the host.
  'MODEL_SERVICE_URL',
  'MODEL_SERVICE_TOKEN',
  'NODE_ENV',
  'PORT',
  // Who may write this store at all (auth/platform-operator.ts): the store
  // cannot be what answers that.
  'BRAIN_OPERATOR_TENANTS',
]);

/**
 * Deploy-only settings: what decides WHERE this service connects, WHAT it
 * may read on the host's disk, and WHO it trusts. The store is a runtime
 * surface, and a runtime surface that can repoint the model endpoint,
 * widen the filesystem jail or switch the egress guard off turns one
 * mistaken (or stolen) operator credential into the host. These are set
 * by the deploy and by nothing else: a write is refused for everyone, the
 * operator included, and a row already in the table is ignored with a
 * warning (applyStoredSettings).
 *
 * Named keys first, then the shapes: any endpoint, credential or process
 * switch is deploy-only by its NAME, so a knob added tomorrow as
 * `FOO_BASE_URL` or `FOO_API_KEY` is covered without anyone remembering
 * this file. An OAuth app's client id and secret stay operator-settable:
 * they pick which registered app the service presents, not where it
 * connects (the provider's `*_BASE_URL` / `*_LOGIN_URL` are deploy-only).
 */
const DEPLOY_ONLY_KEYS: ReadonlySet<string> = new Set([
  // Egress: private and loopback addresses, plain http.
  'SOURCE_EGRESS_ALLOW_PRIVATE',
  'EVIDENCE_PARSER_REMOTE_ALLOW_PRIVATE',
  'MCP_PACK_TOOLS_ALLOW_HTTP',
  // The host's filesystem: the fs connector and its jail, the evidence
  // store's location and backend, and reading raw bytes back out of it.
  'SOURCE_KIND_FS',
  'SOURCE_FS_ROOTS',
  'EVIDENCE_FS_ROOT',
  'EVIDENCE_STORAGE_SCHEME',
  'EVIDENCE_RAW_READ_ENABLED',
  // Who is trusted: the forwarded-for chain, the tenant-override header,
  // and whether policy is enforced at all.
  'TRUST_PROXY',
  'BRAIN_TENANT_OVERRIDE_ENABLED',
  'ABAC_ENABLED',
  'ABAC_FORCE_REPORT_ONLY',
  'ABAC_DB_FENCE_ENABLED',
  // The signer of evidence download URLs.
  'EVIDENCE_SIGNED_URL_SECRET',
  // Static credentials and the token issuer, by their exact names.
  'BRAIN_API_KEYS',
  'JWT_ISSUER',
  'JWT_AUDIENCE',
  // The process itself.
  'PATH',
  'HOME',
  'HOSTNAME',
]);

const DEPLOY_ONLY_SHAPES: readonly RegExp[] = [
  // Endpoints: model hosts, JWKS, OAuth providers, upstream registries.
  /_URL$/,
  /_URI$/,
  /_ENDPOINT$/,
  /_API_BASE$/,
  /_HOST$/,
  // Credentials the service presents to someone else.
  /_API_KEY$/,
  /_API_KEYS$/,
  /_TOKEN$/,
  /_PASSWORD$/,
  /_ACCESS_KEY(_ID)?$/,
  /_ENCRYPTION_KEY(_PREVIOUS)?$/,
  // The whole blob-store binding: bucket, region, prefix, addressing.
  /^EVIDENCE_S3_/,
  /^SURREALDB_/,
  // What the runtime and its HTTP stack read from the environment.
  /^NODE_/,
  /^LD_/,
  /^DYLD_/,
  /^SSL_CERT_/,
  /^NPM_CONFIG_/,
  /_PROXY$/,
];

/**
 * Whether `key` may only come from the deploy's environment: a bootstrap
 * key (SETTINGS_ENV_ONLY) or a deploy-only one. The single question every
 * writer and every reader of the store asks.
 */
export function isEnvOnlySetting(key: string): boolean {
  if (SETTINGS_ENV_ONLY.has(key) || DEPLOY_ONLY_KEYS.has(key)) return true;
  // A connector-kind flag is named after its connector (SOURCE_KIND_URL is
  // the `url` connector, not an endpoint): judged by the named list alone.
  if (key.startsWith('SOURCE_KIND_')) return false;
  return DEPLOY_ONLY_SHAPES.some((shape) => shape.test(key));
}

/**
 * What the deploy's environment said, for every key the store has taken
 * over. Captured at the moment of the overwrite, because afterwards
 * `process.env` no longer knows: the panel shows both values, and
 * clearing an override has to put the deploy's own back.
 */
const deployEnv = new Map<string, string | undefined>();

/** Remember what `key` held before the store touches it (first time wins). */
export function rememberDeployValue(key: string, env: NodeJS.ProcessEnv): void {
  if (!isSettingKey(key)) return;
  if (!deployEnv.has(key)) deployEnv.set(key, env[key]);
}

/** The deploy's own value for `key`, or `undefined` when it set none. */
export function deployValueOf(key: string): string | undefined {
  return deployEnv.get(key);
}

/** Whether the store has ever taken this key over in this process. */
export function hasDeployValue(key: string): boolean {
  return deployEnv.has(key);
}

/** Put the deploy's own value back, for a cleared override. */
export function restoreDeployValue(key: string, env: NodeJS.ProcessEnv): void {
  if (!isSettingKey(key)) return;
  // A row the store never applied (an environment-only key that was
  // ignored) took nothing over, so there is nothing to put back — and
  // without this the "restore" would DELETE the deploy's own value.
  if (!deployEnv.has(key)) return;
  const was = deployEnv.get(key);
  if (was === undefined) delete env[key];
  else env[key] = was;
}

/** A write the store refused, with the reason the operator should read. */
export class SettingRefused extends Error {}

/**
 * The shape of an environment variable's name, and the only thing this
 * module will ever write a property for. A row is data — it can be written
 * straight into the table by anything holding the database — so the name
 * is checked rather than trusted: `__proto__` and friends are not
 * environment variables, and `process.env` is still an object.
 */
const SETTING_KEY = /^[A-Z][A-Z0-9_]{0,127}$/;

/** Whether `key` is a name this module may write. */
export function isSettingKey(key: string): boolean {
  return SETTING_KEY.test(key);
}

/** One stored override, as the table holds it. */
export interface StoredSetting {
  key: string;
  value: string;
  secret: boolean;
}

/** A stored override with the bookkeeping the panel shows. */
export interface StoredSettingRow extends StoredSetting {
  updatedAt: string;
  updatedBy: string;
  note: string | null;
}

/**
 * Write the store over `env`, skipping what may never come from it.
 * Returns one log line per applied key — values are never logged, and a
 * secret's presence is reported as `(secret)`.
 *
 * A row that may not come from the store (a malformed name, a bootstrap
 * or deploy-only key) is IGNORED and reported through `warn`, never
 * applied: such a row means someone wrote the table past the API, or it
 * predates the key becoming deploy-only, and either way the operator
 * should see it. Without a `warn` the line joins the returned ones.
 */
export function applyStoredSettings(
  env: NodeJS.ProcessEnv,
  rows: readonly StoredSetting[],
  warn?: (line: string) => void,
): string[] {
  const lines: string[] = [];
  const refuse = warn ?? ((line: string) => lines.push(line));
  for (const row of rows) {
    if (!isSettingKey(row.key)) {
      refuse(`ignored a stored row: its key is not an environment variable name`);
      continue;
    }
    if (isEnvOnlySetting(row.key)) {
      refuse(
        `${row.key}: stored override ignored — this key is deploy-only (environment), the deploy's value stands`,
      );
      continue;
    }
    const had = env[row.key] !== undefined;
    rememberDeployValue(row.key, env);
    env[row.key] = row.value;
    lines.push(
      `${row.key} = ${row.secret ? '(secret)' : row.value}${had ? ' (overrides the deploy)' : ''}`,
    );
  }
  return lines;
}

/**
 * Read the store straight from SurrealDB, without NestJS: this runs
 * before the application exists. Root credentials and the `system`
 * database, the way every namespace-level table is reached.
 *
 * Any failure — no migration yet, a database still starting, a bad
 * credential — returns nothing and lets the deploy's environment stand.
 */
export async function loadStoredSettings(
  env: NodeJS.ProcessEnv = process.env,
  timeoutMs = 5000,
): Promise<{ rows: StoredSettingRow[]; warning: string | null }> {
  const url = env.SURREALDB_URL;
  const username = env.SURREALDB_USERNAME;
  const password = env.SURREALDB_PASSWORD;
  const namespace = env.SURREALDB_NAMESPACE;
  if (!url || !username || !password || !namespace) {
    return { rows: [], warning: null };
  }
  const db = new Surreal();
  try {
    await withDeadline(
      (async () => {
        await db.connect(url);
        // The same level the service signs in at (SURREALDB_AUTH_LEVEL):
        // a namespace owner must name its namespace, a root user must not.
        await db.signin(
          env.SURREALDB_AUTH_LEVEL?.trim().toLowerCase() === 'namespace'
            ? { namespace, username, password }
            : { username, password },
        );
        await db.use({ namespace, database: 'system' });
      })(),
      timeoutMs,
    );
    const result = await withDeadline(db.query<[unknown[]]>(SETTINGS_SELECT), timeoutMs);
    return { rows: decodeStoredRows(result[0], env), warning: null };
  } catch (e) {
    return { rows: [], warning: (e as Error).message };
  } finally {
    await db.close().catch(() => undefined);
  }
}

/** The one SELECT over the table — the boot loader and the service share it. */
export const SETTINGS_SELECT =
  'SELECT key, value, secret, updatedAt, updatedBy, note FROM platform_setting';

/** Rows as the driver hands them back, with every secret opened. */
export function decodeStoredRows(raw: unknown, env: NodeJS.ProcessEnv): StoredSettingRow[] {
  if (!Array.isArray(raw)) return [];
  const out: StoredSettingRow[] = [];
  for (const row of raw) {
    const r = row as Record<string, unknown>;
    if (typeof r.key !== 'string' || typeof r.value !== 'string') continue;
    if (!isSettingKey(r.key)) continue;
    const secret = r.secret === true;
    // A secret written while the cipher had no key is stored as it
    // arrived; `isEncrypted` tells the two apart so a rotation or a
    // late-configured key never turns a value into gibberish.
    let value = r.value;
    if (isEncrypted(value)) {
      try {
        value = decryptSecret(value, env);
      } catch {
        continue;
      }
    }
    out.push({
      key: r.key,
      value,
      secret,
      updatedAt: stampOf(r.updatedAt),
      updatedBy: typeof r.updatedBy === 'string' ? r.updatedBy : 'unknown',
      note: typeof r.note === 'string' ? r.note : null,
    });
  }
  return out;
}

/** SurrealDB hands datetimes back as Date; the wire wants ISO. */
function stampOf(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  return typeof v === 'string' ? v : new Date(0).toISOString();
}

function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`platform settings: timed out after ${ms}ms`)),
      ms,
    );
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e as Error);
      },
    );
  });
}
