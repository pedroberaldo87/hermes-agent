// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import { contrastRatio, normalizeHexInput, OPAQUE_BLACK, OPAQUE_WHITE, parseHex } from '@/lib/color-hex'

import { a11yPaint, legibilityPaint, paintA11y } from './a11y-paint'
import {
  $colorOverrides,
  COLOR_OVERRIDES_FORMAT,
  emptyColorOverrides,
  exportColorOverrides,
  parseColorOverridesFile,
  resetColorOverrides,
  setColorOverride
} from './color-overrides'
import { $legibility, LEGIBILITY_DEFAULTS, setLegibility } from './legibility'

const off = { highContrast: false, reduceMotion: false, reduceTransparency: false }

afterEach(() => {
  $colorOverrides.set(emptyColorOverrides())
  $legibility.set({ ...LEGIBILITY_DEFAULTS })
  paintA11y()
})

describe('HEX', () => {
  it('reads every HEX spelling and writes one canonical form', () => {
    expect(normalizeHexInput('FFF')).toBe('#ffffff')
    expect(normalizeHexInput('#0053FD')).toBe('#0053fd')
    expect(normalizeHexInput('#00000080')).toBe('#00000080')
    expect(normalizeHexInput('#f008')).toBe('#ff000088')
    expect(normalizeHexInput('#12345')).toBeNull()
    expect(normalizeHexInput('blue')).toBeNull()
  })

  it('measures WCAG contrast, laying a see-through ink over its backdrop first', () => {
    expect(contrastRatio(parseHex('#000')!, parseHex('#fff')!)).toBeCloseTo(21, 5)
    expect(contrastRatio(parseHex('#777')!, parseHex('#fff')!)).toBeCloseTo(4.48, 2)
    // Half-transparent white text on a transparent background reads over the window behind it.
    const ink = parseHex('#ffffff80')!
    const clear = parseHex('#00000000')!
    expect(contrastRatio(ink, clear, OPAQUE_BLACK)).toBeGreaterThan(contrastRatio(ink, clear, OPAQUE_WHITE))
  })
})

describe('Colour overrides', () => {
  it('keeps light and dark apart, refuses what is not HEX, and clears per appearance', () => {
    expect(setColorOverride('dark', '--ui-base', 'fff')).toBe(true)
    expect(setColorOverride('light', '--ui-base', '#111111')).toBe(true)
    expect(setColorOverride('dark', '--ui-base', 'white')).toBe(false)
    expect(setColorOverride('dark', 'color', '#fff')).toBe(false)
    expect($colorOverrides.get()).toEqual({ dark: { '--ui-base': '#ffffff' }, light: { '--ui-base': '#111111' } })

    resetColorOverrides('dark')
    expect($colorOverrides.get()).toEqual({ dark: {}, light: { '--ui-base': '#111111' } })
  })

  it('round-trips an exported file and refuses anything else', () => {
    setColorOverride('dark', '--portal-surface-stage', '#101010')
    const text = exportColorOverrides()

    expect(JSON.parse(text).format).toBe(COLOR_OVERRIDES_FORMAT)
    expect(parseColorOverridesFile(text)).toEqual($colorOverrides.get())
    expect(() => parseColorOverridesFile('nope')).toThrow('Not a JSON file.')
    expect(() => parseColorOverridesFile('{"dark":{}}')).toThrow('Not a Hermes colors file.')
  })
})

