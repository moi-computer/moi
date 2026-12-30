import { LOGIN_HARNESSES, type HarnessType, type LoginHarnessType } from '@/lib/harnesses'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Router, useLocation } from 'wouter'
import { memoryLocation } from 'wouter/memory-location'

import { loadStartup } from '@/client/api/app-config'
import { Button } from '@/client/components/ui/button'
import { Input } from '@/client/components/ui/input'
import { Tabs, TabsList, TabsTrigger } from '@/client/components/ui/tabs'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle
} from '@/client/components/ui/dialog'
import { TooltipProvider } from '@/client/components/ui/tooltip'
import { Toaster } from '@/client/components/ui/toast'
import {
  WorkspaceLoadingState,
  WorkspaceFallbackScreen
} from '@/client/features/workspace/workspace-fallback-screen'
import { WorkspaceLayoutContext } from '@/client/features/workspace/workspace-layout-context'
import { createDefaultWorkspaceLayout } from '@/lib/workspace-layout'
import { HarnessSetup } from '@/client/features/harness/harness-setup'
import { useWorkspaceReadiness } from '@/client/features/workspace/setup/use-workspace-readiness'
import { WorkspaceWelcome } from '@/client/features/workspace/setup/workspace-welcome'
import type { AppEnvironment } from '@/lib/types'
import { harnessLabel } from '@/client/lib/harness-presentation'
import { useHarnessIconUrl, useHarnessStatuses } from '@/client/features/harness/api'
import {
  createOnboardingMocks,
  isInstallScenario,
  MOCK_SIGN_IN_URL,
  MOCK_CODE_SIGN_IN_URL,
  PREVIEW_WORKSPACE_ID,
  ONBOARDING_SCENARIOS
} from './workspace-onboarding-mocks'
import type { OnboardingScenario } from './workspace-onboarding-mocks'

const screenLabels: Record<OnboardingScenario, string> = {
  picker: 'Choose agent',
  install: 'Install',
  'install-error': 'Install failed',
  login: 'Log in',
  'login-error': 'Login failed',
  'check-error': 'Status error',
  unavailable: 'Unavailable',
  welcome: 'Welcome',
  'missing-folder': 'Folder missing',
  loading: 'Loading'
}

type WorkspaceOnboardingPreviewProps = {
  mocks: ReturnType<typeof createOnboardingMocks>
  client: QueryClient
  environment: AppEnvironment
  harness: LoginHarnessType
  scenario: OnboardingScenario
}

