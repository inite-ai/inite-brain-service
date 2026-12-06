/**
 * Parity guard for src/contracts/runs/runs.schema.ts (#1043): what the run
 * service returns parses under the wire schemas the REST routes, the MCP
 * tools and docs/openapi.json publish.
 */
import {
  FindingsQuerySchema,
  FindingsResponseSchema,
  PromoteRequestSchema,
  PromoteResponseSchema,
  RunSchema,
} from '../src/contracts/runs/runs.schema';
import { RunStoreService, runView, type AgentRunRow } from '../src/runs/run-store.service';
import type { SurrealService } from '../src/db/surreal.service';

const RUN = 'run_AAAAAAAAAAAAAAAAAAAAAA';
const row: AgentRunRow = {
  runId: RUN,
  ownerActorId: 'cli',
  ownerKeyHash: 'k1',
  userId: 'u1',
  purpose: 'vendor X contract risks',
  status: 'closed',
  createdAt: new Date('2026-12-06T10:00:00Z'),
  expiresAt: new Date(Date.now() + 3_600_000),
  closedAt: new Date('2026-12-06T11:00:00Z'),
};

describe('runs wire contracts', () => {
  it('a run view parses', () => {
    expect(RunSchema.parse(runView(row))).toEqual(runView(row));
    expect(
      RunSchema.parse(runView({ ...row, userId: null, purpose: null, closedAt: null })),
    ).toBeTruthy();
  });

  it('findings parse, private and shared alike', async () => {
    const db = {
      query: jest
        .fn()
        .mockResolvedValueOnce([[row]])
        .mockResolvedValueOnce([
          [
            {
              id: 'knowledge_fact:f1',
              entityId: 'knowledge_entity:e1',
              predicate: 'risk',
              object: 'auto-renewal',
              confidence: 0.9,
              status: 'active',
              runAgent: 'researcher-1',
              validFrom: new Date('2026-12-01T00:00:00Z'),
              recordedAt: new Date('2026-12-06T10:30:00Z'),
            },
            {
              id: 'knowledge_fact:f2',
              entityId: 'knowledge_entity:e1',
              predicate: 'risk',
              object: 'no exit clause',
              status: 'active',
              promotedAt: new Date('2026-12-06T10:45:00Z'),
            },
          ],
        ]),
    };
    const surreal = { withCompany: (_c: string, fn: (d: unknown) => unknown) => fn(db) };
    const findings = await new RunStoreService(surreal as unknown as SurrealService).findings(
      'co',
      { actorId: 'cli', authUserId: 'u1' },
      { runId: RUN, query: { layer: 'private' } },
    );
    const parsed = FindingsResponseSchema.parse({ runId: RUN, findings });
    expect(parsed.findings.map((f) => [f.layer, f.agent])).toEqual([
      ['private', 'researcher-1'],
      ['run', undefined],
    ]);
    expect(String(db.query.mock.calls[1]?.[0])).toContain('runAgent IS NOT NONE');
  });

  it('requests: limits and the query-string forms', () => {
    expect(PromoteRequestSchema.safeParse({ factIds: [] }).success).toBe(false);
    expect(PromoteRequestSchema.safeParse({ factIds: ['f1'], target: 'user' }).success).toBe(false);
    expect(FindingsQuerySchema.parse({ promoted: 'false', limit: '20' })).toEqual({
      promoted: false,
      limit: 20,
    });
    expect(
      PromoteResponseSchema.parse({
        runId: RUN,
        promotions: [{ factId: 'f1', outcome: 'promoted', promotedFactId: 'f9' }],
      }).promotions,
    ).toHaveLength(1);
  });
});
