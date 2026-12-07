/**
 * The lifecycle hooks, end to end against a stub brain.
 *
 * These scripts run on a user's machine, outside any test the service
 * has, and their failure mode is silence by design — so the only way to
 * know they work is to run them: real stdin payloads, a real HTTP
 * round-trip, real transcript JSONL.
 */
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const HOOK = join(__dirname, '../plugins/inite-brain/hooks/brain-hook.sh');

interface Captured {
  path: string;
  body: Record<string, unknown>;
  auth: string | undefined;
}

/** A brain that records what it was asked and answers with `reply` (per path when a function). */
async function stubBrain(
  reply: unknown,
  status = 200,
  delayMs = 0,
): Promise<{
  url: string;
  calls: Captured[];
  close: () => Promise<void>;
  server: Server;
}> {
  const calls: Captured[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      calls.push({
        path: req.url ?? '',
        body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
        auth: req.headers.authorization,
      });
      setTimeout(() => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(
            typeof reply === 'function' ? (reply as (p: string) => unknown)(req.url ?? '') : reply,
          ),
        );
      }, delayMs);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    server,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function run(
  mode: string,
  stdin: unknown,
  env: Record<string, string>,
): Promise<{ stdout: string }> {
  const child = execFileAsync('sh', [HOOK, mode], {
    // A fresh data dir per run unless the test shares one: the kept recall
    // and the capture watermark must never leak between tests or into ~/.cache.
    env: { ...process.env, CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), 'brain-data-')), ...env },
    timeout: 20_000,
  });
  // The harness writes the event payload to the hook's stdin. If the
  // hook exits without reading it, this write lands on a closed pipe —
  // which is why the dispatcher drains before exiting. Surfaced as a
  // test failure rather than swallowed: EPIPE here means a real user
  // would see an error from a hook that is supposed to be invisible.
  child.child.stdin?.end(JSON.stringify(stdin));
  return child;
}

/** The additionalContext a SessionStart hook printed, or '' when it printed nothing. */
function contextOf(stdout: string): string {
  if (!stdout) return '';
  return (JSON.parse(stdout) as { hookSpecificOutput: { additionalContext: string } })
    .hookSpecificOutput.additionalContext;
}

const SESSION_LINE = (id: string): string =>
  `This Claude Code session's id is ${id}. When you record a fact in brain during this session ` +
  `(record_fact), pass conversationId: '${id}' so brain knows the conversation it came from.`;

/** Wait until `done()` holds, or the deadline passes. */
async function until(done: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!done() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
}

const SEARCH_REPLY = {
  results: [
    {
      entityId: 'e1',
      entityType: 'project',
      canonicalName: 'inite-brain-service',
      externalRefs: {},
      score: 0.9,
      facts: [
        {
          factId: 'f1',
          predicate: 'uses',
          object: 'SurrealDB',
          confidence: 1,
          validFrom: 'x',
          status: 'active',
          score: 1,
        },
        {
          factId: 'f2',
          predicate: 'deploys_to',
          object: 'a single droplet',
          confidence: 1,
          validFrom: 'x',
          status: 'active',
          score: 1,
        },
      ],
    },
  ],
};

