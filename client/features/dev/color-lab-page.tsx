import { IconPointer2 } from '@tabler/icons-react'
import { converter, formatHex, formatHex8, wcagContrast } from 'culori'
import { useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'wouter'

import { Button } from '@/client/components/ui/button'
import { Input } from '@/client/components/ui/input'
import { Switch } from '@/client/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/client/components/ui/tabs'
import { toast } from '@/client/components/ui/toast'
import { cn } from '@/client/lib/cn'
import { getWorkspaceColorProps } from '@/client/runtime/workspace-theme'
import { PROFILE_COLORS } from '@/lib/collab/colors'
import { palette } from '@/lib/palette'
import { COLOR_THEMES, type ColorTheme } from '@/lib/themes'
import { Badge } from '@/ui-components/badge'

const themes = Object.keys(COLOR_THEMES) as ColorTheme[]
const surfaces = ['Workspace', 'Vivid', 'Dark'] as const
type Surface = (typeof surfaces)[number]

const swatches = {
  primary: 'bg-primary',
  'primary-foreground': 'bg-primary-foreground',
  background: 'bg-background',
  foreground: 'bg-foreground',
  muted: 'bg-muted',
  'muted-foreground': 'bg-muted-foreground',
  accent: 'bg-accent',
  'accent-foreground': 'bg-accent-foreground',
  border: 'bg-border',
  input: 'bg-input',
  ring: 'bg-ring',
  card: 'bg-card',
  'card-foreground': 'bg-card-foreground',
  popover: 'bg-popover',
  'popover-foreground': 'bg-popover-foreground',
  success: 'bg-success',
  destructive: 'bg-destructive',
  'chart-1': 'bg-chart-1',
  'chart-2': 'bg-chart-2',
  'chart-3': 'bg-chart-3',
  'chart-4': 'bg-chart-4',
  'chart-5': 'bg-chart-5'
}

const oklch = converter('oklch')

function colorValue(css: string, perceptual = false) {
  const color = oklch(css)
  if (!color) return ''
  const alpha = color.alpha ?? 1
  if (!perceptual) return (alpha < 1 ? formatHex8(color) : formatHex(color)).toUpperCase()
  const hue = color.c < 0.0001 ? 0 : (color.h ?? 0)
  return `oklch(${+color.l.toFixed(4)} ${+color.c.toFixed(4)} ${+hue.toFixed(2)}${alpha < 1 ? ' / ' + alpha : ''})`
}

async function copy(value: string) {
  try {
    await navigator.clipboard.writeText(value)
    toast.add({ type: 'success', title: `Copied ${value}` })
  } catch {
    toast.add({ type: 'error', title: 'Couldn’t copy color', description: value })
  }
}

type Samples = Record<string, string>

function contrast(text: string, surface: string) {
  if (!text || !surface) return '…'
  return `${wcagContrast(colorValue(text), colorValue(surface)).toFixed(2)}:1`
}

type ThemePreviewProps = {
  color: ColorTheme
  surface: Surface
  samples: Samples
}

function ThemePreview({ color, surface, samples }: ThemePreviewProps) {
  const primary = samples[`${color}.primary`]
  const background = samples[`${color}.background`]
  const hex = colorValue(primary)
  const label = COLOR_THEMES[color].label

  return (
    <article
      aria-label={label}
      className={cn('overflow-hidden rounded-xl ring-1 ring-border', surface === 'Dark' && 'dark')}
      {...getWorkspaceColorProps(color)}
    >
      <div data-vivid={surface === 'Vivid' || undefined} className="bg-background text-foreground">
        <div className="flex items-center justify-between bg-primary px-5 py-4 text-primary-foreground">
          <div>
            <h2 className="text-lg font-medium">{label}</h2>
            <p className="font-mono text-xs">{hex}</p>
          </div>
          <span aria-hidden="true" className="text-4xl font-medium tracking-tight">
            Aa
          </span>
        </div>
        <div className="p-4">
          <dl className="grid grid-cols-[1fr_auto] items-center gap-y-1.5 text-sm">
            <dt>Foreground</dt>
            <dd className="text-right font-mono text-xs">
              {contrast(samples[`${color}.foreground`], background)}
            </dd>
            <dt className="text-muted-foreground">Secondary text</dt>
            <dd className="text-right font-mono text-xs">
              {contrast(samples[`${color}.muted-foreground`], background)}
            </dd>
            <dt>Text on primary</dt>
            <dd className="text-right font-mono text-xs">
              {contrast(samples[`${color}.primary-foreground`], primary)}
            </dd>
          </dl>
          <div className="mt-4 flex gap-2 border-t pt-3">
            <Button size="sm" disabled={!hex} onClick={() => copy(hex)}>
              Copy hex
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={!hex}
              onClick={() => copy(colorValue(primary, true))}
            >
              Copy OKLCH
            </Button>
          </div>
        </div>
      </div>
    </article>
  )
}

type ColorComparisonProps = { surface: Surface }

function ColorComparison({ surface }: ColorComparisonProps) {
  const root = useRef<HTMLDivElement>(null)
  const [samples, setSamples] = useState<Samples>({})
  const [query, setQuery] = useState('')
  const [showOklch, setShowOklch] = useState(false)

  // Read the browser's resolved mixes, including after a stylesheet hot reload.
  useLayoutEffect(() => {
    const elements = root.current!.querySelectorAll<HTMLElement>('[data-sample]')
    let previous: Samples = {}
    function measure() {
      if (document.hidden) return
      const next: Samples = {}
      for (const element of elements) {
        next[element.dataset.sample!] = getComputedStyle(element).backgroundColor
      }
      if (Object.keys(next).some(key => next[key] !== previous[key])) {
        previous = next
        setSamples(next)
      }
    }
    measure()
    const timer = window.setInterval(measure, 1000)
    return () => window.clearInterval(timer)
  }, [surface])

  const filter = query.trim().toLowerCase().replace(/^--/, '')
  return (
    <div ref={root}>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {themes.map(color => (
          <ThemePreview key={color} color={color} surface={surface} samples={samples} />
        ))}
      </div>

      {Object.entries(palette).map(([name, shades]) => (
        <section key={name} className="mt-10">
          <h2 className="text-lg font-medium capitalize">{name}</h2>
          <div className="mt-3 grid grid-cols-3 gap-x-1 gap-y-3 sm:grid-cols-6 lg:auto-cols-fr lg:grid-flow-col lg:grid-cols-none">
            {Object.entries(shades).map(([shade, value]) => {
              const hex = colorValue(value)
              return (
                <button
                  type="button"
                  key={shade}
                  title={`Copy ${name}-${shade}`}
                  onClick={() => copy(hex)}
                  className="cursor-pointer rounded-lg text-left hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <svg
                    aria-hidden="true"
                    className="block h-14 w-full rounded-lg ring-1 ring-border"
                  >
                    <rect width="100%" height="100%" fill={value} />
                  </svg>
                  <span className="mt-2 block px-1 text-sm font-medium">{shade}</span>
                  <span className="block px-1 font-mono text-xs text-muted-foreground">{hex}</span>
                </button>
              )
            })}
          </div>
        </section>
      ))}

      <section className="mt-10">
        <h2 className="text-lg font-medium">Collaboration</h2>
        <div
          className={cn(
            'mt-3 grid grid-cols-2 gap-4 rounded-xl bg-background p-5 ring-1 ring-border sm:grid-cols-4 lg:grid-cols-8',
            surface === 'Dark' && 'dark'
          )}
        >
          {PROFILE_COLORS.map(color => (
            <div key={color} data-collab-color={color} className="flex flex-col items-start">
              <IconPointer2
                size={24}
                stroke={1.5}
                className="fill-collab stroke-white drop-shadow-xs"
              />
              <Badge data-sample={color} className="-mt-2 ml-4 bg-collab text-collab-foreground">
                {color}
              </Badge>
              <button
                type="button"
                className="mt-2 ml-4 cursor-pointer font-mono text-xs text-foreground hover:underline"
                onClick={() => copy(colorValue(samples[color]))}
              >
                {colorValue(samples[color])}
              </button>
            </div>
          ))}
        </div>
      </section>

      <section className="mt-10">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-medium">Color tokens</h2>
          <div className="flex items-center gap-4">
            <Input
              type="search"
              aria-label="Filter tokens"
              placeholder="Filter tokens"
              className="w-40"
              value={query}
              onChange={event => setQuery(event.target.value)}
            />
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={showOklch} onCheckedChange={setShowOklch} />
              OKLCH
            </label>
          </div>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          Click a value to copy it. Hex values include alpha for translucent colors.
        </p>
        <div className="mt-4 max-h-[75dvh] overflow-auto rounded-xl bg-background ring-1 ring-border">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 z-10 bg-muted">
              <tr>
                <th scope="col" className="sticky left-0 bg-muted px-3 py-2 font-medium">
                  Token
                </th>
                {themes.map(color => (
                  <th key={color} scope="col" className="px-3 py-2 font-medium">
                    {COLOR_THEMES[color].label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Object.entries(swatches).map(([name, utility]) => (
                <tr key={name} hidden={!name.includes(filter)} className="border-t">
                  <th
                    scope="row"
                    className="sticky left-0 bg-background px-3 font-mono text-xs font-normal whitespace-nowrap"
                  >
                    --{name}
                  </th>
                  {themes.map(color => {
                    const id = `${color}.${name}`
                    const value = colorValue(samples[id], showOklch)
                    return (
                      <td key={color} className="p-1">
                        <button
                          type="button"
                          title={`Copy ${COLOR_THEMES[color].label} --${name}`}
                          className="flex w-full cursor-pointer items-center gap-2 rounded-md p-2 font-mono text-xs whitespace-nowrap hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
                          onClick={() => copy(value)}
                        >
                          <span
                            className={cn(
                              'rounded-sm ring-1 ring-border',
                              surface === 'Dark' && 'dark'
                            )}
                            {...getWorkspaceColorProps(color)}
                          >
                            <span
                              className="block rounded-sm bg-background"
                              data-vivid={surface === 'Vivid' || undefined}
                            >
                              <span
                                data-sample={id}
                                className={cn('block size-5 rounded-sm', utility)}
                              />
                            </span>
                          </span>
                          {value}
                        </button>
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {!Object.keys(swatches).some(name => name.includes(filter)) && (
            <p className="p-4 text-sm">No matching tokens</p>
          )}
        </div>
      </section>
    </div>
  )
}

export function ColorLabPage() {
  return (
    <main className="mx-auto max-w-[90rem] px-4 py-8 sm:px-8">
      <Link href="/dev" className="text-sm text-muted-foreground hover:text-foreground">
        ← Dev pages
      </Link>
      <Tabs defaultValue="Workspace" className="mt-5 gap-6">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-medium tracking-tight">Color lab</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Compare text contrast across themes. Higher ratios mean more contrast.
            </p>
          </div>
          <TabsList aria-label="Surface">
            {surfaces.map(surface => (
              <TabsTrigger key={surface} value={surface}>
                {surface}
              </TabsTrigger>
            ))}
          </TabsList>
        </header>
        {surfaces.map(surface => (
          <TabsContent key={surface} value={surface}>
            <ColorComparison surface={surface} />
          </TabsContent>
        ))}
      </Tabs>
    </main>
  )
}
