import { useState } from 'react'

export function WorkspaceSetupPage() {
  const [src] = useState(() => `/dev/workspace-setup/preview${location.search}`)
  return (
    <iframe
      title="Workspace setup sandbox"
      src={src}
      onLoad={event => {
        const search = event.currentTarget.contentWindow?.location.search
        if (search !== undefined)
          history.replaceState(history.state, '', location.pathname + search)
      }}
      allow="clipboard-write"
      sandbox="allow-scripts allow-same-origin allow-forms"
      className="h-dvh w-full border-0"
    />
  )
}
