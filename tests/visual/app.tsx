// What a visual test opens, with no moi server behind it:
// - `/#/settings`, any app route: the real app, with client/main.tsx's
//   providers; the test answers its /api calls (fixtures.ts).
// - `/#ui/<registry name>`: one design-system preview alone on a blank canvas.
import '@/client/structured-clone-shim'
import 'blobatar/motion.css'
import '@/client/index.css'

import { QueryClientProvider } from '@tanstack/react-query'
import { useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { Router } from 'wouter'
import { memoryLocation } from 'wouter/memory-location'

import { queryClient } from '@/client/api/query-client'
import { loadStartup } from '@/client/api/app-config'
import { AppProvider } from '@/client/app/app-provider'
import { AppRouter } from '@/client/app/app-router'
import { Toaster } from '@/client/components/ui/toast'
import { TooltipProvider } from '@/client/components/ui/tooltip'
import { AccountProvider } from '@/client/features/account/account-provider'
import { initConnection } from '@/client/features/chat/connection/chat-connection'
import { setLocalUser } from '@/client/features/collab/host-state'
import { setAllWorkspaceMembers } from '@/client/features/collab/members/store'
import type { WorkspaceMembersSnapshot } from '@/client/features/collab/members/types'
import { installIdentityHostApi } from '@/client/features/identity/host-api'
import { setIdentity } from '@/client/features/identity/store'
import type { Identity } from '@/client/features/identity/types'
import { UI_COMPONENT_PREVIEWS } from '@/client/features/dev/ui-components/ui-component-previews'

import { useMap } from '@/ui-components/map'

// Wait for MapLibre to finish painting worker-backed layers and camera transitions.
function MapSnapshotState() {
  const { map, isLoaded } = useMap()
  useEffect(() => {
    if (!map || !isLoaded) return
    const onIdle = () => {
      map.getContainer().dataset.settledZoom = map.getZoom().toFixed(1)
      // Cluster counts are drawn on the canvas by MapLibre.
      const count = map
        .queryRenderedFeatures()
        .find(feature => feature.layer.id.startsWith('cluster-count-'))
      map.getContainer().dataset.clusterCount = String(count?.properties.point_count ?? 0)
    }
    map.on('idle', onIdle)
    map.triggerRepaint()
    return () => {
      map.off('idle', onIdle)
    }
  }, [map, isLoaded])
  return null
}

type VisualWindow = Window & {
  visualCloudHost?: { identity: Identity; members: WorkspaceMembersSnapshot[] }
}
const target = decodeURIComponent(location.hash.slice(1))
const root = document.getElementById('root')
if (!root) throw new Error('#root is missing')

if (target.startsWith('ui/')) {
  const Preview = UI_COMPONENT_PREVIEWS[target.slice(3) as keyof typeof UI_COMPONENT_PREVIEWS]
  createRoot(root).render(
    // An applet frame, as in the app: overlays like the drawer open inside the
    // nearest [data-applet].
    <main
      data-applet="dev:ui-components"
      className="relative isolate flex min-h-dvh items-center justify-center overflow-hidden bg-muted p-10 font-sans text-foreground"
    >
      {Preview ? (
        <Preview>{target === 'ui/map' && <MapSnapshotState />}</Preview>
      ) : (
        <p>No preview named {JSON.stringify(target)}</p>
      )}
    </main>
  )
} else {
  // What the cloud host does before React starts, when a test supplies `members`.
  installIdentityHostApi()
  const published = (window as VisualWindow).visualCloudHost
  if (published) {
    setIdentity(published.identity)
    setAllWorkspaceMembers(published.members)
  }
  initConnection(queryClient)
  await loadStartup()
  // client/index.tsx makes a random local user on first run; a fixed one keeps
  // the captures the same.
  setLocalUser({ type: 'user', id: 'local-mole', name: 'Mole', color: 'blue' })
  const { hook } = memoryLocation({ path: target || '/' })
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <AppProvider>
        <TooltipProvider>
          <Router hook={hook}>
            <AccountProvider>
              <AppRouter />
            </AccountProvider>
          </Router>
          <Toaster />
        </TooltipProvider>
      </AppProvider>
    </QueryClientProvider>
  )
}
