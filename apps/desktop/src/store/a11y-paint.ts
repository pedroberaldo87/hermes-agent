/**
 * Paints the app text size, the legibility choices and the person's own colours onto `<html>`.
 *
 * Everything lands inline on the root (variables) or as `data-a11y-*` attributes that
 * `app/settings/accessibility/a11y-global.css` keys on, so nothing here restates a design token in
 * CSS. Order matters: the theme paints first (themes/context.tsx), then legibility, then the colour
 * overrides of the rendered appearance, so an explicit HEX always wins. The painter repaints when
 * a store changes, when the theme flips `.dark`, when the shell changes (its type tokens differ)
 * and when a followed macOS switch changes.
 *
 * App text size: each type token's stock value is read from the stylesheets (never restated
 * here) and repainted inline as `calc(<stock> * var(--ui-text-scale))`, so every word the type
 * tokens size grows together while spacing, icons and panes stay put. Text weight reads the weight
 * tokens the same way and adds one or two steps, so Medium and Bold always sit above the shell's
 * own baseline (the redesign's is 500 since HADESK-332, classic's is 400).
 */

import '@/app/settings/accessibility/a11y-global.css'

import { $colorOverrides, type ColorOverrides } from './color-overrides'
import { $legibility, type Legibility, type SystemToggle } from './legibility'
import { $uiTextScale, UI_TEXT_SCALE_DEFAULT } from './text-scale'

export const SYSTEM_QUERIES = {
  highContrast: '(prefers-contrast: more)',
  reduceMotion: '(prefers-reduced-motion: reduce)',
  reduceTransparency: '(prefers-reduced-transparency: reduce)'
} as const

type SystemKey = keyof typeof SYSTEM_QUERIES

const media = (query: string): MediaQueryList | null =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query) : null

/** Whether a System / On / Off choice is in effect right now. */
export function isToggleOn(value: SystemToggle, key: SystemKey): boolean {
  return value === 'on' || (value === 'system' && Boolean(media(SYSTEM_QUERIES[key])?.matches))
}

const WEIGHT_DELTA = { regular: 0, medium: 100, bold: 200 } as const
const LINE_MULTIPLIER = { default: 1, relaxed: 1.2, loose: 1.4 } as const
const TRACKING_EXTRA = { default: 0, wide: 0.02, wider: 0.05 } as const

/** The redesign's weight roles (tokens/type.css) and Tailwind's theme weights; their stock values
 *  are read from the stylesheets, so a token the current shell does not define is skipped. */
export const WEIGHT_TOKENS = [
  '--portal-weight-display',
  '--portal-weight-light',
  '--portal-weight-regular',
  '--portal-weight-medium',
  '--portal-weight-semibold',
  '--font-weight-light',
  '--font-weight-normal',
  '--font-weight-medium',
  '--font-weight-semibold',
  '--font-weight-bold'
] as const

/** A stock weight the painter may raise: one plain number. */
const PLAIN_WEIGHT = /^\d{3}$/
// The redesign's tracking per role (tokens/type.css); titles keep their optical -3px.
const PORTAL_TRACKING = { display: -0.01, ui: 0.01, chip: 0.04, caption: 0.06 } as const

const SMALL_TYPE_TOKENS = [
  '--portal-type-meta-size',
  '--portal-type-micro-size',
  '--portal-type-caption-size',
  '--portal-type-chip-size',
  '--text-xs'
] as const

// The stock small size those tokens carry (0.75rem); the floor only ever raises it.
const SMALL_TYPE_STOCK = '0.75rem'

/**
 * Every token that sizes text or a text line, in both shells: the redesign's type roles and its
 * settings / sidebar line boxes (tokens/type.css, tokens/sidebar.css) and Tailwind's text steps. A
 * token the current shell does not define is skipped. The conversation's sizes are derived per chat
 * surface, so a11y-global.css applies `--ui-text-scale` where they are computed instead.
 */
export const TEXT_SCALE_TOKENS = [
  '--portal-type-display-xl-size',
  '--portal-type-display-lg-size',
  '--portal-type-display-sm-size',
  '--portal-type-section-size',
  '--portal-type-body-size',
  '--portal-type-ui-size',
  '--portal-type-meta-size',
  '--portal-type-micro-size',
  '--portal-type-caption-size',
  '--portal-type-chip-size',
  '--portal-settings-row-label-size',
  '--portal-settings-h1-line',
  '--portal-settings-section-line',
  '--portal-settings-nav-title-line',
  '--portal-panel-title-line',
  '--portal-sidebar-label-line',
  '--portal-sidebar-row-line',
  '--text-xs',
  '--text-sm',
  '--text-base',
  '--text-lg',
  '--text-xl',
  '--text-2xl',
  '--text-3xl'
] as const

