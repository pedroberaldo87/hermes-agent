/**
 * The colours the editor lists, per shell. Each entry is a CSS custom property that the shell's
 * own rules read from `<html>`, so an inline HEX there repaints every surface built on it. A text
 * colour names the background it is read on, for the contrast check.
 *
 * Redesign roles: app/redesign/tokens/color.css. Classic and shared layers: styles.css (`--ui-*`).
 */

export interface ColorEntry {
  token: string
  label: string
  /** For text: the background token its contrast is measured on. */
  on?: string
}

export interface ColorGroup {
  title: string
  entries: readonly ColorEntry[]
}

export const PORTAL_COLOR_GROUPS: readonly ColorGroup[] = [
  {
    title: 'Text',
    entries: [
      { token: '--ui-base', label: 'Main text', on: '--portal-surface-stage' },
      { token: '--portal-text-secondary', label: 'Secondary text', on: '--portal-surface-stage' },
      { token: '--portal-text-tertiary', label: 'Tertiary text', on: '--portal-surface-stage' },
      { token: '--portal-text-quaternary', label: 'Faint text', on: '--portal-surface-stage' },
      { token: '--portal-composer-prompt-ink', label: 'Composer placeholder', on: '--portal-composer-fill' },
      { token: '--portal-settings-section-ink', label: 'Section headings', on: '--portal-page-background' }
    ]
  },
  {
    title: 'Accent',
    entries: [
      { token: '--portal-surface-brand', label: 'Accent fill' },
      { token: '--portal-text-on-brand', label: 'Text on accent', on: '--portal-surface-brand' },
      { token: '--portal-text-brand', label: 'Accent text and links', on: '--portal-surface-stage' },
      { token: '--portal-surface-brand-selected', label: 'Selected item' },
      { token: '--portal-focus-ring-color', label: 'Focus ring' }
    ]
  },
  {
    title: 'Backgrounds',
    entries: [
      { token: '--portal-surface-canvas', label: 'Window' },
      { token: '--portal-surface-stage', label: 'Chat' },
      { token: '--portal-sidebar-background', label: 'Sidebar' },
      { token: '--portal-page-background', label: 'Pages' },
      { token: '--portal-surface-card', label: 'Cards' },
      { token: '--portal-settings-card', label: 'Settings cards' },
      { token: '--portal-surface-elevated', label: 'Menus and dialogs' },
      { token: '--portal-composer-fill', label: 'Composer' },
      { token: '--portal-surface-field', label: 'Inputs' },
      { token: '--portal-surface-control', label: 'Buttons' },
      { token: '--portal-surface-selected', label: 'Selected row' },
      { token: '--portal-surface-row-hover', label: 'Row under the pointer' }
    ]
  },
  {
    title: 'Lines',
    entries: [
      { token: '--portal-stroke-hairline', label: 'Card edges' },
      { token: '--portal-stroke-divider', label: 'Dividers' },
      { token: '--portal-stroke-edge', label: 'Sidebar edge' },
      { token: '--portal-stroke-control', label: 'Button outlines' },
      { token: '--portal-stroke-field', label: 'Input outlines' },
      { token: '--portal-stroke-strong', label: 'Checkboxes and selects' }
    ]
  },
  {
    title: 'Status',
    entries: [
      { token: '--portal-text-danger', label: 'Error text', on: '--portal-surface-stage' },
      { token: '--portal-surface-danger-solid', label: 'Danger button' },
      { token: '--portal-status-online', label: 'Online' },
      { token: '--portal-status-pending', label: 'Pending' }
    ]
  }
]

export const CLASSIC_COLOR_GROUPS: readonly ColorGroup[] = [
  {
    title: 'Text',
    entries: [
      { token: '--ui-base', label: 'Main text', on: '--ui-chat-surface-background' },
      { token: '--ui-text-primary', label: 'Primary text', on: '--ui-chat-surface-background' },
      { token: '--ui-text-secondary', label: 'Secondary text', on: '--ui-chat-surface-background' },
      { token: '--ui-text-tertiary', label: 'Tertiary text', on: '--ui-chat-surface-background' },
      { token: '--ui-text-quaternary', label: 'Faint text', on: '--ui-chat-surface-background' },
      { token: '--ui-inline-code-foreground', label: 'Inline code', on: '--ui-inline-code-background' }
    ]
  },
  {
    title: 'Accent',
    entries: [
      { token: '--ui-accent', label: 'Accent' },
      { token: '--ui-selection-background', label: 'Text selection' }
    ]
  },
  {
    title: 'Backgrounds',
    entries: [
      { token: '--ui-bg-chrome', label: 'Window chrome' },
      { token: '--ui-chat-surface-background', label: 'Chat' },
      { token: '--ui-sidebar-surface-background', label: 'Sidebar' },
      { token: '--ui-bg-elevated', label: 'Menus and dialogs' },
      { token: '--ui-bg-card', label: 'Cards' },
      { token: '--ui-bg-input', label: 'Inputs' },
      { token: '--ui-chat-bubble-background', label: 'Your messages' },
      { token: '--ui-inline-code-background', label: 'Inline code background' }
    ]
  },
  {
    title: 'Lines',
    entries: [
      { token: '--ui-stroke-primary', label: 'Strong lines' },
      { token: '--ui-stroke-secondary', label: 'Lines' },
      { token: '--ui-stroke-tertiary', label: 'Faint lines' }
    ]
  },
  {
    title: 'Status',
    entries: [
      { token: '--ui-red', label: 'Red' },
      { token: '--ui-orange', label: 'Orange' },
      { token: '--ui-yellow', label: 'Yellow' },
      { token: '--ui-green', label: 'Green' }
    ]
  }
]

export const colorGroupsFor = (portalShell: boolean): readonly ColorGroup[] =>
  portalShell ? PORTAL_COLOR_GROUPS : CLASSIC_COLOR_GROUPS
