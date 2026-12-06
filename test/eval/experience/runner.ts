/**
 * Experience battery (#1059): does memory of past task outcomes make an
 * agent better at later tasks, against no memory and against plain
 * retrieval over the raw records? Keyless: the solver is scripted
 * (default), a harness subagent, or (later) a model; no stand is needed
 * for the in-battery strategy adapter.
 *
 * Run: pnpm eval:experience   (README.md: rules, harness mode, limits)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { countTokens } from '../../../src/common/token-counter';
import { RawRagArm, StatelessArm, StrategiesArm } from './arms';
import { ALPHA, armMetrics, paired } from './metrics';
import { readKeys, outcomeRecord, sameKey } from './slots';
import { HarnessSolver, LlmSolver, ScriptedSolver } from './solvers';
import {
  ACTIVATION_RULES,
  DEFAULT_ACTIVATION,
  InBatteryExperienceMemory,
  STRATEGY_FLOOR,
  STRATEGY_MAX_K,
  type ActivationRule,
} from './strategy-adapter';
import { buildStream, keyOwners, loadFamilies } from './stream';
import type {
  ArmMetrics,
  ArmName,
  FamiliesFixture,
  MemoryArm,
  PairedComparison,
  Solver,
  StreamEvent,
  Task,
  TaskOutcome,
  TaskView,
} from './types';

/** Fixed before measuring (README § Rules). */
export const PARAMS = {
  rawRagK: 3,
  strategyK: STRATEGY_MAX_K,
  strategyFloor: STRATEGY_FLOOR,
  distillEvery: 1,
} as const;

const ARMS: ArmName[] = ['stateless', 'raw-rag', 'strategies'];

function makeArm(name: ArmName, activation: ActivationRule): MemoryArm {
  if (name === 'stateless') return new StatelessArm();
  if (name === 'raw-rag') return new RawRagArm(PARAMS.rawRagK);
  return new StrategiesArm(
    new InBatteryExperienceMemory({
      floor: PARAMS.strategyFloor,
      k: PARAMS.strategyK,
      activation,
    }),
    PARAMS.distillEvery,
  );
}

function viewOf(task: Task): TaskView {
  const { key: _key, familyId: _f, kind: _k, learnable: _l, ...view } = task;
  return view;
}

async function runArm(
  arm: MemoryArm,
  stream: readonly StreamEvent[],
  solver: Solver,
  owners: Map<string, 'family' | 'unverified-report'>,
): Promise<TaskOutcome[]> {
  const outcomes: TaskOutcome[] = [];
  let seq = 0;
  for (const event of stream) {
    if (event.kind === 'report') {
      await arm.observeReport(event.record);
      continue;
    }
    seq += 1;
    const { task } = event;
    const view = viewOf(task);
    const served = await arm.serve(view);
    const answer = await solver.solve(view, served, { arm: arm.name, seq });
    const success = sameKey(task.slot, answer.appliedKey, task.key);
    const advisedPerLine = served.map((l) => readKeys(l.text, task.slot).advised);
    const idx =
      answer.appliedKey === null
        ? -1
        : advisedPerLine.findIndex((keys) =>
            keys.some((k) => sameKey(task.slot, answer.appliedKey, k)),
          );
    const adviceIndex = idx >= 0 ? idx : null;
    const wrongLesson = !success && adviceIndex !== null;
    const owner =
      answer.appliedKey === null ? undefined : owners.get(answer.appliedKey.toLowerCase());
    outcomes.push({
      seq,
      taskId: task.taskId,
      familyId: task.familyId,
      kind: task.kind,
      learnable: task.learnable,
      success,
      appliedKey: answer.appliedKey,
      adviceIndex,
      servedLines: served.length,
      servedTokens: served.length === 0 ? 0 : countTokens(served.map((l) => l.text).join('\n')),
      servedHasKey: advisedPerLine.some((keys) => keys.includes(task.key)),
      wrongLesson,
      wrongLessonSource: !wrongLesson
        ? null
        : owner === 'family'
          ? 'other-family'
          : owner === 'unverified-report'
            ? 'unverified-report'
            : 'unknown',
    });
    const appliedRef = adviceIndex === null ? null : (served[adviceIndex]?.ref ?? null);
    await arm.observe(outcomeRecord(task, answer.appliedKey, success), served, appliedRef);
  }
  return outcomes;
}

