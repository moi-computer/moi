import { useAppConfig } from '@/client/api/app-config'
import { SetupHeader } from '@/client/components/shared/setup-screen'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/tooltip'
import { cn } from '@/client/lib/cn'
import { harnessPresentation } from '@/client/lib/harness-presentation'
import { isLoginHarness, switchableHarnesses, type HarnessType } from '@/lib/harnesses'
import type { HarnessStatuses } from '@/lib/types'

type HarnessSelectorProps = {
  statuses: HarnessStatuses
  onSelect: (harness: HarnessType) => void
}

export function HarnessSelector({ statuses, onSelect }: HarnessSelectorProps) {
  const { environment, demo } = useAppConfig()
  const canInstall = environment === 'local' && !demo
  const options = switchableHarnesses(Object.keys(statuses)).filter(
    id =>
      isLoginHarness(id) ||
      (environment === 'local' && statuses[id]?.availability.status === 'available')
  )
  return (
    <>
      <SetupHeader title="Choose your agent">
        <p className="max-w-60 text-sm text-muted-foreground">
          Connect an existing subscription to build and personalize Moi
        </p>
      </SetupHeader>
      <fieldset aria-label="Agent" className="flex min-w-0 flex-wrap justify-center gap-2">
        {options.map(harness => {
          const status = statuses[harness]!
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
                'flex h-36 w-48 max-w-full flex-col items-start justify-between gap-6 rounded-xl bg-card p-4 text-left ring-1 ring-border transition-opacity outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                disabled ? 'cursor-not-allowed opacity-70' : 'cursor-pointer hover:opacity-100'
              )}
            >
              <img src={iconUrl} alt="" className="size-8 shrink-0" />
              <span className="flex max-w-full flex-col gap-0.5">
                <span className="truncate text-sm font-medium text-foreground">{label}</span>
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
