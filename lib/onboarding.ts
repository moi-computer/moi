import type { LoginHarnessType } from '@/lib/harnesses'
import type { IdentityIconId } from './identity-icons'
import type { ColorTheme, FontTheme } from './themes'
import { z } from 'zod'

export const discoveryProgressSchema = z
  .object({
    message: z.string().trim().min(1).max(50)
  })
  .strict()

export type OnboardingAppletPlan = {
  name: string
  description: string
  features: string[]
}
export type OnboardingViewPlan = OnboardingAppletPlan & { icon: IdentityIconId }
export type OnboardingIdea = {
  id: string
  name: string
  icon: IdentityIconId
  theme: { font: FontTheme; color: Exclude<ColorTheme, 'default'> }
  description: string
  views: OnboardingViewPlan[]
  widgets: OnboardingAppletPlan[]
}
export type IdeaDiscovery = { harness: LoginHarnessType; runId: string }
export type WorkspaceBuild = {
  harness: LoginHarnessType
  operationId: string
  idea: OnboardingIdea
}
export type OnboardingJobResult = {
  status: 'running' | 'done' | 'failed'
  progress?: z.infer<typeof discoveryProgressSchema>
  ideas?: OnboardingIdea[]
  workspaceId?: string
  sessionId?: string
  error?: string
}
