/**
 * Hex colours for the person-facing colour editor (Appearance › Colors).
 *
 * The editor speaks HEX only — `#rgb`, `#rgba`, `#rrggbb` and `#rrggbbaa` — and reads what a token
 * paints today from the browser itself, so a role built from `color-mix()` or a theme seed still
 * shows the colour on screen. Contrast follows WCAG 2.x relative luminance; a translucent ink is
 * laid over its background first, the way it reaches the eye.
 */

export interface Rgba {
  /** 0–255 channels. */
  r: number
  g: number
  b: number
  /** 0–1. */
  a: number
}

const HEX_RE = /^#?([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i

const clampByte = (value: number) => Math.min(255, Math.max(0, Math.round(value)))
const clampUnit = (value: number) => Math.min(1, Math.max(0, value))

/** `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa` (the `#` optional, any case). Anything else is null. */
export function parseHex(input: string): null | Rgba {
  const match = HEX_RE.exec(input.trim())

  if (!match) {
    return null
  }

  let digits = match[1]!

  if (digits.length <= 4) {
    digits = [...digits].map(char => char + char).join('')
  }

  const channel = (index: number) => parseInt(digits.slice(index * 2, index * 2 + 2), 16)

  return {
    r: channel(0),
    g: channel(1),
    b: channel(2),
    a: digits.length === 8 ? channel(3) / 255 : 1
  }
}

const hexByte = (value: number) => clampByte(value).toString(16).padStart(2, '0')

/** Lower-case `#rrggbb`, or `#rrggbbaa` when the colour is not fully opaque. */
export function formatHex(color: Rgba): string {
  const base = `#${hexByte(color.r)}${hexByte(color.g)}${hexByte(color.b)}`

  return color.a >= 1 ? base : `${base}${hexByte(clampUnit(color.a) * 255)}`
}

/** The canonical spelling of a typed hex, or null when it is not one. */
export function normalizeHexInput(input: string): null | string {
  const parsed = parseHex(input)

  return parsed ? formatHex(parsed) : null
}

