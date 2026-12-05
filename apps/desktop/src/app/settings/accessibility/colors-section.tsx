import './colors.css'

import { useStore } from '@nanostores/react'
import { type ChangeEvent, useEffect, useMemo, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Tip } from '@/components/ui/tooltip'
import {
  CONTRAST_AA,
  CONTRAST_AAA,
  contrastRatio,
  formatHex,
  normalizeHexInput,
  OPAQUE_BLACK,
  OPAQUE_WHITE,
  parseHex,
  resolveCssVarColor,
  type Rgba
} from '@/lib/color-hex'
import { downloadTextFile } from '@/lib/download-text'
import {
  $colorOverrides,
  type ColorMode,
  exportColorOverrides,
  parseColorOverridesFile,
  replaceColorOverrides,
  resetColorOverrides,
  setColorOverride
} from '@/store/color-overrides'
import { $legibility } from '@/store/legibility'
import { notifyError } from '@/store/notifications'
import { usePortalShell } from '@/store/shell-variant'
import { useTheme } from '@/themes/context'

import { type ColorEntry, colorGroupsFor } from './color-catalog'
import { a11yCopy } from './copy'
import { datedFilename, pickJsonFile } from './file-io'

type Resolved = Record<string, null | Rgba>

/** Read every listed token after the theme and the overrides painted (effects run child-first). */
function useResolvedColors(tokens: readonly string[]): Resolved {
  const overrides = useStore($colorOverrides)
  const legibility = useStore($legibility)
  const { renderedMode, theme } = useTheme()
  const [resolved, setResolved] = useState<Resolved>({})

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setResolved(Object.fromEntries(tokens.map(token => [token, resolveCssVarColor(token)])))
    })

    return () => window.cancelAnimationFrame(frame)
  }, [overrides, legibility, renderedMode, theme, tokens])

  return resolved
}

interface ContrastBadgeProps {
  background: null | Rgba
  foreground: null | Rgba
  mode: ColorMode
}

function ContrastBadge({ background, foreground, mode }: ContrastBadgeProps) {
  if (!background || !foreground) {
    return null
  }

  // A see-through background reads over the window behind it: dark canvas or light canvas.
  const ratio = contrastRatio(foreground, background, mode === 'dark' ? OPAQUE_BLACK : OPAQUE_WHITE)
  const shown = ratio.toFixed(1)
  const low = ratio < CONTRAST_AA

  return (
    <span
      className="a11y-contrast"
      data-level={low ? 'low' : ratio >= CONTRAST_AAA ? 'aaa' : 'aa'}
      title={low ? undefined : ratio >= CONTRAST_AAA ? a11yCopy.contrastGreat : a11yCopy.contrastOk}
    >
      {low ? a11yCopy.contrastLow(shown) : `${a11yCopy.contrast(shown)} ${ratio >= CONTRAST_AAA ? 'AAA' : 'AA'}`}
    </span>
  )
}

interface ColorTileProps {
  entry: ColorEntry
  mode: ColorMode
  override: string | undefined
  current: null | Rgba
  background: null | Rgba
}

function ColorTile({ background, current, entry, mode, override }: ColorTileProps) {
  const shownHex = override ?? (current ? formatHex(current) : '')
  const [draft, setDraft] = useState(shownHex)
  const [invalid, setInvalid] = useState(false)

  useEffect(() => {
    setDraft(shownHex)
    setInvalid(false)
  }, [shownHex])

  const commit = (raw: string) => {
    const hex = normalizeHexInput(raw)

    if (!hex) {
      setInvalid(true)

      return
    }

    setInvalid(false)
    setColorOverride(mode, entry.token, hex)
  }

  // The native picker speaks #rrggbb only: keep the alpha the HEX field carries.
  const opaque = shownHex ? shownHex.slice(0, 7) : '#000000'
  const alpha = shownHex.length === 9 ? shownHex.slice(7) : ''

  return (
    <div className="a11y-color-tile" data-color-token={entry.token} data-edited={override ? '' : undefined}>
      {/* The swatch is the picker: the native input sits on it, invisible, so a click opens the system
          dialog. */}
      <label
        className="a11y-color-swatch"
        style={{ background: `var(${entry.token})` }}
        title={a11yCopy.pickColor(entry.label)}
      >
        <input
          aria-label={a11yCopy.pickColor(entry.label)}
          onChange={event => commit(`${event.target.value}${alpha}`)}
          type="color"
          value={parseHex(opaque) ? opaque : '#000000'}
        />
      </label>
      <span className="a11y-color-name">
        <span className="a11y-color-label">{entry.label}</span>
        {entry.on ? (
          <ContrastBadge background={background} foreground={current} mode={mode} />
        ) : (
          override && <span className="a11y-color-meta">{a11yCopy.edited}</span>
        )}
      </span>
      <input
        aria-invalid={invalid || undefined}
        aria-label={a11yCopy.hexField(entry.label)}
        className="a11y-color-hex"
        onBlur={() => draft !== shownHex && commit(draft)}
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          const next = event.target.value
          setDraft(next)
          setInvalid(false)

          // A full #rrggbb or #rrggbbaa applies while typing; shorter forms wait for Enter.
          if (/^#?([0-9a-f]{6}|[0-9a-f]{8})$/i.test(next.trim())) {
            commit(next)
          }
        }}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            commit(draft)
          } else if (event.key === 'Escape') {
            setDraft(shownHex)
            setInvalid(false)
          }
        }}
        placeholder="#rrggbb"
        spellCheck={false}
        title={invalid ? a11yCopy.invalidHex : undefined}
        value={draft}
      />
      <Tip label={a11yCopy.resetColor(entry.label)}>
        <button
          aria-label={a11yCopy.resetColor(entry.label)}
          className="a11y-color-reset"
          disabled={!override}
          onClick={() => setColorOverride(mode, entry.token, null)}
          type="button"
        >
          <Codicon aria-hidden name="discard" />
        </button>
      </Tip>
    </div>
  )
}

