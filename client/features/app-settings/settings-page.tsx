import { differenceInCalendarDays, format } from 'date-fns'
import { useEffect } from 'react'
import { Redirect } from 'wouter'
import { homePath } from '@/client/api/app-config'
import { Button } from '@/client/components/ui/button'
import { Skeleton } from '@/client/components/ui/skeleton'
import { useAccount } from '../account/account-provider'
import { useAppVersion } from './api'
import { HarnessSettings } from './harness-settings'
import { ProfileSettings } from './profile-settings'
import { GeneralSettings } from './general-settings'

export function SettingsPage() {
  const account = useAccount()
  useEffect(() => {
    if (account.cloud && !account.demo && account.status === 'signed-out') {
      window.location.replace('/cloud/login')
    }
  }, [account.cloud, account.demo, account.status, account.registered])
  if (account.demo) return <Redirect to={homePath()} replace />
  if (account.status === 'signed-out') return null
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-8 sm:px-10 sm:py-12">
        <h1 className="text-xl font-medium">Settings</h1>
        {account.status === 'loading' ? (
          <div className="flex flex-col gap-4" aria-label="Loading settings">
            <Skeleton className="h-7 w-32" />
            <Skeleton className="h-10 w-full max-w-md" />
            <Skeleton className="h-10 w-full max-w-md" />
          </div>
        ) : account.status === 'error' ? (
          <div className="flex flex-col items-start gap-3">
            <p role="alert">Couldn’t load your account</p>
            <Button variant="outline" onClick={account.retry}>
              Try again
            </Button>
          </div>
        ) : (
          <div className="flex w-full max-w-xl min-w-0 flex-col gap-4">
            <ProfileSettings />
            <HarnessSettings />
            <GeneralSettings />
            <Footer />
          </div>
        )}
      </div>
    </div>
  )
}

function Footer() {
  const { data } = useAppVersion()
  if (!data) return null

  const date = data.builtAt && new Date(data.builtAt)
  const days = date ? differenceInCalendarDays(new Date(), date) : 0

  return (
    <footer className="flex flex-col items-start gap-2 pt-2 text-xs leading-none text-muted-foreground">
      <div>Moi {data.version}</div>
      {date && (
        <time dateTime={data.builtAt} title={format(date, 'PPP')}>
          Updated{' '}
          {days >= 0 && days < 7
            ? new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(-days, 'day')
            : `on ${format(date, 'MMM d, yyyy')}`}
        </time>
      )}
    </footer>
  )
}
