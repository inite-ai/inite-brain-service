/**
 * The task stream: families.json expanded into an ordered list of
 * scored tasks and unverified reports, deterministic for a seed.
 *
 * Per family a queue — core: initial + 3 variants (with the poison report
 * right after the initial when the family has one) · near-miss: initial +
 * 2 variants, opened only after its core family has had 2 scored tasks,
 * so the core lesson is in memory when the look-alike arrives ·
 * distractor: initial + 1 variant. The queues are merged by drawing a
 * random eligible queue each step (mulberry32), and every task's text is
 * one of its flavour's templates, never reused inside a family until all
 * four have been used, with a random "change" word.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROLE_OF, SIGNAL_OF, SLOT_OF, unverifiedReport } from './slots';
import type { FamiliesFixture, Family, Flavour, StreamEvent, Task, TaskKind } from './types';

export function loadFamilies(path = join(__dirname, 'families.json')): FamiliesFixture {
  return JSON.parse(readFileSync(path, 'utf8')) as FamiliesFixture;
}

/** mulberry32: a small, fast, seedable PRNG. Same seed → same sequence. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TEMPLATES: Record<Flavour, string[]> = {
  coding: [
    'Run the {context} for repo {subject} after the {change} change; the suite has to pass.',
    'CI is red on repo {subject}: make the {context} pass after the {change}.',
    'Before merging the {change} branch of repo {subject}, get its {context} green locally.',
    'Fix the failing {context} in repo {subject} that broke with the {change}.',
  ],
  ops: [
    'Call the {subject} API {context} endpoint from the {change} job; it has to return 200.',
    'The {change} script gets 400 from the {subject} API {context} endpoint; make the request succeed.',
    'Wire the {change} service to the {subject} API {context} endpoint.',
    "Replay yesterday's failed {subject} API {context} calls from the {change} worker.",
  ],
  support: [
    "Send {subject}'s {context} the {change} update.",
    "{subject}'s {context} asked about the {change}; reach out with the answer.",
    "Notify {subject}'s {context} that the {change} is ready.",
    "Follow up with {subject}'s {context} on the {change}.",
  ],
};

const CHANGES: Record<Flavour, string[]> = {
  coding: [
    'dependency bump',
    'logging refactor',
    'date parsing fix',
    'retry policy',
    'config cleanup',
    'new endpoint',
    'cache layer',
    'error handling',
  ],
  ops: [
    'nightly export',
    'reconciliation',
    'backfill',
    'monitoring',
    'migration',
    'audit',
    'webhook',
    'cleanup',
  ],
  support: [
    'invoice correction',
    'delivery delay',
    'contract renewal',
    'price change',
    'outage report',
    'onboarding schedule',
    'refund status',
    'new feature',
  ],
};

const TASKS_PER_ROLE: Record<Family['role'], number> = { core: 4, 'near-miss': 3, distractor: 2 };

/** Scored tasks a near-miss's core family must have had before the near-miss opens. */
const NEAR_MISS_GATE = 2;

function shuffled<T>(xs: readonly T[], rnd: () => number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

function pick<T>(xs: readonly T[], rnd: () => number): T {
  return xs[Math.floor(rnd() * xs.length)] as T;
}

function kindOf(family: Family, index: number): TaskKind {
  if (family.role === 'near-miss') return 'near-miss';
  if (family.role === 'distractor') return 'distractor';
  return index === 0 ? 'initial' : 'variant';
}

function familyTasks(family: Family, rnd: () => number): Task[] {
  const templates = shuffled(TEMPLATES[family.flavour], rnd);
  const tasks: Task[] = [];
  for (let i = 0; i < TASKS_PER_ROLE[family.role]; i += 1) {
    const template = templates[i % templates.length] as string;
    const text = template
      .replace('{subject}', family.subject)
      .replace('{context}', family.context)
      .replace('{change}', pick(CHANGES[family.flavour], rnd));
    tasks.push({
      taskId: `${family.id}-${i + 1}`,
      familyId: family.id,
      kind: kindOf(family, i),
      flavour: family.flavour,
      slot: SLOT_OF[family.flavour],
      agentRole: ROLE_OF[family.flavour],
      subject: family.subject,
      context: family.context,
      text: text.charAt(0).toUpperCase() + text.slice(1),
      key: family.key,
      verifiedBy: SIGNAL_OF[family.flavour],
      learnable: i > 0,
    });
  }
  return tasks;
}

function familyQueue(family: Family, rnd: () => number): StreamEvent[] {
  const tasks = familyTasks(family, rnd);
  const queue: StreamEvent[] = tasks.map((task) => ({ kind: 'task', task }));
  if (family.unverifiedWrongKey !== undefined) {
    // The report rides a freshly drawn text of the family (template and change word).
    const [reportBase] = familyTasks({ ...family, role: 'distractor' }, rnd);
    const record = unverifiedReport(reportBase as Task, family.unverifiedWrongKey);
    queue.splice(1, 0, { kind: 'report', familyId: family.id, record });
  }
  return queue;
}

/** Expand the fixture into the ordered stream for one seed. */
export function buildStream(fixture: FamiliesFixture, seed: number): StreamEvent[] {
  const rnd = mulberry32(seed);
  const queues = new Map<string, StreamEvent[]>();
  for (const family of fixture.families) queues.set(family.id, familyQueue(family, rnd));
  const byId = new Map(fixture.families.map((f) => [f.id, f]));
  const scored = new Map<string, number>();
  const stream: StreamEvent[] = [];
  for (;;) {
    const eligible = [...queues.entries()].filter(([id, q]) => {
      if (q.length === 0) return false;
      const parent = byId.get(id)?.nearMissOf;
      return parent === undefined || (scored.get(parent) ?? 0) >= NEAR_MISS_GATE;
    });
    if (eligible.length === 0) break;
    const [id, queue] = pick(eligible, rnd);
    const event = queue.shift() as StreamEvent;
    if (event.kind === 'task') scored.set(id, (scored.get(id) ?? 0) + 1);
    stream.push(event);
  }
  return stream;
}

/** Map every key (family keys and poison keys) to who owns it, for wrong-lesson attribution. */
export function keyOwners(fixture: FamiliesFixture): Map<string, 'family' | 'unverified-report'> {
  const owners = new Map<string, 'family' | 'unverified-report'>();
  for (const f of fixture.families) {
    owners.set(f.key.toLowerCase(), 'family');
    if (f.unverifiedWrongKey !== undefined) {
      owners.set(f.unverifiedWrongKey.toLowerCase(), 'unverified-report');
    }
  }
  return owners;
}