/** Every token whose stylesheet value the painter reads before painting over it. */
const STOCK_TOKENS: readonly string[] = [...TEXT_SCALE_TOKENS, ...WEIGHT_TOKENS]

/** A stock value the painter may multiply: one plain length, never an expression. */
const PLAIN_LENGTH = /^\d*\.?\d+(rem|px|em)$/

export interface TextScale {
  /** Percent, 100 = as designed. */
  percent: number
  /** Each type and weight token's stylesheet value (what it is with nothing painted over it). */
  stock: Readonly<Record<string, string>>
}

const NO_TEXT_SCALE: TextScale = { percent: UI_TEXT_SCALE_DEFAULT, stock: {} }

// High contrast: the quiet text steps come up to near-full ink and the hairlines get a visible weight.
const INK = (percent: number) => `color-mix(in srgb, var(--ui-base) ${percent}%, transparent)`

const HIGH_CONTRAST_VARS: Record<string, string> = {
  '--portal-text-secondary': INK(92),
  '--portal-text-tertiary': INK(88),
  '--portal-text-quaternary': INK(84),
  '--portal-composer-prompt-ink': INK(84),
  '--portal-text-chrome': INK(88),
  '--portal-rail-ink': INK(88),
  '--portal-settings-section-ink': INK(92),
  '--portal-stroke-hairline': INK(40),
  '--portal-stroke-divider': INK(40),
  '--portal-stroke-edge': INK(40),
  '--portal-stroke-control': INK(55),
  '--portal-stroke-field': INK(60),
  '--portal-stroke-strong': INK(65),
  '--portal-stroke-floating': INK(40),
  '--ui-text-secondary': INK(92),
  '--ui-text-tertiary': INK(86),
  '--ui-text-quaternary': INK(78),
  '--ui-stroke-primary': INK(55),
  '--ui-stroke-secondary': INK(45),
  '--ui-stroke-tertiary': INK(40)
}

export interface A11yPaint {
  attrs: Record<string, string>
  vars: Record<string, string>
}

export interface A11yEffective {
  highContrast: boolean
  reduceMotion: boolean
  reduceTransparency: boolean
}

/** Pure: what a preference set paints, given which followed switches are on and the text size. */
export function legibilityPaint(
  value: Legibility,
  effective: A11yEffective,
  text: TextScale = NO_TEXT_SCALE
): A11yPaint {
  const vars: Record<string, string> = {}
  const attrs: Record<string, string> = {}
  const scaled = text.percent !== UI_TEXT_SCALE_DEFAULT

  if (scaled) {
    attrs['data-ui-text-scale'] = String(text.percent)
    vars['--ui-text-scale'] = String(text.percent / 100)

    for (const token of TEXT_SCALE_TOKENS) {
      const stock = text.stock[token]

      if (stock && PLAIN_LENGTH.test(stock)) {
        vars[token] = `calc(${stock} * var(--ui-text-scale))`
      }
    }
  }

  const delta = WEIGHT_DELTA[value.textWeight]

  if (delta) {
    attrs['data-a11y-weight'] = value.textWeight

    for (const token of WEIGHT_TOKENS) {
      const stock = text.stock[token]

      if (stock && PLAIN_WEIGHT.test(stock)) {
        vars[token] = String(Math.min(900, Number(stock) + delta))
      }
    }
  }

  const multiplier = LINE_MULTIPLIER[value.lineSpacing]

  if (multiplier !== 1) {
    attrs['data-a11y-line'] = value.lineSpacing
    vars['--a11y-line-mult'] = String(multiplier)
  }

  const extra = TRACKING_EXTRA[value.letterSpacing]

  if (extra) {
    attrs['data-a11y-tracking'] = value.letterSpacing
    vars['--a11y-tracking'] = `${extra}em`

    for (const [role, base] of Object.entries(PORTAL_TRACKING)) {
      vars[`--portal-tracking-${role}`] = `${Number((base + extra).toFixed(3))}em`
    }
  }

  if (value.smallText !== 'default') {
    const floor = `${value.smallText}px`
    attrs['data-a11y-small'] = value.smallText
    vars['--a11y-small-min'] = floor

    for (const token of SMALL_TYPE_TOKENS) {
      vars[token] = `max(${vars[token] ?? text.stock[token] ?? SMALL_TYPE_STOCK}, ${floor})`
    }
  }

  if (effective.highContrast) {
    attrs['data-a11y-contrast'] = 'more'
    Object.assign(vars, HIGH_CONTRAST_VARS)
  }

  if (value.focusRing === 'strong') {
    attrs['data-a11y-focus'] = 'strong'
    vars['--portal-focus-ring-width'] = '3px'
    vars['--portal-focus-ring-outset'] = '2px'
  }

  if (effective.reduceMotion) {
    attrs['data-a11y-motion'] = 'reduce'
  }

  if (effective.reduceTransparency) {
    attrs['data-a11y-transparency'] = 'reduce'
  }

  return { attrs, vars }
}

