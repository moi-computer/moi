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

type SetupHeaderProps = {
  title: string
  iconUrl?: string
  children?: ReactNode
}

export function SetupHeader({ title, iconUrl, children }: SetupHeaderProps) {
  return (
    <div className="flex flex-col items-center text-center">
      {iconUrl && <img src={iconUrl} alt="" className="mb-4 size-10" />}
      <h1 className="mb-2 text-xl font-medium text-foreground last:mb-0">{title}</h1>
      {children}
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

type SetupErrorProps = {
  children: ReactNode
  className?: string
  onRetry?: () => void
  retrying?: boolean
  actionLabel?: string
}

export function SetupError({
  children,
  className,
  onRetry,
  retrying,
  actionLabel = 'Try again'
}: SetupErrorProps) {
  return (
    <div className={cn('flex flex-col items-center gap-6', className)}>
      <div role="alert" className="text-center text-sm text-muted-foreground">
        {children}
      </div>
      {onRetry && (
        <Button variant="secondary" disabled={retrying} onClick={onRetry}>
          {actionLabel}
        </Button>
      )}
    </div>
  )
}

type SetupStatusProps = {
  error?: Error
  onRetry?: () => void
}

export function SetupStatus({ error, onRetry }: SetupStatusProps) {
  if (error)
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <SetupError onRetry={onRetry}>{error.message}</SetupError>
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
