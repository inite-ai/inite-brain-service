/**
 * Drift gate for docs/openapi.json — the committed OpenAPI 3.1 document
 * for the platform surface. Re-builds the document from the zod
 * contracts (scripts/build-openapi.ts) and asserts it deep-equals the
 * committed artifact: any contract or path change without a
 * `pnpm openapi:build` fails here. Pure — no Nest app boots.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  ACCESS_EXTENSION,
  buildOpenApiDocument,
  buildPublicOpenApiDocument,
} from '../scripts/build-openapi';

type Json = Record<string, unknown>;

const built = buildOpenApiDocument();
const committed = JSON.parse(
  readFileSync(join(__dirname, '..', 'docs', 'openapi.json'), 'utf8'),
) as Json;

const served = buildPublicOpenApiDocument(built);

const METHODS = ['get', 'put', 'post', 'delete', 'patch'];

/** `method path` of every operation a document has. */
function operationKeys(doc: Json): string[] {
  return Object.entries(doc.paths as Record<string, Json>)
    .flatMap(([path, item]) => METHODS.filter((m) => item[m]).map((m) => `${m} ${path}`))
    .sort();
}

/** Is the path part of the administration surface (`/v1/admin/…`)? */
const isAdminPath = (path: string): boolean => path.split('/').includes('admin');

