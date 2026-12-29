import type { ReactNode } from 'react'
import { IconCircleNumber1, IconCircleNumber2, IconCircleNumber3 } from '@tabler/icons-react'
import { Spinner } from '@/client/components/ui/spinner'

type LoginStepsProps = {
  children: ReactNode
}

export function LoginSteps({ children }: LoginStepsProps) {
  return (
    <ol className="mx-auto my-6 grid w-full max-w-xs gap-8 text-center text-sm @3xl:max-w-full @3xl:auto-cols-fr @3xl:grid-flow-col">
      {children}
    </ol>
  )
}

const stepIcons = { 1: IconCircleNumber1, 2: IconCircleNumber2, 3: IconCircleNumber3 }

type LoginStepProps = {
  number: keyof typeof stepIcons
  waiting?: boolean
  children: ReactNode
}

export function LoginStep({ number, waiting, children }: LoginStepProps) {
  const Icon = stepIcons[number]
  return (
    <li className="flex min-w-0 flex-col items-center gap-3">
      {waiting ? (
        <Spinner className="size-6 shrink-0" stroke={1.5} aria-label="Waiting for sign-in" />
      ) : (
        <Icon size={24} stroke={1.5} className="shrink-0" aria-hidden="true" />
      )}
      <div className="flex w-full min-w-0 flex-col items-center gap-3">{children}</div>
    </li>
  )
}
