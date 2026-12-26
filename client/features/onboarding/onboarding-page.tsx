import { useState } from 'react'
import { Redirect } from 'wouter'
import { homePath } from '@/client/api/app-config'
import { useSaveAppSettings } from '@/client/features/app-settings/api'
import { isLoginHarness, type LoginHarnessType } from '@/lib/harnesses'
import { useOnboardingSettings, useStartFromScratch } from './api'
import { SetupStatus } from '@/client/components/shared/setup-screen'
import { HarnessSetup } from '../harness/harness-setup'
import { WorkspaceSetup } from './workspace-setup'

export function OnboardingPage() {
  const onboarding = useOnboardingSettings()
  const save = useSaveAppSettings()
  const startFromScratch = useStartFromScratch(finish)
  const [destination, setDestination] = useState(homePath)
  const [harness, setHarness] = useState<LoginHarnessType>()
  if (onboarding.loading) return <SetupStatus />
  if (!onboarding.showOnboarding) return <Redirect to={destination} replace />

  function finish(workspaceId?: string) {
    setDestination(workspaceId ? `/workspace/${workspaceId}/overview` : homePath())
    save.mutate({ showOnboarding: false })
  }
  if (!harness)
    return (
      <HarnessSetup
        onComplete={selected => {
          if (isLoginHarness(selected)) setHarness(selected)
          else startFromScratch.mutate(selected)
        }}
        onSkip={() => finish()}
        pending={save.isPending || startFromScratch.isPending}
        error={save.error ?? startFromScratch.error ?? undefined}
        onRetry={() => {
          if (startFromScratch.variables) startFromScratch.mutate(startFromScratch.variables)
          else finish()
        }}
      />
    )
  return (
    <WorkspaceSetup
      harness={harness}
      onFinish={finish}
      finishing={save.isPending}
      finishError={save.error?.message}
    />
  )
}