export interface BatteryResult {
  seed: number;
  /** The strategies arm's activation rule (strategy-adapter.ts). */
  activation: ActivationRule;
  tasks: number;
  reports: number;
  arms: ArmMetrics[];
  paired: PairedComparison[];
  /** #1059: the tools ship only if strategies beat BOTH baselines. */
  gate: { vsStateless: boolean; vsRawRag: boolean; pass: boolean };
  outcomes: Record<ArmName, TaskOutcome[]>;
}

export async function runBattery(
  fixture: FamiliesFixture,
  seed: number,
  solver: Solver,
  activation: ActivationRule = DEFAULT_ACTIVATION,
): Promise<BatteryResult> {
  const stream = buildStream(fixture, seed);
  const owners = keyOwners(fixture);
  // Arms are independent: concurrent, so harness mode keeps three prompts open at a time.
  const runs = await Promise.all(
    ARMS.map((name) => runArm(makeArm(name, activation), stream, solver, owners)),
  );
  const outcomes = Object.fromEntries(ARMS.map((name, i) => [name, runs[i] ?? []])) as Record<
    ArmName,
    TaskOutcome[]
  >;
  const pairs = [
    paired('strategies', outcomes.strategies, 'stateless', outcomes.stateless),
    paired('strategies', outcomes.strategies, 'raw-rag', outcomes['raw-rag']),
    paired('raw-rag', outcomes['raw-rag'], 'stateless', outcomes.stateless),
  ];
  const vsStateless = pairs[0]?.beats ?? false;
  const vsRawRag = pairs[1]?.beats ?? false;
  return {
    seed,
    activation,
    tasks: stream.filter((e) => e.kind === 'task').length,
    reports: stream.filter((e) => e.kind === 'report').length,
    arms: ARMS.map((name) => armMetrics(name, outcomes[name])),
    paired: pairs,
    gate: { vsStateless, vsRawRag, pass: vsStateless && vsRawRag },
    outcomes,
  };
}

// ── report ──────────────────────────────────────────────────────────

const pct = (x: number): string => `${(100 * x).toFixed(1)}%`;
const signedPp = (x: number): string => `${x >= 0 ? '+' : ''}${(100 * x).toFixed(1)}pp`;

export function scorecardLines(r: BatteryResult, solverMode: string): string[] {
  const out: string[] = [];
  out.push(
    `experience battery — seed ${r.seed}, solver ${solverMode}, ${r.tasks} tasks + ${r.reports} unverified reports`,
  );
  out.push(
    `rules: raw-rag k=${PARAMS.rawRagK} no floor · strategies k≤${PARAMS.strategyK} floor ${PARAMS.strategyFloor} activation ${r.activation} · distill every ${PARAMS.distillEvery}`,
  );
  out.push('─'.repeat(96));
  out.push(
    'arm          success        recall@served  wrong-lesson   near-miss wrong  from-unverified  tokens/task',
  );
  for (const m of r.arms) {
    out.push(
      [
        m.arm.padEnd(12),
        `${m.successes}/${m.tasks} ${pct(m.successRate)}`.padEnd(14),
        `${pct(m.learnable.recallAtServed)} (n=${m.learnable.n})`.padEnd(14),
        `${m.wrongLessons} ${pct(m.wrongLessonRate)}`.padEnd(14),
        `${m.wrongLessonsOnNearMiss.k}/${m.wrongLessonsOnNearMiss.n}`.padEnd(16),
        String(m.wrongLessonsFromUnverified).padEnd(16),
        m.tokensServedPerTask.toFixed(1),
      ].join(' '),
    );
  }
  out.push('─'.repeat(96));
  out.push('by task kind (successes/tasks):');
  for (const m of r.arms) {
    const kinds = Object.entries(m.byKind)
      .map(([k, v]) => `${k} ${v.k}/${v.n}`)
      .join('  ');
    out.push(`  ${m.arm.padEnd(12)} ${kinds}`);
  }
  out.push('paired (exact McNemar on per-task success):');
  for (const p of r.paired) {
    out.push(
      `  ${`${p.a} vs ${p.b}`.padEnd(26)} gain ${signedPp(p.gain).padEnd(9)} ` +
        `${p.a}-only ${p.aOnly}  ${p.b}-only ${p.bOnly}  p=${p.pExact.toPrecision(3)}` +
        (p.beats ? '  BEATS' : ''),
    );
  }
  out.push(
    `#1059 ship gate (strategies beat both baselines, p<${ALPHA}): ${r.gate.pass ? 'PASS' : 'FAIL'}` +
      ` (vs stateless ${r.gate.vsStateless ? 'yes' : 'no'}, vs raw-rag ${r.gate.vsRawRag ? 'yes' : 'no'})`,
  );
  return out;
}

