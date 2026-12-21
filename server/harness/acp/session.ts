import type { MessageAttachment } from '@/lib/types'
// Per-(harness, workspaceId, sessionId) live ACP session adapter.
//
// One agent process per harness and workspace (see ./client.ts) serves every
// session of that harness in it; this module owns the per-session state: the
// durable in-memory view, turn accounting for the processing spinner, and the
// mapping of `session/update` notifications onto moi's `StreamEvent`s. Each
// record keeps the process it lives on, so a turn is stopped and continued
// there, never through a newly spawned one.
//
// Provider-agnostic — `AcpProviderConfig` supplies the spawn spec and the few
// per-backend knobs (no-prompt mode id, MCP servers). Backend quirks that are
// NOT protocol are handled in the provider's own folder.
//
// Lifecycle notes:
//   - A brand-new session is created under the client's temporary uuid, then
//     renamed to the agent's real session id (`session:renamed`) — same flow
//     as the Claude Code, OpenClaw and Codex paths.
//   - ACP has no steer: a send that lands mid-turn is queued and flushed when
//     the running turn resolves.
//   - `session/prompt` is a long-running request that resolves at end of turn,
//     so its promise IS the turn's lifetime — activity is mirrored from it,
//     never derived by counting frames.
import {
  materializeAttachmentPaths,
  prepareAttachmentMessage,
  type PreparedAttachmentMessage
} from '../../sessions/attachment-message'
import { type MoiContext, appendMoiContext, renderMoiContext } from '@/lib/moi-context'
import { type Part, applyEvent, emptyViewState } from '@/lib/format'
import type { Model, SessionActivity, StreamEvent, ViewState, HarnessType } from '@/lib/types'

import {
  type AcpProviderId,
  AssistantTurnAccumulator,
  acpToolCallToTurn,
  acpUsageToTurnMeta,
  replayedUserParts,
  toolTurnId
} from './adapter'
import {
  type AcpClient,
  type AcpSpawnSpec,
  acpWorkspacesWithClient,
  getAcpClient,
  killAcpWorkspace,
  peekAcpClient,
  specFingerprint
} from './client'
import { cacheAcpModelState } from './model-state'
import { appendRunDuration, runDurations } from './run-durations'
import { type AcpScope, scopeKey } from './scope'
import {
  type AcpModelState,
  type AcpNewSessionResult,
  type AcpPromptBlock,
  acpModelState,
  type ContentChunk,
  type PromptResponse,
  type SessionUpdate,
  type ToolCallUpdate,
  isTextBlock
} from './wire'
import { harnessStore } from '../auth'
import { debug } from '../../debug'
import { broadcast } from '../../state'
import { hasSessionConfig, saveSessionConfig } from '../../sessions/config'
import { renameSessionReferences } from '../../sessions/lifecycle'

export type AcpSpawnContext = {
  workspaceId: string
  workspacePath: string
  agentId?: string
}

export type AcpProviderConfig = {
  id: HarnessType
  provider: AcpProviderId
  spawn: (ctx: AcpSpawnContext) => Promise<AcpSpawnSpec>
  // Session mode that disables approval prompts, matching moi's
  // bypass-permissions trust model. Applied to every new and resumed session.
  noPromptModeId?: string
  // Does the backend take images as base64 content blocks? Unset reads the
  // agent's `promptCapabilities.image` from initialize.
  supportsImages?: boolean
  // How the backend's model state becomes picker rows. ACP says nothing about
  // how `name`/`description` are formatted, so a backend that packs extra
  // structure into them (Hermes: the provider) unpacks it here. The full state
  // also preserves a structured provider default such as `currentModelId`.
  // Defaults to a straight catalog passthrough.
  mapModels?: (state: AcpModelState) => Model[]
  // Version stamp for the external inputs behind the model state (Hermes: the
  // profile's config file mtimes). The cached catalog is reused while it
  // matches and rediscovered when it changes, so a default edited outside moi
  // reaches the picker without a throwaway session per snapshot. Omit for
  // backends whose state is stable for the process lifetime.
  modelStateFingerprint?: (ctx: AcpSpawnContext) => Promise<string | undefined>
}

type QueuedSend = { blocks: AcpPromptBlock[]; turnId: string }

