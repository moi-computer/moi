'use client'

// Preserves the surrounding applet theme and fullscreen scope across a portal.
import * as React from 'react'

type ScopedPortalProps = {
  portal: React.ElementType
  children?: React.ReactNode
} & Record<string, unknown>

function ScopedPortal({ portal: Portal, children, ...props }: ScopedPortalProps) {
  const [marker, setMarker] = React.useState<HTMLSpanElement | null>(null)
  const scope = marker?.closest('[data-applet]')?.getAttribute('data-applet')
  // Base UI reads this stable ref when the overlay mounts.
  const fullscreenContainer = React.useMemo(
    () => ({
      get current() {
        const fullscreen = marker?.ownerDocument.fullscreenElement
        return fullscreen?.contains(marker) ? fullscreen : null
      }
    }),
    [marker]
  )
  const { container = fullscreenContainer, ...portalProps } = props

  return (
    <>
      <span hidden ref={setMarker} />
      <Portal {...portalProps} container={container}>
        <div data-applet={scope} className="contents">
          {children}
        </div>
      </Portal>
    </>
  )
}

export { ScopedPortal }
