import { useEffect, useRef, useState } from 'react'

import { useDismissWorkspaceScreen } from '../api'
import { WorkspaceIdentity, type WorkspaceIdentityProps } from '../workspace-identity'
import { IDENTITY_ICON_IDS } from '@/client/lib/identity-icon-registry'

const greetings = [
  'Welcome to',
  'This is',
  'Make yourself at home in',
  'A fresh start in',
  'Good to see you in'
]

type WorkspaceWelcomeProps = Omit<
  WorkspaceIdentityProps,
  'onNameChange' | 'onNameCommit' | 'renderIcon'
>

export function useWorkspaceWelcome(
  workspaceId: string,
  enabled: boolean
): 'pending' | 'visible' | 'done' {
  const started = useRef(false)
  const [finished, setFinished] = useState(false)
  const { mutate, data, isIdle, isPending } = useDismissWorkspaceScreen(workspaceId, 'welcome')

  useEffect(() => {
    if (!enabled || started.current) return
    started.current = true
    mutate()
  }, [enabled, mutate])

  useEffect(() => {
    if (!data?.dismissed) return
    const timer = setTimeout(() => setFinished(true), 3000)
    return () => clearTimeout(timer)
  }, [data])

  if ((enabled && isIdle) || isPending) return 'pending'
  if (data?.dismissed && !finished) return 'visible'
  return 'done'
}

export function WorkspaceWelcome({
  name = 'Workspace',
  icon,
  ...iconProps
}: WorkspaceWelcomeProps) {
  const [greeting] = useState(() => greetings[Math.floor(Math.random() * greetings.length)])
  const [icons] = useState(() => {
    const choices = [...IDENTITY_ICON_IDS]
    return Array.from(
      { length: 4 },
      () => choices.splice(Math.floor(Math.random() * choices.length), 1)[0]!
    )
  })
  const [step, setStep] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      ? 4
      : 0
  )

  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const timers = [500, 1000, 1500, 2000].map((delay, index) =>
      setTimeout(() => setStep(index + 1), delay)
    )
    return () => timers.forEach(clearTimeout)
  }, [])

  return (
    <div
      aria-label="Workspace welcome"
      className="flex flex-1 items-center justify-center p-6 text-center"
    >
      <div className="flex min-w-0 flex-col items-center gap-1">
        <p className="text-sm text-muted-foreground">{greeting}</p>
        <WorkspaceIdentity
          {...iconProps}
          name={name}
          icon={step < 4 ? { type: 'glyph', value: icons[step]! } : icon}
        />
      </div>
    </div>
  )
}
