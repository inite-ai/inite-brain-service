/**
 * Per-run memory for orchestrated subagents (#1043, release N+1), against a
 * REAL SurrealDB: the issue's walkthrough, end to end.
 *
 * An orchestrator researches "vendor X contract risks" with subagents that
 * share its credential:
 *   1. start_run → runId;
 *   2. researcher-1 writes a private note and a run-shared finding;
 *   3. researcher-2 sees the shared finding, never researcher-1's note;
 *      researcher-1 sees both; nobody outside the run sees either — not
 *      the same key without a run, not another M2M key, not REST;
 *   4. another credential cannot act in, list or promote the run (404);
 *   5. promote_finding copies the shared finding into durable memory,
 *      which every reader then sees;
 *   6. end_run: no more writes, still readable to the run;
 *   7. expiry: run_retention hard-deletes the unpromoted rows and the run;
 *      the promoted copy stays.
 * Plus the connection-level run (Brain-Run headers) and its 400s.
 */
import { AppFixture, createApp } from './app-fixture';
import { SurrealService } from '../src/db/surreal.service';
import { RunRetentionService } from '../src/runs/run-retention.service';

describe('run tools — private, shared, outside, promote, end, expire (e2e)', () => {
  let f: AppFixture;
  let otherKey: string;
  let runId = '';
  let privateFactId = '';
  let sharedFactId = '';

  beforeAll(async () => {
    f = await createApp({
      companyId: 'co_run_tools_e2e',
      extraKeys: [{ scopes: ['brain:read', 'brain:write', 'brain:read_pii'] }],
    });
    otherKey = f.extraApiKeys[0]!;
  }, 120_000);

  afterAll(async () => {
    if (f) await f.close();
  });

  const inTenant = <T>(fn: (db: import('surrealdb').Surreal) => Promise<T>): Promise<T> =>
    f.app.get(SurrealService).withCompany(f.companyId, fn);

  function parseSse(text: string): any {
    const events: any[] = [];
    for (const line of text.split('\n')) {
      if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)));
    }
    return events[events.length - 1];
  }

  async function call(
    name: string,
    args: Record<string, unknown>,
    opts: { key?: string; headers?: Record<string, string> } = {},
  ): Promise<any> {
    const res = await f.http
      .post(`/mcp/${f.companyId}`)
      .set({
        Authorization: `Bearer ${opts.key ?? f.apiKey}`,
        Accept: 'application/json, text/event-stream',
        ...(opts.headers ?? {}),
      })
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    if (res.status !== 200) return { httpStatus: res.status, body: res.body };
    const ct = String(res.headers['content-type'] ?? '');
    return ct.includes('text/event-stream') ? parseSse(res.text ?? res.body.toString()) : res.body;
  }

  const failed = (out: any): boolean =>
    out.httpStatus !== undefined || out.error !== undefined || out.result?.isError === true;

  const markers = (body: unknown): string[] =>
    [...JSON.stringify(body).matchAll(/runtools marker [a-z0-9 -]+/g)].map((m) => m[0]).sort();

  const record = (object: string, run?: Record<string, unknown>) =>
    call('record_fact', {
      entityRef: { vertical: 'vendor', id: 'vendor_x' },
      predicate: 'contract_risk',
      object,
      validFrom: '2026-12-01T00:00:00.000Z',
      confidence: 0.8,
      sourceVertical: 'research',
      ...(run ? { run } : {}),
    });

  const searchIn = async (run?: Record<string, unknown>, key?: string): Promise<string[]> => {
    const out = await call(
      'search_knowledge',
      {
        query: 'runtools marker contract risk',
        limit: 20,
        detail: 'full',
        ...(run ? { run } : {}),
      },
      key ? { key } : {},
    );
    expect(failed(out)).toBe(false);
    return markers(out.result);
  };

  const restSearch = async (key: string, headers: Record<string, string> = {}) => {
    const r = await f.http
      .post('/v1/search')
      .set({ Authorization: `Bearer ${key}`, ...headers })
      .send({ query: 'runtools marker contract risk', limit: 20 });
    return { status: r.status, markers: markers(r.body) };
  };

  it('a durable fact is there before any run', async () => {
    const out = await record('runtools marker durable baseline');
    expect(failed(out)).toBe(false);
  });

  it('start_run returns a server-minted run id', async () => {
    const out = await call('start_run', { purpose: 'vendor X contract risks', ttlHours: 24 });
    expect(failed(out)).toBe(false);
    runId = out.result.structuredContent.runId;
    expect(runId).toMatch(/^run_[A-Za-z0-9_-]{16,}$/);
    expect(out.result.structuredContent.status).toBe('open');
  });

  it('researcher-1 writes a private note and a run-shared finding', async () => {
    const note = await record('runtools marker private note', {
      id: runId,
      agent: 'researcher-1',
      layer: 'private',
    });
    expect(failed(note)).toBe(false);
    privateFactId = note.result.structuredContent.factId;
    const shared = await record('runtools marker shared finding', {
      id: runId,
      agent: 'researcher-1',
      layer: 'run',
    });
    expect(failed(shared)).toBe(false);
    sharedFactId = shared.result.structuredContent.factId;
    const rows = await inTenant(async (db) => {
      const [r] = await db.query<[Array<{ runId?: string; runAgent?: string }>]>(
        `SELECT runId, runAgent FROM knowledge_fact WHERE id INSIDE [type::record('knowledge_fact', $a), type::record('knowledge_fact', $b)]`,
        { a: privateFactId.split(':').pop(), b: sharedFactId.split(':').pop() },
      );
      return r ?? [];
    });
    expect(rows).toEqual(
      expect.arrayContaining([
        { runId, runAgent: 'researcher-1' },
        expect.objectContaining({ runId }),
      ]),
    );
  });

  it('siblings see the shared finding, only the author sees its note, nobody outside sees either', async () => {
    const r1 = await searchIn({ id: runId, agent: 'researcher-1' });
    expect(r1).toEqual(
      expect.arrayContaining([
        'runtools marker durable baseline',
        'runtools marker private note',
        'runtools marker shared finding',
      ]),
    );
    const r2 = await searchIn({ id: runId, agent: 'researcher-2' });
    expect(r2).toContain('runtools marker shared finding');
    expect(r2).toContain('runtools marker durable baseline');
    expect(r2).not.toContain('runtools marker private note');

    for (const outside of [await searchIn(), (await restSearch(f.apiKey)).markers]) {
      expect(outside).toContain('runtools marker durable baseline');
      expect(outside.filter((m) => m.includes('note') || m.includes('finding'))).toEqual([]);
    }
    // Another M2M credential of the tenant: tenant-wide authority, still no run rows.
    expect((await restSearch(otherKey)).markers).not.toContain('runtools marker shared finding');
  });

  it('get_fact by id: the note is a 404 outside the run and to a sibling slot', async () => {
    const outside = await f.http
      .get(`/v1/facts/${encodeURIComponent(privateFactId)}`)
      .set({ Authorization: `Bearer ${f.apiKey}` });
    expect(outside.status).toBe(404);
    const sibling = await f.http.get(`/v1/facts/${encodeURIComponent(privateFactId)}`).set({
      Authorization: `Bearer ${f.apiKey}`,
      'Brain-Run': runId,
      'Brain-Agent': 'researcher-2',
    });
    expect(sibling.status).toBe(404);
    const author = await f.http.get(`/v1/facts/${encodeURIComponent(privateFactId)}`).set({
      Authorization: `Bearer ${f.apiKey}`,
      'Brain-Run': runId,
      'Brain-Agent': 'researcher-1',
    });
    expect(author.status).toBe(200);
  });

  it('another credential cannot act in, list or promote the run', async () => {
    const intruder = await call(
      'search_knowledge',
      { query: 'runtools marker', run: { id: runId } },
      { key: otherKey },
    );
    expect(failed(intruder)).toBe(true);
    const list = await f.http
      .get(`/v1/runs/${runId}/findings`)
      .set({ Authorization: `Bearer ${otherKey}` });
    expect(list.status).toBe(404);
    const promote = await f.http
      .post(`/v1/runs/${runId}/promote`)
      .set({ Authorization: `Bearer ${otherKey}` })
      .send({ factIds: [sharedFactId] });
    expect(promote.status).toBe(404);
  });

  it('the connection-level run: headers and URL agree or 400; a write that cannot carry a run is refused', async () => {
    const viaHeader = await restSearch(f.apiKey, {
      'Brain-Run': runId,
      'Brain-Agent': 'researcher-2',
    });
    expect(viaHeader.status).toBe(201);
    expect(viaHeader.markers).toContain('runtools marker shared finding');
    expect(viaHeader.markers).not.toContain('runtools marker private note');

    const disagree = await f.http
      .post(`/mcp/${f.companyId}?run=${runId}`)
      .set({
        Authorization: `Bearer ${f.apiKey}`,
        Accept: 'application/json, text/event-stream',
        'Brain-Run': 'run_CCCCCCCCCCCCCCCCCCCCCC',
      })
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(disagree.status).toBe(400);

    const link = await f.http
      .post('/v1/ingest/link')
      .set({ Authorization: `Bearer ${f.apiKey}`, 'Brain-Run': runId })
      .send({
        from: { vertical: 'vendor', id: 'vendor_x' },
        to: { vertical: 'vendor', id: 'vendor_y' },
        kind: 'worked_with',
        source: { vertical: 'research' },
      });
    expect(link.status).toBe(400);
  });

  it('list_run_findings: every slot, for the owner', async () => {
    const out = await call('list_run_findings', { runId });
    expect(failed(out)).toBe(false);
    const findings = out.result.structuredContent.findings as Array<{
      layer: string;
      agent?: string;
    }>;
    expect(findings.map((x) => x.layer).sort()).toEqual(expect.arrayContaining(['private', 'run']));
    const priv = await call('list_run_findings', { runId, layer: 'private' });
    expect(
      (priv.result.structuredContent.findings as Array<{ agent?: string }>).every(
        (x) => x.agent === 'researcher-1',
      ),
    ).toBe(true);
  });

  let promotedFactId = '';

  it('promote_finding copies the shared finding into durable memory', async () => {
    const out = await call('promote_finding', {
      runId,
      factIds: [sharedFactId],
      note: 'verified by the verifier',
    });
    expect(failed(out)).toBe(false);
    const [p] = out.result.structuredContent.promotions;
    expect(p.outcome).toBe('promoted');
    promotedFactId = p.promotedFactId;
    expect(promotedFactId).not.toBe(sharedFactId);

    const outside = await searchIn();
    expect(outside).toContain('runtools marker shared finding');
    expect(outside).not.toContain('runtools marker private note');

    const copy = await inTenant(async (db) => {
      const [r] = await db.query<[Array<{ runId?: string; source?: any }>]>(
        `SELECT runId, source FROM type::record('knowledge_fact', $t)`,
        { t: promotedFactId.split(':').pop() },
      );
      return r?.[0];
    });
    expect(copy?.runId).toBeUndefined();
    expect(copy?.source?.recorder).toMatch(/^mcp_agent/);
    expect(copy?.source?.meta).toMatchObject({
      promotedFrom: sharedFactId,
      promotedFromRun: runId,
    });

    const again = await call('promote_finding', { runId, factIds: [sharedFactId] });
    expect(again.result.structuredContent.promotions[0].outcome).toBe('already_promoted');
  });

  it('end_run: no new writes, still readable to the run', async () => {
    const out = await call('end_run', { runId });
    expect(failed(out)).toBe(false);
    expect(out.result.structuredContent.status).toBe('closed');
    expect(failed(await record('runtools marker after close', { id: runId, layer: 'run' }))).toBe(
      true,
    );
    expect(await searchIn({ id: runId, agent: 'researcher-1' })).toContain(
      'runtools marker private note',
    );
  });

  it('expiry: run_retention deletes what was not promoted, and the run itself', async () => {
    // Back-date the run: recreated (the TTL assert reads createdAt) with a
    // creation 3h ago and an expiry 1h ago.
    await inTenant(async (db) => {
      const [rows] = await db.query<[Array<Record<string, unknown>>]>(
        `SELECT * FROM type::record('agent_run', $r)`,
        { r: runId },
      );
      const { id: _id, ...row } = rows![0]!;
      await db.query(`DELETE type::record('agent_run', $r)`, { r: runId });
      await db.query(`CREATE type::record('agent_run', $r) CONTENT $row`, {
        r: runId,
        row: {
          ...row,
          createdAt: new Date(Date.now() - 3 * 3_600_000),
          expiresAt: new Date(Date.now() - 3_600_000),
        },
      });
    });
    const sweep = await f.app.get(RunRetentionService).runTenant(f.companyId);
    expect(sweep.finished).toBeGreaterThanOrEqual(1);
    const left = await inTenant(async (db) => {
      const [facts] = await db.query<[Array<{ id: unknown; promotedAt?: unknown }>]>(
        `SELECT id, promotedAt FROM knowledge_fact WHERE runId = $r`,
        { r: runId },
      );
      const [turns] = await db.query<[unknown[]]>(`SELECT id FROM episode WHERE runId = $r`, {
        r: runId,
      });
      const [run] = await db.query<[unknown[]]>(`SELECT * FROM type::record('agent_run', $r)`, {
        r: runId,
      });
      return { facts: facts ?? [], turns: turns ?? [], run: run ?? [] };
    });
    // Only the promoted run fact survives, as its copy's origin.
    expect(left.facts.map((x) => String(x.id))).toEqual([sharedFactId]);
    expect(left.turns).toEqual([]);
    expect(left.run).toEqual([]);
    expect(await searchIn()).toContain('runtools marker shared finding');
    expect(failed(await call('search_knowledge', { query: 'x', run: { id: runId } }))).toBe(true);
  });
});
