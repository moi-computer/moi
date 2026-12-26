import { splitAttachments } from '@/lib/moi-attachments'
// Tests for the ACP session layer against a mock ACP agent (a tiny
// newline-JSON-RPC script), exercising the REAL client transport + session
// record + adapter — everything except a live backend. Covers the replay path
// a thread fetch takes after a server restart (sessionEvents →
// ensureAcpSessionLive → resumeSession) and the model state a chat start and
// the picker share.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { appendMoiContext, renderMoiContext } from '@/lib/moi-context'

import type { AcpHarnessType, HarnessType } from '@/lib/harnesses'

import { setAppSettingsDir } from '../../app-settings'
import { DATA_DIR } from '../../data-dir'
import { resetWorkspaceEnvForTest, setWorkspaceEnvStorePath } from '../../workspaces/env'
import { allActiveSessions, allHarnesses, harnessFor } from '../registry'
import { getAcpProcessInfo, killAllAcpClients, peekAcpClient } from './client'
import { listAcpModels } from './discovery'
import { addAcpHarness, removeAcpHarness } from './harnesses'
import { clearAcpModelCache } from './model-state'
import { DEFAULT_RUN_DURATIONS_PATH, appendRunDuration, setRunDurationsPath } from './run-durations'
import { DEFAULT_ARCHIVED_SESSIONS_PATH, setArchivedSessionsPath } from './archived'
import {
  type AcpProviderConfig,
  ensureAcpSessionLive,
  forgetAllAcpSessions,
  getAcpActiveSessions,
  interruptAcpRun,
  restartAcpWorkspaceWhenIdle,
  sendAcpMessage
} from './session'

let seq = 0

// The agent script speaks the same wire dialect client.ts does: one JSON
// object per line on stdio. Each test scripts it through env: MOCK_UPDATES is
// the history replayed on `session/load`, MOCK_NEW_SESSIONS answers successive
// `session/new` calls (the last entry repeats), MOCK_HOLD_PROMPTS leaves every
// `session/prompt` unanswered like a turn still running until `session/cancel`,
// MOCK_LOAD_DELAY_MS delays the `session/load` answer, and every request is
// appended to MOCK_METHOD_LOG.
const AGENT_SOURCE = `
const { appendFileSync } = require('node:fs')
const updates = JSON.parse(process.env.MOCK_UPDATES ?? '[]')
const newSessions = JSON.parse(process.env.MOCK_NEW_SESSIONS ?? '[]')
let created = 0
const held = []
const send = o => process.stdout.write(JSON.stringify(o) + '\\n')
let buf = ''
process.stdin.on('data', chunk => {
  buf += chunk
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl)
    buf = buf.slice(nl + 1)
    if (!line.trim()) continue
    const msg = JSON.parse(line)
    appendFileSync(process.env.MOCK_METHOD_LOG, JSON.stringify({ method: msg.method, params: msg.params }) + '\\n')
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } })
    } else if (msg.method === 'session/new' && newSessions.length) {
      const next = newSessions[Math.min(created++, newSessions.length - 1)]
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: process.env.MOCK_SESSION_ID, ...next } })
    } else if (msg.method === 'session/load') {
      setTimeout(() => {
        for (const update of updates) {
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: { sessionId: msg.params.sessionId, update }
          })
        }
        send({ jsonrpc: '2.0', id: msg.id, result: {} })
      }, Number(process.env.MOCK_LOAD_DELAY_MS ?? 0))
    } else if (msg.method === 'session/prompt') {
      if (!process.env.MOCK_HOLD_PROMPTS) {
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
      } else {
        held.push(msg.id)
      }
    } else if (msg.method === 'mock/finish') {
      send({ jsonrpc: '2.0', id: held.shift(), result: { stopReason: 'end_turn' } })
    } else if (msg.method === 'session/cancel') {
      for (const id of held.splice(0)) send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } })
    } else if (msg.id !== undefined) {
      send({ jsonrpc: '2.0', id: msg.id, result: {} })
    }
  }
})
`