/**
 * Appearance › Custom colors: every colour of the shell as a tile (swatch that opens the system
 * picker, HEX field, contrast for text), one group at a time, for the appearance on screen.
 */
export function ColorsSection({ initialGroup }: { initialGroup?: string } = {}) {
  const portal = usePortalShell()
  const { renderedMode } = useTheme()
  const overrides = useStore($colorOverrides)
  const groups = colorGroupsFor(portal)
  const mode: ColorMode = renderedMode
  const [groupTitle, setGroupTitle] = useState(initialGroup ?? groups[0]?.title ?? '')
  const group = groups.find(candidate => candidate.title === groupTitle) ?? groups[0]

  const tokens = useMemo(
    () => [...new Set(groups.flatMap(g => g.entries.flatMap(entry => [entry.token, entry.on ?? entry.token])))],
    [groups]
  )

  const resolved = useResolvedColors(tokens)
  const edited = Object.keys(overrides[mode]).length

  const editedIn = (title: string) =>
    groups.find(g => g.title === title)?.entries.filter(entry => overrides[mode][entry.token]).length ?? 0

  const importColors = async () => {
    const text = await pickJsonFile()

    if (text === null) {
      return
    }

    try {
      replaceColorOverrides(parseColorOverridesFile(text))
    } catch (error) {
      notifyError(error, a11yCopy.importFailed(error instanceof Error ? error.message : String(error)))
    }
  }

  return (
    <div className="a11y-colors" data-slot="appearance-colors">
      <div className="a11y-colors-head">
        <div className="a11y-colors-intro">
          <span className="a11y-colors-title">
            {a11yCopy.colorsEditing(mode === 'dark' ? a11yCopy.colorsDark : a11yCopy.colorsLight)}
          </span>
          <span className="a11y-colors-desc">{a11yCopy.colorsDesc}</span>
        </div>
        <div className="a11y-colors-actions">
          <Button disabled={!edited} onClick={() => resetColorOverrides(mode)} size="inline" variant="text">
            {a11yCopy.resetColors}
          </Button>
          <Button
            onClick={() => downloadTextFile(datedFilename('hermes-colors'), exportColorOverrides(), 'application/json')}
            size="inline"
            variant="text"
          >
            {a11yCopy.export}
          </Button>
          <Button onClick={() => void importColors()} size="inline" variant="text">
            {a11yCopy.import}
          </Button>
        </div>
      </div>
      <div aria-label={a11yCopy.colors} className="a11y-colors-tabs" role="tablist">
        {groups.map(g => {
          const count = editedIn(g.title)

          return (
            <button
              aria-selected={g.title === group?.title}
              className="a11y-colors-tab"
              key={g.title}
              onClick={() => setGroupTitle(g.title)}
              role="tab"
              type="button"
            >
              {g.title}
              {count > 0 && <span className="a11y-colors-tab-count">{count}</span>}
            </button>
          )
        })}
      </div>
      {group && (
        <div aria-label={group.title} className="a11y-colors-grid" role="tabpanel">
          {group.entries.map(entry => (
            <ColorTile
              background={entry.on ? (resolved[entry.on] ?? null) : null}
              current={resolved[entry.token] ?? null}
              entry={entry}
              key={entry.token}
              mode={mode}
              override={overrides[mode][entry.token]}
            />
          ))}
        </div>
      )}
    </div>
  )
}