/** Every platform path+method the spec promises to document. */
const PLATFORM_OPERATIONS: Array<[string, string]> = [
  // The memory core — the README quick start's two calls plus the two
  // reasoning surfaces on the same retrieval stack. No feature flag.
  ['/v1/ingest/fact', 'post'],
  // File-shaped memory — the storage behind Anthropic's memory tool, and
  // the surface @inite/brain-memory-tool is written against.
  ['/v1/memory-files', 'put'],
  ['/v1/memory-files/read', 'post'],
  ['/v1/memory-files/list', 'post'],
  ['/v1/memory-files/rename', 'post'],
  ['/v1/memory-files/delete', 'post'],
  // The simplest write — free text in, extraction handled. The quick
  // start's first call, so it belongs in the published contract next to
  // the typed path it fronts.
  ['/v1/ingest/mention', 'post'],
  ['/v1/search', 'post'],
  ['/v1/search/multi-hop', 'post'],
  ['/v1/synthesize', 'post'],
  // Entity READ surface (the GDPR cascade on the same controller is an
  // operator action and stays on the docs/api.md admin index).
  ['/v1/entities/autocomplete', 'get'],
  ['/v1/entities/{id}', 'get'],
  ['/v1/entities/{id}/timeline', 'get'],
  ['/v1/entities/{id}/connections', 'get'],
  // Self-serve credentials: the first thing an integrator needs, and the
  // only surface that hands out one.
  ['/v1/keys', 'get'],
  ['/v1/keys', 'post'],
  ['/v1/keys/{id}/revoke', 'post'],
  ['/v1/registry/packs', 'get'],
  ['/v1/registry/packs/{packId}', 'get'],
  ['/v1/registry/packs/{packId}/{version}', 'get'],
  ['/v1/admin/registry/packs', 'post'],
  ['/v1/admin/registry/packs/{packId}/{version}/yank', 'post'],
  ['/v1/admin/registry/packs/{packId}/{version}/unyank', 'post'],
  ['/v1/registry/publishers/{publisher}', 'get'],
  // Per-run memory for orchestrated subagents (#1043): start, close,
  // promote and read a run's findings.
  ['/v1/runs', 'post'],
  ['/v1/runs/{runId}/close', 'post'],
  ['/v1/runs/{runId}/promote', 'post'],
  ['/v1/runs/{runId}/findings', 'get'],
  // Experience memory for client agents (#1059): record, recall, rate.
  ['/v1/experience', 'post'],
  ['/v1/experience/strategies/recall', 'post'],
  ['/v1/experience/strategies/{strategyId}/rate', 'post'],
  ['/v1/admin/registry/packs/{packId}/pricing', 'put'],
  ['/v1/admin/registry/packs/{packId}/pricing', 'delete'],
  ['/v1/admin/registry/packs/{packId}/feature', 'post'],
  ['/v1/admin/registry/packs/{packId}/unfeature', 'post'],
  ['/v1/admin/registry/publishers/{publisher}', 'put'],
  ['/v1/admin/registry/packs/{packId}/checkout', 'post'],
  ['/v1/admin/packs', 'get'],
  ['/v1/admin/packs', 'post'],
  ['/v1/admin/packs/from-registry', 'post'],
  ['/v1/admin/packs/{packId}', 'delete'],
  ['/v1/admin/packs/{packId}/eval', 'post'],
  ['/v1/facts/{id}', 'get'],
  ['/v1/facts/{id}/provenance', 'get'],
  // Retraction is deliberately NOT behind FACTS_API_ENABLED — a tenant
  // must always be able to remove a fact (facts.controller.ts).
  ['/v1/facts/{id}/retract', 'post'],
  ['/v1/beliefs', 'get'],
  ['/v1/beliefs/{id}', 'get'],
  ['/v1/scenes', 'get'],
  ['/v1/scenes/{id}', 'get'],
  ['/v1/users/{userId}/profile', 'get'],
  // #909: emotional data + consents
  ['/v1/users/{userId}/affect', 'get'],
  ['/v1/users/{userId}/affect', 'delete'],
  ['/v1/users/{userId}/affect/{id}/contest', 'post'],
  ['/v1/users/{userId}/consents', 'get'],
  ['/v1/users/{userId}/consents', 'post'],
  ['/v1/users/{userId}/consents/{purpose}', 'delete'],
  ['/v1/users/{userId}/age', 'get'],
  ['/v1/users/{userId}/age', 'put'],
  ['/v1/users/{userId}/guardian', 'put'],
  ['/v1/users/{userId}/guardian', 'delete'],
  ['/v1/users/{userId}/safety-events', 'post'],
  ['/v1/users/{userId}/safety-events', 'get'],
  ['/v1/admin/safety/report', 'get'],
  ['/v1/ingest/document', 'post'],
  ['/v1/ingest/evidence-asset', 'post'],
  // Byte custody (MM-7, EVIDENCE_BLOB_UPLOAD_ENABLED — 404 until on).
  ['/v1/ingest/evidence-blob', 'post'],
  ['/v1/documents/{id}', 'get'],
  ['/v1/documents/{id}/candidates', 'get'],
  ['/v1/documents/{id}/candidates', 'post'],
  ['/v1/indexer/work', 'get'],
  ['/v1/indexer/work/{runId}/claim', 'post'],
  ['/v1/indexer/work/{runId}/heartbeat', 'post'],
  ['/v1/indexer/work/{runId}/content', 'get'],
  ['/v1/indexer/work/{runId}/fail', 'post'],
  // Read-only operator view — 404 until INDEXER_OPERATOR_VIEW_ENABLED=1.
  ['/v1/admin/indexers', 'get'],
  ['/v1/admin/indexers/{packId}/runs', 'get'],
  ['/v1/sources', 'get'],
  ['/v1/sources/{sourceKey}', 'get'],
  // source plane (raw-evidence-sources-2026-09.md, W0) — the operator surface
  ['/v1/admin/source-connections', 'get'],
  ['/v1/admin/source-connections', 'post'],
  ['/v1/admin/source-connections/catalog', 'get'],
  ['/v1/admin/source-connections/{id}', 'get'],
  ['/v1/admin/source-connections/{id}', 'patch'],
  ['/v1/admin/source-connections/{id}', 'delete'],
  ['/v1/admin/source-connections/{id}/items', 'get'],
  ['/v1/admin/source-connections/{id}/sync', 'post'],
  ['/v1/admin/source-connections/{id}/stats', 'get'],
  ['/v1/admin/source-connections/{id}/runs', 'get'],
  ['/v1/admin/source-connections/{id}/principals', 'get'],
  ['/v1/admin/source-connections/{id}/principals/link', 'post'],
  ['/v1/admin/source-connections/{id}/items/{itemId}', 'get'],
  ['/v1/admin/source-connections/agents', 'get'],
  ['/v1/admin/source-connections/browse', 'get'],
  ['/v1/admin/source-connections/oauth/start', 'post'],
  ['/v1/admin/source-connections/oauth/mcp/start', 'post'],
  ['/v1/admin/source-connections/oauth/grants', 'get'],
  ['/v1/admin/source-connections/oauth/grants/{id}', 'delete'],
  ['/v1/source-connections/oauth/callback', 'get'],
  ['/v1/source-connections/{id}/records', 'post'],
  ['/v1/admin/source-connections/preview', 'post'],
  ['/v1/admin/source-connections/assist', 'post'],
  ['/v1/admin/source-connections/{id}/webhook', 'post'],
  ['/v1/admin/source-connections/{id}/webhook', 'delete'],
  ['/v1/source-connections/webhook/{address}', 'post'],
  ['/v1/source-connections/agents/{agentId}', 'put'],
  ['/v1/source-connections', 'get'],
  ['/v1/source-connections/{id}/agent-runs', 'post'],
  ['/v1/source-connections/{id}/agent-runs/{runId}/deltas', 'post'],
  ['/v1/source-connections/{id}/agent-runs/{runId}/items', 'post'],
  ['/v1/source-connections/{id}/agent-runs/{runId}/finish', 'post'],
  // raw-substrate driver v1 (episodes read + subscriptions + projections)
  ['/v1/episodes', 'get'],
  ['/v1/episodes/export', 'get'],
  ['/v1/episodes/subscriptions', 'post'],
  ['/v1/episodes/subscriptions', 'get'],
  ['/v1/episodes/subscriptions/{id}', 'delete'],
  ['/v1/projections', 'get'],
  ['/v1/projections/{name}/rebuild', 'post'],
  // Raw-evidence read gateway (MM-3, EVIDENCE_RAW_READ_ENABLED — 404
  // until on; redeem is unauthenticated by design, token-gated).
  ['/v1/evidence/{assetId}/raw', 'get'],
  ['/v1/evidence/{assetId}/raw-url', 'get'],
  ['/v1/evidence/fragments/{fragmentId}/raw', 'get'],
  ['/v1/evidence/fragments/{fragmentId}/raw-url', 'get'],
  ['/v1/evidence/redeem/{token}', 'get'],
  // Sharing surface (MM-4, EVIDENCE_GRANTS_API_ENABLED — 404 until on,
  // raised in a guard so a bad body cannot reveal the dark route).
  ['/v1/evidence/{assetId}/grants', 'post'],
  ['/v1/evidence/{assetId}/grants', 'get'],
  ['/v1/evidence/grants/{grantId}', 'delete'],
];

