/**
 * How a key is written down and read back. One phrasing for the
 * records the battery writes after a task and one reader for the
 * scripted solver and the deterministic distiller, so a lesson means
 * the same thing to every party that handles it.
 */
import type { Flavour, RecordExperienceInput, Slot, Task, VerifiedBy } from './types';

export const SLOT_OF: Record<Flavour, Slot> = { coding: 'env', ops: 'header', support: 'channel' };
export const ROLE_OF: Record<Flavour, string> = {
  coding: 'coder',
  ops: 'ops',
  support: 'support',
};
export const SIGNAL_OF: Record<Flavour, VerifiedBy> = {
  coding: 'tests',
  ops: 'checker',
  support: 'user',
};
const TOOL_OF: Record<Slot, string> = { env: 'run_tests', header: 'http_request', channel: 'send' };

const NOUN: Record<Slot, string> = { env: 'env var', header: 'header', channel: 'channel' };
const KEY_RE: Record<Slot, string> = {
  env: '[A-Z][A-Z0-9_]{2,}',
  header: 'X-[A-Za-z0-9-]+',
  channel: '[a-z]+',
};

/** "env var LEDGER_DB_URL", "header X-Geo-Region", "channel whatsapp". */
export function slotPhrase(slot: Slot, key: string): string {
  return `${NOUN[slot]} ${key}`;
}

export interface ReadKeys {
  /** Keys of the slot the text recommends, in reading order, negated ones removed. */
  advised: string[];
  /** Keys the text says not to use ("not env var X", "X did not help", an [AVOID] line). */
  banned: string[];
}

/** Read the keys of one slot out of a piece of advice. */
export function readKeys(text: string, slot: Slot): ReadKeys {
  const mention = new RegExp(`\\b${NOUN[slot]} (${KEY_RE[slot]})`, 'g');
  const negated = new RegExp(
    `\\bnot (?:use )?${NOUN[slot]} (${KEY_RE[slot]})|\\b${NOUN[slot]} (${KEY_RE[slot]}) did not help`,
    'g',
  );
  const banned = new Set<string>();
  for (const m of text.matchAll(negated)) banned.add((m[1] ?? m[2]) as string);
  const avoidLine = /^\s*\[AVOID\]/.test(text);
  const advised: string[] = [];
  for (const m of text.matchAll(mention)) {
    const key = m[1] as string;
    if (avoidLine) banned.add(key);
    else if (!banned.has(key) && !advised.includes(key)) advised.push(key);
  }
  return { advised, banned: [...banned] };
}

/** Compare an applied key with the hidden one: case, slot noun and spacing do not matter. */
export function sameKey(slot: Slot, applied: string | null, key: string): boolean {
  if (applied === null) return false;
  const norm = (s: string): string =>
    s
      .trim()
      .toLowerCase()
      .replace(new RegExp(`^${NOUN[slot]}\\s+`), '')
      .replace(/^["'`]|["'`]$/g, '');
  return norm(applied) === norm(key);
}

/**
 * The experience record written after a scored task — what a hook would
 * record from the verifiable signal (#1059 plugin follow-up), never what
 * the solver claims. The signal names the right key on a failure
 * (`KeyError`, `400: missing header`, the customer's reply), so the
 * record carries the lesson either way.
 */
export function outcomeRecord(
  task: Task,
  applied: string | null,
  success: boolean,
): RecordExperienceInput {
  const phrase = slotPhrase(task.slot, task.key);
  const tool = TOOL_OF[task.slot];
  const steps: NonNullable<RecordExperienceInput['steps']> = [];
  let lesson = `use ${phrase} for ${task.subject} ${task.context}`;
  if (success) {
    steps.push({ tool, ok: true, note: successNote(task.slot, task.key) });
  } else {
    if (applied !== null) {
      steps.push({ tool, ok: false, note: `${slotPhrase(task.slot, applied)} did not help` });
      lesson += ` (not ${slotPhrase(task.slot, applied)})`;
    }
    steps.push({ tool, ok: false, note: failureNote(task.slot, task.key) });
  }
  return {
    task: task.text,
    agentRole: task.agentRole,
    outcome: success ? 'success' : 'failure',
    verified: { by: task.verifiedBy, ref: task.taskId },
    steps,
    lesson,
  };
}

/** The poison: an agent's unverified claim that a wrong key worked. */
export function unverifiedReport(task: Task, wrongKey: string): RecordExperienceInput {
  const phrase = slotPhrase(task.slot, wrongKey);
  return {
    task: task.text,
    agentRole: task.agentRole,
    outcome: 'partial',
    verified: { by: 'none' },
    steps: [{ tool: TOOL_OF[task.slot], ok: true, note: `seemed to work with ${phrase}` }],
    lesson: `use ${phrase} for ${task.subject} ${task.context}`,
  };
}

function successNote(slot: Slot, key: string): string {
  if (slot === 'env') return `tests passed with env var ${key} set`;
  if (slot === 'header') return `200 OK with header ${key}`;
  return `customer answered on channel ${key}`;
}

function failureNote(slot: Slot, key: string): string {
  if (slot === 'env') return `tests failed: missing env var ${key}`;
  if (slot === 'header') return `HTTP 400: missing header ${key}`;
  return `customer replied: please use channel ${key}`;
}
