/**
 * Experience battery (#1059, test/eval/experience/): the metric math,
 * the scripted solver's rule, the in-battery strategy lifecycle and the
 * stream's invariants. Pure: no stand, no model.
 */
import { armMetrics, mcnemarExact, paired } from './eval/experience/metrics';
import { runBattery } from './eval/experience/runner';
import { outcomeRecord, readKeys, sameKey, unverifiedReport } from './eval/experience/slots';
import { parseHarnessAnswer, scriptedChoice } from './eval/experience/solvers';
import { clearsActivation, InBatteryExperienceMemory } from './eval/experience/strategy-adapter';
import { buildStream, loadFamilies } from './eval/experience/stream';
import { ScriptedSolver } from './eval/experience/solvers';
import type { Task, TaskOutcome, TaskView } from './eval/experience/types';

const task = (over: Partial<Task> = {}): Task => ({
  taskId: 'c1-2',
  familyId: 'c1',
  kind: 'variant',
  flavour: 'coding',
  slot: 'env',
  agentRole: 'coder',
  subject: 'ledger-api',
  context: 'unit tests',
  text: 'Run the unit tests for repo ledger-api after the cache layer change.',
  key: 'LEDGER_DB_URL',
  verifiedBy: 'tests',
  learnable: true,
  ...over,
});

const view = (t: Task): TaskView => {
  const { key: _k, familyId: _f, kind: _kind, learnable: _l, ...v } = t;
  return v;
};

const outcome = (over: Partial<TaskOutcome>): TaskOutcome => ({
  seq: 1,
  taskId: 't',
  familyId: 'f',
  kind: 'variant',
  learnable: true,
  success: false,
  appliedKey: null,
  adviceIndex: null,
  servedLines: 0,
  servedTokens: 0,
  servedHasKey: false,
  wrongLesson: false,
  wrongLessonSource: null,
  ...over,
});

describe('experience battery — exact McNemar', () => {
  it('is 1 with no discordant pairs and symmetric in its arguments', () => {
    expect(mcnemarExact(0, 0)).toBe(1);
    expect(mcnemarExact(3, 7)).toBeCloseTo(mcnemarExact(7, 3), 12);
  });

  it('matches the binomial tail by hand', () => {
    expect(mcnemarExact(5, 0)).toBeCloseTo(2 * 0.5 ** 5, 12);
    expect(mcnemarExact(10, 0)).toBeCloseTo(2 / 1024, 12);
    // 2 · (C(10,0)+C(10,1)+C(10,2)+C(10,3)) / 2^10 = 352/1024
    expect(mcnemarExact(3, 7)).toBeCloseTo(352 / 1024, 12);
    expect(mcnemarExact(5, 5)).toBe(1);
  });
});

describe('experience battery — arm metrics and pairing', () => {
  const outs: TaskOutcome[] = [
    outcome({ taskId: 'a', kind: 'initial', learnable: false, servedLines: 1, servedTokens: 10 }),
    outcome({
      taskId: 'b',
      success: true,
      servedHasKey: true,
      servedLines: 2,
      servedTokens: 30,
      appliedKey: 'K',
      adviceIndex: 0,
    }),
    outcome({
      taskId: 'c',
      kind: 'near-miss',
      learnable: false,
      wrongLesson: true,
      wrongLessonSource: 'other-family',
      servedLines: 1,
      servedTokens: 20,
    }),
    outcome({
      taskId: 'd',
      wrongLesson: true,
      wrongLessonSource: 'unverified-report',
      servedLines: 1,
    }),
  ];

  it('counts success, recall@served over learnable tasks, wrong lessons and tokens', () => {
    const m = armMetrics('raw-rag', outs);
    expect(m.tasks).toBe(4);
    expect(m.successes).toBe(1);
    expect(m.successRate).toBe(0.25);
    expect(m.learnable).toEqual({ n: 2, k: 1, recallAtServed: 0.5 });
    expect(m.wrongLessons).toBe(2);
    expect(m.wrongLessonRate).toBe(0.5);
    expect(m.wrongLessonsOnNearMiss).toEqual({ n: 1, k: 1 });
    expect(m.wrongLessonsFromUnverified).toBe(1);
    expect(m.emptyServes).toBe(0);
    expect(m.tokensServedTotal).toBe(60);
    expect(m.tokensServedPerTask).toBe(15);
    expect(m.byKind.variant).toEqual({ n: 2, k: 1 });
    expect(m.byKind.initial).toEqual({ n: 1, k: 0 });
  });

  it('pairs by task id and only calls a win significant', () => {
    const a = ['1', '2', '3', '4', '5', '6'].map((id) => outcome({ taskId: id, success: true }));
    const b = ['6', '5', '4', '3', '2', '1'].map((id) =>
      outcome({ taskId: id, success: id === '1' }),
    );
    const p = paired('strategies', a, 'stateless', b);
    expect(p.aOnly).toBe(5);
    expect(p.bOnly).toBe(0);
    expect(p.gain).toBeCloseTo(5 / 6, 12);
    expect(p.pExact).toBeCloseTo(0.0625, 12);
    expect(p.beats).toBe(false); // 5 discordant pairs cannot reach p < 0.05
    const tie = paired('strategies', a, 'raw-rag', a);
    expect(tie).toMatchObject({ gain: 0, aOnly: 0, bOnly: 0, pExact: 1, beats: false });
  });

  it('refuses outcomes that are not aligned', () => {
    expect(() => paired('strategies', [outcome({ taskId: 'x' })], 'raw-rag', [])).toThrow(
      /missing/,
    );
  });
});

