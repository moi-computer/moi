import { useEffect } from 'react'

import type { ReconnectingSocket } from '@/client/runtime/reconnecting-socket'

import { storeHub } from './store-client'

// Lets the workspace's remote stores talk over its live events socket.
export function useStoreSocket(workspaceId: string, socket: ReconnectingSocket, enabled: boolean) {
  useEffect(() => {
    if (enabled) return storeHub(workspaceId).attach(socket)
  }, [enabled, socket, workspaceId])
}