function WorkspaceOnboardingPreview({
  mocks,
  client,
  environment,
  harness,
  scenario
}: WorkspaceOnboardingPreviewProps) {
  const [provider, setProvider] = useState<'browser' | 'code' | 'closed'>('closed')
  const [connected, setConnected] = useState<HarnessType>()
  const [deviceCode, setDeviceCode] = useState('')
  const [layout, setLayout] = useState(createDefaultWorkspaceLayout)
  const { data: statuses } = useHarnessStatuses()
  const pending = LOGIN_HARNESSES.find(id => statuses?.[id]?.login?.state === 'pending')
  const activeHarness = connected ?? pending ?? harness
  const harnessIconUrl = useHarnessIconUrl(activeHarness)
  const screen = connected ? 'welcome' : pending ? 'login' : scenario

  function restart(next: Record<string, string>) {
    const params = new URLSearchParams({
      environment,
      harness: pending ?? harness,
      scenario: screen,
      ...next
    })
    window.location.assign(`?${params}${location.hash}`)
  }

  return (
    <div
      className="flex h-dvh flex-col bg-background text-foreground"
      onClickCapture={event => {
        const link = (event.target as Element).closest('a')
        if (link?.href === MOCK_SIGN_IN_URL || link?.href === MOCK_CODE_SIGN_IN_URL) {
          event.preventDefault()
          setProvider(link.href === MOCK_CODE_SIGN_IN_URL ? 'code' : 'browser')
        }
      }}
    >
      <header className="flex shrink-0 flex-col gap-2 border-b border-border p-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Tabs
            value={environment}
            onValueChange={value =>
              restart({
                environment: String(value),
                scenario: value === 'cloud' && isInstallScenario(screen) ? 'login' : screen
              })
            }
          >
            <TabsList aria-label="Environment">
              <TabsTrigger value="local">Local</TabsTrigger>
              <TabsTrigger value="cloud">Cloud</TabsTrigger>
            </TabsList>
          </Tabs>
          <Tabs value={activeHarness} onValueChange={value => restart({ harness: String(value) })}>
            <TabsList aria-label="Agent">
              {LOGIN_HARNESSES.map(value => (
                <TabsTrigger key={value} value={value}>
                  {harnessLabel(value)}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Screen">
          {ONBOARDING_SCENARIOS.map(value => (
            <Button
              key={value}
              size="sm"
              className="px-2"
              aria-pressed={screen === value}
              variant={screen === value ? 'default' : 'secondary'}
              onClick={() =>
                restart({
                  scenario: value,
                  environment: isInstallScenario(value) ? 'local' : environment
                })
              }
            >
              {screenLabels[value]}
            </Button>
          ))}
        </div>
      </header>
      <WorkspaceLayoutContext
        value={{
          workspaceId: PREVIEW_WORKSPACE_ID,
          layout,
          setLayout: update => setLayout(current => ({ ...current, ...update })),
          name: 'My workspace',
          cwd: null,
          harness,
          apiBase: '/api/workspaces/test',
          isRemote: false,
          isLoading: false
        }}
      >
        <main className="flex min-h-0 flex-1 overflow-y-auto bg-muted">
          {screen === 'welcome' ? (
            <WorkspaceFallbackScreen showPanel>
              <WorkspaceWelcome name="My workspace" fallbackIconUrl={harnessIconUrl} />
            </WorkspaceFallbackScreen>
          ) : screen === 'loading' ? (
            <WorkspaceFallbackScreen>
              <WorkspaceLoadingState />
            </WorkspaceFallbackScreen>
          ) : screen === 'missing-folder' || screen === 'unavailable' ? (
            <RecoveryPreview />
          ) : (
            <WorkspaceFallbackScreen showPanel>
              <HarnessSetup
                preselectedHarness={scenario === 'picker' ? undefined : harness}
                onComplete={setConnected}
                onSkip={() => restart({ scenario: 'welcome' })}
              />
            </WorkspaceFallbackScreen>
          )}
        </main>
      </WorkspaceLayoutContext>
      <Dialog open={provider !== 'closed'} onOpenChange={open => !open && setProvider('closed')}>
        <DialogContent>
          <DialogTitle>Mock sign-in page</DialogTitle>
          <DialogDescription>
            This simulates the agent’s browser sign-in. No credentials are needed.
          </DialogDescription>
          {provider === 'code' ? (
            <>
              <p className="text-sm">
                Copy this authorization code, close this dialog, and submit it in the login screen:
              </p>
              <code>MOCK-AUTH-CODE</code>
              <Button onClick={() => setProvider('closed')}>Back to Moi</Button>
            </>
          ) : (
            <>
              {environment === 'cloud' && (
                <Input
                  aria-label="Device code"
                  placeholder="Paste MOCK-1234"
                  value={deviceCode}
                  onChange={event => setDeviceCode(event.target.value)}
                />
              )}
              <Button
                disabled={environment === 'cloud' && deviceCode !== 'MOCK-1234'}
                onClick={() => {
                  mocks.complete()
                  void client.invalidateQueries()
                  setProvider('closed')
                }}
              >
                Authorize
              </Button>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}

function RecoveryPreview() {
  const [path] = useLocation()
  const { content, showPanel, ready } = useWorkspaceReadiness()
  if (ready)
    return (
      <WorkspaceFallbackScreen showPanel>
        <WorkspaceWelcome name="My workspace" />
      </WorkspaceFallbackScreen>
    )
  return path === '/' ? (
    <div
      role="status"
      className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground"
    >
      Workspace removed
    </div>
  ) : (
    <WorkspaceFallbackScreen showPanel={showPanel}>{content}</WorkspaceFallbackScreen>
  )
}

export async function mountWorkspaceOnboardingPreview(element: HTMLElement) {
  const params = new URLSearchParams(location.search)
  const harness = params.get('harness') === 'codex' ? 'codex' : 'claude-code'
  const scenario = ONBOARDING_SCENARIOS.find(value => value === params.get('scenario')) ?? 'picker'
  const environment =
    params.get('environment') === 'cloud' && !isInstallScenario(scenario) ? 'cloud' : 'local'
  const mocks = createOnboardingMocks(environment, harness, scenario)
  // Scoped to this separate document. No fallback to the real fetch or socket.
  window.fetch = Object.assign(mocks.request, { preconnect: fetch.preconnect })
  Object.defineProperty(window, 'WebSocket', {
    value: class extends EventTarget {
      static OPEN = 1
      readyState = 0
      send() {}
      close() {}
    }
  })
  await loadStartup()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const locationHook = memoryLocation({
    path: `/workspace/${PREVIEW_WORKSPACE_ID}`
  })
  createRoot(element).render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <Router hook={locationHook.hook}>
          <WorkspaceOnboardingPreview
            mocks={mocks}
            client={client}
            environment={environment}
            harness={harness}
            scenario={scenario}
          />
        </Router>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  )
}