describe('Legibility paint', () => {
  it('paints nothing at the defaults', () => {
    expect(legibilityPaint(LEGIBILITY_DEFAULTS, off)).toEqual({ attrs: {}, vars: {} })
  })

  it('turns each choice into its variables and attributes', () => {
    const paint = legibilityPaint(
      {
        ...LEGIBILITY_DEFAULTS,
        textWeight: 'medium',
        lineSpacing: 'loose',
        letterSpacing: 'wide',
        smallText: '14',
        focusRing: 'strong'
      },
      { highContrast: true, reduceMotion: true, reduceTransparency: true }
    )

    expect(paint.vars).toMatchObject({
      '--a11y-line-mult': '1.4',
      '--a11y-tracking': '0.02em',
      '--a11y-small-min': '14px',
      '--text-xs': 'max(0.75rem, 14px)',
      '--portal-focus-ring-width': '3px'
    })
    expect(paint.vars['--portal-text-tertiary']).toContain('color-mix')
    expect(paint.attrs).toEqual({
      'data-a11y-weight': 'medium',
      'data-a11y-line': 'loose',
      'data-a11y-tracking': 'wide',
      'data-a11y-small': '14',
      'data-a11y-contrast': 'more',
      'data-a11y-focus': 'strong',
      'data-a11y-motion': 'reduce',
      'data-a11y-transparency': 'reduce'
    })
  })

  it('raises each weight token one step (Medium) or two (Bold) above its stylesheet value', () => {
    // The redesign's stock (tokens/type.css) and classic's Tailwind weights.
    const portal = {
      '--portal-weight-display': '400',
      '--portal-weight-regular': '500',
      '--portal-weight-medium': '600',
      '--font-weight-normal': '500'
    }
    const classic = { '--font-weight-normal': '400', '--font-weight-medium': '500', '--font-weight-bold': 'bold' }
    const weigh = (textWeight: 'bold' | 'medium', stock: Record<string, string>) =>
      legibilityPaint({ ...LEGIBILITY_DEFAULTS, textWeight }, off, { percent: 100, stock }).vars

    expect(weigh('medium', portal)).toEqual({
      '--portal-weight-display': '500',
      '--portal-weight-regular': '600',
      '--portal-weight-medium': '700',
      '--font-weight-normal': '600'
    })
    expect(weigh('bold', portal)['--portal-weight-regular']).toBe('700')
    // Classic: Medium sits above the 400 body, Bold above the 500 medium; a keyword is left alone.
    expect(weigh('medium', classic)).toEqual({ '--font-weight-normal': '500', '--font-weight-medium': '600' })
    expect(weigh('bold', classic)).toEqual({ '--font-weight-normal': '600', '--font-weight-medium': '700' })
    // Regular paints no weight at all.
    expect(legibilityPaint(LEGIBILITY_DEFAULTS, off, { percent: 100, stock: portal })).toEqual({ attrs: {}, vars: {} })
  })

  it('scales every type token from its stylesheet value by the app text size', () => {
    const stock = {
      '--portal-type-body-size': '0.875rem',
      '--text-xs': '0.75rem',
      '--text-sm': 'clamp(1rem, 2vw, 2rem)'
    }
    const paint = legibilityPaint(LEGIBILITY_DEFAULTS, off, { percent: 150, stock })

    expect(paint.attrs['data-ui-text-scale']).toBe('150')
    expect(paint.vars['--ui-text-scale']).toBe('1.5')
    expect(paint.vars['--portal-type-body-size']).toBe('calc(0.875rem * var(--ui-text-scale))')
    expect(paint.vars['--text-xs']).toBe('calc(0.75rem * var(--ui-text-scale))')
    // Only listed tokens with one plain length are touched.
    expect(paint.vars['--text-sm']).toBeUndefined()
    // At 100 nothing is painted.
    expect(legibilityPaint(LEGIBILITY_DEFAULTS, off, { percent: 100, stock })).toEqual({ attrs: {}, vars: {} })
  })

  it('lays the HEX of the rendered appearance last, over high contrast', () => {
    const colors = { dark: { '--portal-text-tertiary': '#eeeeee' }, light: { '--portal-text-tertiary': '#222222' } }
    const effective = { ...off, highContrast: true }

    expect(a11yPaint(LEGIBILITY_DEFAULTS, colors, 'dark', effective).vars['--portal-text-tertiary']).toBe('#eeeeee')
    expect(a11yPaint(LEGIBILITY_DEFAULTS, colors, 'light', effective).vars['--portal-text-tertiary']).toBe('#222222')
  })

  it('paints the root live and removes what a later choice no longer sets', () => {
    const root = document.documentElement
    root.classList.add('dark')

    setLegibility('lineSpacing', 'relaxed')
    setColorOverride('dark', '--ui-base', '#fafafa')
    expect(root.getAttribute('data-a11y-line')).toBe('relaxed')
    expect(root.style.getPropertyValue('--a11y-line-mult')).toBe('1.2')
    expect(root.style.getPropertyValue('--ui-base')).toBe('#fafafa')

    setLegibility('lineSpacing', 'default')
    resetColorOverrides()
    expect(root.hasAttribute('data-a11y-line')).toBe(false)
    expect(root.style.getPropertyValue('--a11y-line-mult')).toBe('')
    expect(root.style.getPropertyValue('--ui-base')).toBe('')
    root.classList.remove('dark')
  })
})

describe('Reduce transparency stylesheet', () => {
  const css = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../app/settings/accessibility/a11y-global.css'),
    'utf8'
  ).replace(/\/\*[\s\S]*?\*\//g, '')

  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    body,
    selector: selector.replace(/\s+/g, ' ').trim()
  }))

  const fills = rules.filter(rule => /background|--composer-fill|--popover-surface|--dt-popover/.test(rule.body))

  it('paints the glass surfaces solid, only while the option is on', () => {
    const selectors = fills.map(rule => rule.selector).join('\n')

    for (const surface of [
      "[data-slot='composer-completion-drawer']",
      "[data-slot='composer-root']",
      "[data-slot='dropdown-menu-content']",
      "[data-slot='context-menu-content']",
      "[data-slot='select-content']",
      "[data-slot='popover-content']",
      "[data-slot='dialog-content']",
      '[data-hud-glass]'
    ]) {
      expect(selectors).toContain(surface)
    }

    for (const rule of fills) {
      expect(rule.selector.startsWith(':root[data-a11y-transparency]')).toBe(true)
      // Every fill is a theme colour with its alpha dropped, never a mix toward transparent.
      expect(rule.body).not.toMatch(/transparent|color-mix|\/\s*0?\.\d/)
      expect(rule.body).toMatch(/rgb\(from var\(--[\w-]+\) r g b\)|var\(--popover-surface\)|rgb\(var\(--hud-sheet/)
    }
  })
})
