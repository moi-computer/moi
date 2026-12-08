// The Harness object every ACP agent shares. Spec-following agents get one
// from an entry in the agent list (acpAgentHarness); agents with protocol
// quirks build one in their own folder and override only what differs
// (discovery, availability, skills location). Session, list, model and process
// wiring lives here.
import type { Harness, HarnessCapabilities } from '../types'
import type { AcpHarnessType, HarnessAvailability, HarnessType } from '@/lib/types'

import { acpWorkspacePreview, listAcpModels, listAcpSessions } from './discovery'
import {
  type AcpProviderConfig,
  ensureAcpSessionLive,
  forgetAcpWorkspaceSessions,
  forgetAcpSession,
  forgetAllAcpSessions,
  getAcpActiveSessions,
  getLiveAcpEvents,
  interruptAcpRun,
  sendAcpMessage
} from './session'
import type { AcpAgentEntry } from './agents'
import { ensureAgentDownloaded } from './registry-agents'
import { archiveAcpSession } from './archived'
import { getAcpProcessInfo, killAcpWorkspace, killAllAcpClients } from './client'
import { findCommand } from '../executable'
import { loginShellPath } from '../shell-path'

export type AcpHarnessOptions = {
  config: AcpProviderConfig & { id: HarnessType }
  // Name used in `moi status` lines.
  label: string
  // Resolved agent binary, or null when it is not installed.
  executable: () => string | null
  // Shown when `executable` finds nothing.
  unavailableReason: string
  capabilities?: Partial<HarnessCapabilities>
  overrides?: Partial<Harness>
}

function ctxOf(ws: { id: string; path: string; agentId?: string }) {
  return { workspaceId: ws.id, workspacePath: ws.path, agentId: ws.agentId }
}

export function createAcpHarness({
  config,
  label,
  executable,
  unavailableReason,
  capabilities,
  overrides
}: AcpHarnessOptions): Harness {
  const stop = (workspacePath: string) => {
    forgetAcpWorkspaceSessions(workspacePath)
    killAcpWorkspace(workspacePath)
  }
  return {
    id: config.id,
    capabilities: {
      supportsStreaming: true, // ACP always streams deltas; moi gates forwarding
      imagesInline: 'base64',
      liveModelSwitch: true,
      liveEffortSwitch: false, // ACP has no reasoning-effort concept
      nativeUserEcho: false, // ACP never echoes the send; moi synthesizes the turn
      ...capabilities
    },

    sendMessage: input => sendAcpMessage(config, input),
    interrupt: (workspaceId, sessionId) => interruptAcpRun(config, { workspaceId, sessionId }),
    // Archiving is moi-side (see ./archived.ts): agents differ on whether they
    // implement `session/delete`, and moi only needs to hide the chat.
    archiveSession: async (ws, sessionId) => {
      await archiveAcpSession(ws.path, sessionId)
      forgetAcpSession(ws.id, sessionId)
    },
    activeSessions: () => getAcpActiveSessions(),

    listSessions: ws => listAcpSessions(config, ctxOf(ws)),
    workspacePreview: (ws, includeFirstUserMessage) =>
      acpWorkspacePreview(config, ctxOf(ws), includeFirstUserMessage),
    // Prefer the live view when one exists; otherwise resume the session so WS
    // frames upsert into the same view.
    sessionEvents: async (ws, sessionId) => {
      const live = getLiveAcpEvents(ws.id, sessionId)
      if (live) return live
      try {
        return await ensureAcpSessionLive(config, { ...ctxOf(ws), sessionId })
      } catch {
        return []
      }
    },
    listModels: ws => listAcpModels(config, ctxOf(ws)),

    availability: async (): Promise<HarnessAvailability> => {
      // Await the PATH probe so the first request cannot report a false negative.
      await loginShellPath()
      return executable()
        ? { status: 'available' }
        : { status: 'unavailable', code: 'not-installed', reason: unavailableReason }
    },

    onEnvChanged: stop,
    stopWorkspace: stop,
    shutdown: () => {
      forgetAllAcpSessions()
      killAllAcpClients()
    },
    skillsDir: workspaceRoot => `${workspaceRoot}/.agents/skills`,
    debugInfo: ws => getAcpProcessInfo(ws.path, executable()),
    wireScope: ws => ws.path,

    statusLines: () => {
      const active = getAcpActiveSessions()
      return [
        `${config.id} executable  ${executable() ?? '(not found)'}`,
        `live ${label} runs  ${active.length}`,
        ...active.map(r => `  ▶ busy  ws=${r.workspaceId}  session=${r.sessionId}`)
      ]
    },
    ...overrides
  }
}

// A harness for an agent-list entry. No mode is forced: permission requests
// are approved by the client (./client.ts), which is what moi's trust model
// asks for, and works for any agent whatever its mode ids are.
// A registry binary counts as installed before its first download: starting
// the agent fetches it.
export function acpAgentHarness(harness: AcpHarnessType, agent: AcpAgentEntry): Harness {
  const { download } = agent
  const executable = () => (download ? agent.command : findCommand(agent.command))
  return createAcpHarness({
    label: agent.name,
    executable,
    unavailableReason: `${agent.name} is not installed: \`${agent.command}\` was not found on PATH`,
    config: {
      id: harness,
      provider: 'acp',
      async spawn(ctx) {
        if (download) await ensureAgentDownloaded({ ...agent, download })
        const command = executable()
        if (!command) throw new Error(`${agent.command} not found on PATH`)
        return {
          provider: harness,
          command,
          args: agent.args,
          workspacePath: ctx.workspacePath,
          ...(agent.env ? { env: agent.env } : {}),
          ...(agent.auth ? { authMethod: agent.auth } : {})
        }
      }
    }
  })
}
