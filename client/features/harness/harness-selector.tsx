import { useAppConfig } from '@/client/api/app-config'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/tooltip'
import { cn } from '@/client/lib/cn'
import { harnessPresentation } from '@/client/lib/harness-presentation'
import { LOGIN_HARNESSES, type LoginHarnessType } from '@/lib/harnesses'
import type { HarnessStatuses } from '@/lib/types'

type HarnessSelectorProps = {
  statuses: HarnessStatuses
  onSelect: (harness: LoginHarnessType) => void
}

export function HarnessSelector({ statuses, onSelect }: HarnessSelectorProps) {
  const { environment, demo } = useAppConfig()
  const canInstall = environment === 'local' && !demo
  return (
    <>
      <div className="flex flex-col items-center gap-2 text-center">
        <h1 className="text-xl font-medium">Choose your agent</h1>
        <p className="max-w-60 text-sm text-muted-foreground">
          Connect an existing subscription to build and personalize Moi
        </p>
      </div>
      <fieldset aria-label="Agent" className="flex min-w-0 flex-wrap justify-center gap-2">
        {LOGIN_HARNESSES.map(harness => {
          const status = statuses[harness]
          const { label, iconUrl, description } = harnessPresentation(harness, status)
          const disabled = !canInstall && status.availability.status === 'unavailable'
          const button = (
            <button
              key={harness}
              type="button"
              aria-disabled={disabled || undefined}
              onClick={() => {
                if (!disabled) onSelect(harness)
              }}
              className={cn(
                'flex h-36 min-w-32 flex-1 flex-col items-start justify-between gap-6 rounded-xl bg-card p-4 text-left ring-1 ring-border transition-opacity outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                disabled ? 'cursor-not-allowed opacity-70' : 'cursor-pointer hover:opacity-100'
              )}
            >
              <img src={iconUrl} alt="" className="size-8 shrink-0" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-medium text-foreground">{label}</span>
                <span className="text-xs leading-4 text-muted-foreground">{description}</span>
              </span>
            </button>
          )
          if (!disabled) return button
          return (
            <Tooltip key={harness}>
              <TooltipTrigger render={button} />
              <TooltipContent>This agent is not installed on your computer</TooltipContent>
            </Tooltip>
          )
        })}
      </fieldset>
    </>
  )
}
