import { useState } from 'react'

export function WorkspaceOnboardingPage() {
  const [src] = useState(() => `/dev/workspace-onboarding/preview${location.search}`)
  return (
    <iframe
      title="Workspace onboarding sandbox"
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