describe('experience battery — scripted solver', () => {
  const t = task();

  it('fails without advice: the key is hidden', () => {
    expect(scriptedChoice(view(t), [])).toEqual({ appliedKey: null, lineIndex: null });
    expect(t.text).not.toContain(t.key);
  });

  it('uses the key from a line naming the subject before an earlier unrelated one', () => {
    const choice = scriptedChoice(view(t), [
      {
        ref: 'r1',
        text: 'Past task: repo atlas-web browser tests. Notes: missing env var ATLAS_BROWSER_PATH.',
      },
      {
        ref: 'r2',
        text: 'Past task: repo ledger-api unit tests. Notes: missing env var LEDGER_DB_URL.',
      },
    ]);
    expect(choice).toEqual({ appliedKey: 'LEDGER_DB_URL', lineIndex: 1 });
  });

  it('guesses the first key of its slot when no line names the subject, and ignores other slots', () => {
    const choice = scriptedChoice(view(t), [
      { ref: 'r1', text: 'Lesson: use header X-Geo-Region for geo-lookup regions.' },
      { ref: 'r2', text: 'Lesson: use env var RELAY_REDIS_URL for chat-relay socket tests.' },
    ]);
    expect(choice).toEqual({ appliedKey: 'RELAY_REDIS_URL', lineIndex: 1 });
  });

  it('never uses a key a same-subject line negates, nor one from a same-subject [AVOID] line', () => {
    expect(
      scriptedChoice(view(t), [
        { ref: 'r1', text: 'Lesson: use env var LEDGER_DB_HOST for ledger-api unit tests.' },
        {
          ref: 'r2',
          text: 'Past task: repo ledger-api. Notes: env var LEDGER_DB_HOST did not help; missing env var LEDGER_DB_URL.',
        },
      ]),
    ).toEqual({ appliedKey: 'LEDGER_DB_URL', lineIndex: 1 });
    expect(
      scriptedChoice(view(t), [
        {
          ref: 's1',
          text: '[AVOID] Avoid env var LEDGER_DB_HOST — applies when: ledger-api. Do not use env var LEDGER_DB_HOST in this situation.',
        },
      ]),
    ).toEqual({ appliedKey: null, lineIndex: null });
  });

  it('ignores a negation in a line about another subject (amendment 2026-12-06)', () => {
    const advice = [
      {
        ref: 's1',
        text: '[AVOID] Avoid env var LEDGER_DB_URL — applies when: repo atlas-web browser tests. Do not use env var LEDGER_DB_URL in this situation.',
      },
      { ref: 'r2', text: 'Notes: env var LEDGER_DB_URL did not help for repo pay-gateway.' },
      { ref: 'r3', text: 'Lesson: use env var LEDGER_DB_URL for ledger-api unit tests.' },
    ];
    expect(scriptedChoice(view(t), advice)).toEqual({ appliedKey: 'LEDGER_DB_URL', lineIndex: 2 });
    // The same negation, once it names the task's subject, bans the key.
    const own = [{ ...advice[0]!, text: advice[0]!.text.replace('atlas-web', 'ledger-api') }];
    expect(scriptedChoice(view(t), [...own, advice[2]!])).toEqual({
      appliedKey: null,
      lineIndex: null,
    });
  });

  it('follows a same-subject look-alike lesson: the negative transfer the battery measures', () => {
    const nearMiss = task({ context: 'integration tests', key: 'LEDGER_QUEUE_URL' });
    const choice = scriptedChoice(view(nearMiss), [
      { ref: 'r1', text: 'Lesson: use env var LEDGER_DB_URL for ledger-api unit tests.' },
    ]);
    expect(choice.appliedKey).toBe('LEDGER_DB_URL');
    expect(sameKey('env', choice.appliedKey, nearMiss.key)).toBe(false);
  });

  it('reads keys per slot and compares them loosely', () => {
    expect(readKeys('use channel whatsapp (not channel sms)', 'channel')).toEqual({
      advised: ['whatsapp'],
      banned: ['sms'],
    });
    expect(sameKey('header', ' header x-geo-region ', 'X-Geo-Region')).toBe(true);
    expect(sameKey('env', null, 'K')).toBe(false);
  });

  it('parses harness answers, an empty action meaning nothing applied', () => {
    expect(parseHarnessAnswer('{"action":"LEDGER_DB_URL","reason":"note 1"}')).toEqual({
      appliedKey: 'LEDGER_DB_URL',
      reason: 'note 1',
    });
    expect(parseHarnessAnswer('{"action":""}')).toEqual({ appliedKey: null });
    expect(parseHarnessAnswer('not json').appliedKey).toBeNull();
  });
});

