import { describe, expect, test } from 'bun:test'
import tailwind from 'bun-plugin-tailwind'
import { formatHex, wcagLuminance } from 'culori'
import { join } from 'path'
import postcss from 'postcss'
import { PROFILE_COLORS } from '../../lib/collab/colors'
import { palette } from '../../lib/palette'
import { COLOR_THEMES } from '../../lib/themes'

describe('semantic color token CSS', () => {
  test('ships workspace and vivid mixes with all referenced Tailwind colors', async () => {
    const build = await Bun.build({
      entrypoints: [join(import.meta.dir, '../../client/index.css')],
      plugins: [tailwind],
      minify: true
    })
    expect(build.success).toBe(true)
    const css = await Promise.all(
      build.outputs.filter(output => output.path.endsWith('.css')).map(output => output.text())
    )
    const root = postcss.parse(css.join('\n'))
    const shades = new Map<string, string>()
    root.walkDecls(/^--color-/, declaration => {
      shades.set(declaration.prop, declaration.value)
    })
    const colorCss = await Bun.file(join(import.meta.dir, '../../client/colors.css')).text()
    for (const reference of new Set(colorCss.match(/--color-[\w-]+/g))) {
      expect(shades.has(reference), reference).toBe(true)
    }
    for (const [name, scale] of Object.entries(palette)) {
      let previous = 1
      for (const [step, expected] of Object.entries(scale)) {
        const token = `--color-${name}-${step}`
        const shade = shades.get(token)
        if (!shade) throw new Error(`Missing ${token}`)
        expect(formatHex(shade)).toBe(formatHex(expected))
        const luminance = wcagLuminance(shade)
        expect(luminance).toBeLessThan(previous)
        previous = luminance
      }
    }
    expect(COLOR_THEMES.tangerine.primary).toBe(palette.orange[500])

    for (const scope of ['[data-themed=true]', '[data-vivid]']) {
      const mixes = new Set<string>()
      root.walkRules(rule => {
        if (!rule.selector.includes(scope)) return
        rule.walkDecls(declaration => {
          if (declaration.value.includes('color-mix(')) mixes.add(declaration.prop)
        })
      })
      const pair =
        scope === '[data-vivid]'
          ? ['--primary', '--primary-foreground']
          : ['--background', '--foreground']
      for (const token of [
        ...pair,
        '--muted',
        '--muted-foreground',
        '--accent',
        '--border',
        '--ring'
      ]) {
        expect(mixes).toContain(token)
      }
    }
  })

  test('maps each utility to a color declared once in its owning scopes', async () => {
    const [colorCss, themeCss] = await Promise.all([
      Bun.file(join(import.meta.dir, '../../client/colors.css')).text(),
      Bun.file(join(import.meta.dir, '../../client/theme.css')).text()
    ])
    const variables = new Set<string>()

    postcss.parse(themeCss).walkDecls(/^--color-/, declaration => {
      const variable = declaration.prop.replace('--color-', '--')
      expect(variables.has(variable)).toBe(false)
      expect(declaration.value).toBe(`var(${variable})`)
      variables.add(variable)
    })

    expect(variables.size).toBeGreaterThan(0)

    const declarations = new Map<string, string[]>()
    postcss.parse(colorCss).each(rule => {
      if (rule.type !== 'rule') return
      for (const selector of rule.selectors) {
        const props = declarations.get(selector) ?? []
        rule.each(node => {
          if (node.type === 'decl' && variables.has(node.prop)) props.push(node.prop)
        })
        declarations.set(selector, props)
      }
    })

    const collab = ['--collab', '--collab-foreground']
    const theme = [...variables].filter(variable => !collab.includes(variable)).sort()
    for (const selector of [
      ':root',
      '.dark',
      "[data-themed='false']",
      ".dark [data-themed='false']"
    ]) {
      expect(declarations.get(selector)?.sort(), selector).toEqual(theme)
    }
    for (const selector of [
      '[data-collab-color]',
      ...PROFILE_COLORS.map(color => `[data-collab-color='${color}']`)
    ]) {
      expect(declarations.get(selector)?.sort(), selector).toEqual(collab)
    }
  })
})
