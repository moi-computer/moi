import { useEffect } from 'react'
import { IconArrowUpRight } from '@tabler/icons-react'
import type { LoginHarnessType } from '@/lib/harnesses'
import { cn } from '@/client/lib/cn'
import { SetupError, SetupHeader } from '@/client/components/shared/setup-screen'
import { Button, buttonVariants } from '@/client/components/ui/button'
import { Spinner } from '@/client/components/ui/spinner'
import { harnessPresentation } from '@/client/lib/harness-presentation'
import { ClaudeLoginSteps } from './claude-login-steps'
import { CodexLoginSteps } from './codex-login-steps'
import { useHarnessLogin } from './use-harness-login'
import { useRetryHarnessStatus } from './api'

type HarnessLoginPanelProps = {
  harness: LoginHarnessType
  onConnected: () => void
}

export function HarnessLoginPanel({ harness, onConnected }: HarnessLoginPanelProps) {
  const {
    auth,
    needsInstall,
    install,
    installing,
    code,
    setCode,
    manualLogin,
    setManualLogin,
    pending,
    opening,
    waitingForBrowser,
    connected,
    action,
    checkError,
    failure
  } = useHarnessLogin(harness)
  const retry = useRetryHarnessStatus()
  const { label: name, iconUrl } = harnessPresentation(harness, auth.data)
  useEffect(() => {
    if (connected) onConnected()
  }, [connected, onConnected])
  if (auth.isPending || opening || connected) {
    return (
      <div className="flex items-center justify-center">
        <Spinner className="size-6 text-muted-foreground" stroke={1.5} />
      </div>
    )
  }

  function renderContent() {
    if (needsInstall || installing) {
      return (
        <>
          <p className="text-sm text-muted-foreground">
            {name} isn’t installed on your computer yet. Install it, then log in to get started.
          </p>
          <Button
            className="mt-6 self-center"
            disabled={installing}
            onClick={() => install.mutate()}
          >
            {installing ? 'Installing…' : `Install ${name}`}
          </Button>
          {install.error && <SetupError className="mt-6">{install.error.message}</SetupError>}
        </>
      )
    }
    if (checkError) {
      return (
        <SetupError retrying={auth.isFetching || retry.isPending} onRetry={() => retry.mutate()}>
          Couldn’t check whether you’re logged in
        </SetupError>
      )
    }
    if (!pending) {
      return (
        <SetupError retrying={action.isPending} onRetry={() => action.mutate('start')}>
          {failure ?? 'Sign-in did not complete'}
        </SetupError>
      )
    }
    if (pending.userCode) {
      return <CodexLoginSteps key={pending.id} code={pending.userCode} url={pending.url} />
    }
    if (pending.codeUrl && !waitingForBrowser) {
      return (
        <ClaudeLoginSteps
          url={manualLogin ? pending.codeUrl : pending.url}
          code={code}
          onCodeChange={setCode}
          submitting={action.isPending}
          onSubmit={() => action.mutate('submit')}
        />
      )
    }
    return (
      <>
        <p role="status" className="text-sm text-muted-foreground">
          Log in in your browser, then come back to Moi
        </p>
        <a
          className={cn(buttonVariants({ variant: 'secondary' }), 'mt-6')}
          href={pending.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          Connect {name}
          <IconArrowUpRight data-icon="inline-end" stroke={1.5} aria-hidden="true" />
        </a>
        {waitingForBrowser && pending.codeUrl && (
          <Button variant="ghost" onClick={() => setManualLogin(true)} className="mt-6">
            Having trouble logging in?
          </Button>
        )}
      </>
    )
  }

  return (
    <SetupHeader title={`Set up ${name}`} iconUrl={iconUrl}>
      <section
        className={cn(
          '@container flex w-full flex-col items-center',
          !pending?.userCode && 'max-w-xs'
        )}
        aria-label={name}
      >
        {renderContent()}
        {pending && action.error && (
          <SetupError className="mt-6">{action.error.message}</SetupError>
        )}
      </section>
    </SetupHeader>
  )
}