type SessionRecord = {
  harness: HarnessType
  workspaceId: string
  workspacePath: string
  agentId?: string
  sessionId: string
  // The process this session lives on.
  client: AcpClient
  view: ViewState
  processing: boolean
  // Live token streaming opt-in from the latest chat frame. ACP always
  // streams; this gates whether we forward previews.
  stream: boolean
  // Suppress preview forwarding while replaying history through the same
  // notification path.
  replaying: boolean
  acc: AssistantTurnAccumulator
  // Open user-message run, only ever populated during replay (ACP does not
  // echo live sends).
  userChunk: string
  // Image blocks of the open replayed user message. An image-only send has no
  // user text besides the envelope, so these are what keep its replayed turn
  // alive once the envelope strips away.
  userImageParts: Part[]
  // Tool calls seen this turn that never reached a terminal status — closed
  // at turn end so their cards don't hang (see ../hermes/NOTES.md §3.4).
  // Holds aliased ids (see toolCallSeq).
  openToolCalls: Set<string>
  // How many times each wire toolCallId has STARTED. Hermes replay ids are
  // `functions.<tool>:<index>` with the index scoped to one assistant message
  // (NOTES.md §3.4), so a session calling the same tool from several messages
  // repeats the id — upsert-by-id would collapse every occurrence into the
  // first turn. Each start past the first gets an aliased id; updates attach
  // to the latest start. Live `tc-<hash>` ids are unique, so the alias is a
  // no-op there.
  toolCallSeq: Map<string, number>
  model?: string
  // Config option id for model switches (`session/set_config_option`). Unset
  // falls back to the pre-1.0 `session/set_model`.
  modelConfigId?: string
  queue: QueuedSend[]
  unsubscribe?: () => void
}

const sessions = new Map<string, SessionRecord>() // key: recKey
const aliases = new Map<string, string>() // recKey of a temp id -> real id
// Scopes (scopeKey) to restart once their last turn ends: their env or spawn
// spec changed during a turn, or the harness was removed.
const restartWhenIdle = new Set<string>()

function recKey(harness: HarnessType, workspaceId: string, sessionId: string): string {
  return `${harness}\0${workspaceId}\0${sessionId}`
}

function liveKey(harness: HarnessType, workspaceId: string, sessionId: string): string {
  const direct = recKey(harness, workspaceId, sessionId)
  if (sessions.has(direct)) return direct
  const real = aliases.get(direct)
  return real ? recKey(harness, workspaceId, real) : direct
}

function scopeOf(rec: SessionRecord): AcpScope {
  return { harness: rec.harness, workspacePath: rec.workspacePath }
}

export function getAcpActiveSessions(harness: HarnessType): {
  workspaceId: string
  sessionId: string
  activity: SessionActivity
}[] {
  const out: { workspaceId: string; sessionId: string; activity: SessionActivity }[] = []
  for (const s of sessions.values()) {
    // ACP approvals are designed out (no-prompt mode + transport auto-approve
    // in client.ts), so `requires-action` never occurs. If that policy is
    // relaxed, `session/request_permission` is the signal to map to it.
    if (s.harness === harness && s.processing) {
      out.push({ workspaceId: s.workspaceId, sessionId: s.sessionId, activity: 'running' })
    }
  }
  return out
}

function setProcessing(rec: SessionRecord, processing: boolean) {
  if (rec.processing === processing) return
  rec.processing = processing
  broadcast(rec.workspaceId, {
    type: 'session:status',
    sessionId: rec.sessionId,
    activity: processing ? 'running' : 'idle'
  })
}

function emitTurnEvent(rec: SessionRecord, ev: StreamEvent) {
  // ACP replay updates carry no timestamps, so replayed turns would get
  // stamped with replay-time `new Date()`s — and the client's duration label
  // (groupTurns: assistant timestamp minus the preceding user turn's) would
  // report how long the REPLAY took, "Worked for 1s" on every reloaded run.
  // The real duration is unrecoverable, so drop the timestamp instead; the
  // client falls back to a plain "Worked" label.
  if (ev.kind === 'turn' && rec.replaying && ev.turn.timestamp !== undefined) {
    const turn = { ...ev.turn }
    delete turn.timestamp
    ev = { kind: 'turn', turn }
  }
  rec.view = applyEvent(rec.view, ev)
  broadcast(rec.workspaceId, { ...ev, sessionId: rec.sessionId })
}