describe('docs/openapi.json', () => {
  it('is an OpenAPI 3.1 document with the package version', () => {
    expect(built.openapi).toBe('3.1.0');
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as {
      version: string;
    };
    expect((built.info as Json).version).toBe(pkg.version);
  });

  it('matches the committed artifact (regenerate: pnpm openapi:build)', () => {
    // info.version is compared normalized: the built document reads
    // package.json at test time, and a release-please version bump
    // must not fail main CI until someone regenerates — every OTHER
    // byte still gates strictly. (The committed version catches up on
    // the next `pnpm openapi:build`.)
    const stripVersion = (doc: Json): Json => ({
      ...doc,
      info: { ...(doc.info as Json), version: 'NORMALIZED' },
    });
    expect(stripVersion(committed)).toEqual(stripVersion(built));
  });

  // The landing serves brain.inite.ai/openapi.json — the URL its own footer,
  // llms.txt and .well-known/agent-actions point at. It is a file of its own
  // rather than a reference: brain-landing's Docker build copies only from
  // inside brain-landing/, so a route reaching up to ../../docs would work
  // locally and fail in production. And it is the PUBLIC document, not a
  // copy of docs/openapi.json (see the next describe). Something has to
  // notice when the committed file and the build stop agreeing, and this is
  // that something.
  it('brain-landing/public serves the public document (regenerate: pnpm openapi:build)', () => {
    const published = JSON.parse(
      readFileSync(join(__dirname, '..', 'brain-landing', 'public', 'openapi.json'), 'utf8'),
    ) as Json;
    const stripVersion = (doc: Json): Json => ({
      ...doc,
      info: { ...(doc.info as Json), version: 'NORMALIZED' },
    });
    expect(stripVersion(published)).toEqual(stripVersion(served));
  });

  it.each(PLATFORM_OPERATIONS)('documents %s %s with operationId and responses', (path, method) => {
    const pathItem = (built.paths as Json)[path] as Json | undefined;
    expect(pathItem).toBeDefined();
    const op = pathItem?.[method] as Json | undefined;
    expect(op).toBeDefined();
    expect(typeof op?.operationId).toBe('string');
    expect((op?.operationId as string).length).toBeGreaterThan(0);
    const responses = op?.responses as Json;
    expect(Object.keys(responses).length).toBeGreaterThanOrEqual(1);
  });

  it('documents no paths beyond the platform surface', () => {
    const documented = Object.keys(built.paths as Json).sort();
    const expected = [...new Set(PLATFORM_OPERATIONS.map(([p]) => p))].sort();
    expect(documented).toEqual(expected);
  });

  it('every operation states its required scope and is bearer-secured', () => {
    expect(built.security).toEqual([{ bearerAuth: [] }]);
    // The TWO deliberately unauthenticated operations: signed-URL redeem
    // (the token IS the capability — see evidence-read.controller.ts) and
    // the OAuth return leg (the HMAC-signed state is — the browser arrives
    // from the provider with no brain credential; source-oauth-callback.
    // controller.ts). Everything else must state its bearer scope.
    const unauthenticated = new Set([
      'get /v1/evidence/redeem/{token}',
      'get /v1/source-connections/oauth/callback',
      'post /v1/source-connections/webhook/{address}',
    ]);
    for (const [path, method] of PLATFORM_OPERATIONS) {
      if (unauthenticated.has(`${method} ${path}`)) continue;
      const op = ((built.paths as Json)[path] as Json)[method] as Json;
      expect(op.description).toMatch(/Required scope: `[a-z_]+:[a-z_]+`/);
    }
  });

  it('every $ref in the document resolves', () => {
    const refs = new Set<string>();
    const collect = (value: unknown): void => {
      if (Array.isArray(value)) return value.forEach(collect);
      if (value !== null && typeof value === 'object') {
        for (const [k, v] of Object.entries(value as Json)) {
          if (k === '$ref' && typeof v === 'string') refs.add(v);
          else collect(v);
        }
      }
    };
    collect(built);
    expect(refs.size).toBeGreaterThan(0);
    for (const r of refs) {
      expect(r).toMatch(/^#\//);
      let cursor: unknown = built;
      for (const part of r.slice(2).split('/')) {
        cursor = (cursor as Json | undefined)?.[part];
      }
      expect(cursor).toBeDefined();
    }
  });
});

/**
 * The served document (brain-landing/public/openapi.json) is the full one
 * without the administration surface. An operation is left out because it
 * is DECLARED `access: 'operator'` in scripts/build-openapi.ts. Every
 * operation under `/v1/admin/…` declares `operator` or `publisher`, and the
 * publisher ones are the list below, so a new `/v1/admin/…` operation
 * cannot reach the served document by being added without a declaration,
 * nor by being called a publisher's without this list changing.
 */
describe('brain-landing/public/openapi.json (the served document)', () => {
  const operationOf = (doc: Json, key: string): Json => {
    const [method, path] = key.split(' ') as [string, string];
    return ((doc.paths as Json)[path] as Json)[method] as Json;
  };
  const accessOf = (doc: Json, key: string): unknown => operationOf(doc, key)[ACCESS_EXTENSION];

  /** What a third-party pack publisher calls with a `registry:publish` key. */
  const PUBLISHER_OPERATIONS = [
    'delete /v1/admin/registry/packs/{packId}/pricing',
    'post /v1/admin/registry/packs',
    'post /v1/admin/registry/packs/{packId}/{version}/unyank',
    'post /v1/admin/registry/packs/{packId}/{version}/yank',
    'put /v1/admin/registry/packs/{packId}/pricing',
    'put /v1/admin/registry/publishers/{publisher}',
  ].sort();

  const expectedServed = PLATFORM_OPERATIONS.map(([path, method]) => `${method} ${path}`)
    .filter((key) => !isAdminPath(key.split(' ')[1]!) || PUBLISHER_OPERATIONS.includes(key))
    .sort();

  it('every /v1/admin operation is declared operator or publisher, and nothing else is', () => {
    const all = operationKeys(built);
    const underAdmin = all.filter((key) => isAdminPath(key.split(' ')[1]!));
    expect(underAdmin.length).toBeGreaterThan(0);
    expect(all.filter((key) => accessOf(built, key) !== undefined)).toEqual(underAdmin);
    for (const key of underAdmin) {
      expect([key, accessOf(built, key)]).toEqual([
        key,
        expect.stringMatching(/^(operator|publisher)$/),
      ]);
    }
  });

  it('the publisher operations are exactly the pinned list, each behind registry:publish', () => {
    const declared = operationKeys(built).filter((key) => accessOf(built, key) === 'publisher');
    expect(declared).toEqual(PUBLISHER_OPERATIONS);
    for (const key of declared) {
      expect(operationOf(built, key).description).toMatch(/Required scope: `registry:publish`\./);
    }
  });

  it('never has an operation declared operator; its only /v1/admin ones are the publisher list', () => {
    const keys = operationKeys(served);
    expect(keys.filter((key) => accessOf(served, key) === 'operator')).toEqual([]);
    expect(keys.filter((key) => isAdminPath(key.split(' ')[1]!))).toEqual(PUBLISHER_OPERATIONS);
    const operator = operationKeys(built).filter((key) => accessOf(built, key) === 'operator');
    expect(operator).toHaveLength(34);
    expect(operator.filter((key) => keys.includes(key))).toEqual([]);
  });

  // What an integration codes against stays: the SDK (@inite/brain-sdk),
  // the memory tool (@inite/brain-memory-tool) and the docs link here for
  // the schemas of these operations.
  it('still has every other platform operation, unchanged', () => {
    expect(operationKeys(served)).toEqual(expectedServed);
    expect(expectedServed).toHaveLength(91);
    for (const key of expectedServed) {
      expect(operationOf(served, key)).toEqual(operationOf(built, key));
    }
  });

  it.each([
    'post /v1/ingest/fact',
    'post /v1/ingest/mention',
    'post /v1/search',
    'post /v1/synthesize',
    'get /v1/entities/{id}',
    'get /v1/facts/{id}',
    'post /v1/keys',
    'put /v1/memory-files',
    'get /v1/registry/packs',
    'post /v1/admin/registry/packs',
    'post /v1/ingest/document',
    'get /v1/indexer/work',
    'get /v1/episodes',
    'post /v1/runs',
    'post /v1/experience',
  ])('still has %s', (key) => {
    expect(operationKeys(served)).toContain(key);
  });

  it('keeps the webhook, the security scheme and the document header', () => {
    expect(served.webhooks).toEqual(built.webhooks);
    expect(served.info).toEqual(built.info);
    expect(served.security).toEqual(built.security);
    expect((served.components as Json).securitySchemes).toEqual(
      (built.components as Json).securitySchemes,
    );
  });

  it('keeps the tags and schemas it uses and no others; every $ref resolves', () => {
    const tags = new Set(
      [
        ...operationKeys(served).map((key) => operationOf(served, key)),
        ...Object.values(served.webhooks as Record<string, Json>).map((item) => item.post as Json),
      ].flatMap((op) => op.tags as string[]),
    );
    expect((served.tags as Json[]).map((tag) => tag.name).sort()).toEqual([...tags].sort());

    const schemas = (served.components as Json).schemas as Json;
    const text = JSON.stringify(served);
    const referred = new Set(
      [...text.matchAll(/"#\/components\/schemas\/([^"]+)"/g)].map((match) => match[1]!),
    );
    expect([...referred].filter((name) => !(name in schemas))).toEqual([]);
    expect(Object.keys(schemas).filter((name) => !referred.has(name))).toEqual([]);
    const responses = (served.components as Json).responses as Json;
    for (const match of text.matchAll(/"#\/components\/responses\/([^"]+)"/g)) {
      expect(responses[match[1]!]).toBeDefined();
    }
  });
});
