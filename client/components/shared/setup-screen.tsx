import type { ReactNode } from 'react'
import { Button } from '@/client/components/ui/button'
import { Spinner } from '@/client/components/ui/spinner'
import { cn } from '@/client/lib/cn'

type SetupScreenProps = {
  children: ReactNode
  className: string
  footer?: ReactNode
}

export function SetupScreen({ children, className, footer }: SetupScreenProps) {
  return (
    <div className="grid flex-1 grid-rows-[1fr_auto_1fr] p-6">
      <div className={cn('row-start-2 mx-auto flex w-full flex-col gap-6 py-8', className)}>
        {children}
      </div>
      <div className="row-start-3 flex min-h-8 items-end justify-center">{footer}</div>
    </div>
  )
}

type SetupSkipButtonProps = {
  children?: ReactNode
  disabled?: boolean
  onClick: () => void
}

export function SetupSkipButton({ children = 'Skip for now', ...props }: SetupSkipButtonProps) {
  return (
    <Button variant="ghost" {...props}>
      {children}
    </Button>
  )
}

type SetupStatusProps =
  | { error?: undefined; onRetry?: undefined }
  | { error?: Error; onRetry: () => void }

export function SetupStatus({ error, onRetry }: SetupStatusProps) {
  if (error)
    return (
      <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-4 p-6">
        <p className="text-sm text-muted-foreground">{error.message}</p>
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      </div>
    )
  return (
    <div
      role="status"
      aria-label="Loading setup"
      className="flex flex-1 items-center justify-center"
    >
      <Spinner className="size-6 text-muted-foreground" stroke={1.5} />
    </div>
  )
}
