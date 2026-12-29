import { useId } from 'react'
import { IconArrowUpRight } from '@tabler/icons-react'
import { Button, buttonVariants } from '@/client/components/ui/button'
import { Textarea } from '@/client/components/ui/textarea'
import { LoginStep, LoginSteps } from './login-steps'

type ClaudeLoginStepsProps = {
  url: string
  code: string
  onCodeChange: (code: string) => void
  submitting: boolean
  onSubmit: () => void
}

export function ClaudeLoginSteps({
  url,
  code,
  onCodeChange,
  submitting,
  onSubmit
}: ClaudeLoginStepsProps) {
  const inputId = useId()

  return (
    <LoginSteps>
      <LoginStep number={1}>
        <p>Log in to Claude to get your authorization code</p>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonVariants({ variant: 'secondary' })}
        >
          Open Claude
          <IconArrowUpRight data-icon="inline-end" stroke={1.5} aria-hidden="true" />
        </a>
      </LoginStep>
      <LoginStep number={2}>
        <form
          className="flex w-full flex-col gap-3"
          onSubmit={event => {
            event.preventDefault()
            onSubmit()
          }}
        >
          <label htmlFor={inputId} className="text-sm">
            Paste the code here
          </label>
          <Textarea
            id={inputId}
            aria-label="Authorization code"
            rows={3}
            className="field-sizing-fixed resize-none"
            value={code}
            onChange={event => onCodeChange(event.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          <Button type="submit" disabled={!code.trim() || submitting}>
            {submitting ? 'Connecting…' : 'Continue'}
          </Button>
        </form>
      </LoginStep>
    </LoginSteps>
  )
}