describe('brain-hook: recall (SessionStart)', () => {
  it('asks brain about the project and returns additionalContext', async () => {
    const brain = await stubBrain(SEARCH_REPLY);
    try {
      const { stdout } = await run(
        'recall',
        { session_id: 's1', cwd: process.cwd(), source: 'startup' },
        { CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test', CLAUDE_PLUGIN_OPTION_BASE_URL: brain.url },
      );
      const search = brain.calls.filter((c) => c.path === '/v1/search');
      expect(search).toHaveLength(1);
      expect(search[0]?.auth).toBe('Bearer brain_test');
      const out = JSON.parse(stdout) as {
        hookSpecificOutput: { hookEventName: string; additionalContext: string };
      };
      expect(out.hookSpecificOutput.hookEventName).toBe('SessionStart');
      expect(out.hookSpecificOutput.additionalContext).toContain('uses SurrealDB');
      // Grounding handle: the model's record_fact calls name this conversation.
      expect(out.hookSpecificOutput.additionalContext).toContain(SESSION_LINE('s1'));
    } finally {
      await brain.close();
    }
  });

  it('on a server in harness mode, says how to drain its memory work under the configured user', async () => {
    const brain = await stubBrain((path: string) =>
      path === '/mcp'
        ? { jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'take_memory_work' }] } }
        : { results: [] },
    );
    try {
      const { stdout } = await run(
        'recall',
        { session_id: 's1', cwd: process.cwd() },
        {
          CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test',
          CLAUDE_PLUGIN_OPTION_BASE_URL: brain.url,
          CLAUDE_PLUGIN_OPTION_USER_ID: 'u_7',
        },
      );
      const context = (JSON.parse(stdout) as { hookSpecificOutput: { additionalContext: string } })
        .hookSpecificOutput.additionalContext;
      expect(context).toContain("take_memory_work({ userId: 'u_7' })");
      expect(context).toContain('submit_memory_work');
      expect(brain.calls.find((c) => c.path === '/mcp')?.body).toMatchObject({
        method: 'tools/list',
      });
    } finally {
      await brain.close();
    }
  });

  it('says nothing about memory work on a server that does its own', async () => {
    const brain = await stubBrain((path: string) =>
      path === '/mcp'
        ? { jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'search_knowledge' }] } }
        : SEARCH_REPLY,
    );
    try {
      const { stdout } = await run(
        'recall',
        { session_id: 's1', cwd: process.cwd() },
        { CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test', CLAUDE_PLUGIN_OPTION_BASE_URL: brain.url },
      );
      expect(stdout).not.toContain('take_memory_work');
    } finally {
      await brain.close();
    }
  });

  it('says only the session handle when brain has nothing to say', async () => {
    const brain = await stubBrain({ results: [] });
    try {
      const { stdout } = await run(
        'recall',
        { session_id: 's1', cwd: process.cwd() },
        { CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test', CLAUDE_PLUGIN_OPTION_BASE_URL: brain.url },
      );
      expect(contextOf(stdout)).toBe(SESSION_LINE('s1'));
    } finally {
      await brain.close();
    }
  });

  it('says nothing about memory and exits 0 when brain is down', async () => {
    // Port 1 is reliably closed; the hook must not turn that into a
    // failed session start.
    const { stdout } = await run(
      'recall',
      { session_id: 's1', cwd: process.cwd() },
      {
        CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test',
        CLAUDE_PLUGIN_OPTION_BASE_URL: 'http://127.0.0.1:1',
      },
    );
    expect(contextOf(stdout)).toBe(SESSION_LINE('s1'));
  });

  it('prints nothing when the payload names no usable session', async () => {
    const { stdout } = await run(
      'recall',
      { session_id: "s1'; drop", cwd: process.cwd() },
      {
        CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test',
        CLAUDE_PLUGIN_OPTION_BASE_URL: 'http://127.0.0.1:1',
      },
    );
    expect(stdout).toBe('');
  });

  it('without a key, calls nothing and still tells the session its id', async () => {
    // The session line grounds record_fact over the MCP sign-in, which
    // needs no key; the recall itself does.
    const brain = await stubBrain(SEARCH_REPLY);
    try {
      const { stdout } = await run(
        'recall',
        { session_id: 's1', cwd: process.cwd(), source: 'compact' },
        { CLAUDE_PLUGIN_OPTION_API_KEY: '', CLAUDE_PLUGIN_OPTION_BASE_URL: brain.url },
      );
      expect(contextOf(stdout)).toBe(SESSION_LINE('s1'));
      expect(brain.calls).toHaveLength(0);
    } finally {
      await brain.close();
    }
  });

  it('does nothing at all without a key, and still drains the payload', async () => {
    // Regression: the dispatcher used to exit before reading stdin, so
    // the write above raced against process exit and the writer got
    // EPIPE. It passed locally and failed on CI, which is the usual
    // shape of a race.
    const brain = await stubBrain(SEARCH_REPLY);
    try {
      const { stdout } = await run(
        'capture',
        // A payload big enough not to fit in the pipe buffer, so a
        // dispatcher that does not read it cannot pass by luck.
        { session_id: 's1', padding: 'x'.repeat(200_000) },
        { CLAUDE_PLUGIN_OPTION_API_KEY: '', CLAUDE_PLUGIN_OPTION_BASE_URL: brain.url },
      );
      expect(stdout).toBe('');
      expect(brain.calls).toHaveLength(0);
    } finally {
      await brain.close();
    }
  });

  it('answers from the kept recall at once while brain is down, and refreshes it in the background', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'brain-data-'));
    const brain = await stubBrain(SEARCH_REPLY);
    const env = {
      CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test',
      CLAUDE_PLUGIN_OPTION_BASE_URL: brain.url,
      CLAUDE_PLUGIN_DATA: dataDir,
    };
    try {
      await run('recall', { session_id: 's1', cwd: process.cwd() }, env);
    } finally {
      await brain.close();
    }
    // Brain is gone now; the next start still has what it said, at once.
    const started = Date.now();
    const { stdout } = await run('recall', { session_id: 's2', cwd: process.cwd() }, env);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(stdout).toContain('uses SurrealDB');
  });

  it('a slow brain never holds a first start past the budget; the kept recall lands for the next one', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'brain-data-'));
    const brain = await stubBrain(SEARCH_REPLY, 200, 4_000);
    const env = {
      CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test',
      CLAUDE_PLUGIN_OPTION_BASE_URL: brain.url,
      CLAUDE_PLUGIN_DATA: dataDir,
    };
    try {
      const started = Date.now();
      const { stdout } = await run('recall', { session_id: 's1', cwd: process.cwd() }, env);
      expect(Date.now() - started).toBeLessThan(4_000);
      expect(contextOf(stdout)).toBe(SESSION_LINE('s1'));
      // The detached refresh outlives the hook and keeps the answer.
      const kept = join(dataDir, 'inite-brain-hooks');
      const deadline = Date.now() + 12_000;
      while (
        Date.now() < deadline &&
        !(existsSync(kept) && readdirSync(kept).some((f) => /^recall-.*\.json$/.test(f)))
      ) {
        await new Promise((r) => setTimeout(r, 100));
      }
      const next = await run('recall', { session_id: 's2', cwd: process.cwd() }, env);
      expect(next.stdout).toContain('uses SurrealDB');
    } finally {
      await brain.close();
    }
  }, 30_000);

  it('honours the recall switch', async () => {
    const brain = await stubBrain(SEARCH_REPLY);
    try {
      await run(
        'recall',
        { session_id: 's1', cwd: process.cwd() },
        {
          CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test',
          CLAUDE_PLUGIN_OPTION_BASE_URL: brain.url,
          CLAUDE_PLUGIN_OPTION_RECALL_ON_START: 'false',
        },
      );
      expect(brain.calls).toHaveLength(0);
    } finally {
      await brain.close();
    }
  });
});

