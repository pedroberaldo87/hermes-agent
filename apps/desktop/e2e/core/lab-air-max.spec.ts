import { expect, type Locator, type Page, test } from '@playwright/test'

import { waitForInteractive } from './harness'
import {
  AGENT, AIR, airCompact, airPin, airRoot, airRow, aliases, backendPinIds, type Chat, displayPins, type Lab, largePins, type Machine,
  MAX, maxPin, maxRow, ordinary, PROFILE, withLab
} from './lab-air-max-fixture'
import { divertAirSockets, localOrigin, startAirLink, watchBackendReads, watchSockets } from './lab-air-max-transport'
import {
  agentGroup, expectAgentRow, expectChat, expectPins, expectPortal, expectStrip, interactiveEditor, observe, openRow,
  pinAction, pinSample, reply, row, setAgentOpen, SIDEBAR, storageSample, TABS, tabSample, tileTab, workspaceTab
} from './lab-air-max-ui'

const maxAndAir = [MAX, AIR] as const
const timeout = 45_000
// Sandbox process creation on a busy host is separate from the user interaction deadlines.
const coldStart = 120_000

test.describe('Lab Air + Max / Portal', () => {
  test.describe.configure({ timeout: 360_000 })
  test('F8: Updated, Created and Manual agree with the visible dates and survive reload', async ({}, info) => {
    const extra = [
      { machine: AIR, id: 'lab-air-801', title: 'Air old', at: 300, updatedAt: 3100, pin: true },
      { machine: MAX, id: 'lab-max-802', title: 'Max middle', at: 900, updatedAt: 1000, pin: true },
      { machine: MAX, id: 'lab-max-803', title: 'Max new', at: 1800, updatedAt: 2000, pin: true },
      { machine: MAX, id: 'lab-max-804', title: 'Chat old', at: 400, updatedAt: 3050, pin: false },
      { machine: MAX, id: 'lab-max-805', title: 'Chat new', at: 1900, updatedAt: 2100, pin: false }
    ] as const
    await withLab(info, MAX, async lab => {
      const { app, page } = await lab.launch()
      const start = async () => {
        await waitForInteractive(app, page, coldStart)
        await expectPortal(page)
        await setAgentOpen(page, MAX, true)
      }
      await start()
      const pins = page.locator(`${SIDEBAR} [data-slot="pinned-section"]`)
      const group = agentGroup(page, MAX)
      const menu = page.locator('[data-slot="portal-sidebar-filter-toggle"]')
      type Mode = 'Updated' | 'Created' | 'Manual'
      const select = async (name: Mode, change = true) => {
        await menu.click()
        const item = page.getByRole('menuitemradio', { name, exact: true })
        if (change) {await item.click()}
        await expect(item).toHaveAttribute('aria-checked', 'true')
        await page.keyboard.press('Escape')
        await expect(item).toBeHidden()
      }
      const sample = (root: Locator) => root.locator('[data-session-key]:visible').evaluateAll((items, epoch) =>
        items.map(el => {
          const [owner, profile, id] = JSON.parse(el.getAttribute('data-session-key')!)
          const time = el.querySelector('time')
          return [id, owner, profile, el.querySelector('[data-slot="session-title"]')?.textContent?.trim(),
            time?.title ? Date.parse(time.dateTime) / 1000 - epoch : null]
        }).filter(([id]) => /^lab-(air|fork|max)-80[1-5]$/.test(id)), lab.epoch)
      const check = async (mode: Mode, phase: string) => {
        const created = mode === 'Created'
        const expected = (indices: number[]) => indices.map(i => {
          const item = extra[i]
          return [item.id, item.machine, PROFILE, item.title, created ? item.at : item.updatedAt]
        })
        const order = created ? [2, 1, 0] : mode === 'Updated' ? [0, 2, 1] : [0, 1, 2]
        const read = async () => ({ pins: await sample(pins), chats: await sample(group) })
        await expect.poll(read, { timeout }).toEqual({ pins: expected(order), chats: expected(created ? [4, 3] : [3, 4]) })
        lab.note(`F8-${phase}`, { mode, ...await read() })
        if (phase === mode) {await lab.shot(page, `F8-${phase}`)}
      }
      const reload = async (mode: Mode) => {
        await page.reload({ waitUntil: 'domcontentloaded' })
        await start()
        await select(mode, false)
        await check(mode, `${mode}-reload`)
      }
      await select('Created', false) // inherited date preference from the earlier UI
      await check('Created', 'initial')
      await select('Updated')
      await check('Updated', 'before-move')
      await pins.locator('.portal-session-open').filter({ hasText: 'Max middle' }).press('Alt+ArrowUp')
      await select('Manual', false)
      await check('Manual', 'Manual')
      await reload('Manual')
      await select('Created')
      await check('Created', 'Created')
      await reload('Created')
      await select('Updated')
      await check('Updated', 'Updated')
      await reload('Updated')
      await select('Manual')
      await check('Manual', 'restored')
      for (const machine of maxAndAir) {
        expect(lab.read(machine).writes).toEqual([])
        expect(lab.read(machine).changes).toEqual([])
      }
    }, extra.map(item => ({ ...item, reply: `History: ${item.title}` })))
  })

  test('F1/F2: names reveal and + creates on the owner, with Bot Mode off', async ({}, info) => {
    await withLab(info, MAX, async lab => {
      const { app, page } = await lab.launch()
      await waitForInteractive(app, page, coldStart)
      // Match the real Portal setting in this disposable client. F3 measures cold launch separately.
      await page.evaluate(() => {
        const key = 'hermes.desktop.pluginDecisions.v2'
        localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? '{}'), 'hermes-bots': false }))
      })
      // Even before both catalogs settle, a row must never be actionable as a different owner.
      await page.addInitScript(() => {
        const observed = new Set<string>()
        Object.assign(window, { labOwnerErrors: observed })
        new MutationObserver(() => {
          for (const el of document.querySelectorAll<HTMLElement>('.portal-sidebar [data-session-key]')) {
            const key = el.dataset.sessionKey!
            const [source, , id] = JSON.parse(key)
            if (!el.offsetWidth || !el.querySelector('.portal-session-open:not(:disabled)')) {continue}
            if ((id.startsWith('lab-max-') && source !== 'Max') || (id.startsWith('lab-air-') && source !== 'local')) {
              observed.add(key)
            }
          }
        }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-session-key'] })
      })
      await page.reload({ waitUntil: 'domcontentloaded' })
      await waitForInteractive(app, page, timeout)
      await expectPortal(page)
      const air = await localOrigin(page, lab.maxOrigin)
      const monitor = await watchBackendReads(app, air, lab.maxOrigin)
      await observe(lab, page, 'F2-first-groups', false)
      const errors = await page.evaluate(() => Array.from((window as unknown as { labOwnerErrors: Set<string> }).labOwnerErrors))
      lab.note('F2-early-owner-errors', errors)
      expect(errors).toEqual([])
      await expectPins(page, MAX)
      await expectAgentRow(page, ordinary[AIR], MAX)
      await expect(page.locator(SIDEBAR).getByRole('button', { name: 'New group chat', exact: true })).toHaveCount(0)
      await expect(agentGroup(page, MAX).locator('.portal-agent-chat')).toHaveAttribute('aria-expanded', /^(true|false)$/)
      await openPair(lab, page, maxPin, airPin)
      const airPane = await expectChat(page, tileTab(page, airPin), airPin.reply, maxPin.reply)
      const before = { [AIR]: lab.read(AIR), [MAX]: lab.read(MAX) }
      const initialTabs = await tabSample(page)
      const initialPins = await expectPins(page, MAX)
      const initialRoute = (await storageSample(page)).url
      const initialRegistry = lab.registry()
      await expectMaxWindowRoute(page, lab.maxOrigin)
      await observe(lab, page, 'F2-before-names')

      for (const [i, connection] of ([MAX, AIR, MAX, AIR, MAX, AIR, MAX, AIR] as const).entries()) {
        await test.step(`Name click ${i + 1}: ${AGENT[connection]}`, async () => {
          // Close through the explicit caret so every name click has a positive reveal oracle.
          await setAgentOpen(page, connection, false)
          const group = agentGroup(page, connection)
          await group.locator('.portal-agent-chat .portal-agent-name').click()
          await expect(group.locator('.portal-agent-collapse')).toHaveAttribute('aria-expanded', 'true')
          await expectAgentRow(page, ordinary[connection], MAX)
          await expect(reply(page, airPane, airPin.reply)).toBeVisible()
          expect(await tabSample(page)).toEqual(initialTabs)
          expect(await pinSample(page)).toEqual(initialPins)
          expect((await storageSample(page)).url).toBe(initialRoute)
          expect(lab.read(AIR)).toEqual(before[AIR])
          expect(lab.read(MAX)).toEqual(before[MAX])
          await observe(lab, page, `F2-name-${i + 1}`, false)
        })
      }
      await observe(lab, page, 'F2-after-eight-names')
      await expectMaxWindowRoute(page, lab.maxOrigin)
      expect((await monitor.read()).routes.every(route => route.connectionId === MAX && route.profile === PROFILE)).toBe(true)
      expect(lab.registry()).toEqual(initialRegistry)

      // Click + on the other machine each time. Do not infer creation from an untitled tab.
      const created: { machine: Machine; id: string }[] = []
      for (const machine of [MAX, AIR] as const) {
        const other = machine === AIR ? MAX : AIR
        const previousIds = new Set(lab.read(machine).rows.map(row => row.id))
        const otherBefore = lab.read(other)
        const previousTabs = await tabSample(page)
        await agentGroup(page, machine).locator('.portal-agent-new').click()
        const added = () => lab.read(machine).rows.filter(row => !previousIds.has(row.id))
        await expect.poll(() => added().map(row => row.profile), { timeout }).toEqual([PROFILE])
        const id = added()[0]!.id
        expect(lab.read(other)).toEqual(otherBefore)
        const newTab = page.locator(`${TABS}[data-tree-tab=${JSON.stringify(`session-tile:${id}`)}]:visible`)
        await expect(newTab).toHaveAttribute('aria-selected', 'true')
        await interactiveEditor(page, `session-tile:${id}`)
        const tabs = await tabSample(page)
        expect(tabs.filter(tab => tab.id !== `session-tile:${id}`).map(tab => [tab.id, tab.title]))
          .toEqual(previousTabs.map(tab => [tab.id, tab.title]))
        await expectPins(page, MAX)
        created.push({ machine, id })
        await observe(lab, page, `F2-plus-${machine}`)
      }
      for (const machine of maxAndAir) {
        expect(lab.read(machine).rows.filter(row => !before[machine].rows.some(old => old.id === row.id)).map(row => row.id))
          .toEqual(created.filter(row => row.machine === machine).map(row => row.id))
        expect(lab.read(machine).rows.filter(row => before[machine].rows.some(old => old.id === row.id))).toEqual(before[machine].rows)
        expect(lab.read(machine).writes).toEqual(before[machine].writes)
        expect(lab.read(machine).changes.slice(before[machine].changes.length)).toEqual(
          created.filter(item => item.machine === machine).map(({ id }) => ({ id, action: 'insert' }))
        )
      }
      const wire = await monitor.read()
      lab.note('F2-result', { nameClicks: 8, created, routes: wire.routes })
      expect(await page.evaluate(() => Array.from((window as unknown as { labOwnerErrors: Set<string> }).labOwnerErrors))).toEqual([])
      expect(wire.routes.every(route => route.connectionId === MAX && route.profile === PROFILE)).toBe(true)
      await expectMaxWindowRoute(page, lab.maxOrigin)
      expect(lab.registry()).toEqual(initialRegistry)
    })
  })

  test('F1/F3: unscoped startup lists cannot relabel the remote primary as this device', async ({}, info) => {
    await withLab(info, MAX, async lab => {
      const { app, page } = await lab.launch()
      await waitForInteractive(app, page, coldStart)
      await expectPortal(page)
      await expectPins(page, MAX)
      // During boot the renderer has not published a connection yet. Its fallback for a bare row is local.
      for (const path of ['/api/profiles/sessions?profile=all&limit=50', '/api/profiles/sessions/sidebar?recents_profile=all&recents_limit=50']) {
        const rows = await page.evaluate(async path => {
          const desktop = window as unknown as { hermesDesktop: { api: (r: { method: string; path: string }) => Promise<unknown> } }
          const result = await desktop.hermesDesktop.api({ method: 'GET', path }) as {
            recents?: { sessions: { id: string; connection_id?: string }[] }; sessions?: { id: string; connection_id?: string }[]
          }
          return (result.recents?.sessions ?? result.sessions ?? []).map(r => [r.id, r.connection_id ?? 'local'])
        }, path)
        lab.note('F3-unscoped', { path, rows })
        expect.soft(rows).toContainEqual([maxPin.id, MAX])
        expect.soft(rows).not.toContainEqual([maxPin.id, AIR])
        expect.soft(rows.slice().sort()).toEqual([airRow, maxRow, airPin, maxPin, airCompact].map(chat => [chat.id, chat.machine]).sort())
      }
    })
  })

  for (const primary of maxAndAir) {
    test(`F1/F3: cold open, reload both foci, and reopen the ${primary} mixed workspace`, async ({}, info) => {
      await withLab(info, primary, async lab => {
        const launch = await lab.launch()
        let { page } = launch
        await waitForInteractive(launch.app, page, coldStart)
        const main = primary === AIR ? airPin : maxPin
        const other = primary === AIR ? maxPin : airCompact
        await expectPortal(page)
        await expectPins(page, primary)
        await openPair(lab, page, main, other)
        const originalRegistry = lab.registry()
        // Control retained from the earlier proof: primary → secondary → primary → secondary by pinned rows.
        await selectAndCheck(page, main, other, main, primary)
        await selectAndCheck(page, main, other, other, primary)
        await observe(lab, page, 'F3-cold-both-owners')

        // No preparatory reload. These two reloads themselves are measured, including the primary focus.
        for (const focused of [other, main]) {
          const control = focused === main ? workspaceTab(page) : tileTab(page, other)
          if (focused === main) {await openRow(page, main, primary)}
          await checkFocus(page, main, other, focused)
          await expectSavedStrip(page, other, focused)
          await observe(lab, page, `F3-saved-${focused.machine}`, false)
          await page.reload({ waitUntil: 'domcontentloaded' })
          // Do not gate this on the main editor and do not click any tab before measuring the restored focus.
          await expect(control).toHaveAttribute('aria-selected', 'true', { timeout })
          await checkFocus(page, main, other, focused)
          await expectPortal(page)
          await expectPins(page, primary)
          await checkFocus(page, main, other, focused, false)
          await expectSavedStrip(page, other, focused)
          await observe(lab, page, `F3-reloaded-${focused.machine}`)
        }

        await tileTab(page, other).click()
        await checkFocus(page, main, other, other)
        await observe(lab, page, 'F3-before-process-close')
        await lab.closeWindow()
        page = (await lab.launch()).page
        await expect(tileTab(page, other)).toHaveAttribute('aria-selected', 'true', { timeout })
        await checkFocus(page, main, other, other)
        await expectPortal(page)
        await expectPins(page, primary)
        expect(lab.registry()).toEqual(originalRegistry)
        await checkFocus(page, main, other, other, false)
        await expectSavedStrip(page, other, other)
        await observe(lab, page, 'F3-reopened-other-owner')

        // Real prompt through each restored editor proves the actual owner, not just a saved label.
        await sendOn(lab, page, await expectChat(page, tileTab(page, other), other.reply, main.reply), other, 'U301-other')
        await workspaceTab(page).click()
        await sendOn(lab, page, await expectChat(page, workspaceTab(page), main.reply, other.reply), main, 'U302-main')
        await expectStrip(page, main, other)
        await observe(lab, page, 'F3-reopened-both-sent')
      })
    })
  }

  for (const primary of maxAndAir) {
    test(`F1/F4: full ordered pins and owner-only pin/unpin with ${primary} first`, async ({}, info) => {
      await withLab(info, primary, orderedPinsAndWrites)
    })
  }

  test('F6: long Pinned paints on cold open and reload before any click', async ({}, info) => {
    await withLab(info, MAX, async lab => {
      const { app, page } = await lab.launch()
      const section = page.locator('.portal-sidebar [data-slot="pinned-section"]')
      const disclosure = section.locator('.portal-section-title[aria-expanded]')
      const list = section.locator('[data-slot="windowed-rows"]')
      const expected = [...largePins.slice().reverse(), ...displayPins]
      const sample = () => list.evaluate(node => {
        const scroller = node.closest<HTMLElement>('.portal-section-scroll')!
        const bounds = scroller.getBoundingClientRect()
        const rows = Array.from(node.querySelectorAll<HTMLElement>('[data-session-key]'), row => {
          const button = row.querySelector<HTMLElement>('.portal-session-open')!
          const box = button.getBoundingClientRect()
          const y = box.top + box.height / 2
          const hit = box.height > 0 && box.width > 0 && y < bounds.bottom && y > bounds.top &&
            button.contains(document.elementFromPoint(box.left + box.width / 2, y))
          return { key: row.dataset.sessionKey, title: row.querySelector('[data-slot="session-title"]')?.textContent?.trim(), hit }
        })
        return { height: scroller.clientHeight, total: scroller.scrollHeight, top: scroller.scrollTop,
          listHeight: node.getBoundingClientRect().height, mounted: rows.length,
          reachable: rows.filter(row => row.hit).map(row => row.title), rows }
      })
      const failures: string[] = []
      const measure = async (phase: string) => {
        await waitForInteractive(app, page, coldStart)
        await expectPortal(page)
        await expect(disclosure).toHaveAttribute('aria-expanded', 'true', { timeout })
        // Attached, not visible: the failure under investigation is an empty, zero-height list.
        await list.waitFor({ state: 'attached', timeout })
        const first = await sample()
        lab.note(phase + '-first', first)
        try {
          await expect.poll(async () => (await sample()).reachable.length, { timeout: 5000 }).toBeGreaterThan(0)
        } catch {
          failures.push(phase)
        }
        const settled = await sample()
        lab.note(phase, settled)
        await lab.shot(page, phase)
        if (!settled.reachable.length) {
          // Diagnostic only. A recovery after toggling must never turn the previous failure green.
          await disclosure.click()
          await expect(disclosure).toHaveAttribute('aria-expanded', 'false')
          await disclosure.click()
          await expect(disclosure).toHaveAttribute('aria-expanded', 'true')
          await expect.poll(async () => (await sample()).reachable.length).toBeGreaterThan(0)
          lab.note(phase + '-reopened', await sample())
          await lab.shot(page, phase + '-reopened')
          if (!failures.includes(phase)) {failures.push(phase)}
        }
      }
      await measure('F6-cold')
      const monitor = await watchBackendReads(app, await localOrigin(page, lab.maxOrigin), lab.maxOrigin)
      await page.reload({ waitUntil: 'domcontentloaded' })
      await bothListAnswers(monitor, 0)
      await measure('F6-reload')
      // Exercise a sidebar mounted before its containing view becomes visible. No row data,
      // measurement API, scroll offset, storage or app state is mocked. Release after two paints.
      await page.addInitScript(() => {
        if (sessionStorage.getItem('lab-already-hidden')) {return}
        sessionStorage.setItem('lab-already-hidden', 'yes')
        const observer = new MutationObserver(() => {
          const bar = document.querySelector<HTMLElement>('.portal-sidebar')
          if (bar) {bar.style.setProperty('display', 'none', 'important')}
          if (!bar?.querySelector('[data-slot="pinned-section"] [data-slot="windowed-rows"]')) {return}
          observer.disconnect()
          requestAnimationFrame(() => requestAnimationFrame(() => {
            bar.dataset.labMeasuredHidden = String(bar.offsetHeight === 0)
            bar.style.removeProperty('display')
          }))
        })
        observer.observe(document, { childList: true, subtree: true })
      })
      const start = (await monitor.read()).reads.length
      await page.reload({ waitUntil: 'domcontentloaded' })
      await bothListAnswers(monitor, start)
      await expect(page.locator(SIDEBAR)).toHaveAttribute('data-lab-measured-hidden', 'true', { timeout })
      await measure('F6-reveal')
      expect(failures, 'No Pinned toggle should be needed').toEqual([])
      // Only now scroll, checking title, order and owner of every row, not just overscan.
      const visible = new Map<string, string>()
      for (let i = 0; i < expected.length; i++) {
        const snap = await sample()
        for (const item of snap.rows.filter(row => row.hit)) {visible.set(item.key!, item.title!)}
        if (snap.top + snap.height >= snap.total - 1) {break}
        await list.evaluate(async node => {
          const scroller = node.closest<HTMLElement>('.portal-section-scroll')!
          scroller.scrollTop += Math.max(1, Math.floor(scroller.clientHeight * 0.7))
          await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
        })
      }
      lab.note('F6-visible', [...visible])
      expect([...visible.values()]).toEqual(expected.map(chat => chat.title))
      for (const [i, key] of [...visible.keys()].entries()) {
        const [machine, profile, id] = JSON.parse(key)
        const chat = expected[i]!
        expect([machine, profile]).toEqual([chat.machine, PROFILE])
        expect(chat.id === airCompact.id ? aliases(airCompact) : [chat.id]).toContain(id)
      }
      // Preserve a user-defined size. Change it only after the no-interaction measurements.
      const handle = section.getByTestId('portal-pinned-resize')
      await handle.press('ArrowUp')
      await expect(section).toHaveAttribute('data-resized', '')
      const savedHeight = await section.evaluate(el => (el as HTMLElement).style.maxHeight)
      expect(savedHeight).toMatch(/^\d+(?:\.\d+)?px$/)
      const beforeSized = (await monitor.read()).reads.length
      await page.reload({ waitUntil: 'domcontentloaded' })
      await bothListAnswers(monitor, beforeSized)
      await measure('F6-sized')
      expect(failures).toEqual([])
      await expect(section).toHaveAttribute('data-resized', '')
      expect(await section.evaluate(el => (el as HTMLElement).style.maxHeight)).toBe(savedHeight)
      lab.note('F6-user-height', savedHeight)
      // Deliberately closing the section must still survive a reload.
      await disclosure.click()
      await expect(disclosure).toHaveAttribute('aria-expanded', 'false')
      const afterClose = (await monitor.read()).reads.length
      await page.reload({ waitUntil: 'domcontentloaded' })
      await bothListAnswers(monitor, afterClose)
      await waitForInteractive(app, page, coldStart)
      await expectPortal(page)
      await expect(disclosure).toHaveAttribute('aria-expanded', 'false')
      await expect(list).toHaveCount(0)
      for (const owner of maxAndAir) {expect(lab.read(owner).writes).toEqual([])}
      lab.note('F6-closed', { expanded: await disclosure.getAttribute('aria-expanded'), writes: 0 })
    }, largePins)
  })

  test('F7: current search distinguishes a legacy Max chat from a twin in Air Recents', async ({}, info) => {
    const twin = 'lab-air-780'
    const old = 'lab-max-779'
    const marker = 'Citrine Max history'
    // Keep the old Max rows beyond the first page. Air alone lists the shared id.
    const padding = Array.from({ length: 65 }, (_, i) => ({
      machine: MAX as Machine, id: `lab-max-${800 + i}`, at: 100 + i, title: `Other ${i}`, reply: 'Padding', pin: false
    }))
    await withLab(info, AIR, async lab => {
      const { app, page } = await lab.launch()
      await waitForInteractive(app, page, coldStart)
      const monitor = await watchBackendReads(app, await localOrigin(page, lab.maxOrigin), lab.maxOrigin)
      // Write once, before reload. Never clear the product's migration marker
      // from a later document. Inspect both the seed and the migrated result.
      const seeded = await page.evaluate(ids => {
        localStorage.setItem('hermes.desktop.sessionTiles.v2', JSON.stringify({
          default: ids.map(storedSessionId => ({ storedSessionId, dir: 'left' }))
        }))
        localStorage.removeItem('hermes.desktop.portalSessionTiles.v1')
        const key = 'hermes.desktop.pluginDecisions.v2'
        localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? '{}'), 'hermes-bots': false }))
        return { legacy: JSON.parse(localStorage.getItem('hermes.desktop.sessionTiles.v2')!),
          portal: localStorage.getItem('hermes.desktop.portalSessionTiles.v1') }
      }, [twin, old])
      lab.note('F7-seed', seeded)
      expect(seeded).toEqual({ legacy: { default: [twin, old].map(storedSessionId => ({ storedSessionId, dir: 'left' })) }, portal: null })
      await page.reload({ waitUntil: 'domcontentloaded' })
      await waitForInteractive(app, page, coldStart)
      await expectPortal(page)
      // Wait for the two real recent pages, not for a pinned row beyond Max's page.
      const recentReads = async () => (await monitor.read()).reads.filter(r => r.phase === 'done' && r.status === 200 &&
        ['/api/sessions', '/api/profiles/sessions', '/api/profiles/sessions/sidebar'].includes(r.path))
      await expect.poll(async () => (await recentReads()).some(r => r.connection === AIR && r.ids.includes(twin)), { timeout }).toBe(true)
      await expect.poll(async () => (await recentReads()).some(r => r.connection === MAX && r.ids.includes('lab-max-864')), { timeout }).toBe(true)
      const record = () => page.evaluate(() => JSON.parse(localStorage.getItem('hermes.desktop.portalSessionTiles.v1') ?? '{}'))
      const legacy = await page.evaluate(() => JSON.parse(localStorage.getItem('hermes.desktop.sessionTiles.v2') ?? 'null'))
      lab.note('F7-migration', { record: await record(), legacy, registry: lab.registry() })
      expect(legacy).toEqual(seeded.legacy)
      await expect.poll(record).toMatchObject({ tiles: [], missingOwnerIds: expect.arrayContaining([twin, old]) })
      const reads = await recentReads()
      lab.note('F7-before', { reads, record: await record() })
      expect(reads.some(r => r.connection === AIR && r.ids.includes(twin))).toBe(true)
      expect(reads.some(r => r.connection === MAX && (r.ids.includes(twin) || r.ids.includes(old)))).toBe(false)
      const sidebar = page.locator(SIDEBAR)
      // The title is translated. The filter and read buttons also share the toggle class.
      const search = page.locator('.portal-sidebar-head .portal-sidebar-search-toggle[aria-expanded]:not([data-slot="portal-sidebar-filter-toggle"])')
      lab.note('F7-controls', await page.locator('.portal-sidebar-head button').evaluateAll(buttons =>
        buttons.map(b => [b.getAttribute('aria-label'), b.getAttribute('aria-expanded'), b.getAttribute('data-slot')])))
      await search.click()
      const field = page.locator('.portal-sidebar-search-row input')
      await field.fill('Citrine')
      const broad = async () => (await monitor.read()).reads.filter(r => r.phase === 'done' && r.status === 200 &&
        r.path === '/api/sessions/search' && r.query === 'Citrine')
      await expect.poll(async () => (await broad()).map(r => r.connection), { timeout }).toEqual(expect.arrayContaining([AIR, MAX]))
      const results = await broad()
      lab.note('F7-broad', results)
      expect(results.some(r => r.connection === AIR && r.ids.includes(twin))).toBe(true)
      expect(results.some(r => r.connection === MAX && r.ids.includes(twin) && r.ids.includes(old))).toBe(true)
      const hit = (title: string) => sidebar.locator('.portal-session-open').filter({ hasText: title })
      await expect(hit('Citrine Max archive')).toBeVisible({ timeout })
      await expect(hit('Citrine Max twin')).toBeVisible()
      await expect(hit('Citrine Air twin')).toBeVisible()
      const before = await tabSample(page)
      await hit('Citrine Air twin').click()
      await hit('Citrine Max twin').click({ modifiers: ['Meta'] })
      expect(await tabSample(page)).toEqual(before)
      expect(await record()).toMatchObject({ tiles: [], blockedIds: expect.arrayContaining([twin, old]) })
      // A narrower successful search hides the Max twin. Both backends must
      // still be consulted by exact id before releasing the bare key.
      // A multi-word FTS miss retries as OR. A quoted phrase actually hides
      // the Max twin while preserving the same ID on the other server.
      const refined = '"Citrine Air twin"'
      const answers = async (id: string) => (await monitor.read()).reads.filter(r => r.phase === 'done' &&
        r.status === 200 && r.path === `/api/sessions/${id}/mutation-snapshot` && r.ids.includes(id))
      const start = (await monitor.read()).reads.length
      await field.fill(refined)
      const responses = async () => (await monitor.read()).reads.slice(start).filter(r =>
        r.phase === 'done' && r.status === 200 && r.path === '/api/sessions/search' && r.query === refined)
      await expect.poll(async () => (await responses()).map(r => r.connection), { timeout })
        .toEqual(expect.arrayContaining([AIR, MAX]))
      lab.note('F7-narrow', await responses())
      expect((await responses()).some(r => r.connection === AIR && r.ids.includes(twin))).toBe(true)
      expect((await responses()).some(r => r.connection === MAX && r.ids.includes(twin))).toBe(false)
      await expect(hit('Citrine Max twin')).toHaveCount(0)
      await expect(hit('Citrine Air twin')).toBeVisible()
      expect(await answers(twin)).toEqual([])
      await hit('Citrine Air twin').click({ modifiers: ['Meta'] })
      await expect.poll(async () => (await answers(twin)).filter(r => r.exists === true).map(r => r.connection), { timeout })
        .toEqual(expect.arrayContaining([AIR, MAX]))
      await expect(field).toHaveValue(refined)
      expect(await tabSample(page)).toEqual(before)
      expect(await record()).toMatchObject({ tiles: [], blockedIds: expect.arrayContaining([twin, old]) })
      lab.note('F7-refined', { record: await record(), search: await responses(), probes: await answers(twin) })
      await field.fill('Citrine')
      await expect(hit('Citrine Max archive')).toBeVisible({ timeout })
      expect(await answers(old)).toEqual([])
      await hit('Citrine Max archive').click({ modifiers: ['Meta'] })
      const tab = page.locator(`${TABS}[data-tree-tab="session-tile:${old}"]:visible`)
      await expectChat(page, tab, marker, 'Citrine Air history')
      await expect.poll(record).toMatchObject({
        blockedIds: [twin], tiles: [{ storedSessionId: old, ownerRoute: { connectionId: MAX, profile: PROFILE } }]
      })
      const probes = await answers(old)
      expect(probes).toEqual(expect.arrayContaining([
        expect.objectContaining({ connection: AIR, exists: false }), expect.objectContaining({ connection: MAX, exists: true })
      ]))
      lab.note('F7-after', { record: await record(), tabs: await tabSample(page), marker, probes })
      await lab.shot(page, 'F7-search')
    }, [
      ...padding,
      { machine: MAX, at: 1, id: old, title: 'Citrine Max archive', reply: marker, pin: false },
      { machine: MAX, at: 2, id: twin, title: 'Citrine Max twin', reply: 'Citrine other history', pin: false },
      { machine: AIR, at: 500, id: twin, title: 'Citrine Air twin', reply: 'Citrine Air history: Citrine Air twin', pin: false }
    ])
  })

  test('F1/F5: only Air transport goes down; recovery without Retry', async ({}, info) => {
    await withLab(info, MAX, async lab => {
      const { app, page } = await lab.launch()
      await waitForInteractive(app, page, coldStart)
      await expectPortal(page)
      const origin = await localOrigin(page, lab.maxOrigin)
      const localPort = Number(new URL(origin).port)
      const maxPort = Number(new URL(lab.maxOrigin).port)
      const link = await startAirLink(localPort)
      try {
        await divertAirSockets(app, localPort, link.port)
        const wire = watchSockets(page, { [AIR]: link.port, [MAX]: maxPort }, localPort)
        // This reload installs the test transport before any measured outage or user gesture.
        // Recovery below never reloads and never changes either registration.
        await page.reload({ waitUntil: 'domcontentloaded' })
        await expectPortal(page)
        await openPair(lab, page, maxPin, airPin)
        await openRow(page, maxPin, MAX)
        const maxPane = await expectChat(page, workspaceTab(page), maxPin.reply)
        const live = (machine: Machine) => wire.sockets.filter(s => s.connection === machine && !s.closed && s.received > 0)
        await expect.poll(() => live(AIR).length, { timeout }).toBeGreaterThan(0)
        await expect.poll(() => live(MAX).length, { timeout }).toBeGreaterThan(0)
        expect(wire.bypassedAir()).toBe(0)
        const originalMax = live(MAX).map(s => s.id)
        const originalAir = live(AIR).map(s => s.id)
        const registration = lab.registry()
        const initial = link.sample()
        await observe(lab, page, 'F5-before-drop')

        expect(link.cut()).toBeGreaterThan(0)
        await expect.poll(() => originalAir.every(id => wire.sockets[id]!.closed), { timeout }).toBe(true)
        await expect(workspaceTab(page)).toHaveAttribute('aria-selected', 'true')
        await expect(reply(page, maxPane, maxPin.reply)).toBeVisible()
        await expectStrip(page, maxPin, airPin)
        await sendOn(lab, page, maxPane, maxPin, 'U501-maxoffline')
        expect(link.sample()).toMatchObject({ blocked: true, live: 0 })
        expect(live(MAX).map(s => s.id)).toEqual(originalMax)
        lab.note('F5-blocked-wire', { sockets: wire.sockets, link: link.sample(), sent: wire.sent })
        await observe(lab, page, 'F5-max-works-while-air-down')

        // Interact with the existing Air tab while it is unreachable, then do not touch the UI until it recovers.
        await tileTab(page, airPin).click()
        await expect(tileTab(page, airPin)).toHaveAttribute('aria-selected', 'true')
        await observe(lab, page, 'F5-air-selected-offline')
        await expect.poll(() => link.sample().refused, { timeout }).toBeGreaterThan(initial.refused)
        lab.note('F5-air-redial-refused', link.sample())
        link.restore()
        await expect.poll(() => live(AIR).some(s => !originalAir.includes(s.id)), { timeout }).toBe(true)
        const airPane = await expectChat(page, tileTab(page, airPin), airPin.reply, maxPin.reply)
        await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
        await expectStrip(page, maxPin, airPin)
        await expectPins(page, MAX)
        await sendOn(lab, page, airPane, airPin, 'U502-airrecovered')
        expect(live(MAX).map(s => s.id)).toEqual(originalMax)
        expect(wire.bypassedAir()).toBe(0)
        expect(lab.registry()).toEqual(registration)
        lab.note('F5-recovered-wire', { sockets: wire.sockets, link: link.sample(), sent: wire.sent })
        await observe(lab, page, 'F5-air-recovers-without-retry')
      } finally {
        await link.close()
      }
    })
  })
})

