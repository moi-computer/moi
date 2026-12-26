import { IconChevronDown, IconLoader2 } from '@tabler/icons-react'

import { useAppConfig } from '@/client/api/app-config'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger
} from '@/client/components/ui/alert-dialog'
import { Button } from '@/client/components/ui/button'
import { Input } from '@/client/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/client/components/ui/popover'
import { WorkspaceIcon } from '@/client/components/shared/workspace-icon'
import { useDeleteWorkspace } from '@/client/features/home/api'
import { useWorkspaceLayoutCtx } from '@/client/features/workspace/workspace-layout-context'
import { harnessPresentation } from '@/client/lib/harness-presentation'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem
} from '@/client/components/ui/dropdown-menu'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/client/components/ui/tooltip'
import { useLive } from '@/client/features/chat/chat-store'

import { useHarnessIconUrl, useHarnessStatuses } from '@/client/features/harness/api'
import { useChangeWorkspaceHarness } from '@/client/features/workspace/api'
import { isSwitchableHarness } from '@/lib/harnesses'
import { getSwitchableHarnessOptions } from './workspace-harness-options'
import { useSaveWorkspaceName } from './api'
import { SettingsPage, SettingsRow, SettingsSection } from './settings-layout'
import { WorkspaceIconPicker } from './workspace-icon-picker'

export function GeneralSettings() {
  const { demo, environment } = useAppConfig()
  const { cwd } = useWorkspaceLayoutCtx()

  return (
    <SettingsPage title="General" description="Basic details for this space">
      <SettingsSection>
        <WorkspaceNameSetting />
        <WorkspaceIconSetting />
      </SettingsSection>

      <SettingsSection>
        {environment === 'local' && (
          <SettingsRow
            title="Path"
            control={
              <Input
                value={cwd ?? ''}
                aria-label="Workspace path"
                title={cwd ?? undefined}
                className="w-56"
                readOnly
              />
            }
          />
        )}
        <WorkspaceHarnessSetting />
      </SettingsSection>

      {!demo && (
        <SettingsSection label="Danger zone">
          <WorkspaceActionRow />
        </SettingsSection>
      )}
    </SettingsPage>
  )
}

function WorkspaceNameSetting() {
  const { workspaceId, name } = useWorkspaceLayoutCtx()
  const save = useSaveWorkspaceName(workspaceId)
  const current = name ?? 'Workspace'
  return (
    <SettingsRow
      title="Name"
      control={
        <div className="flex w-56 flex-col gap-1">
          <Input
            key={current}
            defaultValue={current}
            aria-label="Workspace name"
            disabled={save.isPending}
            onBlur={event => {
              const input = event.currentTarget
              const next = input.value.trim()
              input.value = next || current
              if (next !== current) {
                save.mutate(next || null, {
                  onError: () => {
                    input.value = current
                  }
                })
              }
            }}
            onKeyDown={event => {
              if (event.key === 'Escape') event.currentTarget.value = current
              if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
            }}
          />
          {save.error && (
            <p role="alert" className="text-xs text-destructive">
              {save.error.message}
            </p>
          )}
        </div>
      }
    />
  )
}

function WorkspaceIconSetting() {
  const { layout, harness } = useWorkspaceLayoutCtx()
  const harnessIconUrl = useHarnessIconUrl(harness)
  return (
    <SettingsRow
      title="Icon"
      control={
        <Popover>
          <PopoverTrigger
            aria-label="Change workspace icon"
            className="inline-flex cursor-pointer rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <WorkspaceIcon
              icon={layout.icon}
              fallbackIconUrl={harnessIconUrl}
              workspaceTheme={layout.theme}
              className="size-8 rounded-lg"
            />
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-[min(32rem,calc(100vw-2rem))] gap-4 rounded-2xl p-6"
          >
            <WorkspaceIconPicker />
          </PopoverContent>
        </Popover>
      }
    />
  )
}

