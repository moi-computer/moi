import { join } from 'node:path'
import { expect, type Locator, type Page, takeSnapshot } from '@uiverify/bun'

import registry from '@/registry.json' with { type: 'json' }

import { suite } from './fixtures'

// Give the gallery's headless browser a software WebGL renderer for MapLibre.
if (process.platform !== 'win32') {
  if (process.env.BUN_CHROME_PATH) process.env.MOI_VISUAL_CHROME = process.env.BUN_CHROME_PATH
  process.env.BUN_CHROME_PATH = join(import.meta.dir, 'chrome-webgl.sh')
}

const { describe, test } = suite(import.meta.path)

const components = registry.items.filter(item => item.type === 'registry:ui')

type State = {
  name: string
  act: (page: Page) => Promise<void>
  shows: (page: Page) => Locator
}

const settledMap = (page: Page, zoom = 13) =>
  page.locator(`[data-settled-zoom="${zoom.toFixed(1)}"]`)

const open = (act: State['act'], shows: State['shows']): State => ({ name: 'open', act, shows })

// The states a preview reaches by interaction, captured besides its resting
// state: overlays opened, and controls switched to their other value.
const STATES: Record<string, State[]> = {
  map: [
    {
      name: 'control tooltip',
      act: async page => {
        const toggle = page.getByRole('button', { name: /fullscreen/i })
        const zoomOut = page.getByRole('button', { name: 'Zoom out', exact: true })
        await toggle.click()
        await zoomOut.hover()
        await expect(
          page.locator(':fullscreen').getByText('Zoom out', { exact: true })
        ).toBeVisible()
        await toggle.click()
        await expect(page.locator(':fullscreen')).not.toBeVisible()
        await expect(page.getByText('Zoom out', { exact: true })).toHaveCount(0)
        await zoomOut.hover()
        await expect(page.getByText('Zoom out', { exact: true })).toBeVisible()
        await expect(
          page.locator('[data-slot="map"] [data-slot="tooltip-content"]')
        ).not.toBeVisible()
      },
      shows: page => page.getByText('Zoom out', { exact: true })
    },
    {
      name: 'fullscreen control tooltip',
      act: async page => {
        const toggle = page.getByRole('button', { name: /fullscreen/i })
        const maximize = toggle.locator('.tabler-icon-maximize')
        const minimize = toggle.locator('.tabler-icon-minimize')
        await expect(maximize).toBeVisible()
        await expect(minimize).not.toBeVisible()
        await toggle.click()
        await expect(page.locator(':fullscreen')).toBeVisible()
        await expect(minimize).toBeVisible()
        await expect(maximize).not.toBeVisible()
        await page.getByRole('button', { name: 'Zoom in', exact: true }).hover()
        await expect(page.getByText('Zoom in', { exact: true })).toBeVisible()
      },
      shows: page => page.locator(':fullscreen [data-slot="tooltip-content"]')
    },
    {
      name: 'expanded attribution',
      act: async page => {
        const credit = page.getByRole('link', { name: 'OpenStreetMap', exact: true })
        const toggle = page.getByLabel('Toggle attribution')
        await expect(toggle).toBeVisible()
        await expect(credit).not.toBeVisible()
        await toggle.click()
      },
      shows: page => page.getByRole('link', { name: 'OpenStreetMap', exact: true })
    },
    {
      name: 'marker tooltip',
      act: async page => {
        await page.getByRole('button', { name: 'Route', exact: true }).click()
        await expect(settledMap(page)).toBeVisible()
        await page.locator('.maplibregl-marker').hover()
      },
      shows: page => page.getByRole('tooltip', { name: 'Route progress' })
    },
    ...['Route', 'Arcs', 'Areas', 'Clusters'].map(name => ({
      name: name.toLowerCase(),
      act: (page: Page) => page.getByRole('button', { name, exact: true }).click(),
      shows: (page: Page) => settledMap(page)
    })),
    open(
      async page => {
        const label = page.getByText('City Hall', { exact: true })
        await expect(label).not.toBeVisible()
        await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
        await expect(settledMap(page, 14)).toBeVisible()
        await label.click()
      },
      page => page.getByRole('button', { name: 'Close popup' })
    ),
    {
      name: 'expanded cluster',
      act: async page => {
        await page.getByRole('button', { name: 'Clusters' }).click()
        await expect(settledMap(page)).toBeVisible()
        await expect(settledMap(page).getByText('5', { exact: true })).toBeVisible()
        await page.locator('canvas.maplibregl-canvas').click()
        await expect(settledMap(page, 14)).toBeVisible()
        await expect(settledMap(page, 14).getByText('5', { exact: true })).not.toBeVisible()
      },
      shows: page => settledMap(page, 14)
    }
  ],
  accordion: [
    {
      name: 'second item open',
      act: page => page.getByRole('button', { name: 'Can I return it?' }).click(),
      shows: page => page.getByText('Unused items can be returned within 30 days.')
    }
  ],
  'alert-dialog': [
    open(
      page => page.getByRole('button', { name: 'Delete order' }).click(),
      page => page.getByText('Delete this order?')
    )
  ],
  carousel: [
    {
      name: 'next slide',
      act: page => page.getByRole('button', { name: 'Next slide' }).click(),
      shows: page => page.getByRole('button', { name: 'Previous slide' })
    }
  ],
  collapsible: [
    open(
      page => page.getByRole('button', { name: 'Show' }).click(),
      page => page.getByRole('button', { name: 'Hide' })
    )
  ],
  combobox: [
    open(
      page => page.getByPlaceholder('Choose a framework', { exact: true }).click(),
      page => page.getByRole('option').first()
    ),
    {
      name: 'no matches',
      act: page => page.getByPlaceholder('Choose a framework', { exact: true }).fill('cobol'),
      shows: page => page.getByText('No matches.')
    }
  ],
  'context-menu': [
    open(
      page => page.getByText('Right-click here').click({ button: 'right' }),
      page => page.getByRole('menuitem', { name: 'Duplicate' })
    )
  ],
  dialog: [
    open(
      page => page.getByRole('button', { name: 'Open dialog' }).click(),
      page => page.getByText('Edit order')
    )
  ],
  drawer: [
    open(
      page => page.getByRole('button', { name: 'Open drawer' }).click(),
      page => page.getByText('Mira Chen')
    )
  ],
  'dropdown-menu': [
    open(
      page => page.getByRole('button', { name: 'Open menu' }).click(),
      page => page.getByRole('menuitem', { name: 'Duplicate' })
    ),
    {
      name: 'submenu',
      act: async page => {
        await page.getByRole('button', { name: 'Open menu' }).click()
        await page.getByRole('menuitem', { name: 'Move to' }).hover()
      },
      shows: page => page.getByRole('menuitem', { name: 'Archive' })
    }
  ],
  'hover-card': [
    open(
      page => page.getByRole('button', { name: 'Hover for details' }).hover(),
      page => page.getByText('Five orders since March.')
    )
  ],
  popover: [
    open(
      page => page.getByRole('button', { name: 'Open popover' }).click(),
      page => page.getByText('Delivery details')
    )
  ],
  'radio-group': [
    {
      name: 'second option',
      act: page => page.getByRole('radio', { name: 'Express delivery' }).click(),
      shows: page => page.getByRole('radio', { name: 'Express delivery', checked: true })
    }
  ],
  select: [
    open(
      page => page.getByRole('combobox').click(),
      page => page.getByRole('option').first()
    )
  ],
  tabs: [
    {
      name: 'second tab',
      act: page => page.getByRole('tab', { name: 'Activity' }).click(),
      shows: page => page.getByRole('tab', { name: 'Activity', selected: true })
    }
  ],
  toggle: [
    {
      name: 'pressed',
      act: page => page.getByRole('button', { name: 'Toggle bold' }).click(),
      shows: page => page.getByRole('button', { name: 'Toggle bold', pressed: true })
    }
  ],
  tooltip: [
    open(
      page => page.getByRole('button', { name: 'Hover', exact: true }).hover(),
      page => page.getByText('Open order details')
    )
  ]
}

