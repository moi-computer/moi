import { LOGIN_HARNESSES, type LoginHarnessType } from '@/lib/harnesses'
import { Dialog } from '@base-ui/react/dialog'
import { useState } from 'react'
import { useAppConfig } from '@/client/api/app-config'
import { ScreenShell } from '@/client/components/shared/screen-shell'
import { Button } from '@/client/components/ui/button'
import { Skeleton } from '@/client/components/ui/skeleton'
import { harnessPresentation } from '@/client/lib/harness-presentation'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldTitle
} from '@/ui-components/field'
import type { HarnessAvailability } from '@/lib/types'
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
              Log in to {harnessPresentation(selectedHarness).label}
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
              availability={statuses.data[id].availability}
              onLogin={setSelectedHarness}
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
  availability: HarnessAvailability
  onLogin: (harness: LoginHarnessType) => void
}

function HarnessRow({ harness, availability, onLogin }: HarnessRowProps) {
  const { label, iconUrl } = harnessPresentation(harness)
  const logout = useHarnessLogout(harness)

  function rowAction() {
    const open = () => onLogin(harness)
    if (availability.status === 'login-required')
      return { title: 'Log in', description: 'Login required', run: open }
    if (availability.status === 'available')
      return { title: 'Log out', description: 'Ready', run: () => logout.mutate() }
    return { title: 'Install', description: 'Not installed', run: open }
  }
  const action = rowAction()

  return (
    <Field orientation="horizontal" className="gap-3" aria-label={label}>
      <img src={iconUrl} alt="" className="size-6 shrink-0 self-center" />
      <FieldContent>
        <FieldTitle>{label}</FieldTitle>
        <FieldDescription role="status">{action.description}</FieldDescription>
        {logout.isError && availability.status === 'available' && (
          <p role="alert" className="text-sm text-destructive">
            Couldn’t log out. Try again
          </p>
        )}
      </FieldContent>
      <Button
        className="min-w-20 self-center"
        variant="secondary"
        aria-label={`${action.title} ${label}`}
        disabled={logout.isPending}
        onClick={action.run}
      >
        {logout.isPending ? 'Logging out…' : action.title}
      </Button>
    </Field>
  )
}