function WorkspaceActionRow() {
  const { workspaceId, isRemote, name } = useWorkspaceLayoutCtx()
  const cloud = useAppConfig().environment === 'cloud'
  const member = cloud && isRemote
  const deleteWorkspace = useDeleteWorkspace(member ? 'leave' : 'delete')
  const error = deleteWorkspace.error && (
    <p role="alert" className="text-xs text-destructive">
      {deleteWorkspace.error.message}
    </p>
  )
  const ownerDescription = cloud
    ? 'Workspaces in trash are automatically deleted after 30 days'
    : 'Workspace files and chats stay on disk'

  return (
    <SettingsRow
      title={member ? 'Leave workspace' : 'Delete workspace'}
      description={member ? 'All local workspace data will be deleted' : ownerDescription}
      control={
        cloud && !member ? (
          <AlertDialog>
            <AlertDialogTrigger
              render={<Button type="button" variant="destructive" />}
              disabled={deleteWorkspace.isPending}
            >
              Delete
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete {name || 'this workspace'}</AlertDialogTitle>
                <AlertDialogDescription>
                  The workspace will be moved to trash and all members and agents will lose access
                  and their local data. You have 30 days to restore it.
                </AlertDialogDescription>
              </AlertDialogHeader>
              {error}
              <AlertDialogFooter>
                <AlertDialogCancel disabled={deleteWorkspace.isPending}>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  type="button"
                  variant="destructive"
                  disabled={deleteWorkspace.isPending}
                  onClick={() => deleteWorkspace.mutate(workspaceId)}
                >
                  {deleteWorkspace.isPending && (
                    <IconLoader2 data-icon="inline-start" stroke={1.75} className="animate-spin" />
                  )}
                  Delete workspace
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        ) : (
          <div className="flex flex-col items-end gap-1">
            <Button
              type="button"
              variant="destructive"
              disabled={deleteWorkspace.isPending}
              onClick={() => deleteWorkspace.mutate(workspaceId)}
            >
              {member ? 'Leave' : 'Delete'}
            </Button>
            {!member && error}
          </div>
        )
      }
    />
  )
}

function WorkspaceHarnessSetting() {
  const { demo } = useAppConfig()
  const { workspaceId, harness: current } = useWorkspaceLayoutCtx()
  const change = useChangeWorkspaceHarness(workspaceId)
  const statuses = useHarnessStatuses().data
  const selected = current && harnessPresentation(current, statuses?.[current])
  const options = getSwitchableHarnessOptions(current, statuses)
  const active = useLive(state =>
    Object.entries(state.activity).some(
      ([key, activity]) => key.startsWith(`${workspaceId}:`) && activity !== 'idle'
    )
  )
  const reason = demo
    ? 'Changing agents is unavailable in the demo'
    : current && !isSwitchableHarness(current)
      ? 'This workspace belongs to its agent and cannot use another agent'
      : active
        ? 'Wait for the agent to finish before changing it'
        : undefined
  return (
    <>
      <SettingsRow
        title="Agent"
        description="Changing the agent changes which chats you see in this space"
        control={
          <Tooltip disabled={!reason}>
            <TooltipTrigger render={<span tabIndex={reason ? 0 : undefined} aria-label={reason} />}>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={<Button variant="outline" />}
                  disabled={Boolean(reason) || change.isPending}
                  aria-label="Agent"
                >
                  {selected && <img src={selected.iconUrl} alt="" className="size-4 shrink-0" />}
                  {selected?.label ?? 'Choose agent'}
                  <IconChevronDown stroke={1.5} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-44">
                  <DropdownMenuRadioGroup
                    value={current}
                    onValueChange={value => change.mutate(value)}
                  >
                    {options.map(option => (
                      <DropdownMenuRadioItem key={option.harness} value={option.harness}>
                        <img src={option.iconUrl} alt="" className="size-4 shrink-0" />
                        {option.label}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </TooltipTrigger>
            <TooltipContent>{reason}</TooltipContent>
          </Tooltip>
        }
      />
      {change.error && (
        <p role="alert" className="text-sm text-destructive">
          {change.error.message}
        </p>
      )}
    </>
  )
}