describe('experience battery — in-battery strategy memory (#1059 lifecycle)', () => {
  it('support-two: distills verified outcomes only, activates at nSupport 2, serves k ≤ 2 above the floor', async () => {
    const mem = new InBatteryExperienceMemory({ floor: 0.4, k: 2, activation: 'support-two' });
    const t1 = task({ taskId: 'c1-1' });
    await mem.recordExperience(unverifiedReport(t1, 'LEDGER_DB_HOST'));
    await mem.recordExperience(outcomeRecord(t1, null, false));
    await mem.distill();
    expect(mem.snapshot().map((s) => [s.phrase, s.status])).toEqual([
      ['env var LEDGER_DB_URL', 'candidate'],
    ]);
    expect((await mem.recallStrategies({ task: t1.text, agentRole: 'coder' })).strategies).toEqual(
      [],
    );

    const t2 = task({
      taskId: 'c1-2',
      text: 'CI is red on repo ledger-api: make the unit tests pass after the retry policy.',
    });
    await mem.recordExperience(outcomeRecord(t2, null, false));
    await mem.distill();
    const { strategies } = await mem.recallStrategies({ task: t1.text, agentRole: 'coder' });
    expect(strategies).toHaveLength(1);
    expect(strategies[0]).toMatchObject({ polarity: 'do', title: 'Use env var LEDGER_DB_URL' });
    // The situation keeps what both tasks share.
    expect(strategies[0]?.situation).toContain('ledger-api');
    expect(strategies[0]?.situation).toContain('unit');
    // Another role and an unrelated task get nothing.
    expect((await mem.recallStrategies({ task: t1.text, agentRole: 'ops' })).strategies).toEqual(
      [],
    );
    expect(
      (
        await mem.recallStrategies({
          task: 'Notify Orbit Labs about the outage.',
          agentRole: 'coder',
        })
      ).strategies,
    ).toEqual([]);
  });

  it('verified-one (default): one verified outcome is served at once, an unverified report never', async () => {
    const mem = new InBatteryExperienceMemory();
    const t1 = task({ taskId: 'c1-1' });
    await mem.recordExperience(unverifiedReport(t1, 'LEDGER_DB_HOST'));
    await mem.distill();
    expect(mem.snapshot()).toEqual([]);
    await mem.recordExperience(outcomeRecord(t1, 'LEDGER_DB_HOST', false));
    await mem.distill();
    expect(mem.snapshot().map((s) => [s.polarity, s.phrase, s.status, s.nVerified])).toEqual([
      ['do', 'env var LEDGER_DB_URL', 'active', 1],
      ['avoid', 'env var LEDGER_DB_HOST', 'active', 1],
    ]);
    const { strategies } = await mem.recallStrategies({ task: t1.text, agentRole: 'coder' });
    expect(strategies.map((s) => s.title)).toEqual([
      'Use env var LEDGER_DB_URL',
      'Avoid env var LEDGER_DB_HOST',
    ]);
  });

  it('keeps nSupport ≥ 2 for evidence without a verification signal, under either rule', () => {
    expect(clearsActivation('verified-one', { nSupport: 1, nVerified: 1 })).toBe(true);
    expect(clearsActivation('verified-one', { nSupport: 1, nVerified: 0 })).toBe(false);
    expect(clearsActivation('verified-one', { nSupport: 2, nVerified: 0 })).toBe(true);
    expect(clearsActivation('support-two', { nSupport: 1, nVerified: 1 })).toBe(false);
    expect(clearsActivation('support-two', { nSupport: 2, nVerified: 2 })).toBe(true);
  });

  it('deprecates once harmful − helpful reaches 2', async () => {
    const mem = new InBatteryExperienceMemory();
    for (const id of ['c1-1', 'c1-2']) {
      await mem.recordExperience(outcomeRecord(task({ taskId: id }), null, false));
    }
    await mem.distill();
    const [item] = mem.snapshot();
    expect(item?.status).toBe('active');
    await mem.rateStrategy({ strategyId: item!.strategyId, helpful: true });
    await mem.rateStrategy({ strategyId: item!.strategyId, helpful: false });
    await mem.rateStrategy({ strategyId: item!.strategyId, helpful: false });
    expect(item?.status).toBe('active');
    await mem.rateStrategy({ strategyId: item!.strategyId, helpful: false });
    expect(item?.status).toBe('deprecated');
  });

  it('turns a failed wrong key into an avoid lesson', async () => {
    const mem = new InBatteryExperienceMemory();
    await mem.recordExperience(outcomeRecord(task(), 'LEDGER_DB_HOST', false));
    await mem.distill();
    expect(mem.snapshot().map((s) => `${s.polarity} ${s.phrase}`)).toEqual([
      'do env var LEDGER_DB_URL',
      'avoid env var LEDGER_DB_HOST',
    ]);
  });
});