describe('brain-hook: capture (Stop / PreCompact / SessionEnd)', () => {
  const transcript = (lines: unknown[]): string => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-hook-'));
    const path = join(dir, 'transcript.jsonl');
    writeFileSync(path, lines.map((l) => JSON.stringify(l)).join('\n'));
    return path;
  };

  const humanTurn = (text: string, timestamp?: string, uuid?: string) => ({
    type: 'user',
    message: { role: 'user', content: text },
    ...(timestamp ? { timestamp } : {}),
    ...(uuid ? { uuid } : {}),
  });

  it('sends the human turns, not the model output', async () => {
    const brain = await stubBrain({ ok: true });
    const path = transcript([
      humanTurn('Move the retry loop out of the request path and cap it at three attempts.'),
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'I refactored it into a helper.' }],
        },
      },
      humanTurn('Also make the timeout configurable per tenant, default 30 seconds.'),
    ]);
    try {
      await run(
        'capture',
        { session_id: 'cap1', transcript_path: path, cwd: process.cwd(), trigger: 'auto' },
        {
          CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test',
          CLAUDE_PLUGIN_OPTION_BASE_URL: brain.url,
          CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), 'brain-data-')),
        },
      );
      expect(brain.calls).toHaveLength(2);
      expect(brain.calls.every((c) => c.path === '/v1/ingest/mention')).toBe(true);
      const texts = brain.calls.map((c) => (c.body as { text: string }).text);
      expect(texts[0]).toContain('cap it at three attempts');
      expect(texts[1]).toContain('configurable per tenant');
      expect(texts.join('\n')).not.toContain('I refactored it into a helper');
      const ref = (brain.calls[0]?.body as { contextRef: Record<string, string> }).contextRef;
      expect(ref).toMatchObject({
        vertical: 'chat',
        conversationId: 'cap1',
        recorder: 'claude-code',
      });
    } finally {
      await brain.close();
    }
  });

  it('stamps each turn with the time it was said, oldest first', async () => {
    // One blob stamped with the capture time lost when things were said:
    // brain splits a conversation into episodes by the gaps between turns.
    const brain = await stubBrain({ ok: true });
    const path = transcript([
      humanTurn('Pin SurrealDB to 3.3.5 in the compose file.', '2026-11-30T09:00:00.000Z', 'u-1'),
      humanTurn(
        'Next morning: bump the Node base image to 22.12.',
        '2026-12-01T08:30:00.000Z',
        'u-2',
      ),
    ]);
    try {
      await run(
        'capture',
        { session_id: 'cap6', transcript_path: path, cwd: process.cwd() },
        { CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test', CLAUDE_PLUGIN_OPTION_BASE_URL: brain.url },
      );
      const bodies = brain.calls.map(
        (c) => c.body as { emittedAt: string; contextRef: { messageId?: string } },
      );
      expect(bodies.map((b) => b.emittedAt)).toEqual([
        '2026-11-30T09:00:00.000Z',
        '2026-12-01T08:30:00.000Z',
      ]);
      expect(bodies.map((b) => b.contextRef.messageId)).toEqual(['u-1', 'u-2']);
    } finally {
      await brain.close();
    }
  });

  it('redacts secrets before anything leaves the machine', async () => {
    const brain = await stubBrain({ ok: true });
    const key = `brain_${'a1'.repeat(24)}`;
    const path = transcript([
      humanTurn(
        `Use this key for the stand: ${key} and OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwx, ` +
          'and set password: hunter2hunter2 in the seed script.',
      ),
    ]);
    try {
      await run(
        'capture',
        { session_id: 'cap7', transcript_path: path, cwd: process.cwd() },
        { CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test', CLAUDE_PLUGIN_OPTION_BASE_URL: brain.url },
      );
      const text = (brain.calls[0]?.body as { text: string }).text;
      expect(text).not.toContain(key);
      expect(text).not.toContain('sk-proj-abcdefghijklmnopqrstuvwx');
      expect(text).not.toContain('hunter2hunter2');
      expect(text).toContain('[redacted:brain_key]');
      expect(text).toContain('password: [redacted:secret_assignment]');
      expect(text).toContain('in the seed script');
    } finally {
      await brain.close();
    }
  });

  it('skips an acknowledgement without holding back the turns after it', async () => {
    const brain = await stubBrain({ ok: true });
    const dataDir = mkdtempSync(join(tmpdir(), 'brain-data-'));
    const path = transcript([
      humanTurn('ok'),
      humanTurn('Keep the retry budget at three attempts for every connector.'),
    ]);
    const env = {
      CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test',
      CLAUDE_PLUGIN_OPTION_BASE_URL: brain.url,
      CLAUDE_PLUGIN_DATA: dataDir,
    };
    const payload = { session_id: 'cap8', transcript_path: path, cwd: process.cwd() };
    try {
      await run('capture', payload, env);
      await run('capture', payload, env);
      expect(brain.calls).toHaveLength(1);
      expect((brain.calls[0]?.body as { text: string }).text).toContain('retry budget');
    } finally {
      await brain.close();
    }
  });

  it('two overlapping runs send each turn once', async () => {
    // Stop runs in the background after every turn; a slow brain makes
    // two of them overlap on the same watermark.
    const brain = await stubBrain({ ok: true }, 200, 1_500);
    const dataDir = mkdtempSync(join(tmpdir(), 'brain-data-'));
    const path = transcript([
      humanTurn('Move the nightly eval to the cheap model and log its spend.'),
      humanTurn('And post the scorecard to the release PR when it finishes.'),
    ]);
    const env = {
      CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test',
      CLAUDE_PLUGIN_OPTION_BASE_URL: brain.url,
      CLAUDE_PLUGIN_DATA: dataDir,
    };
    const payload = { session_id: 'cap9', transcript_path: path, cwd: process.cwd() };
    try {
      await Promise.all([run('capture', payload, env), run('capture', payload, env)]);
      await run('capture', payload, env);
      expect(brain.calls).toHaveLength(2);
    } finally {
      await brain.close();
    }
  }, 30_000);

  it('at session end, returns at once and leaves the capture to a detached run', async () => {
    // A plugin's SessionEnd hooks share 1.5 s; a write to a slow brain
    // must not have to fit in it.
    const brain = await stubBrain({ ok: true }, 200, 3_000);
    const path = transcript([humanTurn('Remember that the droplet has 8 GB, not 16.')]);
    try {
      const started = Date.now();
      await run(
        'capture-at-end',
        { session_id: 'cap10', transcript_path: path, cwd: process.cwd(), reason: 'other' },
        { CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test', CLAUDE_PLUGIN_OPTION_BASE_URL: brain.url },
      );
      expect(Date.now() - started).toBeLessThan(1_500);
      await until(() => brain.calls.length > 0);
      expect((brain.calls[0]?.body as { text: string }).text).toContain('8 GB, not 16');
    } finally {
      // Let the detached run see its answer before the stub goes away.
      await new Promise((r) => setTimeout(r, 3_200));
      await brain.close();
    }
  }, 30_000);

  it('sends each turn once across Stop, PreCompact and SessionEnd', async () => {
    const brain = await stubBrain({ ok: true });
    const dataDir = mkdtempSync(join(tmpdir(), 'brain-data-'));
    const first = [humanTurn('Rename the column and backfill it in a single migration, please.')];
    const path = transcript(first);
    const env = {
      CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test',
      CLAUDE_PLUGIN_OPTION_BASE_URL: brain.url,
      CLAUDE_PLUGIN_DATA: dataDir,
    };
    try {
      const payload = { session_id: 'cap2', transcript_path: path, cwd: process.cwd() };
      await run('capture', payload, env);
      // Same transcript, second hook: the watermark must suppress it.
      await run('capture', payload, env);
      expect(brain.calls).toHaveLength(1);

      // A new turn arrives before session end — that one does go.
      writeFileSync(
        path,
        [...first, humanTurn('Now add an index on the new column, it is in every WHERE clause.')]
          .map((l) => JSON.stringify(l))
          .join('\n'),
      );
      await run('capture', payload, env);
      expect(brain.calls).toHaveLength(2);
      const body = brain.calls[1]?.body as { text: string };
      expect(body.text).toContain('add an index');
      expect(body.text).not.toContain('Rename the column');
    } finally {
      await brain.close();
    }
  });

  it('retries next time when the write failed', async () => {
    const down = await stubBrain({ error: 'nope' }, 503);
    const dataDir = mkdtempSync(join(tmpdir(), 'brain-data-'));
    const path = transcript([
      humanTurn('Split the deploy workflow so the image is built once and reused.'),
    ]);
    const payload = { session_id: 'cap3', transcript_path: path, cwd: process.cwd() };
    try {
      await run('capture', payload, {
        CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test',
        CLAUDE_PLUGIN_OPTION_BASE_URL: down.url,
        CLAUDE_PLUGIN_DATA: dataDir,
      });
      expect(down.calls).toHaveLength(1);
    } finally {
      await down.close();
    }
    // Watermark must NOT have advanced past a rejected write.
    const up = await stubBrain({ ok: true });
    try {
      await run('capture', payload, {
        CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test',
        CLAUDE_PLUGIN_OPTION_BASE_URL: up.url,
        CLAUDE_PLUGIN_DATA: dataDir,
      });
      expect(up.calls).toHaveLength(1);
      expect((up.calls[0]?.body as { text: string }).text).toContain('Split the deploy workflow');
    } finally {
      await up.close();
    }
  });

  it('ignores a turn too short to be worth remembering', async () => {
    const brain = await stubBrain({ ok: true });
    const path = transcript([humanTurn('hi')]);
    try {
      await run(
        'capture',
        { session_id: 'cap4', transcript_path: path, cwd: process.cwd() },
        {
          CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test',
          CLAUDE_PLUGIN_OPTION_BASE_URL: brain.url,
          CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), 'brain-data-')),
        },
      );
      expect(brain.calls).toHaveLength(0);
    } finally {
      await brain.close();
    }
  });

  it('honours the capture switch', async () => {
    const brain = await stubBrain({ ok: true });
    const path = transcript([
      humanTurn('Cache the embedder warm-up so the first request is not slow.'),
    ]);
    try {
      await run(
        'capture',
        { session_id: 'cap5', transcript_path: path, cwd: process.cwd() },
        {
          CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test',
          CLAUDE_PLUGIN_OPTION_BASE_URL: brain.url,
          CLAUDE_PLUGIN_OPTION_CAPTURE_SESSIONS: 'false',
          CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), 'brain-data-')),
        },
      );
      expect(brain.calls).toHaveLength(0);
    } finally {
      await brain.close();
    }
  });
});