async function showComponent(page: Page, name: string) {
  const basemapStyles: string[] = []
  if (name === 'map') {
    page.route('https://tiles.openfreemap.org/styles/**', route => {
      basemapStyles.push(new URL(route.request().url()).pathname)
      return route.fulfill({
        json: {
          version: 8,
          sources: {
            places: {
              type: 'geojson',
              data: { type: 'FeatureCollection', features: [] },
              attribution: '<a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            }
          },
          layers: [
            { id: 'background', type: 'background', paint: { 'background-color': '#e4e9e7' } },
            { id: 'places', type: 'circle', source: 'places' }
          ]
        }
      })
    })
  }
  await page.goto(`/#ui/${name}`)
  if (name === 'map') await expect(settledMap(page)).toBeVisible()
  await expect(page.locator('main > *').first()).toBeAttached()
  return basemapStyles
}

describe('UI components', { viewports: { '': { width: 800, height: 600 } } }, () => {
  test(
    'Map, page theme',
    async page => {
      const styles = await showComponent(page, 'map')
      expect(styles).toEqual(['/styles/positron'])

      await page.goto('about:blank')
      await page.addInitScript(() => {
        document.addEventListener('DOMContentLoaded', () => {
          document.documentElement.classList.add('dark')
        })
      })
      await page.goto('/#ui/map')
      await page.waitUntil('map requests the dark basemap', () => styles.includes('/styles/dark'))
      await expect(settledMap(page)).toBeVisible()
    },
    { colorScheme: 'dark' }
  )

  test('Map, clustered places', async page => {
    await showComponent(page, 'map')
    const pins = page.locator('.maplibregl-marker[tabindex="0"]')
    await expect(pins).toHaveCount(3)
    await page.getByRole('button', { name: 'Zoom out', exact: true }).click()
    await expect(settledMap(page, 12)).toBeVisible()
    await expect(pins).toHaveCount(0)
    await takeSnapshot()

    // At zoom 12 the three places form one cluster over the center of the map.
    await page.locator('canvas.maplibregl-canvas').click()
    await expect(settledMap(page, 13)).toBeVisible()
    await expect(pins).toHaveCount(3)
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
    await expect(settledMap(page, 14)).toBeVisible()
    await page.getByText('Public Library', { exact: true }).click()
    await expect(page.locator('.maplibregl-popup').getByText('Public Library')).toBeVisible()
  })

  test('Map, keyboard marker tooltip', async page => {
    // The visual runner has no keyboard action. Drive focus and Escape in Chrome.
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        const focus = document.createElement('button')
        focus.textContent = 'Focus route marker'
        focus.onclick = () => document.querySelector<HTMLElement>('.maplibregl-marker')?.focus()
        const escape = document.createElement('button')
        escape.textContent = 'Press Escape'
        escape.onmousedown = event => event.preventDefault()
        escape.onclick = () => {
          document.activeElement?.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
          )
        }
        document.body.prepend(focus, escape)
      })
    })
    await showComponent(page, 'map')
    await page.getByRole('button', { name: 'Route', exact: true }).click()
    await expect(settledMap(page)).toBeVisible()

    await page.getByRole('button', { name: 'Focus route marker' }).click()
    const marker = page.locator('.maplibregl-marker:focus')
    const tooltip = page.getByRole('tooltip', { name: 'Route progress' })
    await expect(marker).toHaveAttribute('tabindex', '0')
    await expect(tooltip).toBeVisible()
    await marker.hover()
    const escape = page.getByRole('button', { name: 'Press Escape' })
    await escape.hover()
    await expect(tooltip).toBeVisible()
    await escape.click()
    await expect(tooltip).not.toBeVisible()
    await expect(marker).toBeVisible()
    await page.getByRole('button', { name: 'Focus route marker' }).remove()
    await page.getByRole('button', { name: 'Press Escape' }).remove()
  })

  for (const component of components) {
    test(component.title, async page => {
      await showComponent(page, component.name)
      await takeSnapshot()
    })

    for (const state of STATES[component.name] ?? []) {
      test(`${component.title}, ${state.name}`, async page => {
        await showComponent(page, component.name)
        await state.act(page)
        await expect(state.shows(page)).toBeVisible()
        await takeSnapshot()
      })
    }
  }
})
