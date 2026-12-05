import { useStore } from '@nanostores/react'

import { Button } from '@/components/ui/button'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { useI18n } from '@/i18n'
import { triggerHaptic } from '@/lib/haptics'
import {
  $chatTextScale,
  CHAT_TEXT_SCALE_DEFAULT,
  CHAT_TEXT_SCALE_MAX,
  CHAT_TEXT_SCALE_MIN,
  CHAT_TEXT_SCALE_PRESETS,
  setChatTextScale
} from '@/store/chat-text-scale'
import {
  $legibility,
  FOCUS_RINGS,
  LEGIBILITY_DEFAULTS,
  type LegibilityKey,
  LETTER_SPACINGS,
  LINE_SPACINGS,
  resetLegibility,
  setLegibility,
  SMALL_TEXT_FLOORS,
  SYSTEM_TOGGLES,
  TEXT_WEIGHTS
} from '@/store/legibility'
import {
  $uiTextScale,
  setUiTextScale,
  UI_TEXT_SCALE_DEFAULT,
  UI_TEXT_SCALE_MAX,
  UI_TEXT_SCALE_MIN
} from '@/store/text-scale'
import { $zoomPercent, setZoomPercent } from '@/store/zoom'

import { ListRow } from '../primitives'
import { SETTING_IDS, settingElementId } from '../settings-manifest'

import { a11yCopy } from './copy'
import { INTERFACE_SCALE_DEFAULT, INTERFACE_SCALE_MAX, INTERFACE_SCALE_MIN, ScaleRow } from './scale-control'
import { type StayOpenOption, StayOpenSelect } from './stay-open-select'

const ids = SETTING_IDS.appearance

const optionsOf = <T extends string>(values: readonly T[], labels: Record<T, string>): StayOpenOption<T>[] =>
  values.map(id => ({ id, label: labels[id] }))

/** A page's own name for a size row (the redesigned overview and Advanced print their own words). */
interface ScaleRowCopy {
  description?: string
  label?: string
}

/** App text size: every word of the app (store/text-scale.ts). */
export function AppTextScaleRow() {
  const appText = useStore($uiTextScale)

  return (
    <ScaleRow
      defaultValue={UI_TEXT_SCALE_DEFAULT}
      description={a11yCopy.textSizeDesc}
      id={settingElementId(ids.uiTextScale)}
      label={a11yCopy.textSize}
      max={UI_TEXT_SCALE_MAX}
      min={UI_TEXT_SCALE_MIN}
      onChange={setUiTextScale}
      value={appText}
    />
  )
}

/** The slider row's own element id: the preset strip keeps the setting's deep-link id. */
export const CHAT_TEXT_SCALE_SLIDER_ID = `${settingElementId(ids.chatTextScale)}-slider`

/**
 * Chat Text Size, six presets (90 to 175%). It shares the store with the slider row below it:
 * a click moves the slider, and a slider value equal to a preset presses that preset (any other
 * value presses none).
 */
export function ChatTextScalePresetsRow({ description, label }: ScaleRowCopy = {}) {
  const { t } = useI18n()
  const a = t.settings.appearance
  const chatText = useStore($chatTextScale)

  return (
    <ListRow
      action={
        <SegmentedControl
          className="appearance-text-size-control"
          onChange={value => {
            triggerHaptic('selection')
            setChatTextScale(Number(value))
          }}
          options={CHAT_TEXT_SCALE_PRESETS.map(value => ({ id: String(value), label: `${value}%` }))}
          value={String(chatText)}
        />
      }
      className="appearance-text-size-row"
      description={description ?? a.chatTextScaleDesc}
      id={settingElementId(ids.chatTextScale)}
      title={label ?? a.chatTextScaleTitle}
    />
  )
}

/** Chat Text Size, any whole percentage from 50 to 300: slider + % field, on top of App text size. */
export function ChatTextScaleRow({ description, label }: ScaleRowCopy = {}) {
  const { t } = useI18n()
  const a = t.settings.appearance
  const chatText = useStore($chatTextScale)

  return (
    <ScaleRow
      defaultValue={CHAT_TEXT_SCALE_DEFAULT}
      description={description ?? a.chatTextScaleDesc}
      id={CHAT_TEXT_SCALE_SLIDER_ID}
      label={label ?? a.chatTextScaleTitle}
      max={CHAT_TEXT_SCALE_MAX}
      min={CHAT_TEXT_SCALE_MIN}
      onChange={setChatTextScale}
      value={chatText}
    />
  )
}

/** UI Scale: the whole window (text, icons and spacing), committed on release. */
export function InterfaceScaleRow({ description, label }: ScaleRowCopy = {}) {
  const { t } = useI18n()
  const a = t.settings.appearance
  const zoomPercent = useStore($zoomPercent)

  return (
    <ScaleRow
      commitOnRelease
      defaultValue={INTERFACE_SCALE_DEFAULT}
      description={description ?? a.uiScaleDesc(zoomPercent)}
      id={settingElementId(ids.uiScale)}
      label={label ?? a.uiScaleTitle}
      max={INTERFACE_SCALE_MAX}
      min={INTERFACE_SCALE_MIN}
      onChange={setZoomPercent}
      value={zoomPercent}
    />
  )
}

