// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { registry } from '@/contrib/registry'
import { en } from '@/i18n/en'
import { $chatTextScale } from '@/store/chat-text-scale'
import { $interfaceMode, setInterfaceMode } from '@/store/interface-mode'
import { $activeGatewayProfile, normalizeProfileKey } from '@/store/profile'
import { $shellChoice } from '@/store/shell-variant'
import { $tipsEnabled } from '@/store/tips'
import { $toursEnabled } from '@/store/tours'
import { modePref, ThemeProvider } from '@/themes/context'

import { CHAT_TEXT_SCALE_SLIDER_ID } from './accessibility/accessibility-section'
import { APPEARANCE_AREAS } from './appearance-contrib'
import { appearanceOverviewCopy } from './appearance-overview-copy'
import { AppearanceSettings } from './appearance-settings'
import { SETTING_IDS, settingElementId } from './settings-manifest'

const disposers: Array<() => void> = []
const initialChoice = $shellChoice.get()
const initialScale = $chatTextScale.get()
const initialTips = $tipsEnabled.get()
const initialTours = $toursEnabled.get()
const profile = normalizeProfileKey($activeGatewayProfile.get())
const initialMode = modePref.resolve(profile)

beforeEach(() => {
  $shellChoice.set(true)
  $chatTextScale.set(110)
  $tipsEnabled.set(true)
  $toursEnabled.set(true)
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
})

afterEach(() => {
  cleanup()
  disposers.splice(0).forEach(dispose => dispose())
  $shellChoice.set(initialChoice)
  $chatTextScale.set(initialScale)
  $tipsEnabled.set(initialTips)
  $toursEnabled.set(initialTours)
  modePref.assign(profile, initialMode)
})

function renderPage(subpage?: string, route = '/settings?tab=appearance') {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <QueryClientProvider client={new QueryClient()}>
        <ThemeProvider>
          <AppearanceSettings subpage={subpage} />
        </ThemeProvider>
      </QueryClientProvider>
    </MemoryRouter>
  )
}

describe('AppearanceSettings extra slot', () => {
  it('mounts plugin extras on the top-level page only, not on deep-link subpages', () => {
    act(() => {
      disposers.push(
        registry.register({
          area: APPEARANCE_AREAS.extra,
          id: 'extra-controls',
          render: () => <span>Extra controls</span>,
          source: 'disk'
        })
      )
    })

    const { unmount } = renderPage('pet')

    expect(screen.queryByText('Extra controls')).toBeNull()
    unmount()

    renderPage()

    expect(screen.getByText('Extra controls')).toBeTruthy()
  })
})

