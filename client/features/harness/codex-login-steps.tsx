import { useEffect, useState } from 'react'

import { IconArrowUpRight, IconCheck, IconChevronRight, IconCopy } from '@tabler/icons-react'

import { buttonVariants } from '@/client/components/ui/button'
import { cn } from '@/client/lib/cn'
import { LoginStep, LoginSteps } from './login-steps'

type CodexLoginStepsProps = {
  code: string
  url: string
}

export function CodexLoginSteps({ code, url }: CodexLoginStepsProps) {
  const [copied, setCopied] = useState(false)
  const [waiting, setWaiting] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 3000)
    return () => clearTimeout(timer)
  }, [copied])

  const copyCode = () => {
    navigator.clipboard
      ?.writeText(code)
      .then(() => setCopied(true))
      .catch(() => {})
  }

  return (
    <LoginSteps>
      <LoginStep number={1}>
        <p>Enable device code sign-in for Codex in ChatGPT settings</p>
        <a
          href="https://chatgpt.com/settings/security#security-device-code-sign-in"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-8 flex-wrap items-center justify-center gap-1 font-medium focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          Settings
          <IconChevronRight size={16} stroke={1.75} aria-hidden="true" />
          Security and login
        </a>
      </LoginStep>
      <LoginStep number={2}>
        <p>Copy the one-time device code provided below</p>
        <div className="flex h-8 items-center gap-2 rounded-lg border border-input bg-accent pr-2 pl-3">
          <code className="cursor-text text-sm font-medium select-text">{code}</code>
          <button
            type="button"
            className="relative size-4 cursor-pointer text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground"
            aria-label={copied ? 'Code copied' : 'Copy code'}
            onClick={copyCode}
          >
            <IconCopy
              className={cn(
                'absolute inset-0 transition-[opacity,filter] duration-200 motion-reduce:transition-none',
                copied && 'opacity-0 blur-[2px]'
              )}
              stroke={1.75}
              size={16}
            />
            <IconCheck
              className={cn(
                'absolute inset-0 transition-[opacity,filter] duration-200 motion-reduce:transition-none',
                !copied && 'opacity-0 blur-[2px]'
              )}
              stroke={1.75}
              size={16}
            />
          </button>
        </div>
      </LoginStep>
      <LoginStep number={3} waiting={waiting}>
        <p>Log in to ChatGPT, paste the code, and come back to this page</p>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonVariants()}
          onClick={() => setWaiting(true)}
        >
          Connect ChatGPT
          <IconArrowUpRight data-icon="inline-end" stroke={1.5} aria-hidden="true" />
        </a>
      </LoginStep>
    </LoginSteps>
  )
}
