import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useAppConfig } from '@/client/api/app-config'
import {
  installHarness,
  startHarnessLogin,
  submitHarnessLoginCode,
  useHarnessStatus,
  type LoginHarnessType
} from './api'

export function useHarnessLogin(harness: LoginHarnessType, autoStart = false) {
  const { environment, demo } = useAppConfig()
  const auth = useHarnessStatus(harness)
  const queryClient = useQueryClient()
  const [code, setCode] = useState('')
  const [manualLogin, setManualLogin] = useState(false)
  const login = auth.data?.login
  const pending = login?.state === 'pending' ? login : undefined
  const starting = login?.state === 'starting'
  const waitingForBrowser = environment === 'local' && !manualLogin
  const availability = auth.data?.availability
  const action = useMutation({
    mutationFn: async (kind: 'install' | 'start' | 'submit') => {
      if (kind === 'install') {
        await installHarness(harness)
        const refreshed = await auth.refetch({ throwOnError: true })
        if (refreshed.data?.availability.status === 'available') return
      }
      if (kind === 'start' || kind === 'install') {
        setManualLogin(false)
        setCode('')
        await startHarnessLogin(harness)
      }
      if (kind === 'submit' && pending) {
        await submitHarnessLoginCode(harness, pending.id, code)
        setCode('')
      }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['harness-status'] })
  })
  const needsInstall =
    environment === 'local' &&
    !demo &&
    availability?.status === 'unavailable' &&
    availability.code === 'not-installed'
  const checkError = auth.isError || availability?.status === 'unavailable'
  // Settings already loaded the status. Decide once so a resumed attempt
  // disappearing never triggers a new login or leaves a spinner behind.
  const [startOnOpen] = useState(
    () => autoStart && availability?.status === 'login-required' && !starting && !pending
  )
  const started = useRef(false)
  const { mutate } = action
  useEffect(() => {
    if (!startOnOpen || started.current) return
    started.current = true
    mutate('start')
  }, [startOnOpen, mutate])
  const opening =
    autoStart &&
    !checkError &&
    !pending &&
    (starting || (startOnOpen && (action.isIdle || action.isPending)))
  // The shared status can still contain a failure from a previous login.
  const failure =
    action.error?.message ??
    (action.isSuccess && login?.state === 'failed' ? login.reason : undefined)
  // Keep the install button busy until the next screen's status has arrived.
  const installing =
    action.variables === 'install' &&
    (action.isPending ||
      (action.isSuccess &&
        !pending &&
        availability?.status !== 'available' &&
        !checkError &&
        !failure))
  const connected =
    !needsInstall && !installing && !starting && !pending && availability?.status === 'available'

  return {
    auth,
    needsInstall,
    installing,
    code,
    setCode,
    manualLogin,
    setManualLogin,
    pending,
    starting,
    opening,
    waitingForBrowser,
    connected,
    action,
    checkError,
    failure
  }
}