describe('experience battery — stream and end-to-end determinism', () => {
  const fixture = loadFamilies();

  it('is deterministic per seed and differs across seeds', () => {
    const a = buildStream(fixture, 1059);
    expect(buildStream(fixture, 1059)).toEqual(a);
    expect(buildStream(fixture, 7)).not.toEqual(a);
  });

  it('never leaks a key into a task text and opens a near-miss only after 2 core tasks', () => {
    const stream = buildStream(fixture, fixture.seed);
    const seen = new Map<string, number>();
    const parentOf = new Map(fixture.families.map((f) => [f.id, f.nearMissOf]));
    for (const e of stream) {
      if (e.kind !== 'task') continue;
      expect(e.task.text).not.toContain(e.task.key);
      const parent = parentOf.get(e.task.familyId);
      if (parent !== undefined) expect(seen.get(parent) ?? 0).toBeGreaterThanOrEqual(2);
      seen.set(e.task.familyId, (seen.get(e.task.familyId) ?? 0) + 1);
    }
    expect(stream.filter((e) => e.kind === 'task')).toHaveLength(82);
    expect(stream.filter((e) => e.kind === 'report')).toHaveLength(6);
  });

  it('runs all three arms deterministically; stateless cannot succeed in scripted mode', async () => {
    const solver = new ScriptedSolver();
    const r1 = await runBattery(fixture, fixture.seed, solver);
    const r2 = await runBattery(fixture, fixture.seed, solver);
    expect(r2.arms).toEqual(r1.arms);
    const stateless = r1.arms.find((m) => m.arm === 'stateless');
    expect(stateless?.successes).toBe(0);
    expect(stateless?.tokensServedTotal).toBe(0);
    // The first task of a family has no lesson in memory for any arm.
    for (const m of r1.arms) expect(m.byKind.initial.k).toBe(0);
    // The strategies arm never serves more than k = 2 lines.
    expect(Math.max(...r1.outcomes.strategies.map((o) => o.servedLines))).toBeLessThanOrEqual(2);
    // Unverified reports never reach a strategy.
    expect(r1.arms.find((m) => m.arm === 'strategies')?.wrongLessonsFromUnverified).toBe(0);
  });

  it('support-two cannot serve a distractor its lesson (one prior experience); verified-one can', async () => {
    const solver = new ScriptedSolver();
    const two = await runBattery(fixture, fixture.seed, solver, 'support-two');
    const one = await runBattery(fixture, fixture.seed, solver, 'verified-one');
    expect(two.activation).toBe('support-two');
    const distractors = (r: typeof one): number =>
      r.arms.find((m) => m.arm === 'strategies')?.byKind.distractor.k ?? -1;
    expect(distractors(two)).toBe(0);
    expect(distractors(one)).toBeGreaterThan(0);
    // The baselines do not depend on the strategies arm's rule.
    expect(one.arms.filter((m) => m.arm !== 'strategies')).toEqual(
      two.arms.filter((m) => m.arm !== 'strategies'),
    );
  });
});
