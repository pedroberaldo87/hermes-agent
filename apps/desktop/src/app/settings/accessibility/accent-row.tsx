import '../../discovery/discovery.css'
import './colors.css'

import { useStore } from '@nanostores/react'
import { useState } from 'react'

import { Tip } from '@/components/ui/tooltip'
import { triggerHaptic } from '@/lib/haptics'
import { $colorOverrides, type ColorMode, setColorOverride } from '@/store/color-overrides'
import { $portalAccent, pickPortalAccent, PORTAL_ACCENTS, type PortalAccent } from '@/store/portal-accent'
import { usePortalShell } from '@/store/shell-variant'
import { useTheme } from '@/themes/context'

import { useFirstTimeCopy } from '../../discovery/first-time-copy'
import { ListRow } from '../primitives'

import { PORTAL_COLOR_GROUPS } from './color-catalog'
import { ColorsSection } from './colors-section'
import { a11yCopy } from './copy'

/** The editor's Accent group: the tokens a preset swatch hands back when it is picked again. */
export const ACCENT_GROUP_TITLE = 'Accent'

const ACCENT_TOKENS =
  PORTAL_COLOR_GROUPS.find(group => group.title === ACCENT_GROUP_TITLE)?.entries.map(e => e.token) ?? []

/** How many of the accent's own tokens carry a HEX of the person's for this mode. */
export function useCustomAccentCount(mode: ColorMode): number {
  const overrides = useStore($colorOverrides)

  return ACCENT_TOKENS.filter(token => overrides[mode][token]).length
}

interface AccentRowProps {
  /** Custom colors are open below the row. */
  customOpen: boolean
  onCustomOpenChange: (open: boolean) => void
  /** Draw the eight presets. Off where the page already shows them (the overview's Make it yours). */
  presets?: boolean
}

/**
 * Theme › Accent: one control for the accent. Eight presets, then Custom, which opens the colour
 * editor. A HEX on any accent token makes Custom the selected choice; picking a preset hands those
 * tokens back so the preset is what shows.
 */
export function AccentRow({ customOpen, onCustomOpenChange, presets = true }: AccentRowProps) {
  const copy = useFirstTimeCopy().splash.theme
  const { defaultThemeName, renderedMode, themeName } = useTheme()
  const accent = useStore($portalAccent)
  const custom = useCustomAccentCount(renderedMode)
  const edited = Object.keys(useStore($colorOverrides)[renderedMode]).length
  // The presets retint the redesign's own palette; another theme brings its own brand colour.
  const ownsAccent = themeName === defaultThemeName

  const pick = (color: PortalAccent) => {
    triggerHaptic('crisp')

    for (const token of ACCENT_TOKENS) {
      if ($colorOverrides.get()[renderedMode][token]) {
        setColorOverride(renderedMode, token, null)
      }
    }

    pickPortalAccent(color)
  }

  return (
    <ListRow
      below={
        <div aria-label={a11yCopy.accent} className="appearance-accent" role="radiogroup">
          {ownsAccent &&
            presets &&
            PORTAL_ACCENTS.map(color => (
              <Tip key={color} label={copy.colors[color]}>
                <button
                  aria-checked={!custom && accent === color}
                  aria-label={copy.colors[color]}
                  className="appearance-accent-choice discovery-theme-color"
                  data-accent={color}
                  onClick={() => pick(color)}
                  role="radio"
                  type="button"
                >
                  <span aria-hidden className="discovery-theme-swatch" />
                </button>
              </Tip>
            ))}
          <button
            aria-checked={custom > 0}
            aria-expanded={customOpen}
            className="appearance-accent-custom"
            onClick={() => onCustomOpenChange(!customOpen)}
            role="radio"
            type="button"
          >
            <span aria-hidden className="appearance-accent-custom-swatch" />
            <span className="appearance-accent-custom-text">
              <span>{a11yCopy.customAccent}</span>
              <span className="appearance-accent-custom-meta">{a11yCopy.customAccentDesc(edited)}</span>
            </span>
          </button>
        </div>
      }
      description={presets ? (ownsAccent ? a11yCopy.accentDesc : a11yCopy.accentCustomOnly) : a11yCopy.colorsRowDesc}
      title={presets ? a11yCopy.accent : a11yCopy.colors}
      wide
    />
  )
}

/**
 * Appearance › Theme, after the theme picker. The redesign shows the accent row, whose Custom opens
 * the colour editor on the Accent group; classic has no presets, so the editor stands alone. The
 * redesigned overview passes `presets={false}`: its Make it yours already draws the eight colours.
 */
export function ThemeColorRows({ presets = true }: { presets?: boolean } = {}) {
  const portal = usePortalShell()
  const [customOpen, setCustomOpen] = useState(false)

  if (!portal) {
    return <ColorsSection />
  }

  return (
    <>
      <AccentRow customOpen={customOpen} onCustomOpenChange={setCustomOpen} presets={presets} />
      {customOpen && <ColorsSection initialGroup={ACCENT_GROUP_TITLE} />}
    </>
  )
}
