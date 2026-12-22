import {
  isLoginHarness,
  switchableHarnesses,
  LOGIN_HARNESSES,
  type HarnessType,
  type LoginHarnessType
} from '@/lib/harnesses'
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
import { useAppSettings, useSaveAppSettings } from './api'
import type { HarnessStatus } from '@/lib/types'
import { useHarnessLogout, useHarnessStatuses } from '../harness/api'
import { HarnessSetup } from '../harness/harness-setup'
import { SettingsSection } from './settings-section'

export function HarnessSettings() {
  const [selectedHarness, setSelectedHarness] = useState<LoginHarnessType>()
  const { environment } = useAppConfig()
  const { data: settings } = useAppSettings()
  const save = useSaveAppSettings()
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

  const visible = statuses.isPending
    ? LOGIN_HARNESSES
    : switchableHarnesses(Object.keys(statuses.data)).filter(id => {
        const availability = statuses.data[id]?.availability
        if (!availability) return false
        if (availability.status !== 'unavailable') return true
        return (
          availability.code === 'not-installed' && (environment === 'local' || !isLoginHarness(id))
        )
      })
  if (!visible.length) return null
  const readyCount = visible.filter(
    id => statuses.data?.[id]?.availability.status === 'available'
  ).length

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
              status={statuses.data[id]!}
              isDefault={settings?.defaultHarness === id}
              showDefaultLabel={readyCount > 1}
              onSetup={setSelectedHarness}
              onMakeDefault={() => save.mutate({ defaultHarness: id })}
              savingDefault={save.isPending}
            />
          )
        )}
        {save.isError && (
          <p role="alert" className="text-sm text-destructive">
            Couldn’t change the default agent. Try again
          </p>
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
  harness: HarnessType
  status: HarnessStatus
  isDefault: boolean
  showDefaultLabel: boolean
  onSetup: (harness: LoginHarnessType) => void
  onMakeDefault: () => void
  savingDefault: boolean
}

function HarnessRow({
  harness,
  status,
  isDefault,
  showDefaultLabel,
  onSetup,
  onMakeDefault,
  savingDefault
}: HarnessRowProps) {
  const { label, iconUrl } = harnessPresentation(harness, status)
  const { availability } = status
  const logout = useHarnessLogout()
  const ready = availability.status === 'available'
  const supportsSetup = isLoginHarness(harness)
  const readyLabel = isDefault && showDefaultLabel ? 'Default' : 'Ready'
  const description = ready ? readyLabel : supportsSetup ? 'Needs setup' : 'Not installed'
  const canMakeDefault = ready && !isDefault
  const canLogout = ready && supportsSetup && availability.canLogout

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
      {!ready && supportsSetup && (
        <Button
          className="self-center"
          variant="secondary"
          aria-label={`Set up ${label}`}
          onClick={() => onSetup(harness)}
        >
          Set up
        </Button>
      )}
      {(canMakeDefault || canLogout) && (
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
            {canMakeDefault && (
              <DropdownMenuItem disabled={savingDefault} onClick={onMakeDefault}>
                Make default
              </DropdownMenuItem>
            )}
            {canLogout && (
              <DropdownMenuItem onClick={() => logout.mutate(harness)}>Log out</DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </Field>
  )
}