type LoggedRpc = { method: string; params?: unknown }

type MockAgentOptions = {
  updates?: unknown[]
  newSessions?: unknown[]
  holdPrompts?: boolean
  loadDelayMs?: number
  modelStateFingerprint?: AcpProviderConfig['modelStateFingerprint']
  // A user-configured harness id instead of Hermes, and a workspace another
  // mock agent already uses.
  harness?: AcpHarnessType
  workspace?: { id: string; path: string }
}

// One agent per test. Its temp dir doubles as the workspace path, and session
// records key on (harness, workspaceId, sessionId) in module state, so every
// call gets fresh ids or the second test would reuse the first's record.
async function mockAgent(options: MockAgentOptions = {}) {
  seq++
  const dir = options.workspace?.path ?? (await mkdtemp(join(tmpdir(), 'acp-session-test-')))
  const agentPath = join(dir, 'mock-acp-agent.js')
  const methodLog = join(dir, `methods-${seq}.jsonl`)
  await Bun.write(agentPath, AGENT_SOURCE)
  const sessionId = `sess-test-${seq}`
  const harness: HarnessType = options.harness ?? 'hermes'
  // Changed by a test to stand for an edited harness entry or a removed one.
  let extraEnv: Record<string, string> = {}
  let spawnError: Error | undefined
  const config: AcpProviderConfig = {
    id: harness,
    provider: harness === 'hermes' ? 'hermes' : 'acp',
    ...(options.modelStateFingerprint
      ? { modelStateFingerprint: options.modelStateFingerprint }
      : {}),
    spawn: async () => {
      if (spawnError) throw spawnError
      return {
        name: harness,
        command: process.execPath,
        args: [agentPath],
        workspacePath: dir,
        env: {
          MOCK_METHOD_LOG: methodLog,
          MOCK_SESSION_ID: sessionId,
          MOCK_UPDATES: JSON.stringify(options.updates ?? []),
          MOCK_NEW_SESSIONS: JSON.stringify(options.newSessions ?? []),
          ...(options.holdPrompts ? { MOCK_HOLD_PROMPTS: '1' } : {}),
          ...(options.loadDelayMs ? { MOCK_LOAD_DELAY_MS: String(options.loadDelayMs) } : {}),
          ...extraEnv
        }
      }
    }
  }
  // Every request the agent received, in order (none before it starts).
  const calls = async (): Promise<LoggedRpc[]> => {
    const log = Bun.file(methodLog)
    if (!(await log.exists())) return []
    return (await log.text())
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as LoggedRpc)
  }
  return {
    dir,
    config,
    sessionId,
    scope: { harness, workspacePath: dir },
    ctx: { workspaceId: options.workspace?.id ?? `ws-test-${seq}`, workspacePath: dir },
    setEnv: (env: Record<string, string>) => {
      extraEnv = env
    },
    failSpawn: (err: Error) => {
      spawnError = err
    },
    // A send returns once the agent has the prompt, not when the turn ends, so
    // wait for the agent to log as many requests as a test expects.
    callsAfter: async (count: number): Promise<LoggedRpc[]> => {
      for (let tries = 0; tries < 100; tries++) {
        const logged = await calls()
        if (logged.length >= count) return logged
        await Bun.sleep(20)
      }
      return calls()
    }
  }
}

async function replayThroughMockAgent(updates: unknown[], seedDurations: number[] = []) {
  const agent = await mockAgent({ updates })
  setRunDurationsPath(join(agent.dir, 'run-durations.json'))
  for (const ms of seedDurations) await appendRunDuration(agent.scope, agent.sessionId, ms)
  return ensureAcpSessionLive(agent.config, { ...agent.ctx, sessionId: agent.sessionId })
}

