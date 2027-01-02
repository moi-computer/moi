import { createElement } from 'react'

import { ScreenShell } from '@/client/components/shared/screen-shell'
import { Button } from '@/client/components/ui/button'
import { Spinner } from '@/client/components/ui/spinner'
import { resolveIdentityIcon } from '@/client/lib/identity-icon-registry'
import type { PendingView } from '@/lib/types'
import { canDiscardView } from './use-view-build'

type ViewBuildScreenProps = {
  view: PendingView
  isDiscarding: boolean
  onDiscard: () => void
}

export function ViewBuildScreen({ view, isDiscarding, onDiscard }: ViewBuildScreenProps) {
  const Icon = resolveIdentityIcon(view.icon)

  return (
    <ScreenShell>
      <div className="flex flex-1 flex-col items-center justify-center gap-8 p-6">
        <div role="status" className="w-full max-w-xs text-center wrap-anywhere">
          <h1 className="mb-2 flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 text-xl font-medium text-foreground">
            {view.title && Icon ? (
              <>
                {createElement(Icon, {
                  'aria-hidden': true,
                  size: 24,
                  stroke: 1.5,
                  className: 'shrink-0'
                })}
                <span className="max-w-full">{view.title}</span>
              </>
            ) : (
              <>
                <Spinner aria-hidden="true" className="size-5 shrink-0" stroke={1.5} />
                Building view
              </>
            )}
          </h1>
          <p className="text-sm text-muted-foreground">
            The view is being built and will open when it’s ready. This may take a few minutes.
          </p>
        </div>
        <Button
          variant="ghost"
          aria-busy={isDiscarding}
          disabled={!canDiscardView(view) || isDiscarding}
          onClick={onDiscard}
        >
          {isDiscarding && <Spinner aria-hidden="true" />}
          Stop and discard this view
        </Button>
      </div>
    </ScreenShell>
  )
}
