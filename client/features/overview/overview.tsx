import { type ComponentProps, useCallback, useState } from 'react'

import { AnimatePresence, LayoutGroup, motion } from 'motion/react'

import {
  IconCheck,
  IconLetterCase,
  IconPlus,
  IconReplace,
  IconSettings,
  type TablerIcon
} from '@tabler/icons-react'

import { useAppletThumbnails } from '@/client/features/applets/applet-thumbnail'
import {
  WorkspaceSettingsDialog,
  WorkspaceSettingsDialogTrigger
} from '@/client/features/workspace/settings/workspace-settings-dialog'
import { useWorkspaceLayoutCtx } from '@/client/features/workspace/workspace-layout-context'
import { WorkspaceErrorMessage } from '@/client/features/workspace/workspace-error-states'
import { renderDefaultWidget } from '@/client/features/overview/default/registry'
import { findWidgetPosition, updateStoredGridPositions } from '@/client/features/overview/grid'
import type { GridItem, GridPosition, PositionedGridItem } from '@/client/features/overview/grid'
import { WidgetShell } from '@/client/features/applets/widget-shell'
import { Button } from '@/client/components/ui/button'
import { Skeleton } from '@/client/components/ui/skeleton'
import { cn } from '@/client/lib/cn'
import type { ViewInfo } from '@/lib/types'
import { isDefaultWidget } from '@/lib/default-widgets'

import { HiddenPanel } from './hidden-panel'
import { WorkspaceName } from './workspace-name'
import { WidgetCanvas } from './widget-canvas'
import type { WidgetsQuery } from './api'

type NoWidgetsCreatedProps = {
  onCreateWidget?: () => void
}

function NoWidgetsCreated({ onCreateWidget }: NoWidgetsCreatedProps) {
  return (
    <div className="relative grid size-full grid-cols-2 grid-rows-1 gap-2 overflow-hidden">
      <div className="overflow-hidden rounded-2xl bg-muted texture-checker squircle">
        <div className="flex size-full items-center justify-start bg-linear-to-r from-muted from-40% to-transparent p-12 not-sm:p-4">
          <h2 className="text-2xl font-semibold text-foreground">Widgets</h2>
        </div>
      </div>
      <div className="overflow-hidden rounded-2xl bg-muted texture-checker squircle" />
      {onCreateWidget && (
        <Button
          type="button"
          variant="outline"
          className={cn(
            'absolute inset-0 m-auto h-fit w-fit not-sm:left-1/2',
            'flex-col gap-1 rounded-2xl border-0 py-4 pr-8 pl-8! text-xs shadow-sm transition-shadow duration-300 ease-out squircle hover:bg-background hover:shadow-lg [&_svg]:size-8'
          )}
          onClick={onCreateWidget}
        >
          <IconPlus data-icon="inline-start" stroke={1.5} />
          New widget
        </Button>
      )}
    </div>
  )
}

type OverviewHeaderProps = {
  widgetsReady: boolean
  customizing: boolean
  theming: boolean
  onCustomizingChange: (customizing: boolean) => void
  onThemingChange: (theming: boolean) => void
}

type OverviewHeaderActionProps = Omit<ComponentProps<typeof Button>, 'children'> & {
  Icon: TablerIcon
  label: string
  active?: boolean
}

function OverviewHeaderAction({
  Icon,
  label,
  active,
  className,
  ...props
}: OverviewHeaderActionProps) {
  return (
    <Button
      type="button"
      variant={active ? 'default' : 'secondary'}
      className={cn(
        'relative h-16 w-24 rounded-lg px-4 py-0 text-xs not-sm:size-10 not-sm:px-0 [&_svg]:size-5',
        className
      )}
      aria-pressed={active}
      {...props}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={active ? 'done' : 'action'}
          className="flex flex-col items-center gap-1.5"
          variants={{
            from: { opacity: 0, filter: 'blur(4px)' },
            to: { opacity: 1, filter: 'blur(0px)' }
          }}
          initial="from"
          animate="to"
          exit="from"
          transition={{ type: 'spring', duration: 0.2, bounce: 0 }}
        >
          {active ? <IconCheck stroke={1.5} /> : <Icon stroke={1.5} />}
          <span className="not-sm:sr-only">{active ? 'Done' : label}</span>
        </motion.span>
      </AnimatePresence>
    </Button>
  )
}

function OverviewHeader({
  widgetsReady,
  customizing,
  theming,
  onCustomizingChange,
  onThemingChange
}: OverviewHeaderProps) {
  return (
    <div className="flex size-full items-center gap-4">
      <WorkspaceName />
      <div className="flex shrink-0 items-center gap-2">
        <OverviewHeaderAction
          Icon={IconReplace}
          label="Customize"
          active={customizing}
          disabled={!widgetsReady}
          onClick={() => onCustomizingChange(!customizing)}
        />
        <OverviewHeaderAction
          Icon={IconLetterCase}
          label="Theme"
          active={theming}
          onClick={() => onThemingChange(!theming)}
        />
        <WorkspaceSettingsDialog>
          <WorkspaceSettingsDialogTrigger
            render={<OverviewHeaderAction Icon={IconSettings} label="Settings" />}
          />
        </WorkspaceSettingsDialog>
      </div>
    </div>
  )
}