// Every finished turn records its duration; keep those out of the real data dir.
beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-session-stores-'))
  setRunDurationsPath(join(dir, 'run-durations.json'))
  setArchivedSessionsPath(join(dir, 'archived.json'))
})

afterAll(() => {
  forgetAllAcpSessions()
  killAllAcpClients()
  setRunDurationsPath(DEFAULT_RUN_DURATIONS_PATH)
  setArchivedSessionsPath(DEFAULT_ARCHIVED_SESSIONS_PATH)
})

describe('ACP session replay', () => {
  test('a replayed history keeps its tool calls and strips the moi-context envelope', async () => {
    const envelope = renderMoiContext({ activeTab: { id: 'overview' } })
    const events = await replayThroughMockAgent([
      {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: appendMoiContext('run the tests', envelope) }
      },
      { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'planning' } },
      {
        // Replay-shaped tool call: Hermes hands out `functions.<tool>:<index>`
        // ids on replay, not the live `tc-<hash>` (NOTES.md §3.4).
        sessionUpdate: 'tool_call',
        toolCallId: 'functions.terminal:0',
        title: 'terminal: bun test',
        kind: 'execute',
        status: 'pending'
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'functions.terminal:0',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: '12 pass' } }]
      },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All green.' } }
    ])

    const turns = events.flatMap(e => (e.kind === 'turn' ? [e.turn] : []))
    expect(turns.map(t => t.parts[0]?.type)).toEqual(['text', 'reasoning', 'tool-call', 'text'])

    const user = turns[0]
    expect(user.role).toBe('user')
    expect(user.parts).toEqual([{ type: 'text', text: 'run the tests' }])

    const tool = turns[2].parts[0]
    if (tool.type !== 'tool-call') throw new Error('expected a tool-call part')
    expect(tool.call).toMatchObject({
      name: 'terminal: bun test',
      state: 'success',
      output: '12 pass',
      provider: 'hermes'
    })

    // Replay carries no timestamps, and stamping turns with replay-time dates
    // would make the client report the replay's own duration ("Worked for
    // 1s"). Replayed turns must omit the timestamp entirely.
    expect(turns.every(t => t.timestamp === undefined)).toBe(true)
  })

  test('repeated replay tool-call ids stay separate turns', async () => {
    // Hermes replay ids are `functions.<tool>:<index>` with the index scoped
    // to one assistant message (NOTES.md §3.4), so a session that calls the
    // same tool from several messages replays the same id repeatedly. Each
    // pair must land as its own turn — upsert-by-id would collapse them all
    // into the first one.
    const pair = (output: string) => [
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'functions.terminal:0',
        title: `terminal: echo ${output}`,
        kind: 'execute',
        status: 'pending'
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'functions.terminal:0',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: output } }]
      }
    ]
    const events = await replayThroughMockAgent([
      { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'first' } },
      ...pair('one'),
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ran one' } },
      { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'again' } },
      ...pair('two'),
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ran two' } }
    ])

    const tools = events.flatMap(e =>
      e.kind === 'turn' && e.turn.parts[0]?.type === 'tool-call' ? [e.turn] : []
    )
    expect(tools).toHaveLength(2)
    expect(tools.map(t => t.parts[0].type === 'tool-call' && t.parts[0].call.output)).toEqual([
      'one',
      'two'
    ])
    // Each occurrence keeps its transcript position between its user message
    // and the agent's reply.
    const roles = events.flatMap(e =>
      e.kind === 'turn' ? [e.turn.parts[0]?.type === 'tool-call' ? 'tool' : e.turn.role] : []
    )
    expect(roles).toEqual(['user', 'tool', 'assistant', 'user', 'tool', 'assistant'])
  })

  test('re-attaches recorded run durations to each run-final turn', async () => {
    const events = await replayThroughMockAgent(
      [
        { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'build it' } },
        {
          sessionUpdate: 'tool_call',
          toolCallId: 'functions.terminal:0',
          title: 'terminal: bun build',
          kind: 'execute',
          status: 'completed'
        },
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'built' } },
        { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'thanks' } },
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'anytime' } }
      ],
      [5000, 250]
    )

    const turns = events.flatMap(e => (e.kind === 'turn' ? [e.turn] : []))
    expect(turns.map(t => t.meta?.durationMs)).toEqual([
      undefined, // user
      undefined, // tool call
      5000, // run 1 final turn
      undefined, // user
      250 // run 2 final turn
    ])
  })

  test('skips duration re-attach when the recording does not match the replay', async () => {
    const events = await replayThroughMockAgent(
      [
        { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'one message' } },
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'one reply' } }
      ],
      // Two recorded runs against one replayed run — a wrong label is worse
      // than none, so nothing attaches.
      [5000, 250]
    )

    const turns = events.flatMap(e => (e.kind === 'turn' ? [e.turn] : []))
    expect(turns.every(t => t.meta?.durationMs === undefined)).toBe(true)
  })

  test('an envelope-only user block replays as no turn at all', async () => {
    const envelope = renderMoiContext({ activeTab: { id: 'overview' } })
    const events = await replayThroughMockAgent([
      { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: envelope } },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } }
    ])

    const turns = events.flatMap(e => (e.kind === 'turn' ? [e.turn] : []))
    expect(turns.map(t => t.role)).toEqual(['assistant'])
  })

  test('an image-only send keeps its user turn on replay', async () => {
    // An image-only send stores an image block plus an envelope-only text
    // block (sendAcpMessage unshifts the envelope when no text block exists).
    // Stripping the envelope must not drop the turn — the image survives as a
    // data-URL file part, the same cold-reload fallback other adapters use.
    const envelope = renderMoiContext({ activeTab: { id: 'overview' } })
    const events = await replayThroughMockAgent([
      { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: envelope } },
      {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' }
      },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'a red circle' } }
    ])

    const turns = events.flatMap(e => (e.kind === 'turn' ? [e.turn] : []))
    expect(turns.map(t => t.role)).toEqual(['user', 'assistant'])
    expect(turns[0].parts).toEqual([
      {
        type: 'file-attachment',
        mediaType: 'image/png',
        previewUrl: 'data:image/png;base64,aGVsbG8='
      }
    ])
  })
})

