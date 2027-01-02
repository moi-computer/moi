import { useState } from 'react'
import { ScreenShell } from '@/client/components/shared/screen-shell'
import { SetupSkipButton } from '@/client/components/shared/setup-screen'
import { IdeaOptions } from '@/client/features/onboarding/starting-point'
import { onboardingIdeas } from './onboarding-ideas'

export function OnboardingPreviewPage() {
  const [selectedIdeaId, setSelectedIdeaId] = useState<string>()
  return (
    <main className="flex h-dvh flex-col overflow-hidden">
      <ScreenShell>
        <IdeaOptions
          ideas={onboardingIdeas}
          selectedIdeaId={selectedIdeaId}
          onSelect={setSelectedIdeaId}
          footer={
            <SetupSkipButton onClick={() => setSelectedIdeaId(undefined)}>
              {selectedIdeaId ? 'Reset preview' : undefined}
            </SetupSkipButton>
          }
        />
      </ScreenShell>
    </main>
  )
}
