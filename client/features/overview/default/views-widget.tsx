import { useState } from 'react'

import {
  IconAlertCircle,
  IconDots,
  IconEdit,
  IconPlus,
  IconTrash,
  type TablerIcon
} from '@tabler/icons-react'

import { AlertDialogTrigger } from '@/client/components/ui/alert-dialog'
import { DeleteAppletDialog } from '@/client/features/applets/delete-applet-dialog'
import { Button } from '@/client/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/client/components/ui/dropdown-menu'
import { InlineInput } from '@/client/components/ui/inline-input'
import { Spinner } from '@/client/components/ui/spinner'
import { toast } from '@/client/components/ui/toast'
import { useRenameView } from '@/client/features/views/api'
import { useDiscardView } from '@/client/features/views/use-view-actions'
import { useViewBuild } from '@/client/features/views/use-view-build'
import { getViewIcon, getViewLabel } from '@/client/features/views/view-presentation'
import { useWorkspaceLayoutCtx } from '@/client/features/workspace/workspace-layout-context'
import { cn } from '@/client/lib/cn'
import type { ViewInfo } from '@/lib/types'

type NewViewButtonProps = {
  outlined: boolean
  onClick: () => void
}

function NewViewButton({ outlined, onClick }: NewViewButtonProps) {
  return (
    <button
      type="button"
      aria-label="Create new view"
      onClick={onClick}
      className={cn(
        'group flex w-20 shrink-0 cursor-pointer flex-col items-center gap-2 text-sm',
        outlined ? 'text-foreground' : 'text-muted-foreground'
      )}
    >
      <div
        className={cn(
          'size-16 rounded-2xl squircle',
          outlined && 'shadow-xs transition-shadow duration-300 ease-out group-hover:shadow-2xl'
        )}
      >
        <div
          className={cn(
            'flex size-full items-center justify-center rounded-2xl squircle',
            outlined ? 'bg-background text-foreground' : 'bg-accent'
          )}
        >
          <IconPlus size={32} stroke={1.25} />
        </div>
      </div>
      <span className="line-clamp-2 w-full text-xs leading-snug font-medium text-ellipsis">
        New view
      </span>
    </button>
  )
}

type ViewItemProps = {
  view: ViewInfo
  Icon: TablerIcon
  onOpen: () => void
}

function ViewItem({ view, Icon, onOpen }: ViewItemProps) {
  const { workspaceId } = useWorkspaceLayoutCtx()
  const renameView = useRenameView(workspaceId)
  const label = getViewLabel(view)
  const build = useViewBuild(workspaceId, view)
  const { discard, isDiscarding } = useDiscardView()
  const [editing, setEditing] = useState(false)

  function startRename() {
    setEditing(true)
  }

  function commitRename(value: string) {
    const title = value.trim()
    if (!title || title === label) return

    renameView.mutate(
      { viewId: view.id, title },
      {
        onError: error => {
          toast.add({
            title: 'Couldn’t rename view',
            description: error.message,
            type: 'error'
          })
        }
      }
    )
  }

  return (
    <div className="group/item relative w-20 shrink-0">
      <button
        type="button"
        aria-label={`Open ${label}`}
        aria-description={
          build.status === 'building'
            ? 'Building view'
            : build.status === 'attention'
              ? 'Needs attention'
              : undefined
        }
        onClick={onOpen}
        className="group flex w-20 cursor-pointer flex-col items-center gap-2 text-sm text-foreground"
      >
        <div className="size-16 rounded-2xl transition-shadow duration-300 ease-out squircle group-hover:shadow-xl group-hover/item:shadow-xl">
          <div className="flex size-full items-center justify-center rounded-2xl bg-primary text-primary-foreground inset-shadow-[0_0_10px_color-mix(in_oklab,var(--color-white)_30%,transparent)] squircle">
            {build.status === 'building' ? (
              <Spinner aria-label={`Building ${label}`} className="size-6" stroke={1.5} />
            ) : build.status === 'attention' ? (
              <IconAlertCircle aria-label="Needs attention" size={24} stroke={1.5} />
            ) : (
              <Icon size={32} stroke={1.25} />
            )}
          </div>
        </div>
        <span className="line-clamp-2 w-full text-xs leading-snug font-medium text-ellipsis">
          {editing ? '' : label}
        </span>
      </button>

      {editing && (
        <InlineInput
          autoFocus
          selectOnFocus
          aria-label={`Rename ${label}`}
          defaultValue={label}
          onBlur={() => setEditing(false)}
          onValueCommit={commitRename}
          className="absolute top-18 left-0 m-0 h-auto w-20 max-w-20 min-w-0 rounded-xs px-1 py-0 text-center text-xs leading-snug font-medium"
        />
      )}

      <DeleteAppletDialog kind="view" id={view.id} label={label}>
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={isDiscarding(view.id)}
            render={
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                aria-label={`View actions for ${label}`}
                className="absolute -top-1 right-1 border-0 opacity-0 shadow-xs transition-opacity group-hover/item:opacity-100 group-hover/item:delay-400 focus-visible:opacity-100 data-popup-open:opacity-100"
              >
                <IconDots stroke={1.75} />
              </Button>
            }
          />
          <DropdownMenuContent align="end" className="min-w-32">
            <DropdownMenuItem onClick={startRename} disabled={renameView.isPending}>
              <IconEdit stroke={1.75} />
              Rename
            </DropdownMenuItem>
            {build.isBuildingInFork ? (
              <DropdownMenuItem
                disabled={view.status === 'starting'}
                onClick={() => discard(view.id)}
              >
                <IconTrash stroke={1.75} />
                Discard
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem
                nativeButton
                disabled={view.status === 'starting'}
                render={<AlertDialogTrigger />}
                className="w-full"
              >
                <IconTrash stroke={1.75} />
                Delete
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </DeleteAppletDialog>
    </div>
  )
}

type ViewsWidgetProps = {
  views: ViewInfo[]
  onOpenView: (viewId: string) => void
  onCreateView?: () => void
}

export function ViewsWidget({ views, onOpenView, onCreateView }: ViewsWidgetProps) {
  const visibleViews = views.filter(view => view.status !== 'draft')
  const empty = visibleViews.length === 0

  return (
    <div className="relative no-scrollbar flex size-full items-center overflow-hidden bg-muted">
      {empty && (
        <div
          className="pointer-events-none absolute inset-0 texture-checker [mask-image:linear-gradient(to_right,transparent_40%,black_80%)]"
          aria-hidden
        />
      )}
      <h2 className="relative pr-6 pl-12 text-2xl font-semibold text-foreground">Views</h2>
      <div className="relative no-scrollbar flex scroll-fade-x gap-2 overflow-x-auto px-6 pt-4 [--scroll-fade-reveal:16px]">
        {visibleViews.map(view => (
          <ViewItem
            key={view.id}
            view={view}
            Icon={getViewIcon(view)}
            onOpen={() => onOpenView(view.id)}
          />
        ))}
        {onCreateView && <NewViewButton outlined={empty} onClick={onCreateView} />}
      </div>
    </div>
  )
}
