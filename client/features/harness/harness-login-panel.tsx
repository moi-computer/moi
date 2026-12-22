import { useEffect, useId, type ReactNode } from 'react'
import { IconArrowRight } from '@tabler/icons-react'
import type { HarnessLogin } from '@/lib/types'
import { cn } from '@/client/lib/cn'
import { Button, buttonVariants } from '@/client/components/ui/button'
import { Textarea } from '@/client/components/ui/textarea'
import { Spinner } from '@/client/components/ui/spinner'
import { harnessPresentation } from '@/client/lib/harness-presentation'
import { LoginSteps, LoginStep } from './login-steps'
import { DeviceLoginSteps } from './device-login-steps'
import { useHarnessLogin } from './use-harness-login'
import { useRetryHarnessStatus, type LoginHarnessType } from './api'

type HarnessLoginPanelProps = {
  harness: LoginHarnessType
  onConnected: () => void
  connectedContent?: ReactNode
  autoStart?: boolean
}

export function HarnessLoginPanel({
  harness,
  onConnected,
  connectedContent,
  autoStart = false
}: HarnessLoginPanelProps) {
  const {
    auth,
    needsInstall,
    installing,
    code,
    setCode,
    manualLogin,
    setManualLogin,
    pending,
    starting,
    opening,
    waitingForBrowser,
    connected,
    action,
    checkError,
    failure
  } = useHarnessLogin(harness, autoStart)
  const retry = useRetryHarnessStatus()
  const { label: name, iconUrl } = harnessPresentation(harness, auth.data)
  useEffect(() => {
    if (connected) onConnected()
  }, [connected, onConnected])
  if (auth.isPending || opening || (connected && !connectedContent)) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <Spinner className="size-6 text-muted-foreground" stroke={1.5} />
      </div>
    )
  }

  function renderContent() {
    if (checkError && !needsInstall && !installing) {
      return (
        <LoginCheckError
          retrying={auth.isFetching || retry.isPending}
          onRetry={() => retry.mutate()}
        />
      )
    }
    if (connected) return connectedContent
    if (pending && !installing) {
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
      <>
        <p className="mt-2 text-center text-sm text-muted-foreground">
          {needsInstall || installing
            ? `${name} isn’t installed on your computer yet. Install it, then log in to get started.`
            : 'Let’s log in and get your agent ready'}
        </p>
        <Button
          className="mt-6 self-center"
          disabled={installing || action.isPending || starting}
          onClick={() => action.mutate(needsInstall ? 'install' : 'start')}
        >
          {installing ? 'Installing…' : needsInstall ? `Install ${name}` : 'Log in'}
          {!needsInstall && !installing && <IconArrowRight stroke={1.75} data-icon="inline-end" />}
        </Button>
      </>
    )
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col items-center justify-center p-6 text-center">
      <img src={iconUrl} alt="" className="mb-4 size-10" />
      <h1 className="text-center text-xl font-medium">Set up {name}</h1>
      <section className="flex w-full max-w-xs flex-col items-center" aria-label={name}>
        {renderContent()}
        {failure && (
          <p role="alert" className="mt-6 text-sm text-destructive">
            {failure}
          </p>
        )}
      </section>
    </div>
  )
}

type LoginCheckErrorProps = {
  retrying: boolean
  onRetry: () => void
}

function LoginCheckError({ retrying, onRetry }: LoginCheckErrorProps) {
  return (
    <div role="alert" className="mt-6 flex flex-col items-start gap-2">
      <p>Couldn’t check whether you’re logged in</p>
      <Button variant="secondary" disabled={retrying} onClick={onRetry}>
        Try again
      </Button>
    </div>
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
    return <DeviceLoginSteps code={pending.userCode} url={pending.url} className="mt-6" />
  }

  const showCodeForm = Boolean(pending.codeUrl && !waitingForBrowser)

  let url = pending.url
  if (manualLogin) url = pending.codeUrl ?? pending.url

  if (showCodeForm) {
    return (
      <LoginSteps className="mt-6">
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
      <p role="status" className="mt-6 text-sm text-muted-foreground">
        Log in in your browser, then come back to Moi
      </p>
      <a
        className={cn(buttonVariants({ variant: 'secondary' }), 'mt-4')}
        href={url}
        target="_blank"
        rel="noopener noreferrer"
      >
        Open {name}
      </a>
      {waitingForBrowser && pending.codeUrl && (
        <Button variant="ghost" onClick={onManualLogin} className="mt-4">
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