const NUMBER = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?`
const RGB_RE = new RegExp(
  String.raw`^rgba?\(\s*(${NUMBER})(%?)\s*[,\s]\s*(${NUMBER})(%?)\s*[,\s]\s*(${NUMBER})(%?)` +
    String.raw`\s*(?:[,/]\s*(${NUMBER})(%?)\s*)?\)$`,
  'i'
)
const SRGB_RE = new RegExp(
  String.raw`^color\(\s*srgb\s+(${NUMBER})(%?)\s+(${NUMBER})(%?)\s+(${NUMBER})(%?)\s*(?:/\s*(${NUMBER})(%?)\s*)?\)$`,
  'i'
)

const alphaOf = (value: string | undefined, percent: string | undefined) =>
  value === undefined ? 1 : clampUnit(percent ? Number(value) / 100 : Number(value))

/**
 * A computed CSS colour as the browser reports it: hex, `rgb()`/`rgba()` (comma or space syntax)
 * or `color(srgb …)`, which is how Chromium reports a `color-mix(in srgb, …)`. Anything else is
 * left to `canvasColor`.
 */
export function parseCssColor(value: string): null | Rgba {
  const text = value.trim()

  if (!text) {
    return null
  }

  const hex = parseHex(text)

  if (hex && text.startsWith('#')) {
    return hex
  }

  const rgb = RGB_RE.exec(text)

  if (rgb) {
    const channel = (raw: string, percent: string) => clampByte(percent ? (Number(raw) / 100) * 255 : Number(raw))

    return {
      r: channel(rgb[1]!, rgb[2]!),
      g: channel(rgb[3]!, rgb[4]!),
      b: channel(rgb[5]!, rgb[6]!),
      a: alphaOf(rgb[7], rgb[8])
    }
  }

  const srgb = SRGB_RE.exec(text)

  if (srgb) {
    const channel = (raw: string, percent: string) => clampByte((percent ? Number(raw) / 100 : Number(raw)) * 255)

    return {
      r: channel(srgb[1]!, srgb[2]!),
      g: channel(srgb[3]!, srgb[4]!),
      b: channel(srgb[5]!, srgb[6]!),
      a: alphaOf(srgb[7], srgb[8])
    }
  }

  return null
}

let canvasContext: CanvasRenderingContext2D | null | undefined

/** Last resort for spaces the regexes do not read (oklch, lab…): let a 1×1 canvas paint it. */
function canvasColor(value: string): null | Rgba {
  if (typeof document === 'undefined') {
    return null
  }

  if (canvasContext === undefined) {
    try {
      const canvas = document.createElement('canvas')
      canvas.width = 1
      canvas.height = 1
      canvasContext = canvas.getContext('2d', { willReadFrequently: true })
    } catch {
      canvasContext = null
    }
  }

  if (!canvasContext) {
    return null
  }

  canvasContext.clearRect(0, 0, 1, 1)
  canvasContext.fillStyle = '#000'
  canvasContext.fillStyle = value
  canvasContext.fillRect(0, 0, 1, 1)
  const [r, g, b, a] = canvasContext.getImageData(0, 0, 1, 1).data

  return { r: r!, g: g!, b: b!, a: a! / 255 }
}

/**
 * What a custom property paints right now, read through a probe element so `var()`, `color-mix()`
 * and the theme's seeds are already resolved. Null when the token paints nothing (or in a DOM that
 * cannot compute styles).
 */
export function resolveCssVarColor(name: string, host: HTMLElement | null = null): null | Rgba {
  if (typeof document === 'undefined' || !document.body) {
    return null
  }

  const probe = document.createElement('span')
  probe.style.position = 'absolute'
  probe.style.visibility = 'hidden'
  probe.style.pointerEvents = 'none'
  probe.style.color = `var(${name})`
  ;(host ?? document.body).appendChild(probe)

  try {
    const computed = getComputedStyle(probe).color

    // An unresolved `var()` (a DOM without a style engine, or an unset token) paints nothing.
    if (!computed || computed.includes('var(')) {
      return null
    }

    return parseCssColor(computed) ?? canvasColor(computed)
  } finally {
    probe.remove()
  }
}

/** `top` laid over `bottom` (source-over). The result keeps `bottom`'s opacity at least. */
export function composite(top: Rgba, bottom: Rgba): Rgba {
  const a = top.a + bottom.a * (1 - top.a)

  if (a <= 0) {
    return { r: 0, g: 0, b: 0, a: 0 }
  }

  const mixChannel = (t: number, b: number) => (t * top.a + b * bottom.a * (1 - top.a)) / a

  return { r: mixChannel(top.r, bottom.r), g: mixChannel(top.g, bottom.g), b: mixChannel(top.b, bottom.b), a }
}

const linear = (channel: number) => {
  const c = channel / 255

  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

/** WCAG 2.x relative luminance of an opaque colour. */
export function relativeLuminance(color: Rgba): number {
  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b)
}

const OPAQUE_WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 }
const OPAQUE_BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 }

/**
 * WCAG contrast ratio (1–21) of `foreground` read on `background`. A translucent background is laid
 * on `backdrop` (the window behind it; black by default, the dark canvas), then a translucent
 * foreground on the result.
 */
export function contrastRatio(foreground: Rgba, background: Rgba, backdrop: Rgba = OPAQUE_BLACK): number {
  const ground = background.a < 1 ? composite(background, { ...backdrop, a: 1 }) : background
  const ink = foreground.a < 1 ? composite(foreground, ground) : foreground
  const [light, dark] = [relativeLuminance(ink), relativeLuminance(ground)].sort((x, y) => y - x) as [number, number]

  return (light + 0.05) / (dark + 0.05)
}

export const CONTRAST_AA = 4.5
export const CONTRAST_AAA = 7

export { OPAQUE_BLACK, OPAQUE_WHITE }
