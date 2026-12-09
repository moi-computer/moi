// Must run before any tldraw module loads — see the file for why.
import './structured-clone-shim'

import 'blobatar/motion.css'
import './index.css'

import { queryClient } from './api/query-client'
import { appSettingsQuery } from './features/app-settings/query'
import {
  initializeStartupIdentity,
  subscribeLocalProfileStorage
} from './features/collab/host-state'

import { installIdentityHostApi } from './features/identity/host-api'

import { startHmrWatchdog } from './runtime/hmr-watchdog'

// React Fast Refresh works here despite React being externalized to the
// locally-vendored ESM (client/externalize-react.ts + the importmap in
// index.html → /vendor/react): Bun's bundled refresh runtime wraps
// `__REACT_DEVTOOLS_GLOBAL_HOOK__` before the vendored react-dom registers,
// and the hook is a plain global, so the renderer link works across the
// bundle/vendor boundary. The one missing piece was that the externalized
// virtual modules (`esm:react/jsx-dev-runtime` etc.) were never hot-accepted,
// which made EVERY edit propagate to the entry and force a full reload —
// fixed by the `import.meta.hot.accept()` in externalize-react.ts. Accepted
// component edits apply in place; updates reaching non-component or mixed
// exports still fall back to Bun's full reload.
if (import.meta.hot) {
  startHmrWatchdog()
}

// A host can call this API after the entry chunk and before #moi-start mounts React.
installIdentityHostApi()
subscribeLocalProfileStorage()

export async function init(el: HTMLElement) {
  void queryClient.prefetchQuery(appSettingsQuery)
  // Config and Access identity arrive in one request alongside the main chunk.
  const [{ mount }, startup] = await Promise.all([
    import('./main'),
    import('./api/app-config').then(m => m.loadStartup())
  ])
  initializeStartupIdentity(startup)
  mount(el)
}

// Expose init globally so the preload script can call it
globalThis.__init = init
