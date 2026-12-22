import { type FormEvent, type ReactElement, useState } from 'react'

import { useLocation } from 'wouter'

import { useCreateWorkspace } from './api'
import { useAppConfig } from '@/client/api/app-config'
import { Button } from '@/client/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger
} from '@/client/components/ui/dialog'
import { Input } from '@/client/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/tooltip'
import { validateWorkspaceName } from '@/lib/workspace-name'

import { DemoDialog } from '@/client/features/demo/demo-dialog'
import { welcomeNewWorkspace } from './setup/workspace-welcome-state'

type CreateWorkspaceDialogProps = {
  trigger: ReactElement
}

export function CreateWorkspaceDialog({ trigger }: CreateWorkspaceDialogProps) {
  const [, navigate] = useLocation()
  const appConfig = useAppConfig()
  const createMutation = useCreateWorkspace()

  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')

  const trimmedName = name.trim()
  const nameError = trimmedName ? validateWorkspaceName(trimmedName) : null
  const isCreating = createMutation.isPending
  const error = createMutation.error?.message

  // Cloud demo: creating workspaces is off — the same trigger opens the
  // cloud-demo promo dialog instead. After every hook so the hook order is stable.
  if (appConfig.demo) {
    return <DemoDialog trigger={trigger} />
  }

  function finish(workspaceId: string) {
    welcomeNewWorkspace(workspaceId)
    setOpen(false)
    navigate(`/workspace/${workspaceId}`)
  }

  function resetDialog() {
    setName('')
    createMutation.reset()
  }

  function createWorkspace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!trimmedName || nameError || isCreating) return
    createMutation.reset()
    createMutation.mutate({ name: trimmedName }, { onSuccess: entry => finish(entry.id) })
  }

  return (
    <Dialog
      open={open}
      onOpenChange={nextOpen => {
        if (!nextOpen && isCreating) return
        setOpen(nextOpen)
      }}
      onOpenChangeComplete={nextOpen => {
        if (!nextOpen) resetDialog()
      }}
    >
      <DialogTrigger render={trigger} />
      <DialogContent
        showCloseButton={!isCreating}
        className="block max-h-[calc(100dvh-2rem)] w-max max-w-[calc(100vw-2rem)] overflow-y-auto p-6 sm:max-w-[calc(100vw-2rem)]"
      >
        <form
          className="flex min-w-[min(22rem,calc(100vw-5rem))] flex-col gap-5"
          onSubmit={createWorkspace}
        >
          <div className="flex flex-col gap-0.5 pr-8">
            <DialogTitle>Create new workspace</DialogTitle>
            <DialogDescription>Give it a short and recognizable name</DialogDescription>
          </div>

          <div className="flex flex-col gap-2">
            <label htmlFor="workspace-name" className="sr-only">
              Workspace name
            </label>
            <Input
              id="workspace-name"
              value={name}
              onChange={event => setName(event.target.value)}
              placeholder="Workspace name"
              disabled={isCreating}
              autoFocus
              aria-invalid={Boolean(nameError)}
              aria-describedby={nameError ? 'workspace-name-error' : undefined}
              autoComplete="off"
              spellCheck={false}
            />
            {nameError && (
              <p id="workspace-name-error" role="alert" className="text-xs text-destructive">
                {nameError}
              </p>
            )}
          </div>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex items-center justify-end gap-2">
            {appConfig.environment === 'local' && <ExistingFolderButton />}
            <Button type="submit" disabled={isCreating || !trimmedName || Boolean(nameError)}>
              {isCreating ? 'Creating…' : 'Create workspace'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// Importing a folder from the app is on hold: the native picker only ever ran on
// macOS and cannot work at all when moi is opened from another device. The
// button stays as the signpost for the console route.
function ExistingFolderButton() {
  const button = (
    <Button
      variant="secondary"
      aria-disabled
      onClick={event => event.preventDefault()}
      className="cursor-not-allowed bg-accent text-muted-foreground hover:bg-accent"
    >
      Use existing folder
    </Button>
  )

  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipContent className="max-w-64">
        {/* The popup lays its children out in a row — one span keeps the copy
            flowing as a sentence with the command inline. */}
        <span className="text-center">
          Not supported yet — run{' '}
          <code className="rounded-xs bg-accent px-1 py-0.5 font-mono whitespace-nowrap">
            moi init
          </code>{' '}
          in the folder from your console to add it
        </span>
      </TooltipContent>
    </Tooltip>
  )
}
