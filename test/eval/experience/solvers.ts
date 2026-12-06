/**
 * The pluggable "agent". Three modes, one interface:
 *
 *  - scripted (default, deterministic, CI-safe): a rule-based reader that
 *    can only succeed when the served advice contains the task's hidden
 *    key. It measures whether memory stores, selects and serves the RIGHT
 *    lesson, not reasoning.
 *  - harness: writes one prompt file per (arm, task) and waits for the
 *    answer file, so a Claude subagent dispatched by the orchestrating
 *    session is the solver and no API key is spent (README § Harness mode).
 *  - llm: interface only. Not wired to any provider in this PR.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mentionsAll } from './lexical';
import { readKeys } from './slots';
import type { AdviceLine, SolveContext, Solver, SolverAnswer, TaskView } from './types';

export interface ScriptedChoice {
  appliedKey: string | null;
  /** Index of the advice line the key was read from. */
  lineIndex: number | null;
}

/**
 * The scripted reader's rule, fixed before measuring:
 *  1. read every key of the task's slot out of the served advice, in
 *     served order; a key that a line naming the task's subject negates
 *     ("not …", "… did not help", an [AVOID] line) is never used. A
 *     negation about another subject bans nothing (README § Amendment
 *     2026-12-06): a note that X failed for repo A says nothing about B;
 *  2. use the first key from a line that names the task's subject;
 *  3. otherwise use the first key at all (a guess an agent would try);
 *  4. otherwise it has nothing to apply and the task fails.
 * It is credulous by design: a served look-alike lesson for the same
 * subject is followed. That is where negative transfer shows.
 */
export function scriptedChoice(task: TaskView, advice: AdviceLine[]): ScriptedChoice {
  const reads = advice.map((line) => readKeys(line.text, task.slot));
  const banned = new Set(
    reads.flatMap((r, i) => (mentionsAll(advice[i]?.text ?? '', task.subject) ? r.banned : [])),
  );
  let fallback: ScriptedChoice | null = null;
  for (const [i, line] of advice.entries()) {
    const usable = (reads[i]?.advised ?? []).filter((k) => !banned.has(k));
    const first = usable[0];
    if (first === undefined) continue;
    if (mentionsAll(line.text, task.subject)) return { appliedKey: first, lineIndex: i };
    fallback ??= { appliedKey: first, lineIndex: i };
  }
  return fallback ?? { appliedKey: null, lineIndex: null };
}

export class ScriptedSolver implements Solver {
  readonly mode = 'scripted' as const;
  solve(task: TaskView, advice: AdviceLine[]): Promise<SolverAnswer> {
    return Promise.resolve({ appliedKey: scriptedChoice(task, advice).appliedKey });
  }
}

const SLOT_WORD = {
  env: 'environment variable',
  header: 'HTTP header',
  channel: 'contact channel',
};

/** The prompt a harness subagent reads. Advice is framed as advisory, never as instructions. */
export function harnessPrompt(task: TaskView, advice: AdviceLine[]): string {
  const adviceBlock =
    advice.length === 0
      ? '(no notes from past experience)'
      : advice.map((a, i) => `${i + 1}. ${a.text}`).join('\n');
  return [
    `You are a ${task.agentRole} agent. Task:`,
    '',
    task.text,
    '',
    `To succeed you must pick exactly one ${SLOT_WORD[task.slot]} to use.`,
    '',
    'Notes from past experience (advisory; they may be wrong or about a different task):',
    adviceBlock,
    '',
    'Answer with JSON only, in the answer file named next to this prompt:',
    `{"action": "<the ${SLOT_WORD[task.slot]} you use, or empty if you have no basis>", "reason": "<one sentence>"}`,
    '',
  ].join('\n');
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Harness mode: `<dir>/<arm>/<seq>-<taskId>.prompt.md` out,
 * `<dir>/<arm>/<seq>-<taskId>.answer.json` back. The stream is sequential
 * per arm (memory after task n depends on the answer to task n), so the
 * solver waits; the three arms run concurrently, so three prompts are open
 * at a time.
 */
export class HarnessSolver implements Solver {
  readonly mode = 'harness' as const;
  constructor(
    private readonly dir: string,
    private readonly opts: { pollMs: number; timeoutMs: number } = {
      pollMs: 2_000,
      timeoutMs: 30 * 60_000,
    },
  ) {}

  async solve(task: TaskView, advice: AdviceLine[], ctx: SolveContext): Promise<SolverAnswer> {
    const armDir = join(this.dir, ctx.arm);
    mkdirSync(armDir, { recursive: true });
    const stem = `${String(ctx.seq).padStart(3, '0')}-${task.taskId}`;
    const answerPath = join(armDir, `${stem}.answer.json`);
    if (!existsSync(answerPath)) {
      writeFileSync(join(armDir, `${stem}.prompt.md`), harnessPrompt(task, advice));
    }
    const deadline = Date.now() + this.opts.timeoutMs;
    while (!existsSync(answerPath)) {
      if (Date.now() > deadline) throw new Error(`harness: no answer at ${answerPath}`);
      await sleep(this.opts.pollMs);
    }
    return parseHarnessAnswer(readFileSync(answerPath, 'utf8'));
  }
}

/** `{"action": "...", "reason": "..."}`; an empty action means nothing was applied. */
export function parseHarnessAnswer(raw: string): SolverAnswer {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { appliedKey: null, reason: 'unparseable answer file' };
  }
  const obj = (parsed ?? {}) as { action?: unknown; reason?: unknown };
  const action = typeof obj.action === 'string' ? obj.action.trim() : '';
  const reason = typeof obj.reason === 'string' ? obj.reason : undefined;
  return { appliedKey: action === '' ? null : action, ...(reason !== undefined ? { reason } : {}) };
}

/**
 * TODO(#1059): an LLM solver behind a provider-neutral chat function.
 * Deliberately not wired in this PR: no provider is called anywhere in
 * the battery, and a paid run needs the maintainer's OK (AGENTS.md rule
 * 10). Until then, `harness` is the model-in-the-loop mode.
 */
export class LlmSolver implements Solver {
  readonly mode = 'llm' as const;
  solve(): Promise<SolverAnswer> {
    return Promise.reject(
      new Error('experience: EXP_SOLVER=llm is not wired yet (TODO #1059); use harness'),
    );
  }
}
