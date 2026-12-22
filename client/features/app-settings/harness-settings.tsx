import { LOGIN_HARNESSES, type LoginHarnessType } from '@/lib/harnesses'
import { Dialog } from '@base-ui/react/dialog'
import { IconDots } from '@tabler/icons-react'
import { useState } from 'react'
import { useAppConfig } from '@/client/api/app-config'
import { ScreenShell } from '@/client/components/shared/screen-shell'
import { Button } from '@/client/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/client/components/ui/dropdown-menu'
import { Skeleton } from '@/client/components/ui/skeleton'
import { harnessPresentation } from '@/client/lib/harness-presentation'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldTitle
} from '@/ui-components/field'
import type { HarnessStatus } from '@/lib/types'
import { useHarnessLogout, useHarnessStatuses } from '../harness/api'
import { HarnessSetup } from '../harness/harness-setup'
import { SettingsSection } from './settings-section'

export function HarnessSettings() {
  const [selectedHarness, setSelectedHarness] = useState<LoginHarnessType>()
  const { environment } = useAppConfig()
  const statuses = useHarnessStatuses({
    retry: false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false
  })
  if (selectedHarness) {
    const close = () => setSelectedHarness(undefined)
    return (
      <Dialog.Root open onOpenChange={close}>
        <Dialog.Portal>
          <Dialog.Popup className="fixed inset-0 flex flex-col outline-none">
            <Dialog.Title className="sr-only">
              Set up {harnessPresentation(selectedHarness).label}
            </Dialog.Title>
            <ScreenShell>
              <HarnessSetup
                preselectedHarness={selectedHarness}
                onComplete={close}
                onSkip={close}
              />
            </ScreenShell>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    )
  }
  if (statuses.isError) return null

  const visible = LOGIN_HARNESSES.filter(id => {
    if (statuses.isPending) return true
    const availability = statuses.data[id]?.availability
    if (!availability) return false
    if (availability.status === 'available') return availability.canLogout
    if (availability.status === 'login-required') return true
    return environment === 'local' && availability.code === 'not-installed'
  })
  if (!visible.length) return null

  return (
    <SettingsSection title="Agents">
      <FieldGroup aria-busy={statuses.isPending}>
        {visible.map(id =>
          statuses.isPending ? (
            <HarnessRowSkeleton key={id} />
          ) : (
            <HarnessRow
              key={id}
              harness={id}
              status={statuses.data[id]}
              onSetup={setSelectedHarness}
            />
          )
        )}
      </FieldGroup>
    </SettingsSection>
  )
}

function HarnessRowSkeleton() {
  return (
    <Field orientation="horizontal" className="gap-3" aria-hidden="true">
      <Skeleton className="size-6 shrink-0 self-center" />
      <FieldContent>
        <FieldTitle className="h-lh">
          <Skeleton className="h-3 w-16 rounded-xs" />
        </FieldTitle>
        <div className="flex h-lh items-center text-sm leading-normal">
          <Skeleton className="h-3 w-20 rounded-xs" />
        </div>
      </FieldContent>
      <Skeleton className="h-8 w-20 shrink-0 self-center" />
    </Field>
  )
}

type HarnessRowProps = {
  harness: LoginHarnessType
  status: HarnessStatus
  onSetup: (harness: LoginHarnessType) => void
}

function HarnessRow({ harness, status, onSetup }: HarnessRowProps) {
  const { label, iconUrl } = harnessPresentation(harness, status)
  const logout = useHarnessLogout()
  const ready = status.availability.status === 'available'
  const description = ready ? 'Ready' : 'Needs setup'

  return (
    <Field orientation="horizontal" className="gap-3" aria-label={label}>
      <img src={iconUrl} alt="" className="size-6 shrink-0 self-center" />
      <FieldContent className="min-w-0">
        <FieldTitle className="block max-w-full truncate">{label}</FieldTitle>
        <FieldDescription role="status">
          {logout.isPending ? 'Logging out…' : description}
        </FieldDescription>
        {logout.isError && ready && (
          <p role="alert" className="text-sm text-destructive">
            Couldn’t log out. Try again
          </p>
        )}
      </FieldContent>
      {!ready ? (
        <Button
          className="self-center"
          variant="secondary"
          aria-label={`Set up ${label}`}
          onClick={() => onSetup(harness)}
        >
          Set up
        </Button>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                className="self-center text-muted-foreground"
              />
            }
            aria-label={`More options for ${label}`}
            disabled={logout.isPending}
          >
            <IconDots stroke={1.75} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-max">
            <DropdownMenuItem onClick={() => logout.mutate(harness)}>Log out</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </Field>
  )
}
