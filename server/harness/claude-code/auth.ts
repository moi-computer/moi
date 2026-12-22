import { stripVTControlCharacters } from 'node:util'
import { getAppConfig } from '../../app-config'
import type { HarnessLoginAttempt } from '../types'
import { homedir, tmpdir } from 'node:os'
import { mkdtemp, chmod, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { openBrowser } from '../../open-browser'
import type { HarnessAvailability } from '@/lib/types'

import { agentCommand } from '../../agent-launcher'
import { resolveWorkspaceEnv } from '../../workspaces/env'
import { findHarnessExecutable } from '../executable'

function signedOut(reason: string): HarnessAvailability {
  return { status: 'login-required', reason }
}

function unavailable(reason: string): HarnessAvailability {
  return { status: 'unavailable', reason }
}

type ClaudeAuthProbeResult = {
  exitCode: number
  timedOut: boolean
  output?: string
}

const CLAUDE_AUTH_UNAVAILABLE = 'Could not check the Claude login status'

function canLogoutClaude(output?: string): boolean {
  if (!output) return false
  try {
    return JSON.parse(output)?.authMethod === 'claude.ai'
  } catch {
    return false
  }
}

export function claudeAuthReadiness(result: ClaudeAuthProbeResult): HarnessAvailability {
  if (result.timedOut) return unavailable(CLAUDE_AUTH_UNAVAILABLE)
  if (result.exitCode === 1) return signedOut('Claude is signed out. Sign in to send messages')
  if (result.exitCode !== 0) return unavailable(CLAUDE_AUTH_UNAVAILABLE)
  return canLogoutClaude(result.output)
    ? { status: 'available', canLogout: true }
    : { status: 'available' }
}

// Claude Code documents exit 0 as logged in and exit 1 as logged out. Run the
// probe with the same workspace env as the actual Agent SDK subprocess so
// API-key and enterprise provider configuration match the eventual send.
export async function getClaudeAuthReadiness(workspacePath?: string): Promise<HarnessAvailability> {
  const executable = findHarnessExecutable('claude-code')
  if (!executable)
    return { status: 'unavailable', code: 'not-installed', reason: 'Claude is not installed' }

  const workspaceEnv = workspacePath ? await resolveWorkspaceEnv(workspacePath) : {}
  const proc = Bun.spawn(agentCommand([executable, 'auth', 'status']), {
    cwd: workspacePath ?? homedir(),
    env: { ...process.env, ...workspaceEnv },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore'
  })
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    proc.kill()
  }, 5_000)
  try {
    const [exitCode, output] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
    return claudeAuthReadiness({ exitCode, timedOut, output })
  } finally {
    clearTimeout(timeout)
  }
}

// Read an OAuth URL from CLI output or the captured browser invocation.
export function claudeLoginUrl(output: string): string | undefined {
  const text = stripVTControlCharacters(output)
  return text.match(/https:\/\/[^\s]+(?=\s)/g)?.find(value => {
    try {
      return /(^|\.)claude\.(ai|com)$/.test(new URL(value).hostname)
    } catch {
      return false
    }
  })
}

export async function startClaudeLogin(): Promise<HarnessLoginAttempt> {
  const executable = findHarnessExecutable('claude-code')
  if (!executable) throw new Error('Claude is not installed')
  const local = getAppConfig().environment === 'local'
  const captureDir = local ? await mkdtemp(join(tmpdir(), 'moi-claude-login-')) : undefined
  let processExit: Promise<number> | undefined
  try {
    const capturePath = captureDir ? join(captureDir, 'url') : undefined
    const windows = process.platform === 'win32'
    const browser = captureDir ? join(captureDir, windows ? 'browser.cmd' : 'browser') : 'true'
    if (captureDir) {
      // Capture the exact callback URL the CLI opens; its printed URL is code-only.
      await Bun.write(
        browser,
        windows
          ? [
              '@echo off',
              'setlocal DisableDelayedExpansion',
              'set "MOI_LOGIN_URL=%~1"',
              'powershell.exe -NoProfile -NonInteractive -Command "[IO.File]::WriteAllText($env:MOI_LOGIN_URL_FILE, $env:MOI_LOGIN_URL + [Environment]::NewLine)"',
              ''
            ].join('\r\n')
          : `#!/bin/sh\nprintf '%s\\n' "$1" > "$MOI_LOGIN_URL_FILE"\n`
      )
      if (!windows) await chmod(browser, 0o700)
    }
    const proc = Bun.spawn(agentCommand([executable, 'auth', 'login']), {
      cwd: homedir(),
      env: { ...process.env, BROWSER: browser, MOI_LOGIN_URL_FILE: capturePath },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'ignore'
    })
    processExit = proc.exited
    const completed = processExit.then(async code => {
      // Windows can still be executing the batch helper after it writes the URL.
      if (captureDir) await rm(captureDir, { recursive: true, force: true })
      if (code !== 0) throw new Error('Claude sign-in failed or expired. Try again')
    })
    // The process can fail before its URL is available.
    void completed.catch(() => {})
    const timeout = setTimeout(() => proc.kill(), 30_000)
    try {
      let output = ''
      const decoder = new TextDecoder()
      const reader = proc.stdout.getReader()
      let url: string | undefined
      while (!url) {
        const chunk = await reader.read()
        if (chunk.done)
          throw new Error('Claude did not return a sign-in link. Update Claude and try again')
        output += decoder.decode(chunk.value, { stream: true })
        if (output.length > 65_536) throw new Error('Could not read the Claude sign-in link')
        url = claudeLoginUrl(output)
      }
      reader.releaseLock()
      // Drain subsequent CLI output without storing authorization codes or tokens.
      void proc.stdout.pipeTo(new WritableStream({ write() {} })).catch(() => {})
      const codeUrl = url
      if (capturePath) {
        let callbackUrl: string | undefined
        while (!callbackUrl) {
          if (proc.exitCode !== null)
            throw new Error('Claude did not open a local sign-in link. Try again')
          // Bun.file caches a missing file; the browser helper may write it later.
          const file = Bun.file(capturePath)
          if (await file.exists()) callbackUrl = claudeLoginUrl(await file.text())
          if (!callbackUrl) await Bun.sleep(50)
        }
        url = callbackUrl
        void openBrowser(url)
      }
      const state = new URL(codeUrl).searchParams.get('state')
      return {
        id: crypto.randomUUID(),
        url,
        codeUrl,
        completed,
        cancel: () => {
          proc.kill()
        },
        submitCode: async code => {
          const input = code.trim()
          const match = /^[^#\s]+#([^#\s]+)$/.exec(input)
          // For opaque links only the CLI can check the pasted state.
          if (!match || (state !== null && match[1] !== state)) {
            throw new Error('Copy the full code from this sign-in attempt and try again')
          }
          if (proc.exitCode !== null) throw new Error('Sign-in expired. Start again')
          proc.stdin.write(input + '\n')
          await proc.stdin.flush()
        }
      }
    } catch (error) {
      proc.kill()
      throw error
    } finally {
      clearTimeout(timeout)
    }
  } finally {
    if (captureDir && !processExit) await rm(captureDir, { recursive: true, force: true })
  }
}