async function orderedPinsAndWrites(lab: Lab) {
  const { primary } = lab
  const secondary = primary === MAX ? AIR : MAX
  const firstPin = primary === MAX ? maxPin : airPin
  const lastPin = secondary === MAX ? maxPin : airPin
  const { app, page } = await lab.launch()
  await waitForInteractive(app, page, coldStart)
  await expectPortal(page)
  await expectPins(page, primary)
  const initialAir = lab.read(AIR)
  const initialMax = lab.read(MAX)
  expect(pinIds(lab, AIR)).toEqual(backendPinIds[AIR])
  expect(pinIds(lab, MAX)).toEqual(backendPinIds[MAX])
  expect(initialAir.rows.find(row => row.id === airRoot.id)).toMatchObject({ title: null, ended: 'compression', pinned: 1 })
  expect(initialAir.rows.find(row => row.id === airCompact.id)).toMatchObject({ parent: airRoot.id, title: airCompact.title, pinned: 1 })
  expect(initialAir.writes).toEqual([])
  expect(initialMax.writes).toEqual([])
  await observe(lab, page, 'F4-cold-complete')

  const air = await localOrigin(page, lab.maxOrigin)
  const monitor = await watchBackendReads(app, air, lab.maxOrigin, secondary)
  try {
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect.poll(async () => (await monitor.read()).reads.some(r => r.connection === primary && r.phase === 'done' && r.ids.includes(firstPin.id)), { timeout }).toBe(true)
    await expect.poll(async () => (await monitor.read()).reads.some(r => r.connection === secondary && r.phase === 'held'), { timeout }).toBe(true)
    const first = await monitor.read()
    expect(first.reads.filter(r => r.connection === secondary && r.phase === 'done' && r.status === 200)).toEqual([])
    // The HTTP reply can beat the mount. Check a rendered sidebar, not an empty document.
    await expectPortal(page)
    await expectPins(page, primary)
    const held = await monitor.read()
    expect(held.reads.filter(r => r.connection === secondary && r.phase === 'done' && r.status === 200)).toEqual([])
    lab.note('F4-primary-before-secondary-release', { primary, secondary, ...held, pins: await pinSample(page) })
  } finally {
    await monitor.release()
  }
  await expect.poll(async () => (await monitor.read()).reads.some(r => r.connection === AIR && r.phase === 'done' && (r.ids.includes(airCompact.id) || r.ids.includes(airRoot.id)) && r.ids.includes(airPin.id)), { timeout }).toBe(true)
  await expect.poll(async () => (await monitor.read()).reads.some(r => r.connection === secondary && r.phase === 'done' && r.ids.includes(lastPin.id)), { timeout }).toBe(true)
  await expectPortal(page)
  await expectPins(page, primary)
  await observe(lab, page, 'F4-both-replies-delivered')
  expect(lab.read(AIR)).toEqual(initialAir)
  expect(lab.read(MAX)).toEqual(initialMax)

  await setAgentOpen(page, AIR, true)
  await expectAgentRow(page, airRow, primary)
  await pinAction(page, airRow, true)
  const pinWrite = { id: airRow.id, before: 0, after: 1, oldTitle: airRow.title, newTitle: airRow.title }
  await expect.poll(() => lab.read(AIR).writes).toEqual([pinWrite])
  await expectPins(page, primary, [airRow, ...displayPins])
  expect(pinIds(lab, AIR)).toEqual([...backendPinIds[AIR], airRow.id])
  expect(lab.read(MAX)).toEqual(initialMax)
  await observe(lab, page, 'F4-pin-confirmed')

  // Persistence is observed after a new pair of real list responses, not the optimistic row.
  let start = (await monitor.read()).reads.length
  await page.reload({ waitUntil: 'domcontentloaded' })
  await bothListAnswers(monitor, start)
  await expectPins(page, primary, [airRow, ...displayPins])
  await pinAction(page, airRow, false)
  const expected = [pinWrite, { ...pinWrite, before: 1, after: 0 }]
  await expect.poll(() => lab.read(AIR).writes).toEqual(expected)
  await expectPins(page, primary)
  await observe(lab, page, 'F4-unpin-confirmed')
  start = (await monitor.read()).reads.length
  await page.reload({ waitUntil: 'domcontentloaded' })
  await bothListAnswers(monitor, start)
  await expectPins(page, primary)
  expect(lab.read(AIR)).toEqual({ ...initialAir, writes: expected })
  expect(lab.read(MAX)).toEqual(initialMax)
  lab.note('F4-wire', await monitor.read())
  await observe(lab, page, 'F4-unpin-persists')

  if (primary === MAX) {
    // Created intentionally disables manual order. Return to the default sort through the UI.
    await page.locator(SIDEBAR).getByRole('button', { name: 'Reset to defaults', exact: true }).click()
    const byTitle = new Map<string, Chat>(displayPins.map(chat => [chat.title, chat]))
    const current = (await pinSample(page)).map(item => byTitle.get(item.title)!)
    expect(current.map(item => item.id).sort()).toEqual(displayPins.map(item => item.id).sort())
    const i = current.indexOf(airCompact)
    const j = i === 0 ? 1 : i - 1
    const ordered = current.slice()
    ordered.splice(j, 0, ...ordered.splice(i, 1))
    await row(page, airCompact, true).locator('.portal-session-open').press(i ? 'Alt+ArrowUp' : 'Alt+ArrowDown')
    await expectPins(page, primary, ordered)
    start = (await monitor.read()).reads.length
    await page.reload({ waitUntil: 'domcontentloaded' })
    await bothListAnswers(monitor, start)
    await expectPins(page, primary, ordered)
    expect(lab.read(AIR)).toEqual({ ...initialAir, writes: expected })
    expect(lab.read(MAX)).toEqual(initialMax)
    await observe(lab, page, 'F4-manual-order-reloaded')

    // One unpin of a compressed conversation updates the root and the tip on Air, never Max.
    await pinAction(page, airCompact, false)
    const without = ordered.filter(chat => chat !== airCompact)
    await expectPins(page, primary, without)
    await expect.poll(() => pinIds(lab, AIR)).toEqual([airPin.id])
    start = (await monitor.read()).reads.length
    await page.reload({ waitUntil: 'domcontentloaded' })
    await bothListAnswers(monitor, start)
    await expectPins(page, primary, without)
    expect(lab.read(AIR).writes.slice(expected.length).map(w => [w.id, w.before, w.after]).sort())
      .toEqual([[airRoot.id, 1, 0], [airCompact.id, 1, 0]])
    expect(lab.read(MAX)).toEqual(initialMax)
    await observe(lab, page, 'F4-compressed-unpin-reloaded')
  }
}

