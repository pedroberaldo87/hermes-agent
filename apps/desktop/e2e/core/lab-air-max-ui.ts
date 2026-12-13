import { expect, type Locator, type Page } from '@playwright/test'

import { AIR, aliases, type Chat, displayPins, type Lab, type Machine, MAX, PROFILE } from './lab-air-max-fixture'

export const SIDEBAR = '.portal-sidebar'
export const PINNED = '[data-slot="pinned-section"]'
export const TABS = '[data-slot="pane-tab"][data-tree-tab]'
const TAB_LABEL = '[data-slot="pane-tab-label"]'
const CHAT_SURFACE = '[data-chat-surface]'
const ASSISTANT = '[data-slot="aui_assistant-message-content"]'
const EDITOR = '[data-slot="composer-root"] [contenteditable="true"]'
const ROW_TITLE = '[data-slot="session-title"]'

export function agentGroup(page: Page, machine: Machine) {
  // The pooled default profile can use its fallback display name, Hermes.
  // Scope by gateway, then prove each row and actual send against its backend.
  const gateway = machine === AIR ? 'Lab Air' : 'Lab Max'
  return page.locator(`${SIDEBAR} [data-slot="agent-group"][aria-label$=" · ${gateway}"]`)
}

export async function expectPortal(page: Page) {
  await expect(page.locator('html')).toHaveAttribute('data-shell', 'portal')
  await expect(page.locator(SIDEBAR)).toBeVisible()
  for (const machine of [MAX, AIR] as const) {
    await expect(agentGroup(page, machine)).toBeVisible()
  }
  await expect(page.locator(`${SIDEBAR} [data-slot="agent-group"]:visible`)).toHaveCount(2)
}

export async function setAgentOpen(page: Page, machine: Machine, open: boolean) {
  const caret = agentGroup(page, machine).locator('.portal-agent-collapse')
  await expect(caret).toBeVisible()
  if ((await caret.getAttribute('aria-expanded')) !== String(open)) {
    await caret.click()
  }
  await expect(caret).toHaveAttribute('aria-expanded', String(open))
}

export function row(page: Page, chat: Chat, pinned: boolean) {
  const container = pinned ? page.locator(`${SIDEBAR} ${PINNED}`) : agentGroup(page, chat.machine)
  return container.locator('[data-session-key]').filter({
    has: page.locator(ROW_TITLE, { hasText: new RegExp(`^${chat.title}$`) })
  })
}

function assertIdentity(key: string | null, chat: Chat, primary: Machine) {
  expect(key, `Missing row key for ${chat.title}`).toBeTruthy()
  const [machine, profile, id] = JSON.parse(key!) as string[]
  // An untagged legacy row may only stand for the primary LOCAL default;
  // a remote row can never be accepted as proof that Air answered.
  expect(machine || (primary === AIR ? AIR : ''), `${chat.title} owner`).toBe(chat.machine)
  expect(profile, `${chat.title} profile`).toBe(PROFILE)
  expect(aliases(chat), `${chat.title} stored ID`).toContain(id)
}

export async function openRow(page: Page, chat: Chat, primary: Machine, pinned = true) {
  const item = row(page, chat, pinned)
  await expect(item).toBeVisible()
  assertIdentity(await item.getAttribute('data-session-key'), chat, primary)
  await item.locator('.portal-session-open').click()
}

export interface VisibleRow { key: string | null; title: string }

export function pinSample(page: Page): Promise<VisibleRow[]> {
  return page.locator(`${SIDEBAR} ${PINNED} [data-session-key]:visible`).evaluateAll(items => items.map(item => ({
    key: item.getAttribute('data-session-key'),
    title: item.querySelector('[data-slot="session-title"]')?.textContent?.trim() ?? ''
  })))
}

export async function expectPins(page: Page, primary: Machine, wanted: readonly Chat[] = displayPins) {
  // No sorting the actual array: order and duplicate/missing rows are part of the acceptance.
  const expected = wanted.map(chat => chat.title)
  await expect.poll(async () => (await pinSample(page)).map(item => item.title)).toEqual(expected)
  const sample = await pinSample(page)
  expect(sample.map(item => item.title)).toEqual(expected)
  for (const [i, chat] of wanted.entries()) {
    assertIdentity(sample[i]!.key, chat, primary)
  }
  return sample
}

export async function expectAgentRow(page: Page, chat: Chat, primary: Machine) {
  const item = row(page, chat, false)
  await expect(item).toBeVisible()
  assertIdentity(await item.getAttribute('data-session-key'), chat, primary)
  await expect(page.locator(`${SIDEBAR} [data-session-key]:visible`).filter({
    has: page.locator(ROW_TITLE, { hasText: new RegExp(`^${chat.title}$`) })
  })).toHaveCount(1)
}

export interface VisibleTab { id: string; title: string; active: boolean }