// A `session/new` result whose catalog names the session it came from, so a
// picker row's value tells which session (the chat's own, or a throwaway
// discovery) the cache was filled from.
const newSession = (...modelIds: string[]) => ({
  models: { availableModels: modelIds.map(modelId => ({ modelId })), currentModelId: modelIds[0] }
})

describe('ACP model state', () => {
  const sessions = [newSession('model-a'), newSession('model-b')]
  const catalog = async (agent: Awaited<ReturnType<typeof mockAgent>>) =>
    (await listAcpModels(agent.config, agent.ctx)).map(m => m.value)

  test('caches the catalog per workspace until cleared', async () => {
    const agent = await mockAgent({ newSessions: sessions })

    expect(await catalog(agent)).toEqual(['model-a'])
    expect(await catalog(agent)).toEqual(['model-a'])
    clearAcpModelCache(agent.scope)
    expect(await catalog(agent)).toEqual(['model-b'])
  })

  test('rediscovers only when the provider fingerprint changes', async () => {
    let stamp = 'v1'
    const agent = await mockAgent({
      newSessions: sessions,
      modelStateFingerprint: async () => stamp
    })

    expect(await catalog(agent)).toEqual(['model-a'])
    stamp = 'v2'
    expect(await catalog(agent)).toEqual(['model-b'])
    expect(await catalog(agent)).toEqual(['model-b'])
  })

  test('a chat start seeds the cache, so the picker opens no session of its own', async () => {
    const agent = await mockAgent({ newSessions: sessions })

    await sendAcpMessage(agent.config, {
      ...agent.ctx,
      sessionId: agent.sessionId,
      isNew: true,
      content: 'first'
    })

    expect(await catalog(agent)).toEqual(['model-a'])
  })

  test('runs on the agent default until moi switches before the next prompt', async () => {
    const agent = await mockAgent({ newSessions: [newSession('model-a', 'model-b')] })
    const send = (content: string, model?: string) =>
      sendAcpMessage(agent.config, {
        ...agent.ctx,
        sessionId: agent.sessionId,
        isNew: content === 'first',
        content,
        ...(model ? { model } : {})
      })

    await send('first')
    await send('second', 'model-b')

    const calls = await agent.callsAfter(5)
    expect(calls.map(c => c.method)).toEqual([
      'initialize',
      'session/new',
      'session/prompt',
      'session/set_model',
      'session/prompt'
    ])
    expect(calls[3].params).toEqual({ sessionId: agent.sessionId, modelId: 'model-b' })
  })

  test('switches with session/set_config_option when models arrive as a config option', async () => {
    const agent = await mockAgent({
      newSessions: [
        {
          configOptions: [
            {
              id: 'model',
              name: 'Model',
              category: 'model',
              type: 'select',
              currentValue: 'model-a',
              options: [
                { value: 'model-a', name: 'Model A' },
                { value: 'model-b', name: 'Model B' }
              ]
            }
          ]
        }
      ]
    })
    const send = (content: string, model?: string) =>
      sendAcpMessage(agent.config, {
        ...agent.ctx,
        sessionId: agent.sessionId,
        isNew: content === 'first',
        content,
        ...(model ? { model } : {})
      })

    await send('first')
    await send('second', 'model-b')

    expect(await catalog(agent)).toEqual(['model-a', 'model-b'])
    const calls = await agent.callsAfter(5)
    expect(calls.map(c => c.method)).toEqual([
      'initialize',
      'session/new',
      'session/prompt',
      'session/set_config_option',
      'session/prompt'
    ])
    expect(calls[3].params).toEqual({
      sessionId: agent.sessionId,
      configId: 'model',
      value: 'model-b'
    })
  })
})