async function expectSavedStrip(page: Page, other: Chat, focused: Chat) {
  const identity = { storedSessionId: other.id, ownerRoute: { connectionId: other.machine, profile: PROFILE } }
  await expect.poll(async () => (await storageSample(page)).persistence['hermes.desktop.portalSessionTiles.v1'])
    .toMatchObject({ tiles: [identity], blockedIds: [], focus: focused === other ? identity : null })
  const expected = [airRow, maxRow, airPin, maxPin, airCompact].map(chat => [chat.id, PROFILE, chat.machine]).sort()
  await expect.poll(async () => (await storageSample(page)).listRows.sort()).toEqual(expected)
}

async function expectMaxWindowRoute(page: Page, expectedOrigin: string) {
  const actual = await page.evaluate(async () => {
    const desktop = window as unknown as { hermesDesktop: { getConnection: () => Promise<{ connectionId: string; mode: string; baseUrl: string }> } }
    const conn = await desktop.hermesDesktop.getConnection()
    return { id: conn.connectionId, mode: conn.mode, origin: new URL(conn.baseUrl).origin }
  })
  expect(actual).toEqual({ id: MAX, mode: 'remote', origin: expectedOrigin })
}

async function openPair(lab: Lab, page: Page, main: Chat, secondary: Chat) {
  await openRow(page, main, lab.primary)
  await expect(reply(page, 'workspace', main.reply)).toBeVisible({ timeout })
  await openRow(page, secondary, lab.primary)
  await checkFocus(page, main, secondary, secondary)
}