/**
 * Appearance › Typography's three sizes, each a slider plus a % field: App text size (every word of
 * the app), Chat Text Size (the conversation, on top of it) and UI Scale (the whole window: text,
 * icons and spacing). The last two keep the catalog's names and deep-link ids. The redesigned
 * overview splits them: the two text sizes in Reading, UI Scale in Advanced.
 */
export function ScaleRows() {
  return (
    <>
      <AppTextScaleRow />
      <ChatTextScalePresetsRow />
      <ChatTextScaleRow />
      <InterfaceScaleRow />
    </>
  )
}

interface ChoiceRowProps<T extends string> {
  description: string
  label: string
  onChange: (value: T) => void
  options: readonly StayOpenOption<T>[]
  value: T
}

function ChoiceRow<T extends string>({ description, label, onChange, options, value }: ChoiceRowProps<T>) {
  return (
    <ListRow
      action={<StayOpenSelect aria-label={label} onChange={onChange} options={options} value={value} />}
      description={description}
      title={label}
    />
  )
}

const TYPE_KEYS = ['textWeight', 'lineSpacing', 'letterSpacing', 'smallText'] as const
const ACCESS_KEYS = ['highContrast', 'focusRing', 'reduceMotion', 'reduceTransparency'] as const

function ResetRow({ keys, label }: { keys: readonly LegibilityKey[]; label: string }) {
  const value = useStore($legibility)

  if (!keys.some(key => value[key] !== LEGIBILITY_DEFAULTS[key])) {
    return null
  }

  return (
    <div className="flex justify-end py-2" data-slot="appearance-reset-row">
      <Button onClick={() => resetLegibility(keys)} size="inline" variant="text">
        {label}
      </Button>
    </div>
  )
}

/** How text is drawn: weight, line and letter spacing, and the smallest size anything may get. */
function TypeRows() {
  const value = useStore($legibility)

  return (
    <>
      <ChoiceRow
        description={a11yCopy.textWeightDesc}
        label={a11yCopy.textWeight}
        onChange={next => setLegibility('textWeight', next)}
        options={optionsOf(TEXT_WEIGHTS, a11yCopy.textWeights)}
        value={value.textWeight}
      />
      <ChoiceRow
        description={a11yCopy.lineSpacingDesc}
        label={a11yCopy.lineSpacing}
        onChange={next => setLegibility('lineSpacing', next)}
        options={optionsOf(LINE_SPACINGS, a11yCopy.lineSpacings)}
        value={value.lineSpacing}
      />
      <ChoiceRow
        description={a11yCopy.letterSpacingDesc}
        label={a11yCopy.letterSpacing}
        onChange={next => setLegibility('letterSpacing', next)}
        options={optionsOf(LETTER_SPACINGS, a11yCopy.letterSpacings)}
        value={value.letterSpacing}
      />
      <ChoiceRow
        description={a11yCopy.smallTextDesc}
        label={a11yCopy.smallText}
        onChange={next => setLegibility('smallText', next)}
        options={optionsOf(SMALL_TEXT_FLOORS, a11yCopy.smallTexts)}
        value={value.smallText}
      />
    </>
  )
}

/** Contrast, focus, motion and transparency: each can follow the matching macOS switch. */
function AccessRows() {
  const value = useStore($legibility)
  const toggles = optionsOf(SYSTEM_TOGGLES, a11yCopy.toggles)

  return (
    <>
      <ChoiceRow
        description={a11yCopy.highContrastDesc}
        label={a11yCopy.highContrast}
        onChange={next => setLegibility('highContrast', next)}
        options={toggles}
        value={value.highContrast}
      />
      <ChoiceRow
        description={a11yCopy.focusRingDesc}
        label={a11yCopy.focusRing}
        onChange={next => setLegibility('focusRing', next)}
        options={optionsOf(FOCUS_RINGS, a11yCopy.focusRings)}
        value={value.focusRing}
      />
      <ChoiceRow
        description={a11yCopy.reduceMotionDesc}
        label={a11yCopy.reduceMotion}
        onChange={next => setLegibility('reduceMotion', next)}
        options={toggles}
        value={value.reduceMotion}
      />
      <ChoiceRow
        description={a11yCopy.reduceTransparencyDesc}
        label={a11yCopy.reduceTransparency}
        onChange={next => setLegibility('reduceTransparency', next)}
        options={toggles}
        value={value.reduceTransparency}
      />
      <ResetRow keys={ACCESS_KEYS} label={a11yCopy.resetAccess} />
    </>
  )
}

/** Typography's reading options, under the sizes: how text is drawn, then accessibility. */
export function LegibilityRows() {
  return (
    <>
      <TypeRows />
      <ResetRow keys={TYPE_KEYS} label={a11yCopy.resetText} />
      <AccessRows />
    </>
  )
}
