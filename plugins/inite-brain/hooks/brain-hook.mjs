#!/usr/bin/env node
/**
 * brain lifecycle hooks for Claude Code.
 *
 *   recall          — SessionStart: hand back what brain knows about this
 *                     project as additionalContext — from the last answer at
 *                     once, while a detached refresh fetches the next one —
 *                     and the session's id, for grounding record_fact.
 *   refresh         — (internal) fetch the recall and keep it for the next start.
 *   capture         — Stop / PreCompact (both async): send the human turns
 *                     said since the last capture into brain.
 *   capture-at-end  — SessionEnd: hand the same capture to a detached process
 *                     and return at once.
 *
 * Why this exists: an MCP tool surface only remembers when the model
 * chooses to call it, and models mostly don't call `record_fact`
 * unprompted. Lifecycle hooks are what turn "the agent CAN remember"
 * into "the agent DOES remember" — the single biggest reason memory
 * integrations feel dead in practice.
 *
 * Discipline, throughout: never throw, never block, never print
 * anything on the failure path. A memory layer that can break a coding
 * session is worse than no memory layer.
 */

import { readFile, writeFile, mkdir, rename, stat, unlink } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Hard ceiling per turn — the mention DTO caps at 16 000 chars server-side. */
const MAX_CAPTURE_CHARS = 6000;
/**
 * Floor for "worth a write", per turn. Skips acknowledgements — "ok",
 * "yes", "continue", "go on" — while still capturing a short instruction
 * ("never push to main"), which is often the most valuable thing in a
 * session. The same floor the mod uses for "worth a lookup".
 */
const MIN_CAPTURE_CHARS = 15;
/** Turns one capture run sends at most; the rest wait past the watermark for the next run. */
const MAX_TURNS_PER_RUN = 20;
/** A capture lock older than this belongs to a run that died. */
const STALE_LOCK_MS = 5 * 60_000;
const MAX_RECALL_CHARS = 2000;
const REQUEST_TIMEOUT_MS = 12_000;
/**
 * How long a session start may wait for brain when nothing is kept yet.
 * The session is blocked while SessionStart runs, so recall answers from
 * the last kept result at once and only a first-ever start waits — and
 * not for a whole request timeout.
 */
const RECALL_BUDGET_MS = 2_000;

const config = () => ({
  apiKey: process.env.CLAUDE_PLUGIN_OPTION_API_KEY ?? '',
  baseUrl: (process.env.CLAUDE_PLUGIN_OPTION_BASE_URL || 'https://brain.inite.ai').replace(
    /\/+$/,
    '',
  ),
  userId: process.env.CLAUDE_PLUGIN_OPTION_USER_ID || '',
  recallOn: process.env.CLAUDE_PLUGIN_OPTION_RECALL_ON_START !== 'false',
  captureOn: process.env.CLAUDE_PLUGIN_OPTION_CAPTURE_SESSIONS !== 'false',
  experienceOn: process.env.CLAUDE_PLUGIN_OPTION_RECORD_EXPERIENCE !== 'false',
});

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