function forwardPreview(rec: SessionRecord) {
  if (!rec.stream || rec.replaying) return
  broadcast(rec.workspaceId, {
    type: 'session:preview',
    sessionId: rec.sessionId,
    messageId: rec.acc.currentId,
    parentToolUseId: null,
    blocks: rec.acc.previewBlocks()
  })
}

function flushAssistant(
  rec: SessionRecord,
  meta?: Parameters<AssistantTurnAccumulator['flush']>[0]
) {
  const turn = rec.acc.flush(meta)
  if (turn) emitTurnEvent(rec, { kind: 'turn', turn })
}

function flushUserChunk(rec: SessionRecord) {
  if (!rec.userChunk && rec.userImageParts.length === 0) return
  // Reconstruct the full message once its text and image chunks are collected.
  const parts = replayedUserParts(rec.userChunk, rec.userImageParts)
  rec.userChunk = ''
  rec.userImageParts = []
  if (parts.length === 0) return
  emitTurnEvent(rec, {
    kind: 'turn',
    turn: {
      id: `${rec.sessionId}:user:${rec.view.turns.length}`,
      role: 'user',
      origin: { kind: 'user-input' },
      parts,
      timestamp: new Date().toISOString()
    }
  })
}

function ingestToolCall(
  rec: SessionRecord,
  update: ToolCallUpdate,
  provider: AcpProviderId,
  isStart: boolean
) {
  // A tool call closes the open assistant run: text before it and text after
  // it are separate turns, so the transcript reads in execution order.
  flushAssistant(rec)
  flushUserChunk(rec)
  // Repeated wire ids (see toolCallSeq) get a per-occurrence alias so each
  // start is its own turn; a `tool_call_update` reuses the latest one.
  if (isStart) {
    rec.toolCallSeq.set(update.toolCallId, (rec.toolCallSeq.get(update.toolCallId) ?? 0) + 1)
  }
  const seen = rec.toolCallSeq.get(update.toolCallId) ?? 1
  const aliasedId = seen > 1 ? `${update.toolCallId}#${seen}` : update.toolCallId
  const aliased = aliasedId === update.toolCallId ? update : { ...update, toolCallId: aliasedId }
  const id = toolTurnId(rec.sessionId, aliasedId)
  const previous = rec.view.turns.find(t => t.id === id)
  const turn = acpToolCallToTurn({ update: aliased, sessionId: rec.sessionId, provider, previous })
  const state = turn.parts.find(p => p.type === 'tool-call')
  const settled =
    state?.type === 'tool-call' && (state.call.state === 'success' || state.call.state === 'error')
  if (settled) rec.openToolCalls.delete(aliasedId)
  else rec.openToolCalls.add(aliasedId)
  emitTurnEvent(rec, { kind: 'turn', turn })
}

// Some backends never send a terminal `tool_call_update` for certain tools
// (Hermes drops it for file read/write — NOTES.md §3.4), which would leave the
// card spinning forever. The turn ending is proof the call finished.
function closeOpenToolCalls(rec: SessionRecord) {
  for (const toolCallId of rec.openToolCalls) {
    const id = toolTurnId(rec.sessionId, toolCallId)
    const turn = rec.view.turns.find(t => t.id === id)
    if (!turn) continue
    const part = turn.parts.find(p => p.type === 'tool-call')
    if (
      part?.type !== 'tool-call' ||
      part.call.state === 'success' ||
      part.call.state === 'error'
    ) {
      continue
    }
    emitTurnEvent(rec, {
      kind: 'turn',
      turn: {
        ...turn,
        parts: turn.parts.map(p =>
          p.type === 'tool-call' ? { ...p, call: { ...p.call, state: 'success' as const } } : p
        )
      }
    })
  }
  rec.openToolCalls.clear()
}