describe('brain-hook: experience (Stop / SubagentStop, #1059)', () => {
  const transcript = (lines: unknown[]): string => {
    const dir = mkdtempSync(join(tmpdir(), 'brain-hook-'));
    const path = join(dir, 'transcript.jsonl');
    writeFileSync(path, lines.map((l) => JSON.stringify(l)).join('\n'));
    return path;
  };
  const human = (text: string) => ({ type: 'user', message: { role: 'user', content: text } });
  let seq = 0;
  /** One tool call and its result, as the transcript records them. */
  const tool = (name: string, input: Record<string, unknown>, result: string, isError = false) => {
    const id = `toolu_${++seq}`;
    return [
      { type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } },
      {
        type: 'user',
        message: {
          content: [{ type: 'tool_result', tool_use_id: id, content: result, is_error: isError }],
        },
      },
    ];
  };
  const env = (url: string, extra: Record<string, string> = {}) => ({
    CLAUDE_PLUGIN_OPTION_API_KEY: 'brain_test',
    CLAUDE_PLUGIN_OPTION_BASE_URL: url,
    CLAUDE_PLUGIN_OPTION_USER_ID: 'u_7',
    CLAUDE_PLUGIN_DATA: mkdtempSync(join(tmpdir(), 'brain-data-')),
    ...extra,
  });
  const fixed = (): unknown[] => [
    human('Make the importer skip rows without an id, with a test. api_key=supersecret123'),
    ...tool('Edit', { file_path: 'src/importer.ts' }, 'ok'),
    ...tool('Bash', { command: 'pnpm test -- importer' }, 'Exit code 1\nFAIL importer', true),
    ...tool('Edit', { file_path: 'src/importer.ts' }, 'ok'),
    ...tool('Bash', { command: 'pnpm test -- importer' }, 'PASS importer'),
    {
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Done: rows are skipped.' }] },
    },
  ];

  it('records a task a test run settled, content-free, under the configured user', async () => {
    const brain = await stubBrain({ experienceId: 'x1', distillable: true });
    try {
      await run(
        'experience',
        { session_id: 'ex1', transcript_path: transcript(fixed()) },
        env(brain.url),
      );
      expect(brain.calls.map((c) => c.path)).toEqual(['/v1/experience']);
      const body = brain.calls[0]?.body as Record<string, unknown>;
      expect(body).toMatchObject({
        agentRole: 'claude-code',
        outcome: 'success',
        verified: { by: 'tests', ref: 'pnpm test -- importer' },
        userId: 'u_7',
      });
      expect(body.task).toContain('skip rows without an id');
      expect(body.task).not.toContain('supersecret123');
      // Tool names and pass/fail only: never a tool's input or output.
      expect(body.steps).toEqual([
        { tool: 'Edit', ok: true },
        { tool: 'Bash', ok: false },
        { tool: 'Edit', ok: true },
        { tool: 'Bash', ok: true },
      ]);
      expect(JSON.stringify(body)).not.toContain('Done: rows are skipped');
      expect(JSON.stringify(body)).not.toContain('FAIL importer');
    } finally {
      await brain.close();
    }
  });

  it('the last test run decides: a task left red is a failure', async () => {
    const brain = await stubBrain({ experienceId: 'x1' });
    try {
      await run(
        'experience',
        {
          session_id: 'ex2',
          transcript_path: transcript([
            human('Upgrade the parser to the new grammar and keep tests green.'),
            ...tool('Write', { file_path: 'src/parser.ts' }, 'ok'),
            ...tool('Bash', { command: 'npx jest parser' }, 'Exit code 1\nFAIL', true),
          ]),
        },
        env(brain.url),
      );
      expect(brain.calls[0]?.body).toMatchObject({ outcome: 'failure' });
    } finally {
      await brain.close();
    }
  });

  it('records nothing without a verdict: no tests, no edit, or a refused command', async () => {
    const brain = await stubBrain({ experienceId: 'x1' });
    try {
      await run(
        'experience',
        {
          session_id: 'ex3',
          transcript_path: transcript([
            human('Rename the helper to something clearer please.'),
            ...tool('Edit', { file_path: 'a.ts' }, 'ok'),
            human('Now just run the whole test suite for me.'),
            ...tool('Bash', { command: 'pnpm test' }, 'PASS'),
            human('Fix the flaky retry test and run it again.'),
            ...tool('Edit', { file_path: 'b.ts' }, 'ok'),
            ...tool('Bash', { command: 'pnpm test -- retry' }, 'Permission denied by hook', true),
          ]),
        },
        env(brain.url),
      );
      expect(brain.calls).toHaveLength(0);
    } finally {
      await brain.close();
    }
  });

  it('records each task once across Stops, and retries a refused write', async () => {
    const data = mkdtempSync(join(tmpdir(), 'brain-data-'));
    const path = transcript(fixed());
    const down = await stubBrain({}, 503);
    try {
      await run(
        'experience',
        { session_id: 'ex4', transcript_path: path },
        env(down.url, { CLAUDE_PLUGIN_DATA: data }),
      );
      expect(down.calls).toHaveLength(1);
    } finally {
      await down.close();
    }
    const brain = await stubBrain({ experienceId: 'x1' });
    try {
      const payload = { session_id: 'ex4', transcript_path: path };
      await run('experience', payload, env(brain.url, { CLAUDE_PLUGIN_DATA: data }));
      await run('experience', payload, env(brain.url, { CLAUDE_PLUGIN_DATA: data }));
      expect(brain.calls).toHaveLength(1);
    } finally {
      await brain.close();
    }
  });

  it('a subagent records from its own transcript under its own role', async () => {
    const brain = await stubBrain({ experienceId: 'x1' });
    try {
      await run(
        'experience-subagent',
        {
          session_id: 'main',
          transcript_path: '/nonexistent',
          agent_id: 'ag1',
          agent_type: 'test runner',
          agent_transcript_path: transcript(fixed()),
        },
        env(brain.url),
      );
      expect(brain.calls[0]?.body).toMatchObject({ agentRole: 'test-runner', outcome: 'success' });
    } finally {
      await brain.close();
    }
  });

  it('sends nothing without a personal scope, or with the switch off', async () => {
    const brain = await stubBrain({ experienceId: 'x1' });
    try {
      const payload = { session_id: 'ex6', transcript_path: transcript(fixed()) };
      await run('experience', payload, env(brain.url, { CLAUDE_PLUGIN_OPTION_USER_ID: '' }));
      await run(
        'experience',
        payload,
        env(brain.url, { CLAUDE_PLUGIN_OPTION_RECORD_EXPERIENCE: 'false' }),
      );
      expect(brain.calls).toHaveLength(0);
    } finally {
      await brain.close();
    }
  });
});