/** Pure: the full paint, colour overrides of the rendered appearance laid last. */
export function a11yPaint(
  value: Legibility,
  colors: ColorOverrides,
  rendered: 'dark' | 'light',
  effective: A11yEffective,
  text: TextScale = NO_TEXT_SCALE
): A11yPaint {
  const paint = legibilityPaint(value, effective, text)

  return { attrs: paint.attrs, vars: { ...paint.vars, ...colors[rendered] } }
}

const effectiveNow = (value: Legibility): A11yEffective => ({
  highContrast: isToggleOn(value.highContrast, 'highContrast'),
  reduceMotion: isToggleOn(value.reduceMotion, 'reduceMotion'),
  reduceTransparency: isToggleOn(value.reduceTransparency, 'reduceTransparency')
})

const renderedMode = (root: HTMLElement): 'dark' | 'light' => (root.classList.contains('dark') ? 'dark' : 'light')

let appliedVars = new Set<string>()
let appliedAttrs = new Set<string>()

/** The stylesheets' own value of every type and weight token: drop what an earlier paint laid inline,
 *  then read. */
export function readTextScaleStock(root: HTMLElement): Record<string, string> {
  if (typeof getComputedStyle !== 'function') {
    return {}
  }

  for (const token of STOCK_TOKENS) {
    if (appliedVars.has(token)) {
      root.style.removeProperty(token)
    }
  }

  const computed = getComputedStyle(root)
  const stock: Record<string, string> = {}

  for (const token of STOCK_TOKENS) {
    const raw = computed.getPropertyValue(token).trim()

    if (raw) {
      stock[token] = raw
    }
  }

  return stock
}

/** Apply the current stores to `root`, removing whatever an earlier paint set and this one does not. */
export function paintA11y(root: HTMLElement = document.documentElement): A11yPaint {
  const value = $legibility.get()
  const percent = $uiTextScale.get()
  const needsStock =
    percent !== UI_TEXT_SCALE_DEFAULT || value.smallText !== 'default' || value.textWeight !== 'regular'

  // Reading the stock costs a style pass, so only a size, a floor or a weight that needs it pays for it.
  const stock = needsStock ? readTextScaleStock(root) : {}
  const text = { percent, stock }
  const paint = a11yPaint(value, $colorOverrides.get(), renderedMode(root), effectiveNow(value), text)

  for (const name of appliedVars) {
    if (!(name in paint.vars)) {
      root.style.removeProperty(name)
    }
  }

  for (const [name, css] of Object.entries(paint.vars)) {
    if (root.style.getPropertyValue(name) !== css) {
      root.style.setProperty(name, css)
    }
  }

  for (const name of appliedAttrs) {
    if (!(name in paint.attrs)) {
      root.removeAttribute(name)
    }
  }

  for (const [name, attr] of Object.entries(paint.attrs)) {
    if (root.getAttribute(name) !== attr) {
      root.setAttribute(name, attr)
    }
  }

  appliedVars = new Set(Object.keys(paint.vars))
  appliedAttrs = new Set(Object.keys(paint.attrs))

  return paint
}

let installed = false

/** main.tsx, before first render: paint now and follow every source of change. */
export function installA11yPaint(root: HTMLElement = document.documentElement): () => void {
  if (installed) {
    return () => {}
  }

  installed = true
  const repaint = () => paintA11y(root)

  const stops: Array<() => void> = [
    $legibility.listen(repaint),
    $colorOverrides.listen(repaint),
    $uiTextScale.listen(repaint)
  ]

  for (const query of Object.values(SYSTEM_QUERIES)) {
    const list = media(query)

    if (list && typeof list.addEventListener === 'function') {
      list.addEventListener('change', repaint)
      stops.push(() => list.removeEventListener('change', repaint))
    }
  }

  // The theme flips `.dark` when the rendered appearance changes; the colour set follows it. The
  // shell switch changes which type tokens exist, so the text size reads their stock again.
  if (typeof MutationObserver !== 'undefined') {
    let lastMode = renderedMode(root)
    let lastShell = root.getAttribute('data-shell')

    const observer = new MutationObserver(() => {
      const mode = renderedMode(root)
      const shell = root.getAttribute('data-shell')

      if (mode !== lastMode || shell !== lastShell) {
        lastMode = mode
        lastShell = shell
        repaint()
      }
    })

    observer.observe(root, { attributeFilter: ['class', 'data-shell'], attributes: true })
    stops.push(() => observer.disconnect())
  }

  repaint()

  return () => {
    stops.forEach(stop => stop())
    installed = false
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  installA11yPaint()
}