function handleSessionUpdate(rec: SessionRecord, update: SessionUpdate, provider: AcpProviderId) {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk': {
      flushUserChunk(rec)
      const block = (update as { content?: { text?: string } }).content
      rec.acc.append('text', block?.text ?? '')
      forwardPreview(rec)
      return
    }
    case 'agent_thought_chunk': {
      flushUserChunk(rec)
      const block = (update as { content?: { text?: string } }).content
      rec.acc.append('reasoning', block?.text ?? '')
      forwardPreview(rec)
      return
    }
    case 'user_message_chunk': {
      // Replay only — live sends are echoed by moi itself.
      flushAssistant(rec)
      const content = (update as Partial<ContentChunk>).content
      if (isTextBlock(content)) {
        rec.userChunk += content.text
      } else if (content?.type === 'image' && content.data) {
        // Rebuilt as a data URL — the cold-reload fallback (live bubbles point
        // at moi's served upload URL, but that store is gone after a restart).
        rec.userImageParts.push({
          type: 'file-attachment',
          mediaType: content.mimeType,
          previewUrl: `data:${content.mimeType};base64,${content.data}`
        })
      }
      return
    }
    case 'tool_call':
    case 'tool_call_update': {
      ingestToolCall(
        rec,
        update as unknown as ToolCallUpdate,
        provider,
        update.sessionUpdate === 'tool_call'
      )
      return
    }
    case 'session_info_update': {
      // The backend generated or refreshed a session title.
      if (!rec.replaying) {
        broadcast(rec.workspaceId, { type: 'sessions:changed', sessionId: rec.sessionId })
      }
      return
    }
    case 'current_mode_update':
    case 'available_commands_update':
    case 'plan':
    case 'usage_update':
      // Not rendered yet: modes/commands have no UI, the plan lane is Codex's
      // and the context meter is not wired to a widget.
      return
  }
}

function handleNotification(
  rec: SessionRecord,
  config: AcpProviderConfig,
  method: string,
  params: Record<string, unknown>
) {
  if (method === '__exit') {
    // The agent died (crash or env-change restart). Drop the record so the
    // next message re-resumes against a fresh process.
    setProcessing(rec, false)
    rec.unsubscribe?.()
    sessions.delete(recKey(rec.harness, rec.workspaceId, rec.sessionId))
    return
  }
  if (method !== 'session/update') return
  if (params.sessionId !== rec.sessionId) return
  const update = params.update as SessionUpdate | undefined
  if (!update || typeof update.sessionUpdate !== 'string') return
  handleSessionUpdate(rec, update, config.provider)
}

// A send/turn failure can mean the backend lost its credentials outside moi,
// which the cached availability snapshot won't reflect until its TTL expires.
// Force a fresh probe so the composer's banner flips right away.
function refreshAvailability(
  rec: Pick<SessionRecord, 'workspaceId' | 'workspacePath'>,
  id: HarnessType
) {
  void harnessStore.refresh({ id: rec.workspaceId, path: rec.workspacePath, harness: id })
}

function createRecord(input: {
  workspaceId: string
  workspacePath: string
  agentId?: string
  sessionId: string
  client: AcpClient
  config: AcpProviderConfig
  model?: string
  modelConfigId?: string
}): SessionRecord {
  const rec: SessionRecord = {
    harness: input.config.id,
    workspaceId: input.workspaceId,
    workspacePath: input.workspacePath,
    agentId: input.agentId,
    sessionId: input.sessionId,
    client: input.client,
    view: emptyViewState(),
    processing: false,
    stream: false,
    replaying: false,
    acc: new AssistantTurnAccumulator(input.sessionId, input.model, input.config.id),
    userChunk: '',
    userImageParts: [],
    openToolCalls: new Set(),
    toolCallSeq: new Map(),
    model: input.model,
    modelConfigId: input.modelConfigId,
    queue: []
  }
  rec.unsubscribe = input.client.onNotification((method, params) =>
    handleNotification(rec, input.config, method, params)
  )
  sessions.set(recKey(rec.harness, rec.workspaceId, rec.sessionId), rec)
  return rec
}

// Apply the no-prompt mode so tool approvals never block a turn.
async function applyNoPromptMode(client: AcpClient, config: AcpProviderConfig, sessionId: string) {
  if (!config.noPromptModeId) return
  try {
    await client.rpc('session/set_mode', { sessionId, modeId: config.noPromptModeId })
  } catch (err) {
    debug(
      `${config.id} set_mode failed session=${sessionId}: ${err instanceof Error ? err.message : err}`
    )
  }
}

async function resumeSession(
  config: AcpProviderConfig,
  input: AcpSpawnContext & { sessionId: string }
): Promise<SessionRecord> {
  const existing = sessions.get(liveKey(config.id, input.workspaceId, input.sessionId))
  if (existing) return existing
  return withAcpClient(config, input, client => loadSession(config, input, client))
}

