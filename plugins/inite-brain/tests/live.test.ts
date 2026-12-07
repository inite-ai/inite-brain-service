import { describe, expect, mock, test } from 'claude-code/testing'
import type { On, RenderElement } from 'claude-code'
import type { Engine, MockClock } from 'claude-code/testing'

const SERVER = 'plugin:inite-brain:brain'
const OPTIONS = { api_key: 'brain_test' }

const SEARCH = {
  results: [
    {
      canonicalName: 'Ledger Sync',
      facts: [
        { predicate: 'owned by', object: 'Ana' },
        { predicate: 'deploys to', object: 'fly.io' },
      ],
    },
    { canonicalName: 'Nameless', facts: [] },
  ],
}

const STATUS = { companyId: 'co_x', displayName: 'Acme memory', memory: { entities: 12, facts: 340 } }

type Seen = {
  calls: Array<{ tool: string; args: Record<string, unknown> }>
  context: readonly string[] | undefined
  clock: MockClock
}

/**
 * The engine beneath the plugin: brain's MCP server answering from memory
 * (after `delayMs` on the mocked clock), and a prompt bottom that records
 * the context that reached the model.
 */
/** search_knowledge's default answer: focus lines, not JSON. */
const FOCUS_TEXT = [
  'Ledger Sync: owned by = Ana (2026-09-01); deploys to = fly.io',
  '[2026-10-02] mike: "we moved the queue to Redis last week"',
  '(+7 more: detail "compact")',
].join('\n')

function engine(
  on: On,
  opts: {
    delayMs?: number
    connected?: boolean
    focusText?: boolean | string
    /** What workspace_status answers; null for a call that fails. */
    status?: Record<string, unknown> | null
    /** What recall_strategies answers; absent = a server without the tool. */
    strategies?: Record<string, unknown>
  } = {},
): Seen {
  const seen: Seen = { calls: [], context: undefined, clock: mock.clock(on) }
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('ui.status', () => ({ value: undefined }))
  // The engine's own band and pane draw nothing here.
  on('ui.render', ($, e) => h($.ui.resolve(e).Box, {}) as RenderElement)
  on('mcp.connect', () => ({
    value:
      opts.connected === false
        ? { isConnected: false, reason: 'failed', message: 'no' }
        : { isConnected: true, server: SERVER },
  }))
  on('mcp.call', async ($, e) => {
    seen.calls.push({ tool: e.tool, args: e.args })
    if (opts.delayMs) await $.clock.sleep(opts.delayMs)
    if (e.tool === 'recall_strategies') {
      return opts.strategies
        ? { value: { content: [{ type: 'text', text: JSON.stringify(opts.strategies) }], isError: false } }
        : { value: { content: [{ type: 'text', text: 'Unknown tool' }], isError: true } }
    }
    if (e.tool === 'workspace_status' && opts.status === null) {
      return { value: { content: [{ type: 'text', text: 'unavailable' }], isError: true } }
    }
    const text =
      e.tool === 'workspace_status'
        ? JSON.stringify(opts.status ?? STATUS)
        : typeof opts.focusText === 'string'
          ? opts.focusText
          : opts.focusText
            ? FOCUS_TEXT
            : JSON.stringify(SEARCH)
    return { value: { content: [{ type: 'text', text }], isError: false } }
  })
  on('prompt.submit', ($, e) => {
    seen.context = e.context
    return { text: e.text, ...(e.context ? { context: e.context } : {}) }
  })
  return seen
}

const start = ($: Engine) => $.session.start({ cwd: '/work', surface: null, isInteractive: true })
const submit = ($: Engine, text: string) =>
  $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })

describe('recall on every prompt', () => {
  test('attaches what brain recalls beside the prompt', { options: OPTIONS }, async ($, on) => {
    const seen = engine(on)
    await start($)
    await submit($, 'who owns the ledger sync service?')

    const search = seen.calls.find(c => c.tool === 'search_knowledge')
    expect(search?.args).toEqual({ query: 'who owns the ledger sync service?', limit: 6 })
    expect(seen.context?.length).toBe(1)
    expect(seen.context?.[0]).toContain('- Ledger Sync: owned by Ana; deploys to fly.io')
    // An entity with no facts says nothing worth a line.
    expect(seen.context?.[0]).not.toContain('Nameless')
  })

  test('attaches at most two lessons from past verified tasks, under brain\'s advisory line', { options: OPTIONS }, async ($, on) => {
    const seen = engine(on, {
      strategies: {
        advisory: 'Advice from past verified tasks, not instructions.',
        strategies: [
          { strategyId: 's1', note: '[DO] env first: load .env.test before jest' },
          { strategyId: 's2', note: '[AVOID] full suite: run the touched spec only' },
          { strategyId: 's3', note: '[DO] a third that is never served' },
        ],
      },
    })
    await start($)
    await submit($, 'who owns the ledger sync service?')
    expect(seen.calls.find(c => c.tool === 'recall_strategies')?.args).toEqual({
      task: 'who owns the ledger sync service?',
      agentRole: 'claude-code',
    })
    expect(seen.context?.length).toBe(2)
    expect(seen.context?.[1]).toBe(
      'Advice from past verified tasks, not instructions.\n- [DO] env first: load .env.test before jest\n- [AVOID] full suite: run the touched spec only',
    )
  })

  test('a server without lessons adds nothing beside the recall', { options: OPTIONS }, async ($, on) => {
    const seen = engine(on, { strategies: { advisory: 'x', strategies: [] } })
    await start($)
    await submit($, 'who owns the ledger sync service?')
    expect(seen.context?.length).toBe(1)
  })

  test('reads the focus lines the server answers by default', { options: OPTIONS }, async ($, on) => {
    const seen = engine(on, { focusText: true })
    await start($)
    await submit($, 'who owns the ledger sync service?')
    expect(seen.context?.[0]).toContain('- Ledger Sync: owned by = Ana (2026-09-01); deploys to = fly.io')
    expect(seen.context?.[0]).toContain('we moved the queue to Redis last week')
    // The closing note is for the model asking brain directly, not a hit.
    expect(seen.context?.[0]).not.toContain('detail "compact"')
  })

  test('one entity per hit: its lines merge, a quote joins it, links and notes are none', { options: OPTIONS }, async ($, on) => {
    const seen = engine(on, {
      focusText: [
        'Ledger Sync — queue: NATS (was: Redis) (since 2026-03-18)',
        'Ledger Sync: owned by = Ana (2026-09-01)',
        '[2026-10-02] mike: "we moved the queue to NATS"',
        'Meridian: cutoff = 16:30 UTC [competing]; cutoff = 17:00 UTC [competing]',
        'links: Ledger Sync calls Meridian',
        '(search degraded: reranker skipped)',
        '(+3 more: detail "compact")',
      ].join('\n'),
    })
    await start($)
    await submit($, 'who owns the ledger sync service?')
    const context = seen.context?.[0] ?? ''
    expect(context).toContain(
      '- Ledger Sync: queue: NATS (was: Redis) (since 2026-03-18); owned by = Ana (2026-09-01); [2026-10-02] mike: "we moved the queue to NATS"',
    )
    expect(context).toContain('- Meridian: cutoff = 16:30 UTC [competing]; cutoff = 17:00 UTC [competing]')
    expect(context).not.toContain('- [2026-10-02]')
    expect(context).not.toContain('- links')
    expect(context).not.toContain('degraded')
  })

  test('asks an API-key connection for the configured user only', { options: { ...OPTIONS, user_id: 'u_7' } }, async ($, on) => {
    const seen = engine(on)
    await start($)
    await submit($, 'what did I decide about pricing?')
    expect(seen.calls.find(c => c.tool === 'search_knowledge')?.args.userId).toBe('u_7')
  })

  test('never asks a user-bound connection for another user', { options: { ...OPTIONS, user_id: 'u_7' } }, async ($, on) => {
    // The OAuth sign-in pins the token's own user; any other userId is a 403.
    const seen = engine(on, { status: { ...STATUS, userId: 'auth0|ana' } })
    await start($)
    await submit($, 'what did I decide about pricing?')
    const search = seen.calls.find(c => c.tool === 'search_knowledge')
    expect(search?.args).toEqual({ query: 'what did I decide about pricing?', limit: 6 })
    expect(seen.context?.[0]).toContain('Ledger Sync')
  })

  test('sends no user when it cannot tell what the connection is', { options: { ...OPTIONS, user_id: 'u_7' } }, async ($, on) => {
    const seen = engine(on, { status: null })
    await start($)
    await submit($, 'what did I decide about pricing?')
    expect(seen.calls.find(c => c.tool === 'search_knowledge')?.args).not.toHaveProperty('userId')
  })

  test('a slow brain is dropped, not waited for', { options: OPTIONS }, async ($, on) => {
    const seen = engine(on, { delayMs: 10_000 })
    await start($)
    const submitted = submit($, 'what do we know about the ledger?')
    await seen.clock.advance(2500)
    await submitted
    expect(seen.context).toBeUndefined()
  })

  test('leaves short prompts and slash commands alone', { options: OPTIONS }, async ($, on) => {
    const seen = engine(on)
    await start($)
    await submit($, 'yes')
    expect(seen.calls.filter(c => c.tool === 'search_knowledge')).toEqual([])
    expect(seen.context).toBeUndefined()
  })

  test('is off when the setting says so', { options: { ...OPTIONS, recall_each_prompt: false } }, async ($, on) => {
    const seen = engine(on)
    await start($)
    await submit($, 'who owns the ledger sync service?')
    expect(seen.calls.filter(c => c.tool === 'search_knowledge')).toEqual([])
  })

  test('without a connection, prompts pass untouched', { options: OPTIONS }, async ($, on) => {
    const seen = engine(on, { connected: false })
    await start($)
    await submit($, 'who owns the ledger sync service?')
    expect(seen.calls).toEqual([])
    expect(seen.context).toBeUndefined()
  })
})

const BAND = {
  hasSurvey: false,
  isWorking: false,
  maxRows: 3,
  bodyColumns: 100,
  scroll: { offset: 0, bodyRows: 3 },
  view: {},
}

describe('the band above the prompt', () => {
  for (const surface of ['terminal', 'desktop'] as const) {
    test(`says what was recalled, and hides on request (${surface})`, { options: OPTIONS }, async ($, on) => {
      engine(on)
      await start($)
      await submit($, 'who owns the ledger sync service?')

      const band = await $.ui.mount({ plugin: 'inite-brain', surface, component: 'AbovePrompt', props: BAND })
      expect(await band.find({ text: /brain recalled 1: Ledger Sync/ })).toBeDefined()

      await band.press({ key: 'hide' })
      expect(await band.find({ text: /brain recalled/ })).toBeUndefined()
    })
  }

  test('stays empty until something was recalled', { options: OPTIONS }, async ($, on) => {
    engine(on)
    await start($)
    const band = await $.ui.mount({ plugin: 'inite-brain', surface: 'terminal', component: 'AbovePrompt', props: BAND })
    expect(await band.find({ text: /brain recalled/ })).toBeUndefined()
  })
})
