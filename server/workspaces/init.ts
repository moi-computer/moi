import { loadWorkspaceFileConfig } from './layout'
// The one place that knows how to turn a directory into a Moi workspace:
// bundled skills + the `.moi/` scaffold, with the skills location keyed on the
// agent backend. `moi init`, `moi openclaw init`, and the HTTP API (UI import /
// create) all provision through here, so a workspace set up from the UI is
// indistinguishable from one set up via the CLI.
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

import type { HarnessType } from '@/lib/harnesses'

import { harnessFor } from '../harness/registry'
import { createDependencyInstallLogPath, scaffoldMoiDir } from './scaffold'
import { installWorkspaceSkills } from '../skills/workspace'

// Where each backend loads skills from — the harness owns the answer
// (Claude Code: `.claude/skills/`; OpenClaw: `<workspace>/skills/`; Codex:
// `.agents/skills/` per the Agent Skills standard). Unassigned workspaces use the shared skill.
export function skillsDirFor(workspaceRoot: string, harness?: HarnessType): string {
  const dir = harness && harnessFor(harness).skillsDir?.(workspaceRoot)
  return dir ?? join(workspaceRoot, '.agents', 'skills')
}

export type ProvisionResult = {
  // Where the skills were installed (backend-dependent, see skillsDirFor).
  skillsDir: string
} & (
  | { scaffold: 'skipped' | 'exists'; installLogPath?: never }
  // Dependency installation is running or finished with this exit code.
  | { scaffold: 'installing' | number; installLogPath: string }
)

// Lay down everything a workspace needs: reset Claude/Codex's shared skill
// (or copy skills to other backends' own destinations), and bootstrap `.moi/`.
// Re-running refreshes skills and leaves an existing `.moi/` untouched.
// Registration in the workspace registry is a separate, caller-owned step.
export async function provisionWorkspace(
  workspaceRoot: string,
  harness?: HarnessType
): Promise<ProvisionResult> {
  const skillsDir = skillsDirFor(workspaceRoot, harness)
  await mkdir(workspaceRoot, { recursive: true })
  const config = await loadWorkspaceFileConfig(workspaceRoot)
  await installWorkspaceSkills(workspaceRoot, harness)
  if (config.remote) return { skillsDir, scaffold: 'skipped' }
  const installLogPath = createDependencyInstallLogPath()
  const scaffold = await scaffoldMoiDir(workspaceRoot, undefined, undefined, installLogPath)
  if (scaffold === 'exists') return { skillsDir, scaffold }
  return { skillsDir, scaffold, installLogPath }
}