test('text-attachment-only sends reach the ACP prompt and retain display parts', async () => {
  const agent = await mockAgent()
  const textAttachments = [{ source: 'view:orders', label: 'Order', text: 'Order ID: 1' }]
  await sendAcpMessage(agent.config, {
    ...agent.ctx,
    sessionId: agent.sessionId,
    isNew: false,
    content: '',
    attachments: textAttachments.map(a => ({ type: 'text' as const, ...a }))
  })
  const prompt = (await agent.callsAfter(3)).find(call => call.method === 'session/prompt')!
  const params = prompt.params as { prompt: Array<{ type: string; text?: string }> }
  expect(splitAttachments(params.prompt.find(b => b.type === 'text')!.text!).attachments).toEqual(
    textAttachments.map(a => ({ type: 'text', ...a }))
  )
})

// A view build's HTTP request and the chat socket both wait on the send.
test('a send returns while its turn is still running', async () => {
  const agent = await mockAgent({ holdPrompts: true })
  const sent = sendAcpMessage(agent.config, {
    ...agent.ctx,
    sessionId: agent.sessionId,
    isNew: false,
    content: 'build a view'
  })
  const outcome = await Promise.race([
    sent.then(() => 'returned'),
    Bun.sleep(2000).then(() => 'still waiting')
  ])
  expect(outcome).toBe('returned')
  expect((await agent.callsAfter(3)).map(call => call.method)).toContain('session/prompt')
})

