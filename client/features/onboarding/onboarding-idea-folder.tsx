import { useId, useState } from 'react'
import { WorkspaceFolder } from '@/client/components/shared/workspace-folder'
import { WorkspaceIcon } from '@/client/components/shared/workspace-icon'
import { cn } from '@/client/lib/cn'
import { resolveIdentityIcon } from '@/client/lib/identity-icon-registry'
import { getWorkspaceThemeStyle } from '@/client/runtime/workspace-theme'
import { resolveWorkspaceTheme } from '@/lib/themes'
import type { OnboardingIdea } from '@/lib/onboarding'

type OnboardingIdeaFolderProps = {
  idea: OnboardingIdea
  state: 'available' | 'building' | 'failed' | 'hidden'
  onSelect: () => void
}

export function OnboardingIdeaFolder({ idea, state, onSelect }: OnboardingIdeaFolderProps) {
  const theme = resolveWorkspaceTheme(idea.theme)
  const descriptionId = useId()
  const viewsId = useId()
  const [tilts] = useState(() =>
    idea.views.map(() =>
      Math.random() < 0.5 ? '-rotate-1 first:-rotate-2' : 'rotate-1 first:rotate-2'
    )
  )

  return (
    <button
      type="button"
      aria-label={`Build ${idea.name}`}
      aria-describedby={`${descriptionId} ${viewsId}`}
      aria-busy={state === 'building'}
      disabled={state !== 'available'}
      onClick={onSelect}
      style={getWorkspaceThemeStyle(theme)}
      className={cn(
        'group mx-auto flex w-full max-w-sm min-w-0 flex-col rounded-2xl text-left font-sans text-foreground outline-none',
        (state === 'building' || state === 'failed') && [
          'lg:first:translate-x-[calc(100%+--spacing(8))] lg:last:-translate-x-[calc(100%+--spacing(8))]',
          'lg:motion-safe:transition-[translate] lg:motion-safe:duration-600'
        ],
        'focus-visible:ring-3 focus-visible:ring-ring/50 enabled:cursor-pointer disabled:cursor-default',
        state === 'hidden' && 'hidden lg:invisible lg:flex'
      )}
    >
      <WorkspaceFolder size="xl">
        <span id={viewsId} className="absolute inset-x-14 top-8 grid h-27 grid-rows-3">
          {idea.views.map((view, index) => {
            const Icon = resolveIdentityIcon(view.icon)
            return (
              <span
                key={index}
                className={cn(
                  'relative h-32 min-w-0 rounded-lg bg-primary text-sm font-medium text-primary-foreground shadow-sm',
                  'first:-translate-x-7 last:translate-x-7',
                  'first:bg-[color-mix(in_oklch,var(--primary),var(--foreground)_30%)]',
                  'nth-2:bg-[color-mix(in_oklch,var(--primary),var(--foreground)_15%)]',
                  tilts[index],
                  'motion-safe:transition-[translate] motion-safe:duration-200',
                  state === 'available' && [
                    'motion-safe:group-hover:-translate-y-1 motion-safe:group-focus-visible:-translate-y-1',
                    'motion-safe:last:group-hover:-translate-y-2 motion-safe:last:group-focus-visible:-translate-y-2'
                  ],
                  state === 'building' && [
                    'motion-safe:animate-out motion-safe:animation-duration-1000 motion-safe:slide-out-to-top-2',
                    'motion-safe:direction-alternate motion-safe:repeat-infinite',
                    'motion-safe:[animation-delay:1s] motion-safe:last:[animation-delay:1.4s] motion-safe:nth-2:[animation-delay:1.2s]'
                  ]
                )}
              >
                <span className="flex h-9 items-center gap-1.5 px-3">
                  {Icon && <Icon aria-hidden size={16} stroke={1.75} className="shrink-0" />}
                  <span className="truncate" title={view.name}>
                    {view.name}
                  </span>
                </span>
              </span>
            )
          })}
        </span>
      </WorkspaceFolder>
      <span className="mt-4 flex items-center justify-center gap-2 px-2 text-center text-lg font-medium wrap-anywhere">
        <WorkspaceIcon
          icon={{ type: 'glyph', value: idea.icon, background: 'theme' }}
          workspaceTheme={theme}
          className="size-5 shrink-0 rounded-sm"
        />
        {idea.name}
      </span>
      <span id={descriptionId} className="mt-2 px-2 text-center text-sm text-balance wrap-anywhere">
        {idea.description}
      </span>
    </button>
  )
}
