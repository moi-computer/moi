import type { ComponentProps, ReactNode, Ref } from 'react'

import { IconCircleCheckFilled } from '@tabler/icons-react'

import { AgentBlobatar } from '@/client/components/shared/agent-blobatar'
import { useWorkspaceLayoutCtx } from '@/client/features/workspace/workspace-layout-context'
import { BottomPanel } from '@/client/components/shared/bottom-panel'
import { cn } from '@/client/lib/cn'
import { getWorkspaceColorProps, getWorkspaceRadiusStyle } from '@/client/runtime/workspace-theme'
import {
  AGENT_THEMES,
  type AgentThemeConfig,
  COLOR_THEMES,
  type ColorThemeConfig,
  FONT_THEMES,
  RADIUS_THEMES,
  type RadiusThemeConfig,
  resolveWorkspaceTheme
} from '@/lib/themes'
import type { AgentTheme, ColorTheme, FontTheme, RadiusTheme, WorkspaceTheme } from '@/lib/types'

const FONT_OPTIONS = Object.entries(FONT_THEMES) as [FontTheme, (typeof FONT_THEMES)[FontTheme]][]

const COLOR_OPTIONS = Object.entries(COLOR_THEMES) as [ColorTheme, ColorThemeConfig][]

const RADIUS_OPTIONS = Object.entries(RADIUS_THEMES) as [RadiusTheme, RadiusThemeConfig][]

const AGENT_OPTIONS = Object.entries(AGENT_THEMES) as [AgentTheme, AgentThemeConfig][]

const THEME_OPTION_CLASS =
  'relative w-full rounded-lg text-left ring-1 ring-border transition-opacity outline-none focus-visible:ring-3 focus-visible:ring-ring/50'

type ThemeOptionGroupProps = {
  children: ReactNode
  className?: string
  gridClassName?: string
  label: string
}

function ThemeOptionGroup({ children, className, gridClassName, label }: ThemeOptionGroupProps) {
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <p className="text-xs font-medium">{label}</p>
      <div
        role="group"
        aria-label={label}
        className={cn(
          'grid grid-cols-2 gap-2 @2xl/workspace:grid-cols-4 @4xl/workspace:grid-cols-2',
          gridClassName
        )}
      >
        {children}
      </div>
    </div>
  )
}

type ThemeOptionProps = ComponentProps<'button'> & {
  active: boolean
}

function ThemeOption({ active, children, className, ...props }: ThemeOptionProps) {
  return (
    <button
      {...props}
      type="button"
      aria-pressed={active}
      className={cn(
        THEME_OPTION_CLASS,
        'flex items-center gap-2 p-3',
        className,
        !active && 'cursor-pointer pr-9 opacity-70 hover:opacity-100'
      )}
    >
      <div className="flex flex-1 flex-col justify-center">{children}</div>
      {active && <IconCircleCheckFilled size={20} stroke={1.5} aria-hidden="true" />}
    </button>
  )
}

type ThemePanelProps = {
  onClose: () => void
  ref?: Ref<HTMLDivElement>
}

export function ThemePanel({ onClose, ref }: ThemePanelProps) {
  const { layout, setLayout } = useWorkspaceLayoutCtx()
  const theme = resolveWorkspaceTheme(layout.theme)

  function setTheme(update: Partial<WorkspaceTheme>) {
    setLayout({ theme: { ...theme, ...update } })
  }

  return (
    <BottomPanel ref={ref} title="Theme" onClose={onClose} className="@4xl/workspace:max-w-5xl">
      <div className="grid grid-cols-1 gap-4 @4xl/workspace:grid-cols-[repeat(2,minmax(0,1fr))_0.5rem_repeat(2,minmax(0,1fr))_0.5rem_minmax(0,1fr)_0.5rem_minmax(0,1fr)] @4xl/workspace:gap-x-2">
        <ThemeOptionGroup
          label="Font"
          className="@4xl/workspace:col-span-2 @4xl/workspace:col-start-1"
        >
          {FONT_OPTIONS.map(([key, config]) => (
            <ThemeOption
              key={key}
              active={key === theme.font}
              onClick={() => setTheme({ font: key })}
              style={{ fontFamily: config.sans }}
            >
              <span className="text-sm font-medium">{config.label}</span>
            </ThemeOption>
          ))}
        </ThemeOptionGroup>

        <ThemeOptionGroup
          label="Colors"
          className="@4xl/workspace:col-span-2 @4xl/workspace:col-start-4"
        >
          {COLOR_OPTIONS.map(([key, preset]) => (
            <ThemeOption
              key={key}
              active={key === theme.color}
              className="bg-background text-foreground"
              onClick={() => setTheme({ color: key })}
              {...getWorkspaceColorProps(key)}
            >
              <div className="flex gap-2">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-primary text-[9px] leading-none font-bold text-primary-foreground">
                  Aa
                </span>
                <span className="text-sm font-medium">{preset.label}</span>
              </div>
            </ThemeOption>
          ))}
        </ThemeOptionGroup>

        <ThemeOptionGroup
          label="Radius"
          className="@4xl/workspace:col-start-7"
          gridClassName="@4xl/workspace:grid-cols-1"
        >
          {RADIUS_OPTIONS.map(([key, preset]) => (
            <ThemeOption
              key={key}
              active={key === theme.radius}
              onClick={() => setTheme({ radius: key })}
              style={getWorkspaceRadiusStyle(key)}
            >
              <div className="flex items-center gap-2">
                <span
                  className="size-5 shrink-0 rounded-sm bg-card texture-checker-2.5 shadow-xs"
                  aria-hidden="true"
                />
                <span className="text-sm font-medium">{preset.label}</span>
              </div>
            </ThemeOption>
          ))}
        </ThemeOptionGroup>

        <ThemeOptionGroup
          label="Agent"
          className="@4xl/workspace:col-start-9"
          gridClassName="@4xl/workspace:grid-cols-1"
        >
          {AGENT_OPTIONS.map(([key, preset]) => (
            <ThemeOption
              key={key}
              active={key === theme.agent}
              onClick={() => setTheme({ agent: key })}
            >
              <div className="flex items-center gap-2">
                <span className="flex size-5 shrink-0 items-center justify-center">
                  <AgentBlobatar preset={key} color="primary" size={28} />
                </span>
                <span className="text-sm font-medium">{preset.label}</span>
              </div>
            </ThemeOption>
          ))}
        </ThemeOptionGroup>
      </div>
    </BottomPanel>
  )
}