// Reserve the open bottom panel's height in the canvas so every widget stays reachable.
function usePanelHeight() {
  const [height, setHeight] = useState(0)
  const ref = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    const ro = new ResizeObserver(([entry]) => {
      const box = entry.borderBoxSize?.[0]
      setHeight(box ? box.blockSize : entry.contentRect.height)
    })
    ro.observe(node)
    return () => ro.disconnect()
  }, [])
  return [ref, height] as const
}

type OverviewProps = {
  onEditWidget?: (id: string) => void
  onCreateWidget?: () => void
  onCreateView?: () => void
  onOpenView: (viewId: string) => void
  customizing: boolean
  theming: boolean
  onThemingChange: (theming: boolean) => void
  onCustomizingChange: (customizing: boolean) => void
  // Authoritative widget set from useWidgets; positions come from layout.
  widgets: WidgetsQuery
  views: ViewInfo[]
}

export function Overview({
  onEditWidget,
  onCreateWidget,
  onCreateView,
  onOpenView,
  customizing,
  theming,
  onThemingChange,
  onCustomizingChange,
  widgets: { data: widgets, hasData, isError, isFetching, refetch },
  views
}: OverviewProps) {
  const { layout, setLayout } = useWorkspaceLayoutCtx()
  const widgetById = new Map(widgets.map(widget => [widget.id, widget]))

  const gridIds = new Set(layout.widgetGrid.map(g => g.i))

  const visibleItems: PositionedGridItem[] = layout.widgetGrid
    .filter(g => widgetById.has(g.i))
    .map(g => {
      const widget = widgetById.get(g.i)!
      return { id: g.i, w: widget.config.colSpan, h: widget.config.rowSpan, x: g.x, y: g.y }
    })

  const hiddenItems: GridItem[] = widgets
    .filter(w => !gridIds.has(w.id))
    .map(w => ({ id: w.id, w: w.config.colSpan, h: w.config.rowSpan }))
  const showCreationState = !customizing && visibleItems.every(item => isDefaultWidget(item.id))

  const [panelRef, panelHeight] = usePanelHeight()

  useAppletThumbnails({
    kind: 'widget',
    enabled: !customizing,
    targets: visibleItems
      .filter(item => !isDefaultWidget(item.id))
      .map(item => ({
        id: item.id,
        revision: widgetById.get(item.id)?.revision
      }))
  })

  function renderItem(id: string) {
    const defaultWidget = renderDefaultWidget(id, {
      views,
      onOpenView,
      onCreateView
    })
    if (defaultWidget) return defaultWidget
    return <WidgetShell name={id} revision={widgetById.get(id)?.revision} />
  }

  function hide(id: string) {
    setLayout({ widgetGrid: layout.widgetGrid.filter(g => g.i !== id) })
  }

  function restore(id: string) {
    const widget = widgetById.get(id)
    if (!widget) return
    const gridWithSizes = layout.widgetGrid.map(g => {
      const w = widgetById.get(g.i)
      return { ...g, w: w?.config.colSpan ?? 1, h: w?.config.rowSpan ?? 1 }
    })
    const pos = findWidgetPosition(gridWithSizes, widget.config.colSpan, widget.config.rowSpan)
    setLayout({ widgetGrid: [...layout.widgetGrid, { i: id, x: pos.x, y: pos.y }] })
  }

  function move(positions: GridPosition[]) {
    setLayout({ widgetGrid: updateStoredGridPositions(layout.widgetGrid, positions) })
  }

  let emptyState = showCreationState ? (
    <NoWidgetsCreated onCreateWidget={onCreateWidget} />
  ) : undefined
  if (!hasData) {
    emptyState = isError ? (
      <div className="flex size-full">
        <WorkspaceErrorMessage
          title="Couldn’t load widgets"
          retrying={isFetching}
          onRetry={refetch}
        />
      </div>
    ) : (
      <div role="status" aria-label="Loading widgets" className="grid size-full grid-cols-2 gap-2">
        <Skeleton className="rounded-2xl squircle" />
        <Skeleton className="rounded-2xl squircle" />
      </div>
    )
  }

  return (
    // Shared working area below the header and positioning context for the bottom panel.
    <div className="relative min-h-0 flex-1 bg-background">
      <LayoutGroup>
        <WidgetCanvas
          items={visibleItems}
          customizing={customizing}
          header={
            <OverviewHeader
              widgetsReady={hasData}
              customizing={customizing}
              theming={theming}
              onCustomizingChange={onCustomizingChange}
              onThemingChange={onThemingChange}
            />
          }
          emptyState={emptyState}
          bottomInset={customizing ? panelHeight : 0}
          renderItem={renderItem}
          onMove={move}
          onEdit={onEditWidget}
          onRemove={hide}
        />

        <AnimatePresence>
          {customizing && (
            <HiddenPanel
              ref={panelRef}
              items={hiddenItems}
              renderItem={renderItem}
              onCreateWidget={onCreateWidget}
              onClose={() => onCustomizingChange(false)}
              onRestore={restore}
            />
          )}
        </AnimatePresence>
      </LayoutGroup>
    </div>
  )
}
