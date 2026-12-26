import { useEffect, useId } from 'react'
import type { LoginHarnessType } from '@/lib/harnesses'
import type { HarnessLogin } from '@/lib/types'
import { cn } from '@/client/lib/cn'
import { SetupError, SetupHeader } from '@/client/components/shared/setup-screen'
import { Button, buttonVariants } from '@/client/components/ui/button'
import { Textarea } from '@/client/components/ui/textarea'
import { Spinner } from '@/client/components/ui/spinner'
import { harnessPresentation } from '@/client/lib/harness-presentation'
import { LoginSteps, LoginStep } from './login-steps'
import { DeviceLoginSteps } from './device-login-steps'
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
    if (pending) {
      return (
        <PendingLoginState
          name={name}
          pending={pending}
          manualLogin={manualLogin}
          waitingForBrowser={waitingForBrowser}
          onManualLogin={() => setManualLogin(true)}
          code={code}
          onCodeChange={setCode}
          submitting={action.isPending}
          onSubmit={() => action.mutate('submit')}
        />
      )
    }
    return (
      <SetupError retrying={action.isPending} onRetry={() => action.mutate('start')}>
        {failure ?? 'Sign-in did not complete'}
      </SetupError>
    )
  }

  return (
    <SetupHeader title={`Set up ${name}`} iconUrl={iconUrl}>
      <section className="flex w-full max-w-xs flex-col items-center" aria-label={name}>
        {renderContent()}
        {pending && action.error && (
          <SetupError className="mt-6">{action.error.message}</SetupError>
        )}
      </section>
    </SetupHeader>
  )
}

type PendingLoginStateProps = {
  name: string
  pending: HarnessLogin
  manualLogin: boolean
  waitingForBrowser: boolean
  onManualLogin: () => void
  code: string
  onCodeChange: (code: string) => void
  submitting: boolean
  onSubmit: () => void
}

function PendingLoginState({
  name,
  pending,
  manualLogin,
  waitingForBrowser,
  onManualLogin,
  code,
  onCodeChange,
  submitting,
  onSubmit
}: PendingLoginStateProps) {
  if (pending.userCode) {
    return <DeviceLoginSteps code={pending.userCode} url={pending.url} />
  }

  const showCodeForm = Boolean(pending.codeUrl && !waitingForBrowser)

  let url = pending.url
  if (manualLogin) url = pending.codeUrl ?? pending.url

  if (showCodeForm) {
    return (
      <LoginSteps>
        <LoginStep number={1}>
          <p>Log in to {name} to get your authorization code</p>
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({ variant: 'secondary' })}
          >
            Open {name}
          </a>
        </LoginStep>
        <LoginStep number={2}>
          <LoginCodeForm
            code={code}
            onCodeChange={onCodeChange}
            submitting={submitting}
            onSubmit={onSubmit}
          />
        </LoginStep>
      </LoginSteps>
    )
  }

  return (
    <>
      <p role="status" className="text-sm text-muted-foreground">
        Log in in your browser, then come back to Moi
      </p>
      <a
        className={cn(buttonVariants({ variant: 'secondary' }), 'mt-6')}
        href={url}
        target="_blank"
        rel="noopener noreferrer"
      >
        Open {name}
      </a>
      {waitingForBrowser && pending.codeUrl && (
        <Button variant="ghost" onClick={onManualLogin} className="mt-6">
          Having trouble logging in?
        </Button>
      )}
    </>
  )
}

type LoginCodeFormProps = {
  code: string
  onCodeChange: (code: string) => void
  submitting: boolean
  onSubmit: () => void
}

function LoginCodeForm({ code, onCodeChange, submitting, onSubmit }: LoginCodeFormProps) {
  const inputId = useId()

  return (
    <form
      className="flex w-full flex-col gap-3"
      onSubmit={event => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <label htmlFor={inputId} className="text-sm">
        Paste the code here:
      </label>
      <Textarea
        id={inputId}
        aria-label="Authorization code"
        rows={3}
        className="field-sizing-fixed resize-none"
        value={code}
        onChange={event => onCodeChange(event.target.value)}
        autoComplete="off"
        spellCheck={false}
      />
      <Button type="submit" disabled={!code.trim() || submitting}>
        {submitting ? 'Connecting…' : 'Continue'}
      </Button>
    </form>
  )
}