async function loadSession(
  config: AcpProviderConfig,
  input: AcpSpawnContext & { sessionId: string },
  client: AcpClient
): Promise<SessionRecord> {
  const rec = createRecord({ ...input, client, config })
  // `session/load` replays the whole transcript as session/update
  // notifications on this connection — they flow through the same handler,
  // so flag the record as replaying to suppress previews and title events.
  rec.replaying = true
  try {
    const loaded = await client.rpc<AcpNewSessionResult | null>('session/load', {
      sessionId: input.sessionId,
      cwd: input.workspacePath,
      mcpServers: []
    })
    const state = acpModelState(loaded)
    if (state?.configId) rec.modelConfigId = state.configId
    if (state?.currentModelId) {
      rec.model = state.currentModelId
      rec.acc.setModel(state.currentModelId)
    }
  } catch (err) {
    // The record is already registered, and a live record makes every later
    // send skip `session/load` and prompt a session this process never
    // resumed. Drop it so the next send retries the replay.
    rec.unsubscribe?.()
    sessions.delete(recKey(rec.harness, rec.workspaceId, rec.sessionId))
    throw err
  } finally {
    flushAssistant(rec)
    flushUserChunk(rec)
    rec.replaying = false
  }
  await attachReplayDurations(rec)
  await applyNoPromptMode(client, config, input.sessionId)
  return rec
}

// Re-attach the live-recorded run durations to a replayed transcript: split
// it into runs at user turns and stamp each run's FINAL turn — groupTurns'
// meta merge carries the last turn's `durationMs` onto the merged run, which
// is where the "Worked for Xs" label reads it. Only applied when the replayed
// run count matches the recording exactly: a session also driven outside moi,
// or a replayed user turn that folded to nothing, would misalign every later
// run — and a missing label beats a wrong one.
async function attachReplayDurations(rec: SessionRecord): Promise<void> {
  const durations = await runDurations(scopeOf(rec), rec.sessionId)
  if (durations.length === 0) return
  const runEnds: number[] = []
  let openRun = false
  rec.view.turns.forEach((turn, i) => {
    if (turn.role === 'user') {
      openRun = true
      return
    }
    // Every non-user turn (text, reasoning, tool call) extends the run that
    // the last user turn opened; turns before any user turn belong to none.
    if (openRun) {
      runEnds.push(i)
      openRun = false
    } else if (runEnds.length > 0) {
      runEnds[runEnds.length - 1] = i
    }
  })
  if (runEnds.length !== durations.length) return
  runEnds.forEach((endIndex, run) => {
    const turn = rec.view.turns[endIndex]
    emitTurnEvent(rec, {
      kind: 'turn',
      turn: { ...turn, meta: { ...turn.meta, durationMs: durations[run] } }
    })
  })
}

function buildPrompt(message: PreparedAttachmentMessage): AcpPromptBlock[] {
  const images = message.attachments.filter(
    attachment => attachment.type === 'image' && 'data' in attachment
  )
  const blocks: AcpPromptBlock[] = images.map(image => ({
    type: 'image',
    mimeType: image.mediaType,
    data: image.data.toString('base64')
  }))
  if (message.text) blocks.unshift({ type: 'text', text: message.text })
  return blocks
}

// Start one prompt and resolve once the agent has the request. The prompt
// promise is the whole turn, so callers (the chat socket, a view build's HTTP
// request) must not wait on it; the turn finishes in the background, which
// also drains anything queued behind it.
async function startPrompt(
  config: AcpProviderConfig,
  rec: SessionRecord,
  blocks: AcpPromptBlock[]
): Promise<void> {
  setProcessing(rec, true)
  // The prompt promise IS the run, so its wall time is the "Worked for Xs"
  // duration — recorded (settled or errored) for replay, which has no
  // timestamps of its own (see ./run-durations.ts).
  const startedAt = Date.now()
  let turn: Promise<PromptResponse>
  try {
    turn = rec.client.rpc<PromptResponse>('session/prompt', {
      sessionId: rec.sessionId,
      prompt: blocks
    })
  } catch (err) {
    endPrompt(config, rec, startedAt, { err })
    throw err
  }
  void turn.then(
    res => endPrompt(config, rec, startedAt, { res }),
    err => endPrompt(config, rec, startedAt, { err })
  )
}