async function apiGet(path, cfg) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${cfg.baseUrl}${path}`, {
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function api(path, body, cfg) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${cfg.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What to call this project in memory. The git remote is the stable
 * name — two clones of the same repo in different directories are one
 * project — with the directory name as the fallback.
 */
async function projectName(cwd) {
  try {
    const head = await readFile(join(cwd, '.git', 'config'), 'utf8');
    const match = head.match(/url\s*=\s*.*?([^/:]+\/[^/\s]+?)(?:\.git)?\s*$/m);
    if (match) return match[1];
  } catch {
    /* not a git repo, or unreadable — fall through */
  }
  return basename(cwd || process.cwd());
}

// ── recall ───────────────────────────────────────────────────────────

function renderRecall(results) {
  const lines = [];
  for (const hit of results) {
    const facts = (hit.facts ?? [])
      .slice(0, 4)
      .map((f) => `${f.predicate} ${f.object}`)
      .join('; ');
    if (!facts) continue;
    lines.push(`- ${hit.canonicalName}: ${facts}`);
    if (lines.join('\n').length > MAX_RECALL_CHARS) break;
  }
  return lines.join('\n').slice(0, MAX_RECALL_CHARS);
}

/**
 * Onboarding of the person, the memory's way: brain learns who the user
 * is from them — never from a credential. Until it has learned their
 * name, the session is told so, once, and the agent asks and records the
 * answer with the same write the user's own "I'm Sasha" would make.
 */
async function identityLine(cfg) {
  if (!cfg.userId) return '';
  const profile = await apiGet(
    `/v1/users/${encodeURIComponent(cfg.userId)}/profile?maxFacts=1`,
    cfg,
  );
  if (!profile || !profile.identity) return '';
  if (profile.identity.name) return `Brain knows this user as ${profile.identity.name}.`;
  return (
    `Brain has not learned how to address this user yet. Ask once, then record it: ` +
    `record_fact({ entityRef: { vertical: 'user', id: '${cfg.userId}' }, predicate: 'name', object: '<name>', userId: '${cfg.userId}' }).`
  );
}

/** The tool names this key's MCP connection lists, or [] when brain cannot say. */
async function mcpToolNames(cfg) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${cfg.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const text = await res.text();
    // Streamable HTTP may answer as one SSE event.
    const data = text
      .split('\n')
      .filter((l) => l.startsWith('data: '))
      .pop();
    const body = JSON.parse(data ? data.slice(6) : text);
    return (body?.result?.tools ?? []).map((t) => t.name);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Harness mode: brain calls no model of its own and leaves its background
 * reading — extraction, fact resolution, scene summaries — to the
 * connected agent. Nothing else tells the agent that work is waiting, so
 * a server in that mode (the only one that lists take_memory_work) gets a
 * line saying how to drain it, under the same user the hooks capture as.
 */
async function harnessLine(cfg) {
  const tools = await mcpToolNames(cfg);
  if (!tools.includes('take_memory_work')) return '';
  const user = cfg.userId ? `{ userId: '${cfg.userId}' }` : '{}';
  return (
    `Brain runs in harness mode: its background memory work waits for you. Between tasks, call ` +
    `take_memory_work(${user}); answer the batch as its systemPrompt asks, in its schema, and pass the ` +
    `reply to submit_memory_work with the batch's token. Repeat until it returns { work: null }.`
  );
}

/** The SessionStart context for this project, or '' when brain has nothing to say. */
async function recallContext(payload, cfg) {
  const project = await projectName(payload.cwd ?? process.cwd());
  const body = { query: project, limit: 8 };
  if (cfg.userId) body.userId = cfg.userId;
  const [out, identity, harness] = await Promise.all([
    api('/v1/search', body, cfg),
    identityLine(cfg),
    harnessLine(cfg),
  ]);
  const rendered = renderRecall(out?.results ?? []);
  return [
    ...(rendered
      ? [
          `What brain remembers about ${project} (ask it directly with the brain MCP tools for more):`,
          rendered,
        ]
      : []),
    ...(identity ? [identity] : []),
    ...(harness ? [harness] : []),
  ].join('\n');
}

/**
 * The session's own handle. A fact the model records with `record_fact`
 * counts as grounded — servable as an answer — only when it names where it
 * was observed (src/common/grounding-status.ts), and nothing else tells the
 * model which conversation it is in. Per session, so never kept in the
 * project-wide recall cache.
 */
function sessionLine(payload) {
  const id = typeof payload.session_id === 'string' ? payload.session_id : '';
  if (!/^[\w.-]{1,512}$/.test(id)) return '';
  return (
    `This Claude Code session's id is ${id}. When you record a fact in brain during this session ` +
    `(record_fact), pass conversationId: '${id}' so brain knows the conversation it came from.`
  );
}

/** The plugin's own data dir (never the shared OS tmp dir), created owner-only. */
async function dataDir() {
  const dir = join(
    process.env.CLAUDE_PLUGIN_DATA || join(homedir(), '.cache'),
    'inite-brain-hooks',
  );
  await mkdir(dir, { recursive: true, mode: 0o700 }).catch(() => {});
  return dir;
}

/** Where the last recall for this brain, user and project is kept. */
async function recallCachePath(payload, cfg) {
  const project = await projectName(payload.cwd ?? process.cwd());
  const key = createHash('sha256')
    .update(`${cfg.baseUrl}\n${cfg.userId}\n${project}`)
    .digest('hex')
    .slice(0, 32);
  return join(await dataDir(), `recall-${key}.json`);
}