test('a busy session sends queued prompts in order, one per completed turn', async () => {
  const agent = await mockAgent({ holdPrompts: true })
  const session = { ...agent.ctx, sessionId: agent.sessionId, isNew: false }
  for (const content of ['first', 'second', 'third']) {
    await sendAcpMessage(agent.config, { ...session, content })
  }
  const client = await peekAcpClient(agent.scope)
  if (!client) throw new Error('Expected a running ACP client')
  client.notify('mock/finish')
  const calls = await agent.callsAfter(5)
  expect(calls.slice(2).map(call => call.method)).toEqual([
    'session/prompt',
    'mock/finish',
    'session/prompt'
  ])
  expect(calls[4]?.params).toMatchObject({ prompt: [{ type: 'text', text: 'second' }] })
  client.notify('mock/finish')
  const last = await agent.callsAfter(7)
  expect(last[6]?.params).toMatchObject({ prompt: [{ type: 'text', text: 'third' }] })
  await interruptAcpRun(agent.config, session)
})

// An agent that runs `moi env set` changes its own workspace's env mid-turn.
test('an env change restarts a busy agent only after its turn ends', async () => {
  const agent = await mockAgent({ holdPrompts: true })
  const session = { workspaceId: agent.ctx.workspaceId, sessionId: agent.sessionId }
  await sendAcpMessage(agent.config, { ...agent.ctx, ...session, isNew: false, content: 'set env' })
  await agent.callsAfter(3)
  const running = async () => (await getAcpProcessInfo(agent.scope, null)).running

  restartAcpWorkspaceWhenIdle(agent.scope)
  await Bun.sleep(100)
  expect(await running()).toBe(true)

  await interruptAcpRun(agent.config, session)
  for (let tries = 0; tries < 100 && (await running()); tries++) await Bun.sleep(20)
  expect(await running()).toBe(false)
})

// The send has the process but no running turn while it resumes the chat.
test('an env change during a send restarts the agent only after that turn', async () => {
  const agent = await mockAgent({ holdPrompts: true, loadDelayMs: 300 })
  const session = { workspaceId: agent.ctx.workspaceId, sessionId: agent.sessionId }
  const sent = sendAcpMessage(agent.config, {
    ...agent.ctx,
    ...session,
    isNew: false,
    content: 'go'
  })
  await agent.callsAfter(2)
  restartAcpWorkspaceWhenIdle(agent.scope)

  await sent
  expect((await agent.callsAfter(3)).map(call => call.method)).toContain('session/prompt')
  expect((await getAcpProcessInfo(agent.scope, null)).running).toBe(true)
  await interruptAcpRun(agent.config, session)
})

