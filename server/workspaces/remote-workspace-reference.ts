import {
  parseRemoteWorkspaceTarget,
  sameRemoteWorkspace,
  type RemoteWorkspaceTarget
} from '@/lib/workspace-config'
import type { HarnessType } from '@/lib/harnesses'
import { provisionWorkspace } from './init'
import { getLayoutPath, initializeRemoteWorkspaceConfig, loadWorkspaceFileConfig } from './layout'
import { registerRemoteWorkspace } from './registry'

export function createRemoteWorkspaceReference(
  target: RemoteWorkspaceTarget,
  { path: requestedPath, harness }: { path?: string; harness?: HarnessType } = {}
) {
  const remote = parseRemoteWorkspaceTarget(target)
  return registerRemoteWorkspace(remote, requestedPath, harness, async path => {
    if (await Bun.file(getLayoutPath(path)).exists()) {
      const config = await loadWorkspaceFileConfig(path)
      if (!sameRemoteWorkspace(config.remote, remote))
        throw new Error('This folder already has a different workspace configuration')
    } else await initializeRemoteWorkspaceConfig(path, remote)
    await provisionWorkspace(path, harness)
  })
}
