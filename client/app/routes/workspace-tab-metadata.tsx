import { useLayoutEffect, useRef } from 'react'
import { useLocation } from 'wouter'

import { WorkspaceIcon } from '@/client/components/shared/workspace-icon'
import { useHarnessIconUrl } from '@/client/features/harness/api'
import { useWorkspaceLayoutCtx } from '@/client/features/workspace/workspace-layout-context'

export function WorkspaceTabMetadata() {
  const [location] = useLocation()
  const { name, workspaceId, layout, harness } = useWorkspaceLayoutCtx()
  const harnessIconUrl = useHarnessIconUrl(harness)
  const icon = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const originalTitle = document.title
    document.title = name || workspaceId
    return () => {
      document.title = originalTitle
    }
  }, [name, workspaceId])

  useLayoutEffect(() => {
    const image = icon.current?.querySelector('img, svg')
    const original = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    if (!image || !original) return

    // Publish a fresh icon for each address, including redirects to the last open view.
    const link = document.createElement('link')
    link.rel = 'icon'
    link.href =
      image instanceof HTMLImageElement
        ? image.src
        : `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(image))}`
    original.replaceWith(link)
    return () => link.replaceWith(original)
  }, [location, workspaceId, harnessIconUrl, layout.icon, layout.theme])

  return (
    <div hidden ref={icon}>
      <WorkspaceIcon
        icon={layout.icon}
        fallbackIconUrl={harnessIconUrl}
        workspaceTheme={layout.theme}
      />
    </div>
  )
}