/** The kept recall, or null when there is none. '' is a kept "nothing to say". */
async function readRecallCache(path) {
  try {
    const kept = JSON.parse(await readFile(path, 'utf8'));
    return typeof kept?.context === 'string' ? kept.context : null;
  } catch {
    return null;
  }
}

async function writeRecallCache(path, context) {
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify({ context, at: new Date().toISOString() }), {
    mode: 0o600,
  });
  await rename(tmp, path);
}

/** Write the hook output and resolve once it is flushed — the process exits right after. */
function printContext(...parts) {
  const context = parts.filter(Boolean).join('\n\n');
  if (!context) return Promise.resolve();
  const out = JSON.stringify({
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context },
  });
  return new Promise((resolve) => process.stdout.write(out, () => resolve()));
}

/** Start a detached refresh that outlives this hook and keeps the next recall. */
function spawnRefresh(payload) {
  try {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'refresh'], {
      detached: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        BRAIN_HOOK_PAYLOAD: JSON.stringify({ cwd: payload.cwd ?? process.cwd() }),
      },
    });
    child.unref();
  } catch {
    /* no refresh this time — the next start tries again */
  }
}

/** What brain remembers about the project, or '' — cache first, a first start within the budget. */
async function projectRecall(payload, cfg) {
  if (!cfg.recallOn || !cfg.apiKey) return '';
  const path = await recallCachePath(payload, cfg);
  const kept = await readRecallCache(path);
  if (kept !== null) {
    spawnRefresh(payload);
    return kept;
  }
  // First start for this project: wait for brain, but only within the budget.
  let timer;
  const budget = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), RECALL_BUDGET_MS);
  });
  const fresh = await Promise.race([recallContext(payload, cfg), budget]);
  clearTimeout(timer);
  if (fresh === null) {
    spawnRefresh(payload);
    return '';
  }
  await writeRecallCache(path, fresh).catch(() => {});
  return fresh;
}

/**
 * SessionStart, on startup, resume, clear and after a compaction (which
 * drops whatever the first start injected). The session line needs no
 * key: it grounds the model's own record_fact calls over the MCP sign-in.
 */
async function recall(payload, cfg) {
  await printContext(await projectRecall(payload, cfg), sessionLine(payload));
}

async function refresh(cfg) {
  if (!cfg.recallOn) return;
  const payload = envPayload();
  const context = await recallContext(payload, cfg);
  await writeRecallCache(await recallCachePath(payload, cfg), context).catch(() => {});
}

// ── capture ──────────────────────────────────────────────────────────

/**
 * Local redaction: what leaves the machine is text, and secrets in it
 * must not. A port of clients/brain-agent/src/redact.ts (the plugin is
 * self-contained, so it carries its own copy) plus brain's own key
 * shape: a deterministic pass over shapes that are unmistakably
 * credentials. Each hit becomes a typed marker, so a turn can still say
 * "a token was here" without carrying it.
 */
