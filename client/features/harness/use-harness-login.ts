import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useAppConfig } from '@/client/api/app-config'
import type { LoginHarnessType } from '@/lib/harnesses'
import { installHarness, startHarnessLogin, submitHarnessLoginCode, useHarnessStatus } from './api'

export function useHarnessLogin(harness: LoginHarnessType) {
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
  const install = useMutation({
    mutationFn: async () => {
      await installHarness(harness)
      await auth.refetch({ throwOnError: true })
    }
  })
  const action = useMutation({
    mutationFn: async (kind: 'start' | 'submit') => {
      if (kind === 'start') {
        setManualLogin(false)
        setCode('')
        return startHarnessLogin(harness)
      }
      if (pending) {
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
  // Start once after a successful check, including after installation or a retry.
  // If an existing attempt disappears, wait for the user to retry it.
  const [sawLoginAttempt, setSawLoginAttempt] = useState(starting || !!pending)
  if (!sawLoginAttempt && (starting || pending)) setSawLoginAttempt(true)
  const needsLogin = !auth.isError && availability?.status === 'login-required'
  const shouldStart = needsLogin && !sawLoginAttempt && action.isIdle && !install.isPending
  const started = useRef(false)
  const { mutate } = action
  useEffect(() => {
    if (!shouldStart || started.current) return
    started.current = true
    mutate('start')
  }, [shouldStart, mutate])
  const failure = action.error?.message ?? (login?.state === 'failed' ? login.reason : undefined)
  // Keep the install button busy until the next screen's status has arrived.
  const installing =
    install.isPending || (install.isSuccess && needsLogin && !sawLoginAttempt && !failure)
  const opening =
    !installing &&
    !checkError &&
    !pending &&
    (starting || shouldStart || (action.isPending && action.variables === 'start'))
  const connected = !installing && !starting && !pending && availability?.status === 'available'

  return {
    auth,
    needsInstall,
    install,
    installing,
    code,
    setCode,
    manualLogin,
    setManualLogin,
    pending,
    opening,
    waitingForBrowser,
    connected,
    action,
    checkError,
    failure
  }
}