export function tabSample(page: Page): Promise<VisibleTab[]> {
  return page.locator(`${TABS}:visible`).evaluateAll(tabs => tabs.flatMap(tab => {
    const id = tab.getAttribute('data-tree-tab') ?? ''
    if (id !== 'workspace' && !id.startsWith('session-tile:')) {return []}
    return [{
      id,
      title: tab.querySelector('[data-slot="pane-tab-label"]')?.textContent?.trim() ?? '',
      active: tab.getAttribute('aria-selected') === 'true'
    }]
  }))
}

export function tileTab(page: Page, chat: Chat) {
  return page.locator(aliases(chat).map(id => `${TABS}[data-tree-tab="session-tile:${id}"]:visible`).join(', '))
}

export function workspaceTab(page: Page) {
  return page.locator(`${TABS}[data-tree-tab="workspace"]:visible`)
}

export async function expectStrip(page: Page, main: Chat, secondary: Chat) {
  await expect(workspaceTab(page).locator(TAB_LABEL)).toHaveText(main.title)
  await expect(tileTab(page, secondary).locator(TAB_LABEL)).toHaveText(secondary.title)
  await expect.poll(async () => (await tabSample(page)).map(tab => tab.title)).toEqual([main.title, secondary.title])
}

function surface(page: Page, pane: string) {
  return page.locator(`${CHAT_SURFACE}[data-session-anchor=${JSON.stringify(pane)}]:visible`)
}

export function reply(page: Page, pane: string, marker: string) {
  return surface(page, pane).locator(ASSISTANT).getByText(marker, { exact: true })
}

export async function expectChat(page: Page, tab: Locator, marker: string, notMarker?: string) {
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  const pane = (await tab.getAttribute('data-tree-tab'))!
  await expect(reply(page, pane, marker)).toBeVisible()
  if (notMarker) {
    await expect(reply(page, pane, notMarker)).toHaveCount(0)
  }
  return pane
}

export async function interactiveEditor(page: Page, pane: string, focus = true) {
  const editor = surface(page, pane).locator(`${EDITOR}:visible`)
  await expect(editor).toBeEditable()
  await expect.poll(() => editor.evaluate(el => {
    if (el.closest('[inert], [aria-hidden="true"], [data-route-covered="true"]')) {return false}
    const r = el.getBoundingClientRect()
    const hit = r.width > 0 && r.height > 0 && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    return Boolean(hit && el.contains(hit))
  })).toBe(true)
  if (focus) {
    await editor.click()
    await expect(editor).toBeFocused()
  }
  return editor
}

export async function pinAction(page: Page, chat: Chat, pin: boolean) {
  const item = row(page, chat, !pin)
  await item.hover()
  await item.locator('.portal-row-action').click()
  await page.getByRole('menuitem', { name: pin ? 'Pin' : 'Unpin', exact: true }).click()
}

export async function storageSample(page: Page) {
  return page.evaluate(() => {
    const parse = (raw: string) => { try { return JSON.parse(raw) } catch { return raw } }
    const values = Object.entries(localStorage)
    const tileKeys = values.filter(([key]) => /(?:sessionTiles|lastFocusedChat|lastSessionId|layoutTree)/i.test(key))
    const listRows = values.filter(([key]) => key.includes('sidebar.snapshot') && !key.endsWith('.index'))
      .flatMap(([, raw]) => (parse(raw)?.rows ?? []) as { id: string; profile?: string; connection_id?: string }[])
      .map(({ id, profile, connection_id }) => [id, profile ?? 'default', connection_id ?? ''])
    return { url: location.hash, persistence: Object.fromEntries(tileKeys.map(([key, raw]) => [key, parse(raw)])), listRows }
  })
}

export async function observe(lab: Lab, page: Page, name: string, screenshot = true) {
  const panes = await page.locator(`${CHAT_SURFACE}:visible`).evaluateAll(surfaces => surfaces.map(surface => {
    const editor = surface.querySelector('[data-slot="composer-root"] [contenteditable="true"]')
    const box = editor?.getBoundingClientRect()
    const hit = box && box.width && box.height ? document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) : null
    return {
      anchor: surface.getAttribute('data-session-anchor'),
      replies: Array.from(surface.querySelectorAll('[data-slot="aui_assistant-message-content"]'), node => node.textContent?.trim()),
      editorFocused: editor === document.activeElement,
      editorReachable: Boolean(hit && editor && editor.contains(hit) && !editor.closest('[inert], [aria-hidden="true"], [data-route-covered="true"]'))
    }
  }))
  lab.note(name, {
    registry: lab.registry(), tabs: await tabSample(page), pins: await pinSample(page),
    panes, view: await storageSample(page), air: lab.read(AIR), max: lab.read(MAX)
  })
  if (screenshot) {await lab.shot(page, name)}
}