const REDACTIONS = [
  ['private_key', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g],
  ['aws_access_key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  [
    'github_token',
    /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{60,}\b/g,
  ],
  ['slack_token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g],
  ['openai_key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g],
  ['stripe_key', /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g],
  ['brain_key', /\bbrain_[0-9a-f]{48}\b/g],
  ['jwt', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g],
  ['bearer', /\b[Bb]earer\s+[A-Za-z0-9._~+/=-]{16,}/g],
  [
    'secret_assignment',
    /\b((?:api[_-]?key|secret(?:[_-]?key)?|access[_-]?token|auth[_-]?token|password|passwd|client[_-]?secret)\s*[:=]\s*["']?)([^\s"',;]{8,})/gi,
  ],
];

function redactSecrets(text) {
  let out = text;
  for (const [kind, re] of REDACTIONS) {
    // The assignment rule keeps the key name and hides the value only.
    out = out.replace(re, (whole, name) =>
      kind === 'secret_assignment' && typeof name === 'string'
        ? `${name}[redacted:${kind}]`
        : `[redacted:${kind}]`,
    );
  }
  return out;
}

/** Plain text of one transcript entry, or '' for anything else. */
function userText(entry) {
  if (entry?.type !== 'user') return '';
  const content = entry.message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  // tool_result blocks are the agent talking to itself — skip them.
  return content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
}

/** An entry's own time as ISO-8601, or undefined when it carries none we can read. */
function turnTime(entry) {
  const at = typeof entry?.timestamp === 'string' ? Date.parse(entry.timestamp) : Number.NaN;
  return Number.isNaN(at) ? undefined : new Date(at).toISOString();
}

/**
 * The human's own messages, in order, each with the time it was said.
 * Deliberately NOT the assistant's: feeding a model's output back in as
 * remembered fact is how memory layers poison themselves, and the intent
 * — what was asked for and why — lives on the human side anyway.
 */
async function humanTurns(transcriptPath) {
  let raw;
  try {
    raw = await readFile(transcriptPath, 'utf8');
  } catch {
    return [];
  }
  const turns = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const text = userText(entry).trim();
    // Slash commands and local-command stdout are harness plumbing.
    if (!text || text.startsWith('<command-') || text.startsWith('<local-command')) continue;
    turns.push({
      text,
      at: turnTime(entry),
      id: typeof entry.uuid === 'string' ? entry.uuid : undefined,
    });
  }
  return turns;
}

/** A per-session state file in the plugin's data dir, never the shared OS tmp dir. */
async function sessionFile(sessionId, suffix) {
  const name = String(sessionId || 'unknown').replace(/[^\w.-]/g, '_');
  return join(await dataDir(), `capture-${name}.${suffix}`);
}

/**
 * Stop, PreCompact and SessionEnd all capture the same session, so a
 * watermark (how many human turns brain already has) makes every run
 * send only what is new. Worthless after the session ends, hence a cache.
 */
async function readWatermark(path) {
  try {
    return Number.parseInt(await readFile(path, 'utf8'), 10) || 0;
  } catch {
    return 0;
  }
}

/**
 * One capture per session at a time. Stop runs in the background after
 * every turn, so two runs can overlap (a slow brain, or Stop beside
 * PreCompact) and would read the same watermark and send the same turns.
 * The loser just leaves: what it would have sent stays past the
 * watermark for the next run. A lock older than STALE_LOCK_MS belongs to
 * a run that died, and is taken over.
 */
async function takeLock(path) {
  const take = () => writeFile(path, String(process.pid), { flag: 'wx', mode: 0o600 });
  try {
    await take();
    return true;
  } catch {
    try {
      if (Date.now() - (await stat(path)).mtimeMs < STALE_LOCK_MS) return false;
      await unlink(path);
      await take();
      return true;
    } catch {
      return false;
    }
  }
}

function localTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

async function captureTurns(turns, payload, cfg) {
  const mark = await sessionFile(payload.session_id, 'txt');
  let done = await readWatermark(mark);
  if (done >= turns.length) return;

  const project = await projectName(payload.cwd ?? process.cwd());
  const timezone = localTimezone();
  // One mention per turn, oldest first, each stamped with the moment it
  // was said: brain groups a conversation's turns into episodes by the
  // gaps between them (src/episodes/session-window.ts), and "when did I
  // ask for X" is that time. One blob stamped with the capture time had
  // neither.
  for (const turn of turns.slice(done, done + MAX_TURNS_PER_RUN)) {
    const text = redactSecrets(turn.text).slice(0, MAX_CAPTURE_CHARS);
    if (text.length >= MIN_CAPTURE_CHARS) {
      // The turn is the human's own words. With a userId, brain files
      // their first person under the user's own entity (the userId is the
      // speaker unless a speaker anchor says otherwise); the framing names
      // the project and nothing else, so no "user" node gets coined from it.
      const body = {
        text: `Working session on ${project}. Asked:\n\n${text}`,
        contextRef: {
          vertical: 'chat',
          conversationId: String(payload.session_id ?? ''),
          recorder: 'claude-code',
          ...(turn.id ? { messageId: turn.id } : {}),
        },
        emittedAt: turn.at ?? new Date().toISOString(),
        ...(timezone ? { timezone } : {}),
        ...(cfg.userId ? { userId: cfg.userId } : {}),
      };
      // Stop at the first refused write and keep the watermark before it,
      // so a brain that was briefly down gets the turn at the next run.
      if (!(await api('/v1/ingest/mention', body, cfg))) return;
    }
    done += 1;
    await writeFile(mark, String(done), 'utf8').catch(() => {});
  }
}

async function capture(payload, cfg) {
  if (!cfg.captureOn) return;
  const turns = await humanTurns(payload.transcript_path ?? '');
  if (turns.length === 0) return;
  const lock = await sessionFile(payload.session_id, 'lock');
  if (!(await takeLock(lock))) return;
  try {
    await captureTurns(turns, payload, cfg);
  } finally {
    await unlink(lock).catch(() => {});
  }
}

/**
 * SessionEnd: the session is going away, and a plugin's SessionEnd hooks
 * share 1.5 s that a network write cannot promise to fit in (a plugin
 * hook's own timeout does not raise it). So the hook hands the payload to
 * a detached capture that outlives it and returns at once. The Stop
 * captures have usually sent the session already; this is the last turn.
 */
function spawnCapture(payload) {
  try {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'capture-detached'], {
      detached: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        BRAIN_HOOK_PAYLOAD: JSON.stringify({
          session_id: payload.session_id,
          transcript_path: payload.transcript_path,
          cwd: payload.cwd ?? process.cwd(),
        }),
      },
    });
    child.unref();
  } catch {
    /* nothing captured at the end; the Stop captures already sent the rest */
  }
}

