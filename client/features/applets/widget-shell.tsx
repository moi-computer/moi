import { memo } from 'react'

import { AnimatePresence, motion } from 'motion/react'

import { AppletContainer } from '@/client/features/applets/applet-container'
import { useWidget } from '@/client/features/applets/use-applet'
import { useWorkspaceId } from '@/client/features/workspace/workspace-context'

import { WidgetErrorBoundary } from './widget-error-boundary'

type WidgetShellProps = {
  name: string
  // Bundle revision from the widgets list.
  revision?: string
}

export const WidgetShell = memo(function WidgetShell({ name, revision }: WidgetShellProps) {
  const workspaceId = useWorkspaceId()
  const widget = useWidget(name, revision)

  return (
    <AnimatePresence mode="wait" initial={false}>
      {widget.status === 'ready' && (
        <motion.div
          key={widget.version}
          className="absolute inset-0"
          initial={{ opacity: 0, filter: 'blur(4px)' }}
          animate={{ opacity: 1, filter: 'blur(0px)' }}
          exit={{ opacity: 0, filter: 'blur(4px)' }}
          transition={{ duration: 0.45, ease: 'easeInOut' }}
        >
          <WidgetErrorBoundary
            name={name}
            kind="widget"
            workspaceId={workspaceId}
            resetKey={widget.version}
          >
            <AppletContainer segment="widgets" name={name} version={widget.version}>
              <widget.Component />
            </AppletContainer>
          </WidgetErrorBoundary>
        </motion.div>
      )}
      {widget.status === 'error' && (
        <motion.p
          key={`err-${widget.version}`}
          className="absolute inset-0 p-4 text-xs text-destructive"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.45, ease: 'easeInOut' }}
        >
          {widget.error}
        </motion.p>
      )}
    </AnimatePresence>
  )
})