describe('Appearance overview', () => {
  it('shows the Simple / Advanced interface mode control on the overview itself', () => {
    setInterfaceMode('simple')

    try {
      const { container } = renderPage('general')
      const row = container.ownerDocument.getElementById(settingElementId(SETTING_IDS.appearance.interfaceMode))

      expect(row).not.toBeNull()
      const simple = within(row!).getByRole('button', { name: en.interfaceMode.simple.label })
      const advanced = within(row!).getByRole('button', { name: en.interfaceMode.advanced.label })

      expect(simple.getAttribute('aria-pressed')).toBe('true')
      fireEvent.click(advanced)
      expect($interfaceMode.get()).toBe('advanced')
      expect(advanced.getAttribute('aria-pressed')).toBe('true')
    } finally {
      setInterfaceMode('advanced')
    }
  })

  it('renders one interface mode control on the flattened overview', () => {
    const { container } = renderPage('general')

    expect(container.querySelector('details')).toBeNull()

    const controls = container.ownerDocument.querySelectorAll(
      `[id="${settingElementId(SETTING_IDS.appearance.interfaceMode)}"]`
    )

    expect(controls).toHaveLength(1)
  })

  it('keeps the interface mode control on Classic’s window-layout page', () => {
    $shellChoice.set(false)

    const { container } = renderPage('window-layout')

    expect(container.ownerDocument.getElementById(settingElementId(SETTING_IDS.appearance.interfaceMode))).not.toBeNull()
  })

  it('applies Make it yours mode, text sizes and the combined tips preference through existing stores', () => {
    const { container } = renderPage('general')

    for (const name of ['Dark', 'Light']) {
      const radio = screen.getByRole('radio', { name }) as HTMLInputElement
      fireEvent.click(radio)
      expect(radio.checked).toBe(true)
      expect(modePref.resolve(profile)).toBe(name.toLowerCase())
    }
    const textSizeRow = container.ownerDocument.getElementById(
      settingElementId(SETTING_IDS.appearance.chatTextScale)
    )!
    for (const scale of [90, 100, 110, 125, 150, 175] as const) {
      fireEvent.click(within(textSizeRow).getByRole('button', { name: `${scale}%` }))
      expect($chatTextScale.get()).toBe(scale)
    }
    // Under the six presets, Reading's Text size is also a slider + % field (50 to 300) on the same
    // Chat Text Size store: a preset moves the slider, a slider value off the presets presses none.
    const sliderRow = container.ownerDocument.getElementById(CHAT_TEXT_SCALE_SLIDER_ID)!
    const slider = within(sliderRow).getByRole('slider', { name: 'Text size slider' }) as HTMLInputElement
    const field = within(sliderRow).getByRole('textbox', { name: 'Text size, percent' }) as HTMLInputElement
    fireEvent.click(within(textSizeRow).getByRole('button', { name: '125%' }))
    expect(slider.value).toBe('125')
    expect(field.value).toBe('125')
    fireEvent.change(slider, { target: { value: '150' } })
    expect($chatTextScale.get()).toBe(150)
    expect(within(textSizeRow).getByRole('button', { name: '150%' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.change(slider, { target: { value: '140' } })
    expect($chatTextScale.get()).toBe(140)
    expect(
      within(textSizeRow)
        .getAllByRole('button')
        .map((button: HTMLElement) => button.getAttribute('aria-pressed'))
    ).toEqual(Array(6).fill('false'))
    fireEvent.change(field, { target: { value: '125' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect($chatTextScale.get()).toBe(125)
    expect(within(textSizeRow).getByRole('button', { name: '125%' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(within(sliderRow).getByRole('button', { name: 'Default' }))
    expect($chatTextScale.get()).toBe(110)

    const tips = screen.getByRole('switch', { name: 'Tips & guided tours' })
    fireEvent.click(tips)
    expect($tipsEnabled.get()).toBe(false)
    expect($toursEnabled.get()).toBe(false)
    fireEvent.click(tips)
    expect($tipsEnabled.get()).toBe(true)
    expect($toursEnabled.get()).toBe(true)
  })

  it('shows every group at once without duplicating the overview rows', () => {
    const { container } = renderPage('general')

    expect(container.querySelector('details')).toBeNull()
    for (const title of ['Text', 'Chat', 'Layout', 'This device']) {
      expect(screen.getByRole('heading', { level: 3, name: title })).toBeTruthy()
    }

    const reading = screen
      .getByRole('heading', { level: 3, name: appearanceOverviewCopy('en').reading })
      .closest('section')!
    const text = screen.getByRole('heading', { level: 3, name: 'Text' }).closest('section')!
    const rows = (id: string) => container.ownerDocument.querySelectorAll(`[id="${settingElementId(id)}"]`)
    for (const id of [SETTING_IDS.appearance.chatTextScale, SETTING_IDS.appearance.uiTextScale]) {
      expect(rows(id)).toHaveLength(1)
      expect(reading.contains(rows(id)[0]!)).toBe(true)
    }
    expect(rows(SETTING_IDS.appearance.uiScale)).toHaveLength(1)
    expect(text.contains(rows(SETTING_IDS.appearance.uiScale)[0]!)).toBe(true)
    for (const [group, name] of [
      [reading, 'App text size'],
      [reading, 'Text size'],
      [text, 'Interface scale']
    ] as const) {
      const slider = within(group).getByRole('slider', { name: `${name} slider` })
      expect(slider).toHaveProperty('min', '50')
      expect(slider).toHaveProperty('max', '300')
      expect(within(group).getByRole('textbox', { name: `${name}, percent` })).toBeTruthy()
    }
    expect(text.contains(screen.getByText('Text weight'))).toBe(true)
    expect(text.contains(screen.getByText('Reduce motion'))).toBe(true)

    // The flat groups repeat neither the chat text-size control nor either half of the tips switch.
    expect(screen.queryByText('Chat Text Size')).toBeNull()
    expect(screen.queryByRole('switch', { name: 'In-App Tips' })).toBeNull()
    expect(screen.queryByRole('switch', { name: 'Guided Tours' })).toBeNull()
    expect(screen.getAllByRole('switch', { name: 'Tips & guided tours' })).toHaveLength(1)
  })

  it('renders one text-size control in the redesign and keeps the classic percentage row', () => {
    // Redesign: the single text-size control is the same six Classic percentage presets, with the
    // slider + % field on the same value in the row under them.
    const redesign = renderPage()
    const redesignRow = redesign.container.ownerDocument.getElementById(
      settingElementId(SETTING_IDS.appearance.chatTextScale)
    )!
    const redesignOptions = within(redesignRow)
      .getAllByRole('button')
      .map(button => button.textContent)
    expect(redesignOptions).toEqual(['90%', '100%', '110%', '125%', '150%', '175%'])
    const redesignSlider = redesign.container.ownerDocument.getElementById(CHAT_TEXT_SCALE_SLIDER_ID)!
    expect(within(redesignSlider).getByText('Text size')).toBeTruthy()
    expect(within(redesignSlider).getByRole('slider', { name: 'Text size slider' })).toBeTruthy()
    expect(
      (within(redesignSlider).getByRole('textbox', { name: 'Text size, percent' }) as HTMLInputElement).value
    ).toBe('110')
    expect(screen.queryByText('Chat Text Size')).toBeNull()
    redesign.unmount()

    // Classic: the same deep-link id lands on the Chat Text Size presets; its slider + % row follows.
    $shellChoice.set(false)
    const classic = renderPage('typography')
    const classicRow = classic.container.ownerDocument.getElementById(
      settingElementId(SETTING_IDS.appearance.chatTextScale)
    )!
    const classicOptions = within(classicRow)
      .getAllByRole('button')
      .map(button => button.textContent)
    expect(within(classicRow).getByText('Chat Text Size')).toBeTruthy()
    expect(classicOptions).toEqual(['90%', '100%', '110%', '125%', '150%', '175%'])
    const classicSlider = classic.container.ownerDocument.getElementById(CHAT_TEXT_SCALE_SLIDER_ID)!
    const field = within(classicSlider).getByRole('textbox', { name: 'Chat Text Size, percent' }) as HTMLInputElement
    expect(within(classicSlider).getByRole('slider', { name: 'Chat Text Size slider' })).toBeTruthy()
    expect(field.value).toBe('110')
  })

  it('puts the HEX colours and Looks under Make it yours without repeating its eight colours', () => {
    const { container } = renderPage('general')
    const theme = container.ownerDocument.getElementById(settingElementId(SETTING_IDS.appearance.theme))!

    // The native accent picker and the local per-mode colour editor are separate controls.
    const presets = Array.from(theme.querySelectorAll('[data-accent]:not([data-accent="custom"])'), swatch =>
      swatch.getAttribute('data-accent')
    )
    expect(presets).toEqual(['blue', 'violet', 'pink', 'red', 'orange', 'yellow', 'green', 'cyan'])
    expect(Array.from(theme.querySelectorAll('[data-accent="custom"]'))).toEqual([
      within(theme).getByRole('button', { name: en.assistant.themePicker.customColor })
    ])
    expect(within(theme).getByText('Custom colors')).toBeTruthy()
    expect(within(theme).queryAllByRole('textbox', { name: / HEX$/ })).toHaveLength(0)
    fireEvent.click(within(theme).getByRole('radio', { name: /^Custom/ }))
    expect(within(theme).getAllByRole('textbox', { name: / HEX$/ }).length).toBeGreaterThan(0)
    expect(within(theme).getByText('Hermes default')).toBeTruthy()
  })

  it('lands the tips and tours deep links on the one tips switch', () => {
    const { container } = renderPage('general')
    const byId = (id: string) => container.ownerDocument.getElementById(settingElementId(id))
    const tips = byId(SETTING_IDS.appearance.tips)
    const tours = byId(SETTING_IDS.appearance.tours)

    expect(tips?.textContent).toContain('Tips & guided tours')
    expect(tours?.contains(tips!)).toBe(true)
  })

  it('highlights and focuses an advanced deep link directly on the flat page', async () => {
    const target = SETTING_IDS.appearance.introSplash
    const { container } = renderPage('general', `/settings?tab=appearance&setting=${target}`)

    expect(container.querySelector('details')).toBeNull()
    await waitFor(() => expect(container.ownerDocument.activeElement?.id).toBe(settingElementId(target)))
    expect(
      container.ownerDocument.getElementById(settingElementId(target))?.classList.contains('setting-field-highlight')
    ).toBe(true)
  })

  it('preserves specialized subpages and the classic general page', () => {
    const { container, unmount } = renderPage('typography')
    expect(container.querySelector('[data-slot="appearance-overview"]')).toBeNull()
    expect(container.querySelector('.global-settings-card')).toBeTruthy()
    // The Chat Text Size presets (UI Scale is a slider now, so 175% is the only such button) and
    // the slider + % field on the same value.
    fireEvent.click(screen.getByRole('button', { name: '175%' }))
    expect($chatTextScale.get()).toBe(175)
    const field = screen.getByRole('textbox', { name: 'Chat Text Size, percent' }) as HTMLInputElement
    expect(field.value).toBe('175')
    fireEvent.change(field, { target: { value: '160' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect($chatTextScale.get()).toBe(160)
    unmount()

    $shellChoice.set(false)
    const classic = renderPage('general')
    expect(classic.container.querySelector('[data-slot="appearance-overview"]')).toBeNull()
    expect(screen.getByRole('switch', { name: 'In-App Tips' })).toBeTruthy()
    expect(screen.queryByRole('radio', { name: 'Light' })).toBeNull()
  })
})

describe('Portal-only dead rows', () => {
  it('omits Vibe Hearts from the Portal chat display and keeps it in classic', () => {
    const portal = renderPage('chat-display')
    expect(within(portal.container).queryByText(/vibe hearts/i)).toBeNull()
    portal.unmount()

    $shellChoice.set(false)
    const classic = renderPage('chat-display')
    expect(within(classic.container).getByText(/vibe hearts/i)).toBeTruthy()
  })

  it('omits App actions from the Portal window & layout page and keeps it in classic', () => {
    const portal = renderPage('window-layout')
    expect(within(portal.container).queryByText(/app actions/i)).toBeNull()
    portal.unmount()

    $shellChoice.set(false)
    const classic = renderPage('window-layout')
    expect(within(classic.container).getByText(/app actions/i)).toBeTruthy()
  })
})

describe('Theme search', () => {
  const search = () => screen.queryByPlaceholderText(/VS Code Marketplace/)

  afterEach(() => {
    delete document.documentElement.dataset.hermesDesktopHost
  })

  it('is left out of the redesigned Webapp, which cannot reach the Marketplace', () => {
    document.documentElement.dataset.hermesDesktopHost = 'browser'
    renderPage('theme')

    expect(screen.getAllByText('Theme').length).toBeGreaterThan(0)
    expect(search()).toBeNull()
  })

  it('stays in the native app, and in classic on either host', () => {
    const native = renderPage('theme')
    expect(search()).toBeTruthy()
    native.unmount()

    $shellChoice.set(false)
    document.documentElement.dataset.hermesDesktopHost = 'browser'
    renderPage('theme')
    expect(search()).toBeTruthy()
  })
})