async function selectAndCheck(page: Page, main: Chat, other: Chat, selected: Chat, primary: Machine) {
  await openRow(page, selected, primary)
  await checkFocus(page, main, other, selected)
}

async function checkFocus(page: Page, main: Chat, other: Chat, focused: Chat, clickEditor = true) {
  await expectStrip(page, main, other)
  const secondary = tileTab(page, other)
  const primary = workspaceTab(page)
  const [on, off, absent] = focused === main ? [primary, secondary, other] : [secondary, primary, main]
  await expect(off).toHaveAttribute('aria-selected', 'false')
  const pane = await expectChat(page, on, focused.reply, absent.reply)
  await interactiveEditor(page, pane, clickEditor)
  await expect(on).toHaveAttribute('aria-selected', 'true')
}

async function sendOn(lab: Lab, page: Page, pane: string, chat: Chat, user: string) {
  const expected = `Synthetic ${chat.machine} response for ${user}`
  const provider = lab.provider(chat.machine)
  const other = chat.machine === AIR ? MAX : AIR
  provider.script(user, [{ text: [expected] }])
  // Marker recognition in the other provider means a wrong route also cannot hide behind its "ok" fallback.
  const wrongProvider = lab.provider(other)
  wrongProvider.script(user, [{ text: [`Wrong synthetic gateway for ${user}`] }])
  const editor: Locator = await interactiveEditor(page, pane)
  await editor.fill(user)
  await expect(editor).toHaveText(user)
  await editor.press('Enter')
  await expect(reply(page, pane, expected)).toBeVisible({ timeout })
  const turns = () => aliases(chat).flatMap(id => lab.messages(chat.machine, id))
  await expect.poll(() => turns().filter(row => row.role === 'assistant' && row.content === expected).length, { timeout }).toBe(1)
  expect(turns().filter(row => row.role === 'user' && row.content === user)).toHaveLength(1)
  expect(wrongProvider.completions.filter(call => call.marker === user)).toEqual([])
  expect(provider.completions.filter(call => call.marker === user && call.finished).map(call => call.sentText)).toEqual([expected])
  lab.note('provider-turn', { owner: chat.machine, ids: aliases(chat), user, reply: expected })
}

function pinIds(lab: Lab, machine: Machine) {
  return lab.read(machine).rows.filter(row => row.pinned === 1).map(row => row.id)
}

async function bothListAnswers(monitor: Awaited<ReturnType<typeof watchBackendReads>>, since: number) {
  for (const [machine, id] of [[AIR, airPin.id], [MAX, maxPin.id]] as const) {
    await expect.poll(async () => {
      const recent = (await monitor.read()).reads.slice(since)
      const fresh = new Set(recent.filter(row => row.phase === 'request').map(row => row.request))
      return recent.some(row => fresh.has(row.request) && row.phase === 'done' && row.status === 200 && row.connection === machine && row.ids.includes(id))
    }, { timeout }).toBe(true)
  }
}