describe('ACP harness isolation', () => {
  const catalog = async (agent: Awaited<ReturnType<typeof mockAgent>>) =>
    (await listAcpModels(agent.config, agent.ctx)).map(m => m.value)
  const pid = async (agent: Awaited<ReturnType<typeof mockAgent>>) =>
    (await getAcpProcessInfo(agent.scope, null)).pid

  // Two harnesses on one workspace, as after switching between them.
  async function twoHarnesses(options: { holdPrompts?: boolean } = {}) {
    const one = await mockAgent({
      ...options,
      harness: `acp:one-${seq}`,
      newSessions: [newSession('one-model')]
    })
    const two = await mockAgent({
      ...options,
      harness: `acp:two-${seq}`,
      newSessions: [newSession('two-model')],
      workspace: { id: one.ctx.workspaceId, path: one.dir }
    })
    return { one, two }
  }

  test('harnesses in one workspace keep their own process and model catalog', async () => {
    const { one, two } = await twoHarnesses()
    expect(await catalog(one)).toEqual(['one-model'])
    expect(await catalog(two)).toEqual(['two-model'])
    expect(await pid(one)).not.toBe(await pid(two))
  })

  test('a running chat counts only for its own harness', async () => {
    const { one, two } = await twoHarnesses({ holdPrompts: true })
    const session = { workspaceId: one.ctx.workspaceId, sessionId: one.sessionId }
    await sendAcpMessage(one.config, { ...one.ctx, ...session, isNew: false, content: 'go' })
    expect(getAcpActiveSessions(one.config.id).map(s => s.sessionId)).toEqual([one.sessionId])
    expect(getAcpActiveSessions(two.config.id)).toEqual([])
    await interruptAcpRun(one.config, session)
  })

  // A reinstall, an edited entry or a new secret changes what the agent is
  // started with.
  test('a process started from an older spawn spec is replaced', async () => {
    const agent = await mockAgent({ harness: `acp:spec-${seq}`, newSessions: [newSession('m')] })
    await catalog(agent)
    const before = await pid(agent)
    agent.setEnv({ API_KEY: 'new' })
    const session = { sessionId: agent.sessionId, isNew: true, content: 'hi' }
    await sendAcpMessage(agent.config, { ...agent.ctx, ...session })
    expect(await pid(agent)).not.toBe(before)
  })

  // Stop must reach the turn's own process: a removed harness cannot start one.
  test('a running turn stops after its harness can no longer start', async () => {
    const agent = await mockAgent({ harness: `acp:stop-${seq}`, holdPrompts: true })
    const session = { workspaceId: agent.ctx.workspaceId, sessionId: agent.sessionId }
    await sendAcpMessage(agent.config, { ...agent.ctx, ...session, isNew: false, content: 'go' })
    await agent.callsAfter(3)
    agent.failSpawn(new Error('The harness was removed'))

    await interruptAcpRun(agent.config, session)
    expect((await agent.callsAfter(4)).map(call => call.method)).toContain('session/cancel')
    for (let tries = 0; tries < 100 && getAcpActiveSessions(agent.config.id).length; tries++) {
      await Bun.sleep(20)
    }
    expect(getAcpActiveSessions(agent.config.id)).toEqual([])
  })

  test('a turn of a removed harness shows as running until it ends', async () => {
    const id = 'removed-running'
    const agent = await mockAgent({ harness: `acp:${id}`, holdPrompts: true })
    const session = { workspaceId: agent.ctx.workspaceId, sessionId: agent.sessionId }
    const running = () => allActiveSessions().some(s => s.sessionId === agent.sessionId)
    setAppSettingsDir(agent.dir)
    setWorkspaceEnvStorePath(join(agent.dir, 'env.json'), join(agent.dir, 'secrets.json'))
    try {
      addAcpHarness({ id, name: id, command: process.execPath, args: [] })
      allHarnesses()
      await sendAcpMessage(agent.config, { ...agent.ctx, ...session, isNew: false, content: 'go' })
      removeAcpHarness(id)
      expect(running()).toBe(true)

      await interruptAcpRun(agent.config, session)
      for (let tries = 0; tries < 100 && running(); tries++) await Bun.sleep(20)
      expect(running()).toBe(false)
    } finally {
      setAppSettingsDir(DATA_DIR)
      resetWorkspaceEnvForTest()
    }
  })

  test('removing a harness from the list stops its idle process', async () => {
    const agent = await mockAgent({ newSessions: [newSession('m')] })
    const id = `mock-${seq}`
    const harness = `acp:${id}` as const
    const scope = { harness, workspacePath: agent.dir }
    setAppSettingsDir(agent.dir)
    setWorkspaceEnvStorePath(join(agent.dir, 'env.json'), join(agent.dir, 'secrets.json'))
    try {
      const spec = await agent.config.spawn(agent.ctx)
      addAcpHarness({ id, name: id, command: spec.command, args: [...spec.args], env: spec.env })
      const ws = { id: agent.ctx.workspaceId, path: agent.dir, addedAt: '', harness }
      await harnessFor(harness).listModels!(ws)
      expect((await getAcpProcessInfo(scope, null)).running).toBe(true)

      removeAcpHarness(id)
      allHarnesses()
      for (let tries = 0; tries < 100 && (await getAcpProcessInfo(scope, null)).running; tries++) {
        await Bun.sleep(20)
      }
      expect((await getAcpProcessInfo(scope, null)).running).toBe(false)
    } finally {
      setAppSettingsDir(DATA_DIR)
      resetWorkspaceEnvForTest()
    }
  })
})