function endPrompt(
  config: AcpProviderConfig,
  rec: SessionRecord,
  startedAt: number,
  outcome: { res: PromptResponse } | { err: unknown }
): void {
  try {
    closeOpenToolCalls(rec)
    if ('res' in outcome) {
      const { res } = outcome
      flushAssistant(rec, {
        ...(res.stopReason ? { stopReason: res.stopReason } : {}),
        ...(acpUsageToTurnMeta(res.usage) ? { usage: acpUsageToTurnMeta(res.usage) } : {})
      })
      if (res.stopReason === 'cancelled') {
        broadcast(rec.workspaceId, { kind: 'stopped', sessionId: rec.sessionId })
      }
      debug(
        `${config.id} turn done ws=${rec.workspaceId} session=${rec.sessionId} stop=${res.stopReason}`
      )
    } else {
      flushAssistant(rec)
      broadcast(rec.workspaceId, {
        kind: 'error',
        sessionId: rec.sessionId,
        content: outcome.err instanceof Error ? outcome.err.message : 'send failed'
      })
      refreshAvailability(rec, config.id)
    }
  } finally {
    void appendRunDuration(scopeOf(rec), rec.sessionId, Date.now() - startedAt)
    const next = rec.queue.shift()
    if (next) {
      void startPrompt(config, rec, next.blocks).catch(() => {})
    } else {
      setProcessing(rec, false)
      if (restartWhenIdle.has(scopeKey(scopeOf(rec)))) restartAcpWorkspaceWhenIdle(scopeOf(rec))
    }
  }
}

export async function sendAcpMessage(
  config: AcpProviderConfig,
  input: {
    workspaceId: string
    workspacePath: string
    agentId?: string
    sessionId: string
    isNew: boolean
    content: string
    attachments?: MessageAttachment[]
    optimisticId?: string
    model?: string
    stream?: boolean
    context?: MoiContext
  }
): Promise<void> {
  // Held until the prompt starts, so an env change made meanwhile restarts the
  // process after this turn instead of under it. Getting the process also
  // replaces one started from an older spawn spec. A start failure is raised
  // inside the send, where it reaches the chat.
  const held = await holdAcpClient(config, input).catch((err: unknown) =>
    err instanceof Error ? err : new Error(String(err))
  )
  try {
    await sendOnProcess(config, input, held instanceof Error ? held : held.client)
  } finally {
    if (!(held instanceof Error)) held.release()
  }
}