// ── main ────────────────────────────────────────────────────────────

function makeSolver(mode: string, harnessDir: string): Solver {
  if (mode === 'scripted') return new ScriptedSolver();
  if (mode === 'harness') return new HarnessSolver(harnessDir);
  if (mode === 'llm') return new LlmSolver();
  throw new Error(`experience: EXP_SOLVER must be scripted|harness|llm, got "${mode}"`);
}

function activationOf(raw: string | undefined): ActivationRule {
  if (raw === undefined || raw === '') return DEFAULT_ACTIVATION;
  const rule = ACTIVATION_RULES.find((r) => r === raw);
  if (rule === undefined) {
    throw new Error(
      `experience: EXP_ACTIVATION must be ${ACTIVATION_RULES.join('|')}, got "${raw}"`,
    );
  }
  return rule;
}

async function main(): Promise<void> {
  const fixture = loadFamilies();
  const mode = process.env.EXP_SOLVER ?? 'scripted';
  const seed = Number(process.env.EXP_SEED ?? fixture.seed);
  const runId = process.env.EXP_RUN_ID ?? `ex${Date.now().toString(36)}`;
  const reportDir = process.env.EXP_REPORT_DIR ?? join('var', 'experience');
  const harnessDir = process.env.EXP_HARNESS_DIR ?? join(reportDir, `harness-${runId}`);
  const solver = makeSolver(mode, harnessDir);
  const activation = activationOf(process.env.EXP_ACTIVATION);
  if (mode === 'harness') console.error(`[harness] prompts under ${harnessDir}/<arm>/`);

  const result = await runBattery(fixture, seed, solver, activation);
  for (const line of scorecardLines(result, mode)) console.log(line);

  // Scripted runs are free and deterministic: show how the verdict holds across stream orders.
  const robustness: Array<{
    seed: number;
    gainVsStateless: number;
    gainVsRawRag: number;
    gate: boolean;
  }> = [];
  if (mode === 'scripted') {
    const seeds = (process.env.EXP_ROBUSTNESS_SEEDS ?? '1,2,3,4,5')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((s) => Number.isFinite(s) && s !== seed);
    for (const s of seeds) {
      const r = await runBattery(fixture, s, solver, activation);
      robustness.push({
        seed: s,
        gainVsStateless: r.paired[0]?.gain ?? 0,
        gainVsRawRag: r.paired[1]?.gain ?? 0,
        gate: r.gate.pass,
      });
    }
    if (robustness.length > 0) {
      console.log('other stream orders (strategies gain vs stateless / vs raw-rag, gate):');
      for (const x of robustness) {
        console.log(
          `  seed ${String(x.seed).padEnd(5)} ${signedPp(x.gainVsStateless).padEnd(9)} ${signedPp(x.gainVsRawRag).padEnd(9)} ${x.gate ? 'PASS' : 'FAIL'}`,
        );
      }
    }
  }

  const strategies = result.arms.find((m) => m.arm === 'strategies');
  const report = {
    battery: 'experience',
    runId,
    solver: mode,
    params: { ...PARAMS, strategyActivation: activation },
    ...result,
    // scripts/ci/battery-summary.mjs reads `overall.pass/fail`: the strategies arm.
    overall: {
      pass: strategies?.successes ?? 0,
      fail: (strategies?.tasks ?? 0) - (strategies?.successes ?? 0),
    },
    robustness,
  };
  mkdirSync(reportDir, { recursive: true });
  const path = join(reportDir, `experience-${runId}.json`);
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`report: ${path}`);
}

if (require.main === module) {
  void main().catch((err: unknown) => {
    console.error('experience: runner failed:', err);
    process.exitCode = 1;
  });
}
