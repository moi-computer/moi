import { useCallback, useState } from 'react'
import { SetupScreen, SetupSkipButton, SetupStatus } from '@/client/components/shared/setup-screen'
import { HarnessSelector } from './harness-selector'
import { HarnessLoginPanel } from './harness-login-panel'
import { useHarnessStatuses, useRetryHarnessStatus } from './api'
import { isLoginHarness, type HarnessType, type LoginHarnessType } from '@/lib/harnesses'

type HarnessSetupProps = {
  preselectedHarness?: LoginHarnessType
  onComplete: (harness: HarnessType) => void
  onSkip: () => void
  pending?: boolean
  error?: Error
  onRetry?: () => void
}

export function HarnessSetup({
  preselectedHarness,
  onComplete,
  onSkip,
  pending,
  error,
  onRetry
}: HarnessSetupProps) {
  const [harness, setHarness] = useState(preselectedHarness)
  const statuses = useHarnessStatuses()
  const retry = useRetryHarnessStatus()
  const onConnected = useCallback(() => {
    if (harness) onComplete(harness)
  }, [harness, onComplete])

  function select(next: HarnessType) {
    if (isLoginHarness(next)) setHarness(next)
    else onComplete(next)
  }

  function renderStep() {
    if (pending) return <SetupStatus />
    if (error) return <SetupStatus error={error} onRetry={onRetry} />
    if (!statuses.data)
      return <SetupStatus error={statuses.error ?? undefined} onRetry={() => retry.mutate()} />
    if (!harness) return <HarnessSelector statuses={statuses.data} onSelect={select} />
    return <HarnessLoginPanel harness={harness} onConnected={onConnected} />
  }

  const footer = <SetupSkipButton disabled={pending} onClick={onSkip} />
  return (
    <SetupScreen className={harness ? 'max-w-3xl' : 'max-w-4xl'} footer={footer}>
      {renderStep()}
    </SetupScreen>
  )
}