async function sendOnProcess(
  config: AcpProviderConfig,
  input: Parameters<typeof sendAcpMessage>[1],
  running: AcpClient | Error
): Promise<void> {
  const images =
    config.supportsImages ??
    (running instanceof Error ||
      running.initializeResult?.agentCapabilities?.promptCapabilities?.image === true)
  if (!images) {
    await materializeAttachmentPaths(input.workspaceId, input.attachments)
  }
  const prepared = prepareAttachmentMessage(
    input.workspaceId,
    input.content,
    input.attachments,
    images
  )
  if (!prepared.text) return
  const blocks = buildPrompt(prepared)
  const { parts } = prepared

  // ACP has no native ambient-context channel, so the envelope rides in the
  // text block. The backend persists that text verbatim and echoes it on
  // `session/load`, so the replay side strips it back out (replayedUserParts
  // via flushUserChunk) before the text reaches a bubble.
  if (input.context) {
    const envelope = renderMoiContext(input.context)
    const first = blocks[0]
    if (first?.type === 'text') first.text = appendMoiContext(first.text, envelope)
    else blocks.unshift({ type: 'text', text: envelope })
  }

  let rec: SessionRecord
  try {
    if (input.isNew) {
      if (running instanceof Error) throw running
      const client = running
      const fingerprint = await config.modelStateFingerprint?.(input)
      const created = await client.rpc<AcpNewSessionResult>('session/new', {
        cwd: input.workspacePath,
        mcpServers: []
      })
      // A real session start carries the same model state the picker would
      // otherwise open a throwaway session for — keep the cache current.
      const modelState = acpModelState(created)
      cacheAcpModelState(
        { harness: config.id, workspacePath: input.workspacePath },
        modelState,
        fingerprint
      )
      const realId = created.sessionId
      const model = input.model ?? modelState?.currentModelId
      if (realId !== input.sessionId) {
        aliases.set(recKey(config.id, input.workspaceId, input.sessionId), realId)
        await renameSessionReferences(
          { id: input.workspaceId, path: input.workspacePath },
          input.sessionId,
          realId
        )
      }
      rec = createRecord({
        workspaceId: input.workspaceId,
        workspacePath: input.workspacePath,
        agentId: input.agentId,
        sessionId: realId,
        client,
        config,
        model,
        modelConfigId: modelState?.configId
      })
      await applyNoPromptMode(client, config, realId)
      if (input.model) await setSessionModel(config, rec, client, input.model)
      if (
        input.model &&
        !(await hasSessionConfig({ id: input.workspaceId, path: input.workspacePath }, realId))
      ) {
        await saveSessionConfig({ id: input.workspaceId, path: input.workspacePath }, realId, {
          model: input.model
        })
      }
    } else {
      rec = await resumeSession(config, input)
      if (input.model && input.model !== rec.model) {
        await setSessionModel(config, rec, rec.client, input.model)
      }
    }
  } catch (err) {
    broadcast(input.workspaceId, {
      type: 'session:status',
      sessionId: input.sessionId,
      activity: 'idle'
    })
    broadcast(input.workspaceId, {
      kind: 'error',
      sessionId: input.sessionId,
      content: err instanceof Error ? err.message : `failed to start ${config.id} session`
    })
    refreshAvailability(
      { workspaceId: input.workspaceId, workspacePath: input.workspacePath },
      config.id
    )
    throw err
  }

  rec.stream = input.stream === true

  // Broadcast the user's bubble immediately so every connected tab shows it.
  // ACP never echoes the send back, so this turn is the only record of it —
  // same as the Claude Code path.
  const turnId = input.optimisticId ?? crypto.randomUUID()
  emitTurnEvent(rec, {
    kind: 'turn',
    turn: {
      id: turnId,
      role: 'user',
      origin: { kind: 'user-input' },
      parts,
      timestamp: new Date().toISOString()
    }
  })

  // No steer in ACP: queue behind a running turn instead of racing it.
  if (rec.processing) {
    rec.queue.push({ blocks, turnId })
    debug(`${config.id} queued send ws=${rec.workspaceId} session=${rec.sessionId}`)
    return
  }
  await startPrompt(config, rec, blocks)
}

// Model switches rebuild the agent on some backends; providers that need a
// post-switch fixup (e.g. re-registering MCP servers) do it in their own
// folder by wrapping this.
async function setSessionModel(
  config: AcpProviderConfig,
  rec: SessionRecord,
  client: AcpClient,
  modelId: string
): Promise<void> {
  try {
    if (rec.modelConfigId) {
      await client.rpc('session/set_config_option', {
        sessionId: rec.sessionId,
        configId: rec.modelConfigId,
        value: modelId
      })
    } else {
      await client.rpc('session/set_model', { sessionId: rec.sessionId, modelId })
    }
    rec.model = modelId
    rec.acc.setModel(modelId)
  } catch (err) {
    debug(
      `${config.id} set_model failed session=${rec.sessionId}: ${err instanceof Error ? err.message : err}`
    )
  }
}

export async function interruptAcpRun(
  config: AcpProviderConfig,
  input: { workspaceId: string; sessionId: string }
): Promise<void> {
  const rec = sessions.get(liveKey(config.id, input.workspaceId, input.sessionId))
  if (!rec) return
  // Drop anything queued behind the running turn — an interrupt means "stop",
  // not "skip to the next message".
  rec.queue.length = 0
  try {
    // `session/cancel` is a notification: the in-flight `session/prompt`
    // resolves with stopReason "cancelled", which is where the stop is
    // broadcast from (endPrompt). Sent to the session's own process, so a
    // harness removed or changed mid-turn can still be stopped.
    rec.client.notify('session/cancel', { sessionId: rec.sessionId })
  } catch (err) {
    broadcast(rec.workspaceId, {
      kind: 'error',
      sessionId: rec.sessionId,
      content: err instanceof Error ? err.message : 'interrupt failed'
    })
    throw err
  }
}

export function viewAsEvents(rec: SessionRecord): StreamEvent[] {
  const evs: StreamEvent[] = []
  for (const turn of rec.view.turns) evs.push({ kind: 'turn', turn })
  for (const notice of rec.view.notices) evs.push({ kind: 'notice', notice })
  return evs
}

