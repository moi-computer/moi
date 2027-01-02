import { WIDGET_PROPERTY_BOUNDARY, WIDGET_UTILITY_BREAK } from '@/lib/applet-css'

type Slot = {
  groups: Map<string, UtilityGroup>
  mounted: UtilityGroup[]
  element?: HTMLStyleElement
}

type UtilityGroup = {
  slot: Slot
  source: string
  token: string
  owners: number
  mounts: number
}

const slots: Slot[] = []
let nextToken = 0

let hostProperties: Map<string, string> | undefined

function hostHasProperties(block: string): boolean {
  if (
    typeof CSSPropertyRule === 'undefined' ||
    typeof CSSSupportsRule === 'undefined' ||
    typeof CSSStyleSheet === 'undefined' ||
    !CSSStyleSheet.prototype.replaceSync
  )
    return false
  if (!hostProperties) {
    hostProperties = new Map()
    for (const sheet of document.styleSheets) {
      if (!sheet.href?.startsWith(location.origin + '/') || sheet.disabled || sheet.media.length)
        continue
      try {
        for (const rule of sheet.cssRules) {
          if (rule instanceof CSSPropertyRule) hostProperties.set(rule.name, rule.cssText)
        }
      } catch {}
    }
  }
  const registered = hostProperties
  if (!registered.size) return false
  try {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(block)
    const rules = [...sheet.cssRules]
    const reset = rules.pop()
    return (
      rules.length > 0 &&
      rules.every(
        rule => rule instanceof CSSPropertyRule && registered.get(rule.name) === rule.cssText
      ) &&
      reset instanceof CSSLayerBlockRule &&
      reset.name === 'properties' &&
      reset.cssRules.length > 0 &&
      [...reset.cssRules].every(
        child => child instanceof CSSSupportsRule && !CSS.supports(child.conditionText)
      )
    )
  } catch {
    return false
  }
}

function intern(source: string, index: number): UtilityGroup {
  const slot = (slots[index] ??= { groups: new Map(), mounted: [] })
  let group = slot.groups.get(source)
  if (!group) {
    group = { slot, source, token: `moi-u-${++nextToken}`, owners: 0, mounts: 0 }
    slot.groups.set(source, group)
  }
  group.owners++
  return group
}

export function prepareWidgetStyle(text: string, name: string) {
  const scope = `[data-applet="widgets/${name}"]`
  const marker = `moi-widget-${name}`
  const [before, properties, after] = text.split(WIDGET_PROPERTY_BOUNDARY)
  const css =
    properties && after !== undefined && hostHasProperties(properties) ? before + after : text
  const parts = css.split(WIDGET_UTILITY_BREAK)
  const groups = parts
    .slice(1, -1)
    .map((source, index) => intern(source.replaceAll(scope, '[data-applet]'), index))
  const local = parts.length === 1 ? css : parts[0] + parts.at(-1)
  return {
    css: local.replaceAll(scope, `.${marker}:where(${scope})`),
    classes: [marker, ...groups.map(group => group.token)].join(' '),
    groups
  }
}

export function forgetWidgetUtilities(groups: UtilityGroup[]) {
  for (const group of groups) {
    if (--group.owners === 0) group.slot.groups.delete(group.source)
  }
}

export function mountWidgetUtilities(groups: UtilityGroup[]) {
  for (const group of groups) {
    if (group.mounts++ !== 0) continue
    const { slot, source, token } = group
    if (!slot.element) {
      slot.element = document.createElement('style')
      document.head.insertBefore(
        slot.element,
        document.head.querySelector('style[data-applet-style]')
      )
    }
    const rule = source.replaceAll('[data-applet]', `.${token}:where([data-applet])`)
    slot.element.sheet!.insertRule(`@layer utilities{${rule}}`, slot.mounted.length)
    slot.mounted.push(group)
  }
  return () => {
    for (const group of groups) {
      if (--group.mounts !== 0) continue
      const { slot } = group
      const index = slot.mounted.indexOf(group)
      slot.mounted.splice(index, 1)
      if (slot.mounted.length) {
        slot.element!.sheet!.deleteRule(index)
      } else {
        slot.element!.remove()
        slot.element = undefined
      }
    }
  }
}
