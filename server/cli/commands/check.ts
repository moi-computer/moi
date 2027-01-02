import { defineCommand } from 'citty'
import { existsSync } from 'node:fs'
import { join, resolve } from 'path'
import { getAppConfig } from '../../app-config'
import { controlFailureMessage, probeControlServer } from '../../control-client'
import { canUseDataDir } from '../../data-dir'
import { queryServerInfo } from '../../service'
import { resolveWorkspace } from '../../skills/version'
import { appletOnlyArg, readAppletSelector } from '../applet-selector'
import { sendControl } from '../control'
import pc from '../pc'
import { runLinkedWorkspaceCommand } from '../remote-operations'

export const check = defineCommand({
  meta: { name: 'check', description: 'Run applet checks' },
  args: {
    dir: {
      type: 'positional',
      default: '.',
      description: 'Workspace directory (default: current)'
    },
    only: appletOnlyArg
  },
  async run({ args }) {
    const only = readAppletSelector(args.only)
    const path = resolve(args.dir)
    const server = await probeControlServer()
    const target =
      server.status === 'running' ? (await queryServerInfo(5000, path))?.checkTarget : undefined
    if (server.status === 'running' && !target) {
      console.error('The running Moi server did not confirm check support. Update and restart Moi.')
      process.exit(1)
    }
    if (typeof target === 'object') {
      if (
        !(await runLinkedWorkspaceCommand('check', only ? ['--only', only] : [], target.linkedRoot))
      ) {
        console.error('Could not resolve the linked workspace')
        process.exit(1)
      }
      return
    }
    if (target === 'server') {
      return sendControl(path, { type: 'check', path, only }, result => {
        if (typeof result.fileCount !== 'number' || typeof result.diagnostics !== 'string') {
          console.error('Invalid response from the Moi check worker')
          process.exit(1)
        }
        printCheck(result.fileCount, result.diagnostics, only)
      })
    }
    if (
      server.status === 'unreachable' ||
      !canUseDataDir() ||
      process.env.MOI_SERVER ||
      getAppConfig().agentLauncher
    ) {
      console.error(
        server.status === 'running'
          ? 'Open this workspace in Moi before running a managed check'
          : controlFailureMessage(server)
      )
      process.exit(1)
    }
    const { root } = await resolveWorkspace(path)
    if (!existsSync(join(root, '.moi'))) {
      console.error('\n' + pc.red('✗') + ` No Moi workspace found at ${root}\n`)
      process.exit(1)
    }
    const { checkApplets } = await import('../../applets/typecheck')
    const result = await checkApplets(root, only)
    printCheck(result.fileCount, result.diagnostics, only)
  }
})

function printCheck(fileCount: number, diagnostics: string, only?: string) {
  if (only?.includes('/') && fileCount === 0) {
    console.error('\n' + pc.red('✗') + ` Applet "${only}" not found.\n`)
    process.exit(1)
  }

  if (diagnostics) {
    console.error('\n' + pc.red('✗') + ' Applet check failed: TypeScript\n')
    console.error(diagnostics)
    process.exit(1)
  }

  if (fileCount === 0) {
    const scope = only ? `.moi/${only}` : '.moi/widgets or .moi/views'
    console.log('\n' + pc.green('✓') + ` No applet source files found in ${scope}\n`)
    return
  }

  const suffix = only ? ` (${only})` : ''
  console.log(
    '\n' +
      pc.green('✓') +
      ` Applet checks passed: TypeScript · ${fileCount} file${fileCount === 1 ? '' : 's'}${suffix}\n`
  )
}