function envPayload() {
  try {
    const payload = JSON.parse(process.env.BRAIN_HOOK_PAYLOAD ?? '{}');
    return payload && typeof payload === 'object' ? payload : {};
  } catch {
    return {};
  }
}

// ── experience (#1059) ───────────────────────────────────────────────

/**
 * A test command: the one signal in a transcript that verifies a task
 * without anyone's say-so. brain distills strategies only from verified
 * experience, so a task is recorded only when a test run decided it.
 */
const TEST_COMMAND =
  /(?:^|[\s;&|(])(?:jest|vitest|pytest|mocha|rspec|phpunit|tox|(?:go|cargo|dotnet|mvn|gradle|bun|deno|make|swift)\s+test|(?:npm|pnpm|yarn)\s+(?:run\s+)?test(?::[\w:-]+)?|python3?\s+-m\s+(?:pytest|unittest))\b/;
/** Tools that change the work: a stretch with none of them did no task to verify. */
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const MAX_TASK_CHARS = 2000;
const MAX_STEPS = 50;
const MAX_REF_CHARS = 200;
/** The role brain files the main session's experience under. */
const MAIN_ROLE = 'claude-code';

/** A role brain accepts (1-64 of A-Z a-z 0-9 . _ -), or '' for none. */
function agentRoleOf(raw) {
  const role = String(raw ?? '')
    .replace(/[^\w.-]/g, '-')
    .slice(0, 64);
  return /^[\w.-]{1,64}$/.test(role) ? role : '';
}

/** The text of a tool_result block's content. */
function resultText(block) {
  const c = block?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((x) => (typeof x?.text === 'string' ? x.text : '')).join('\n');
  return '';
}

/**
 * Whether a finished command passed: false for a non-zero exit, null when
 * it never ran (refused, blocked or interrupted — no verdict either way).
 */
function commandVerdict(block) {
  if (!block) return null;
  if (block.is_error !== true) return true;
  return /^Exit code [1-9]/.test(resultText(block)) ? false : null;
}

/**
 * The tasks of one transcript, in order: each human turn opens one, and
 * it holds the tool calls the agent made for it. Only a task whose work
 * a test run settled comes back verified; the rest carry no outcome.
 * Content-free by construction: steps are tool names and pass/fail, the
 * reference is the test command, and the task is the human's own words.
 */
function tasksOfTranscript(entries) {
  const tasks = [];
  let current = null;
  const uses = new Map();
  for (const entry of entries) {
    const text = userText(entry).trim();
    if (text && !text.startsWith('<command-') && !text.startsWith('<local-command')) {
      current = { task: text, steps: [], tests: [], edited: false };
      tasks.push(current);
      continue;
    }
    if (!current) continue;
    const content = entry?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === 'tool_use' && typeof block.name === 'string') {
        const command = block.name === 'Bash' ? String(block.input?.command ?? '') : '';
        uses.set(block.id, {
          task: current,
          tool: block.name,
          test: TEST_COMMAND.test(command) ? command : '',
        });
        if (EDIT_TOOLS.has(block.name)) current.edited = true;
      } else if (block?.type === 'tool_result') {
        const use = uses.get(block.tool_use_id);
        if (!use) continue;
        const ok = commandVerdict(block);
        if (ok === null) continue;
        use.task.steps.push({ tool: use.tool, ok });
        if (use.test) use.task.tests.push({ command: use.test, ok });
      }
    }
  }
  return tasks.map((t) => {
    const last = t.tests.at(-1);
    if (!t.edited || !last) return { task: t.task, outcome: null };
    return {
      task: t.task,
      outcome: last.ok ? 'success' : 'failure',
      ref: last.command,
      steps: t.steps.slice(-MAX_STEPS),
    };
  });
}

