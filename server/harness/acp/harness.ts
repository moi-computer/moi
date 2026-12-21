// The Harness object every ACP agent shares. Spec-following agents get one
// from an entry in the harness list (configuredAcpHarness); agents with protocol
// quirks build one in their own folder and override only what differs
// (discovery, availability, skills location). Session, list, model and process
// wiring lives here.
import type { Harness, HarnessCapabilities } from '../types'
import type { AcpHarnessType, HarnessAvailability, HarnessType } from '@/lib/types'
import { BUILTIN_HARNESS_LABEL, acpHarnessId, isAcpHarness } from '@/lib/harness-types'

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
  restartAcpHarnessWhenIdle,
  restartAcpWorkspaceWhenIdle,
  sendAcpMessage
} from './session'
import type { AcpHarnessConfig } from './harnesses'
import { archiveAcpSession } from './archived'
import { getAcpProcessInfo, killAcpWorkspace, killAllAcpClients } from './client'
import { clearAcpModelCaches } from './model-state'
import { scopeKey } from './scope'
import { harnessStore } from '../auth'
import { findCommand } from '../executable'
import { loginShellPath } from '../shell-path'
import { getHarnessSecretEnv } from '../../workspaces/env'

export type AcpHarnessOptions = {
  config: AcpProviderConfig & { id: HarnessType }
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
  executable,
  unavailableReason,
  capabilities,
  overrides
}: AcpHarnessOptions): Harness {
  // State is kept per harness (./scope.ts), so these hooks touch only this
  // harness's processes and sessions.
  const scope = (workspacePath: string) => ({ harness: config.id, workspacePath })
  const stop = (workspacePath: string) => {
    forgetAcpWorkspaceSessions(scope(workspacePath))
    killAcpWorkspace(scope(workspacePath))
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
      await archiveAcpSession(scope(ws.path), sessionId)
      forgetAcpSession(config.id, ws.id, sessionId)
    },
    activeSessions: () => getAcpActiveSessions(config.id),

    listSessions: ws => listAcpSessions(config, ctxOf(ws)),
    workspacePreview: (ws, includeFirstUserMessage) =>
      acpWorkspacePreview(config, ctxOf(ws), includeFirstUserMessage),
    // Prefer the live view when one exists; otherwise resume the session so WS
    // frames upsert into the same view.
    sessionEvents: async (ws, sessionId) => {
      const live = getLiveAcpEvents(config.id, ws.id, sessionId)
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

    onEnvChanged: workspacePath => restartAcpWorkspaceWhenIdle(scope(workspacePath)),
    stopWorkspace: stop,
    // Server shutdown: every ACP process goes, including those of harnesses
    // removed from the list while a turn was running.
    shutdown: () => {
      forgetAllAcpSessions()
      killAllAcpClients()
    },
    skillsDir: workspaceRoot => `${workspaceRoot}/.agents/skills`,
    debugInfo: ws => getAcpProcessInfo(scope(ws.path), executable()),
    wireScope: ws => scopeKey(scope(ws.path)),

    statusLines: () => {
      const active = getAcpActiveSessions(config.id)
      const name =
        overrides?.name ??
        (isAcpHarness(config.id) ? acpHarnessId(config.id) : BUILTIN_HARNESS_LABEL[config.id])
      return [
        `${config.id} executable  ${executable() ?? '(not found)'}`,
        `live ${name} runs  ${active.length}`,
        ...active.map(r => `  ▶ busy  ws=${r.workspaceId}  session=${r.sessionId}`)
      ]
    },
    ...overrides
  }
}

// A user-configured harness whose entry changed or left the list: its
// processes restart (or, once removed, stay stopped) after their running
// turns end, and its cached models and availability are dropped.
export function retireAcpHarness(harness: HarnessType): void {
  restartAcpHarnessWhenIdle(harness)
  clearAcpModelCaches(harness)
  harnessStore.invalidateHarness(harness)
}

// A workspace whose harness left the list keeps its harness id. It reports the
// harness as missing and never starts a process.
export function removedAcpHarness(harness: AcpHarnessType): Harness {
  const id = acpHarnessId(harness)
  const reason = `The harness "${id}" was removed. Add it again with \`moi harnesses add\` or pick another agent in settings.`
  return createAcpHarness({
    executable: () => null,
    unavailableReason: reason,
    config: {
      id: harness,
      provider: 'acp',
      spawn: () => Promise.reject(new Error(reason))
    }
  })
}

// A harness for a harness-list entry. No mode is forced: permission requests
// are approved by the client (./client.ts), which is what moi's trust model
// asks for, and works for any agent whatever its mode ids are.
export function configuredAcpHarness(harness: AcpHarnessType, config: AcpHarnessConfig): Harness {
  const executable = () => findCommand(config.command)
  return createAcpHarness({
    overrides: { name: config.name, iconUrl: config.icon || undefined },
    executable,
    unavailableReason: `${config.name} is not installed: \`${config.command}\` was not found on PATH`,
    config: {
      id: harness,
      provider: 'acp',
      async spawn(ctx) {
        const command = executable()
        if (!command) throw new Error(`${config.command} not found on PATH`)
        // Values from `moi harnesses add` live in the secret store.
        const env = { ...config.env, ...(await getHarnessSecretEnv(config.id)) }
        return {
          name: harness,
          command,
          args: config.args,
          workspacePath: ctx.workspacePath,
          ...(Object.keys(env).length ? { env } : {}),
          ...(config.auth ? { authMethod: config.auth } : {})
        }
      }
    }
  })
}