// Read-side hook for the REST events endpoint: return the live view when we
// hold one so REST + WS stay in agreement.
export function getLiveAcpEvents(
  harness: HarnessType,
  workspaceId: string,
  sessionId: string
): StreamEvent[] | null {
  const rec = sessions.get(liveKey(harness, workspaceId, sessionId))
  return rec ? viewAsEvents(rec) : null
}

// Cold-load: resume the session (also subscribing it on our connection) and
// return its events, so subsequent WS frames upsert into the same view.
export async function ensureAcpSessionLive(
  config: AcpProviderConfig,
  input: AcpSpawnContext & { sessionId: string }
): Promise<StreamEvent[]> {
  const rec = await resumeSession(config, input)
  return viewAsEvents(rec)
}

// Drop one live session record — used when a chat is archived, so its view and
// notification subscription go away instead of lingering for the process's life.
export function forgetAcpSession(
  harness: HarnessType,
  workspaceId: string,
  sessionId: string
): void {
  const key = liveKey(harness, workspaceId, sessionId)
  const rec = sessions.get(key)
  if (!rec) return
  rec.unsubscribe?.()
  sessions.delete(key)
}

// Work using a process that has no running turn yet: a send before its prompt
// starts, a chat replay, a session list. A restart waits for it as it waits
// for running turns, or the process would die under it.
const holds = new Map<string, number>()

// The harness's process for a workspace, held until release(). One started
// from a different spawn spec (reinstalled, edited entry, new secret) is
// replaced first unless busy; a busy one keeps serving until idle. The hold
// starts after that check and before the process starts, so a restart
// requested meanwhile waits for this work.
export async function holdAcpClient(
  config: AcpProviderConfig,
  ctx: AcpSpawnContext
): Promise<{ client: AcpClient; release: () => void }> {
  const spec = await config.spawn(ctx)
  const scope = { harness: config.id, workspacePath: spec.workspacePath }
  const running = await peekAcpClient(scope)
  if (running && running.startedWith !== specFingerprint(spec)) restartAcpWorkspaceWhenIdle(scope)
  const key = scopeKey(scope)
  holds.set(key, (holds.get(key) ?? 0) + 1)
  let released = false
  const release = () => {
    if (released) return
    released = true
    const left = (holds.get(key) ?? 1) - 1
    if (left) holds.set(key, left)
    else holds.delete(key)
    if (!left && restartWhenIdle.has(key)) restartAcpWorkspaceWhenIdle(scope)
  }
  try {
    return { client: await getAcpClient(config.id, spec), release }
  } catch (err) {
    release()
    throw err
  }
}

export async function withAcpClient<T>(
  config: AcpProviderConfig,
  ctx: AcpSpawnContext,
  work: (client: AcpClient) => Promise<T>
): Promise<T> {
  const { client, release } = await holdAcpClient(config, ctx)
  try {
    return await work(client)
  } finally {
    release()
  }
}

// Env is frozen at spawn, so an env change needs a new process. Killing it
// mid-turn would end that turn (an agent running `moi env set` kills itself),
// so a busy process restarts once all its turns, including queued sends, and
// any work holding it end.
export function restartAcpWorkspaceWhenIdle(scope: AcpScope): void {
  const key = scopeKey(scope)
  const busy =
    holds.has(key) ||
    [...sessions.values()].some(rec => rec.processing && scopeKey(scopeOf(rec)) === key)
  if (busy) {
    restartWhenIdle.add(key)
    return
  }
  forgetAcpWorkspaceSessions(scope)
  killAcpWorkspace(scope)
}

// Every workspace's process of a harness, for a harness that changed or was
// removed.
export function restartAcpHarnessWhenIdle(harness: HarnessType): void {
  for (const workspacePath of acpWorkspacesWithClient(harness)) {
    restartAcpWorkspaceWhenIdle({ harness, workspacePath })
  }
}

// Drop every in-memory session of a harness in a workspace (its process is
// going away).
export function forgetAcpWorkspaceSessions(scope: AcpScope): void {
  const key = scopeKey(scope)
  restartWhenIdle.delete(key)
  for (const [recordKey, rec] of sessions) {
    if (scopeKey(scopeOf(rec)) !== key) continue
    rec.unsubscribe?.()
    sessions.delete(recordKey)
  }
}

export function forgetAllAcpSessions(): void {
  restartWhenIdle.clear()
  for (const [key, rec] of sessions) {
    rec.unsubscribe?.()
    sessions.delete(key)
  }
}