async function transcriptEntries(path) {
  let raw;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    return [];
  }
  const entries = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      /* a torn last line while the session writes — skip it */
    }
  }
  return entries;
}

/**
 * Stop and SubagentStop: record each finished task a test run verified
 * since the last run, as one experience. A watermark per transcript keeps
 * every task to one record; the newest task is recorded only once the
 * turn has stopped, which is when this runs. A refused write stops the
 * run before the watermark moves, so the task is retried next time.
 */
async function recordExperience({ transcriptPath, key, role }, cfg) {
  // Lessons are kept per person: without a personal scope brain would
  // store the task and never distill it, so nothing is sent at all.
  if (!cfg.experienceOn || !cfg.userId || !transcriptPath || !role) return;
  const tasks = tasksOfTranscript(await transcriptEntries(transcriptPath));
  if (tasks.length === 0) return;
  const lock = await sessionFile(`x-${key}`, 'lock');
  if (!(await takeLock(lock))) return;
  try {
    const mark = await sessionFile(`x-${key}`, 'txt');
    let done = await readWatermark(mark);
    for (const t of tasks.slice(done)) {
      const task = redactSecrets(t.task).slice(0, MAX_TASK_CHARS);
      if (t.outcome && task.length >= MIN_CAPTURE_CHARS) {
        const body = {
          task,
          agentRole: role,
          outcome: t.outcome,
          verified: { by: 'tests', ref: redactSecrets(t.ref).slice(0, MAX_REF_CHARS) },
          steps: t.steps,
          ...(cfg.userId ? { userId: cfg.userId } : {}),
        };
        if (!(await api('/v1/experience', body, cfg))) return;
      }
      done += 1;
      await writeFile(mark, String(done), 'utf8').catch(() => {});
    }
  } finally {
    await unlink(lock).catch(() => {});
  }
}

// ── entry ────────────────────────────────────────────────────────────

async function main() {
  const mode = process.argv[2];
  const cfg = config();
  // The detached runs read their payload from the env, not stdin.
  if (mode === 'refresh') return cfg.apiKey ? refresh(cfg) : undefined;
  if (mode === 'capture-detached') return cfg.apiKey ? capture(envPayload(), cfg) : undefined;
  const payload = await readStdin();
  if (mode === 'recall') return recall(payload, cfg);
  if (!cfg.apiKey) return;
  if (mode === 'capture') return capture(payload, cfg);
  if (mode === 'experience') {
    return recordExperience(
      { transcriptPath: payload.transcript_path, key: payload.session_id, role: MAIN_ROLE },
      cfg,
    );
  }
  if (mode === 'experience-subagent') {
    return recordExperience(
      {
        transcriptPath: payload.agent_transcript_path,
        key: payload.agent_id,
        role: agentRoleOf(payload.agent_type),
      },
      cfg,
    );
  }
  if (mode === 'capture-at-end' && cfg.captureOn) spawnCapture(payload);
}

main()
  .catch(() => {
    // Silence is the contract: a hook that prints a stack trace into a
    // session is a worse bug than a hook that did nothing.
  })
  // Exit as soon as the hook's work is done: a request still in flight
  // (a recall past its budget, handed to the detached refresh) must not
  // hold the session start open until its own timeout.
  .finally(() => process.exit(0));
