import type { ReactNode } from 'react'
import { IconCircleNumber1, IconCircleNumber2 } from '@tabler/icons-react'

type LoginStepsProps = {
  children: ReactNode
}

export function LoginSteps({ children }: LoginStepsProps) {
  return <ol className="mx-auto mt-4 grid w-full max-w-xs gap-6 text-center text-sm">{children}</ol>
}

type LoginStepProps = {
  number: 1 | 2
  children: ReactNode
}

export function LoginStep({ number, children }: LoginStepProps) {
  const Icon = number === 1 ? IconCircleNumber1 : IconCircleNumber2
  return (
    <li className="flex min-w-0 flex-col items-center gap-3">
      <Icon size={24} stroke={1.5} className="shrink-0" aria-hidden="true" />
      <div className="flex w-full min-w-0 flex-col items-center gap-3">{children}</div>
    </li>
  )
}
