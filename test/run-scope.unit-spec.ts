/**
 * The run fence (#1043, release N): src/auth/run-scope.ts and the places it
 * is composed into. Release N has no way to act in a run, so every read is
 * `runId IS NONE`; the acting branch is pinned here so release N+1 turns it
 * on, not writes it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCondition, runFence, visibleUnderRun } from '../src/auth/run-scope';
import { scopeFenceSql } from '../src/auth/scope-visibility';
import { userReadFence } from '../src/auth/user-scope';
import { segmentUserGate } from '../src/auth/segment-scope';
import { buildBaseWhere } from '../src/search/internals/where-builder';
import { entityRowVisible } from '../src/entities/entity-read.helpers';
import { liveRowVisible, type LiveReadFence } from '../src/live/live-read-fence';
import { episodeVisible } from '../src/synthesize/evidence-visibility';
import type { SearchDto } from '../src/search/dto/search.dto';

const RUN = 'AND runId IS NONE';

describe('runCondition / runFence', () => {
  it('not acting in a run: durable memory only, nothing bound', () => {
    expect(runCondition()).toEqual({ clause: 'runId IS NONE', params: {} });
    expect(runFence()).toEqual({ clause: RUN, params: {} });
  });

  it("acting as (R, A): durable, R's shared rows and A's own rows", () => {
    const acting = { runId: 'r1', agent: 'a1' };
    const clause =
      '(runId IS NONE OR (runId = $actingRunId AND (runAgent IS NONE OR runAgent = $actingRunAgent)))';
    const params = { actingRunId: 'r1', actingRunAgent: 'a1' };
    expect(runCondition(acting)).toEqual({ clause, params });
    expect(runFence(acting)).toEqual({ clause: `AND ${clause}`, params });
  });

  it('acting in R as a whole binds no slot, so no private row matches', () => {
    expect(runCondition({ runId: 'r1' }).params).toEqual({
      actingRunId: 'r1',
      actingRunAgent: null,
    });
  });
});

describe('visibleUnderRun — the in-memory twin', () => {
  it('a durable row is visible to everyone', () => {
    expect(visibleUnderRun({})).toBe(true);
    expect(visibleUnderRun({ runId: null, runAgent: null })).toBe(true);
    expect(visibleUnderRun({}, { runId: 'r1', agent: 'a1' })).toBe(true);
  });

  it('a run row is invisible to a reader acting in no run, or in another run', () => {
    expect(visibleUnderRun({ runId: 'r1' })).toBe(false);
    expect(visibleUnderRun({ runId: 'r1', runAgent: 'a1' })).toBe(false);
    expect(visibleUnderRun({ runId: 'r1' }, { runId: 'r2', agent: 'a1' })).toBe(false);
  });

  it("inside the run: shared rows for every slot, a slot's private rows only for it", () => {
    expect(visibleUnderRun({ runId: 'r1' }, { runId: 'r1' })).toBe(true);
    expect(visibleUnderRun({ runId: 'r1', runAgent: null }, { runId: 'r1', agent: 'a1' })).toBe(
      true,
    );
    expect(visibleUnderRun({ runId: 'r1', runAgent: 'a1' }, { runId: 'r1', agent: 'a1' })).toBe(
      true,
    );
    expect(visibleUnderRun({ runId: 'r1', runAgent: 'a1' }, { runId: 'r1', agent: 'a2' })).toBe(
      false,
    );
    expect(visibleUnderRun({ runId: 'r1', runAgent: 'a1' }, { runId: 'r1' })).toBe(false);
  });
});

describe('the run fence is composed where the user and tag fences are', () => {
  const saved = process.env.SCOPE_TAGS_ENABLED;
  afterEach(() => {
    if (saved === undefined) delete process.env.SCOPE_TAGS_ENABLED;
    else process.env.SCOPE_TAGS_ENABLED = saved;
  });

  it.each(['0', '1'])(
    'scopeFenceSql carries it for tenant-wide and scoped readers (SCOPE_TAGS_ENABLED=%s)',
    (flag) => {
      process.env.SCOPE_TAGS_ENABLED = flag;
      expect(scopeFenceSql(undefined).clause.endsWith(RUN)).toBe(true);
      expect(scopeFenceSql('u1').clause.endsWith(RUN)).toBe(true);
      expect(scopeFenceSql('u1', 'p').clause.startsWith('AND ')).toBe(true);
    },
  );

  it('userReadFence carries it on both branches', () => {
    expect(userReadFence(undefined).clause).toBe(`userId IS NONE ${RUN}`);
    expect(userReadFence('u1').clause.endsWith(RUN)).toBe(true);
  });

  it('the search where-builder carries it, with or without a user', () => {
    const where = (userId?: string) =>
      buildBaseWhere({
        dto: { query: 'x', ...(userId ? { userId } : {}) } as SearchDto,
        asOf: null,
        includeRetracted: false,
        includeContested: false,
      }).sql;
    expect(where()).toContain(RUN);
    expect(where('u1')).toContain(RUN);
  });

  it('the segment gate carries it', () => {
    expect(segmentUserGate(undefined).clause.endsWith(RUN)).toBe(true);
    expect(segmentUserGate('u1').clause.endsWith(RUN)).toBe(true);
  });

  it('the in-memory read fences hide a run row', () => {
    const runRow = { runId: 'r1', runAgent: 'a1' };
    expect(entityRowVisible({}, undefined)).toBe(true);
    expect(entityRowVisible(runRow, undefined)).toBe(false);
    const caller = { callerScopes: ['brain:read'], userId: undefined };
    expect(episodeVisible({}, caller)).toBe(true);
    expect(episodeVisible(runRow, caller)).toBe(false);
    const fence: LiveReadFence = {
      userId: undefined,
      principal: null,
      policy: null,
      recordPolicyRows: undefined,
      correlationId: undefined,
    };
    expect(liveRowVisible(fence, { id: 'knowledge_fact:1' } as never)).toBe(true);
    expect(liveRowVisible(fence, { id: 'knowledge_fact:1', ...runRow } as never)).toBe(false);
  });
});

describe('forget is run-blind (ground rule 4)', () => {
  // A forget must reach a subject's rows in every run, so no forget path
  // may apply the run fence, directly or through a fence composer.
  const FORGET_FILES = [
    'src/entities/user-forget.service.ts',
    'src/entities/entity-forget.service.ts',
    'src/documents/document-purge.util.ts',
  ];
  const FENCES =
    /\b(runFence|runCondition|visibleUnderRun|scopeFenceSql|userReadFence|segmentUserGate|buildBaseWhere)\s*\(|\brunId\s+IS\s+NONE\b/;

  it.each(FORGET_FILES)('%s applies no read fence', (file) => {
    const text = readFileSync(join(__dirname, '..', file), 'utf8');
    expect(text.match(FENCES)?.[0]).toBeUndefined();
  });
});
