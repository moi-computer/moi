import type {
  AppEnvironment,
  HarnessAvailability,
  HarnessLoginState,
  WorkspaceHarness
} from '@/lib/types'
import { LOGIN_HARNESSES, type LoginHarnessType } from '@/lib/harnesses'

export const PREVIEW_WORKSPACE_ID = 'workspace-onboarding-preview'
export const MOCK_CODE_SIGN_IN_URL = 'https://example.invalid/moi-code-sign-in'
export const MOCK_SIGN_IN_URL = 'https://example.invalid/moi-sign-in'
export const ONBOARDING_SCENARIOS = [
  'picker',
  'install',
  'install-error',
  'login',
  'login-error',
  'check-error',
  'unavailable',
  'welcome',
  'missing-folder',
  'loading'
] as const
export type OnboardingScenario = (typeof ONBOARDING_SCENARIOS)[number]

export function isInstallScenario(scenario: OnboardingScenario) {
  return scenario === 'install' || scenario === 'install-error'
}

export function createOnboardingMocks(
  environment: AppEnvironment,
  initialHarness: LoginHarnessType,
  scenario: OnboardingScenario
) {
  let harness = initialHarness
  const signedOut = { status: 'login-required', reason: 'Sign in to continue' } as const
  let availability: HarnessAvailability = signedOut
  if (isInstallScenario(scenario))
    availability = {
      status: 'unavailable',
      code: 'not-installed',
      reason: 'Agent is not installed'
    }
  if (scenario === 'check-error' || scenario === 'unavailable')
    availability = { status: 'unavailable', reason: 'Couldn’t reach the agent on this device' }
  let failInstall = scenario === 'install-error'
  let failLogin = scenario === 'login-error'
  let login: HarnessLoginState | undefined
  const missingFolder = scenario === 'missing-folder'

  function complete() {
    availability = { status: 'available' }
    login = undefined
  }

  async function request(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = new URL(
      input instanceof Request ? input.url : String(input),
      'http://preview.invalid'
    )
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
    const path = url.pathname
    if (url.origin !== 'http://preview.invalid')
      throw new Error('Sandbox blocked an external request')
    if (path === '/api/startup' && method === 'GET') {
      return Response.json({
        config: { environment, demo: false, demoInstallUrl: '' }
      })
    }
    if (path === `/api/workspaces/${PREVIEW_WORKSPACE_ID}` && method === 'DELETE')
      return new Response(null, { status: 204 })
    if (path === `/api/workspaces/${PREVIEW_WORKSPACE_ID}/harness` && method === 'GET') {
      return Response.json({
        harness,
        availability,
        models: [],
        supportsStreaming: true,
        supportsArchiving: true,
        isFolderMissing: missingFolder
      } satisfies WorkspaceHarness)
    }
    if (path === '/api/harnesses/status' && method === 'GET') {
      if (
        url.searchParams.has('refresh') &&
        (scenario === 'check-error' || scenario === 'unavailable')
      )
        complete()
      return Response.json({
        'claude-code': { availability: signedOut },
        codex: { availability: signedOut },
        ...(environment === 'local' && {
          'acp:gemini': { name: 'Gemini CLI', availability: { status: 'available' } }
        }),
        [harness]: { availability, login }
      })
    }
    if (scenario === 'picker' && method === 'POST') {
      const selected = LOGIN_HARNESSES.find(id => path === `/api/harnesses/${id}/auth/login`)
      if (selected) harness = selected
    }
    const authPath = `/api/harnesses/${harness}/auth`
    if (path === `${authPath}/install` && method === 'POST') {
      if (environment !== 'local')
        return new Response('Installation is local only', { status: 400 })
      await new Promise(resolve => setTimeout(resolve, 2000))
      if (failInstall) {
        failInstall = false
        return new Response('Installation failed or timed out. Try again.', { status: 400 })
      }
      availability = signedOut
      return Response.json({ ok: true })
    }
    if (path === `${authPath}/login` && method === 'POST') {
      login = { state: 'starting' }
      await new Promise(resolve => setTimeout(resolve, 500))
      if (failLogin) {
        failLogin = false
        login = undefined
        return new Response('Sign-in failed or expired', { status: 500 })
      }
      login = {
        state: 'pending',
        id: 'mock-login',
        url:
          harness === 'claude-code' && environment === 'cloud'
            ? MOCK_CODE_SIGN_IN_URL
            : MOCK_SIGN_IN_URL,
        ...(harness === 'claude-code'
          ? { codeUrl: MOCK_CODE_SIGN_IN_URL }
          : environment === 'cloud'
            ? { userCode: 'MOCK-1234' }
            : {})
      }
      return Response.json(login)
    }
    if (path === `${authPath}/login/mock-login/code` && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as { code: string }
      if (body.code !== 'MOCK-AUTH-CODE')
        return new Response('Use MOCK-AUTH-CODE in this sandbox.', { status: 400 })
      complete()
      return new Response(null, { status: 204 })
    }
    throw new Error(`Sandbox blocked an unexpected request: ${method} ${path}`)
  }

  return { request, complete }
}
