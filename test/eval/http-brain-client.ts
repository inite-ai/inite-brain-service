/**
 * Minimal HTTP-only client for the quality-eval harness.
 *
 * Why this exists: the previous code path imported `BrainClient` from
 * `@inite/knowledge`, which is a tsconfig alias to a sibling
 * `inite-shared` repo. That dragged a checkout-sibling-private-repo
 * step into the CI workflow and broke quality-eval whenever the
 * cross-repo PAT was unavailable. The eval only needs HTTP calls to
 * a running brain process, so this file inlines a tiny client that
 * speaks /v1/* directly via fetch and exposes the same surface the
 * runner expected.
 *
 * Only the seven methods the eval actually uses are implemented:
 *   - search()
 *   - synthesize()
 *   - ingest.fact / ingest.link / ingest.mention
 *   - facts.retract
 *   - entities.forget
 *
 * Any other SDK call belongs in `@inite/knowledge` and shouldn't be
 * invoked from eval-runner code.
 */

export interface HttpBrainClientOptions {
  baseUrl: string;
  apiKey: string;
  /** Optional fetch implementation — Node 22 ships a global one. */
  fetchImpl?: typeof fetch;
}

/**
 * Minimal SearchHit shape — mirrors src/search/search.types.ts but
 * kept inline so the eval harness has no dependency on production
 * code. Fields not used by eval runners are open via `[k: string]: unknown`.
 */
interface EvalSearchHit {
  entityId: string;
  entityType: string;
  canonicalName: string;
  externalRefs: Record<string, string>;
  facts: Array<{
    factId: string;
    predicate: string;
    object: string;
    confidence: number;
    score: number;
    [k: string]: unknown;
  }>;
  score: number;
  [k: string]: unknown;
}

export interface EvalSearchResponse {
  results: EvalSearchHit[];
}

interface EvalCitation {
  factId: string;
  entityId: string;
  canonicalName: string;
  predicate: string;
  object: string;
  [k: string]: unknown;
}

export interface EvalSynthesizeResponse {
  answer: string | null;
  reason?: string;
  citations: EvalCitation[];
  results: EvalSearchHit[];
  tokenUsage?: { promptTokens: number; completionTokens: number };
  [k: string]: unknown;
}

interface EvalIngestResult {
  factId: string | null;
  outcome: string;
  [k: string]: unknown;
}

/**
 * /v1/ingest/mention response shape used by the eval runner. The
 * production controller surfaces extractedEntityIds / extractedFactIds
 * arrays which the runner indexes into for extraction-recall scoring.
 */
interface EvalMentionResult {
  extractedEntityIds: string[];
  extractedFactIds: string[];
  [k: string]: unknown;
}

export class HttpBrainClient {
  readonly ingest: IngestSurface;
  readonly facts: FactsSurface;
  readonly entities: EntitiesSurface;
  private readonly call: <T>(method: string, path: string, body?: unknown) => Promise<T>;

  constructor(opts: HttpBrainClientOptions) {
    const f = opts.fetchImpl ?? fetch;
    const headers: HeadersInit = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${opts.apiKey}`,
    };
    this.call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
      const res = await f(`${opts.baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status} ${method} ${path}: ${text}`);
      }
      const ct = res.headers.get('content-type') ?? '';
      if (!ct.includes('application/json')) return undefined as unknown as T;
      return (await res.json()) as T;
    };
    this.ingest = {
      fact: (body: unknown) => this.call<EvalIngestResult>('POST', '/v1/ingest/fact', body),
      link: (body: unknown) => this.call<{ [k: string]: unknown }>('POST', '/v1/ingest/link', body),
      mention: (body: unknown) => this.call<EvalMentionResult>('POST', '/v1/ingest/mention', body),
    };
    this.facts = {
      retract: (factId: string, body: unknown) =>
        this.call<{ [k: string]: unknown }>(
          'POST',
          `/v1/facts/${encodeURIComponent(factId)}/retract`,
          body,
        ),
    };
    this.entities = {
      profile: (entityId: string) =>
        this.call<EvalEntityProfile>('GET', `/v1/entities/${encodeURIComponent(entityId)}`),
      forget: (entityId: string, body: unknown) =>
        this.call<{ [k: string]: unknown }>(
          'POST',
          `/v1/entities/${encodeURIComponent(entityId)}/forget`,
          body,
        ),
    };
  }

  /**
   * Ask the server to read every captured turn now and answer once it has
   * (extraction runs in the background since raw-first, #698). A server
   * that still extracts on the write path answers 404 — nothing waits.
   * Any refusal is swallowed: the caller reads what is there either way.
   */
  async drainExtraction(): Promise<void> {
    try {
      await this.call<unknown>('POST', '/v1/admin/maintenance/extraction', {});
    } catch {
      // 404 (inline extraction) / 403 (no brain:admin): nothing to wait for here.
    }
  }

  async search(body: unknown): Promise<EvalSearchResponse> {
    return this.call<EvalSearchResponse>('POST', '/v1/search', body);
  }

  async synthesize(body: unknown): Promise<EvalSynthesizeResponse> {
    return this.call<EvalSynthesizeResponse>('POST', '/v1/synthesize', body);
  }

  /**
   * `/v1/search/multi-hop` — planner LLM decomposes the free-text
   * query into ≤ maxHops sub-queries; the executor chains them.
   * Setting `synthesize: true` runs the synthesizer over the final
   * entity set and returns the grounded answer alongside the hop
   * trace. Used by the LoCoMo runner (test/eval/locomo/http-agent.ts);
   * other eval paths can reuse the same surface.
   */
  async multiHop(body: unknown): Promise<EvalMultiHopResponse> {
    return this.call<EvalMultiHopResponse>('POST', '/v1/search/multi-hop', body);
  }

  /**
   * `/v1/answer` — agent-in-loop QA. The answering LLM iteratively calls a
   * memory-search tool (rewrite/chain/decide) and returns a short answer.
   */
  async answer(body: unknown): Promise<EvalAgentQaResponse> {
    return this.call<EvalAgentQaResponse>('POST', '/v1/answer', body);
  }
}

export interface EvalAgentQaResponse {
  answer: string;
  rounds: number;
  queries: string[];
}

export interface EvalMultiHopResponse {
  isMultiHop: boolean;
  hops: Array<{
    subQuery: string;
    combination?: string;
    entityIds: string[];
    supportingFactIds: string[];
    [k: string]: unknown;
  }>;
  finalEntityIds: string[];
  finalHits: EvalSearchHit[];
  supportingFactIds: string[];
  synthesis?: {
    answer: string | null;
    reason?: string;
    citations: EvalCitation[];
    tokenUsage?: { promptTokens: number; completionTokens: number };
  };
  [k: string]: unknown;
}

interface IngestSurface {
  fact(body: unknown): Promise<EvalIngestResult>;
  link(body: unknown): Promise<{ [k: string]: unknown }>;
  mention(body: unknown): Promise<EvalMentionResult>;
}

interface FactsSurface {
  retract(factId: string, body: unknown): Promise<{ [k: string]: unknown }>;
}

/** The slice of GET /v1/entities/:id the extraction read-back needs. */
export interface EvalEntityProfile {
  externalRefs?: Record<string, string>;
  facts?: { predicate: string }[];
  [k: string]: unknown;
}

interface EntitiesSurface {
  profile(entityId: string): Promise<EvalEntityProfile>;
  forget(entityId: string, body: unknown): Promise<{ [k: string]: unknown }>;
}
