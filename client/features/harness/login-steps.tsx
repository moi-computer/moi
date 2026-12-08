import type { ReactNode } from 'react'
import { IconCircleNumber1, IconCircleNumber2 } from '@tabler/icons-react'
import { cn } from '@/client/lib/cn'

type LoginStepsProps = {
  children: ReactNode
  className?: string
}

export function LoginSteps({ children, className }: LoginStepsProps) {
  return (
    <ol className={cn('mx-auto grid w-full max-w-xs gap-6 text-center text-sm', className)}>
      {children}
    </ol>
  )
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
