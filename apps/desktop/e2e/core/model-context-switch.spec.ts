import { existsSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'

import { type ElectronApplication, expect, test } from '@playwright/test'

import {
  coreAppEnv,
  createCoreSandbox,
  launchCoreApp,
  recordWebSockets,
  send,
  storedSessionForMarker,
  waitForInteractive,
  writeProviderHome,
  type WsRecorder
} from './harness'
import { gate } from './provider'

const A = 'synth-alpha'
const B = 'synth-bravo'
const ALPHA = /synth[\s-]?alpha/i
const BRAVO = /synth[\s-]?bravo/i
const SEED = 'U1-mcsseed'
const HELD = 'U2-mcsheld'
const NEXT = 'U3-mcsnext'
const draft = `${NEXT} explicit next turn`
const native = process.env.HERMES_MODEL_SWITCH_NATIVE === '1'
const slashEntry = native || process.env.HERMES_MODEL_SWITCH_ENTRY === 'slash'

// The shared provider gate holds a real SSE response. Unlike the default one-model
// fixture, these responses advertise both routes and report measured streaming usage.
async function fixture(threshold: number) {
  const held = gate()
  const calls: { marker: string | undefined; model: string; finished: boolean; aborted: boolean }[] = []
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url?.startsWith('/v1/models')) {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ object: 'list', data: [A, B].map(id => ({ id, object: 'model', owned_by: 'synthetic' })) }))
      return
    }
    if (req.method !== 'POST' || !req.url?.startsWith('/v1/chat/completions')) {
      res.writeHead(404).end()
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) { chunks.push(chunk) }
    const raw = Buffer.concat(chunks)
    const { model, messages, stream } = JSON.parse(raw.toString())
    const user = messages.findLast((message: { role: string }) => message.role === 'user')
    const marker = /\bU\d+-mcs[a-z]+\b/.exec(JSON.stringify(user?.content ?? ''))?.[0]
    const answer = `${marker?.replace(/^U/, 'A') ?? 'aux'} answered by ${model}`
    const call = { marker, model, finished: false, aborted: false }
    calls.push(call)
    const tokens = Math.ceil(raw.length / 4)
    const usage = { prompt_tokens: tokens, completion_tokens: 8, total_tokens: tokens + 8 }
    if (!stream) {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ id: 'mcs', object: 'chat.completion', created: 0, model,
        choices: [{ index: 0, message: { role: 'assistant', content: answer }, finish_reason: 'stop' }], usage }))
      call.finished = true
      return
    }
    const sse = (fields: object) => res.write(`data: ${JSON.stringify({
      id: 'mcs', object: 'chat.completion.chunk', created: 0, model, ...fields
    })}\n\n`)
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    res.on('close', () => { call.aborted = !res.writableFinished })
    sse({ choices: [{ index: 0, delta: { role: 'assistant', content: answer }, finish_reason: null }] })
    if (marker === HELD) { await held.opened }
    if (call.aborted) { return }
    sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    sse({ choices: [], usage })
    res.end('data: [DONE]\n\n')
    call.finished = true
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const providerUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const sandbox = createCoreSandbox('model-context-switch')
  let app: ElectronApplication | undefined
  const close = async () => {
    held.open()
    await app?.close().catch(() => undefined)
    const closed = new Promise<void>(resolve => { server.close(() => resolve()) })
    server.closeAllConnections()
    await closed
    sandbox.cleanup()
  }
  try {
    writeProviderHome(sandbox.hermesHome, providerUrl)
    writeFileSync(join(sandbox.hermesHome, 'config.yaml'), `model:
  default: ${A}
  provider: mock
  switch_context_confirm_tokens: ${threshold}
providers:
  mock:
    api: ${providerUrl}/v1
    name: Mock
    api_mode: chat_completions
    key_env: MOCK_API_KEY
    models:
      ${A}: {}
      ${B}: {}
    context_length: 200000
auxiliary:
  title_generation:
    enabled: false
approvals:
  mode: "off"
display:
  busy_input_mode: interrupt
`)
    const launched = await launchCoreApp(coreAppEnv(sandbox))
    app = launched.app
    const { page } = launched
    const ws = recordWebSockets(page)
    await waitForInteractive(app, page)
    await expect(page.locator('html')).toHaveAttribute('data-shell', 'portal')
    const composer = page.locator('[data-session-anchor="workspace"] [data-slot="portal-composer-body"]').filter({ visible: true })
    const editor = composer.locator('[data-slot="composer-rich-input"][contenteditable="true"]')
    const pill = composer.getByTestId('model-pill')
    const spinner = pill.locator('.glyph-spinner')
    const stop = composer.getByRole('button', { name: 'Stop', exact: true })
    const warning = page.getByRole('dialog').filter({
      has: page.getByRole('button', { name: 'Keep current model', exact: true }),
      hasText: /context/i
    })
    await expect(pill).toContainText(ALPHA)
    await send(page, `${SEED} ${'context '.repeat(1000).trim()}`, 'Enter', ws)
    const seed = ws.sent.find(frame => frame.method === 'prompt.submit' && String(frame.params?.text).includes(SEED))
    expect(seed?.params?.session_id, 'owner runtime session from the seed prompt').toBeTruthy()
    await expect.poll(() => storedSessionForMarker(sandbox, 'default', SEED)).not.toBeNull()
    const ids = new Set([seed!.params.session_id, storedSessionForMarker(sandbox, 'default', SEED)])
    const owns = ({ socket, params }: WsRecorder['sent'][number]) =>
      socket === seed!.socket && ids.has(params?.session_id) && (params?.profile ?? 'default') === 'default'
    const events = (type: string, since = 0) => ws.events.slice(since).filter(event =>
      event.socket === seed!.socket && ids.has(event.sessionId) && event.type === type)
    const guard = () => events('session.usage').filter(event => event.payload && 'model_context_guard' in event.payload)
      .at(-1)?.payload.model_context_guard as { tokens: number; threshold: number } | null | undefined
    await expect.poll(() => calls.some(call => call.marker === SEED && call.finished && call.model === A)).toBe(true)
    await expect(stop).toHaveCount(0)
    const selectB = async () => {
      await pill.click()
      await page.getByRole('menuitem', { name: BRAVO }).first().click()
    }
    return { app, page, ws, editor, pill, spinner, stop, warning, calls, held, owns, events, guard, selectB, close }
  } catch (error) {
    await close()
    throw error
  }
}

const decisions = (ws: WsRecorder, since: number) => ws.sent.slice(since).filter(({ method, params }) =>
  (method === 'session.mutate' && params?.operation === 'model') || method === 'session.model' ||
  (method === 'config.set' && params?.key === 'model') ||
  (method === 'slash.exec' && /^\/?model\s+\S/i.test(String(params?.command ?? '').trim())) ||
  (method === 'model.options' && Object.keys(params ?? {}).some(key =>
    !['session_id', 'profile', 'refresh', 'explicit_only'].includes(key))) ||
  Boolean(params?.context_preflight || params?.payload?.context_preflight))
const appliedB = (rig: Awaited<ReturnType<typeof fixture>>, since: number) =>
  rig.events('session.updated', since).filter(({ payload }) =>
    payload?.operation === 'model' && payload.model === B && (payload.status == null || payload.status === 'applied'))
const promptWrites = (ws: WsRecorder, since: number) => ws.sent.slice(since).filter(({ method }) =>
  ['prompt.submit', 'session.redirect', 'session.steer', 'session.interrupt'].includes(method))

async function nativeStep(step: number, instruction: string) {
  const directory = process.env.HERMES_MODEL_SWITCH_NATIVE_STEPS
  if (!directory) { throw new Error('Native mode requires a fresh operator checkpoint directory') }
  const done = join(directory, `done-${step}`)
  console.log(`Native operator ${step}: ${instruction} Checkpoint: ${done}`)
  await expect.poll(() => existsSync(done), { timeout: 240_000, message: `native checkpoint ${step}` }).toBe(true)
}

test('context warning holds a model switch and preserves the next draft', async () => {
  test.setTimeout(native ? 600_000 : 300_000)
  const rig = await fixture(1_000)
  try {
    const { app, page, ws, stop, pill, spinner, warning, editor, calls, held } = rig
    await expect.poll(() => (rig.guard()?.tokens ?? 0)).toBeGreaterThanOrEqual(1_000)
    await send(page, `${HELD} keep going`, 'Enter', ws)
    await expect(page.getByText(`A2-mcsheld answered by ${A}`, { exact: true })).toBeVisible()
    const expectHeldA = async () => {
      await expect(pill).toContainText(ALPHA)
      // The modal hides the composer from the accessibility tree. The held provider
      // call proves A is still running without using a background button as a proxy.
      expect(calls.filter(call => call.marker === HELD)).toEqual([{ marker: HELD, model: A, finished: false, aborted: false }])
    }
    const expectWarning = async (since: number) => {
      await expect(warning).toBeVisible()
      expect(decisions(ws, since), 'no decision RPC before the warning').toHaveLength(0)
      await expect(spinner).toHaveCount(0)
      await expectHeldA()
    }
    if (slashEntry) {
      // Warm the existing catalog as setup; only /model and the following gestures are measured.
      await pill.click()
      const row = page.getByRole('menuitem', { name: BRAVO }).first()
      await expect(row).toBeVisible()
      await row.press('Escape')
      await expect(row).toHaveCount(0)
      await editor.focus()
    }
    const before = ws.sent.length
    const chooseB = async () => {
      if (!slashEntry) { await rig.selectB(); return }
      await editor.fill(`/model ${B}`)
      await editor.press('Enter')
    }
    if (native) {
      console.log(`Isolated Electron PID=${app.process().pid}, window title=${JSON.stringify(await page.title())}`)
      await nativeStep(1, `Type /model ${B} and press Return to open its warning.`)
    } else {
      await chooseB()
      await expectWarning(before)
      await warning.getByRole('button', { name: 'Keep current model', exact: true }).click()
      await expect(warning).toHaveCount(0)
      await expectHeldA()
      expect(decisions(ws, before), 'cancel sends no decision').toHaveLength(0)
      await chooseB()
    }
    await expectWarning(before)
    const eventStart = ws.events.length
    if (native) {
      await nativeStep(2, `Click Switch anyway. Verify A plus spinner, then type ${JSON.stringify(draft)} and press Return once. Check the draft stays.`)
    } else {
      await warning.getByRole('button', { name: 'Switch anyway', exact: true }).click()
    }
    await expect(warning).toHaveCount(0)
    await expect(spinner).toBeVisible()
    await expectHeldA()
    await expect.poll(() => decisions(ws, before).length).toBe(1)
    const [mutation] = decisions(ws, before)
    expect(mutation).toMatchObject({ method: 'session.mutate', params: { operation: 'model', payload: { model: B } } })
    expect(rig.owns(mutation)).toBe(true)
    if (!native) {
      await editor.fill(draft)
      await editor.press('Enter')
    }
    await expect(editor).toHaveText(draft)
    expect(promptWrites(ws, before), 'Enter during the wait admits no new prompt').toHaveLength(0)
    expect(calls.filter(call => call.marker === NEXT || call.model === B)).toHaveLength(0)
    expect(appliedB(rig, eventStart)).toHaveLength(0)

    held.open()
    await expect.poll(() => appliedB(rig, eventStart).length).toBe(1)
    expect(calls.find(call => call.marker === HELD)).toMatchObject({ finished: true, aborted: false })
    await expect(spinner).toHaveCount(0)
    await expect(pill).toContainText(BRAVO)
    await expect(editor).toHaveText(draft)
    expect(promptWrites(ws, before), 'applying B does not auto-submit the draft').toHaveLength(0)
    if (native) {
      await nativeStep(3, 'Verify B, no spinner, draft intact. Press Return once more in the composer.')
    } else {
      await editor.press('Enter')
    }
    await expect(page.getByText(`A3-mcsnext answered by ${B}`, { exact: true })).toBeVisible()
    await expect(stop).toHaveCount(0)
    expect(calls.filter(call => call.marker === NEXT)).toEqual([{ marker: NEXT, model: B, finished: true, aborted: false }])
    const submits = promptWrites(ws, before)
    expect(submits).toMatchObject([{ method: 'prompt.submit', params: { text: draft } }])
    expect(rig.owns(submits[0]!)).toBe(true)
  } finally {
    await rig.close()
  }

  if (native) { return }
  await test.step('below the threshold: the picker applies B without a warning', async () => {
    const clear = await fixture(100_000)
    try {
      await expect.poll(() => {
        const guard = clear.guard()
        return Boolean(guard?.tokens && guard.tokens < guard.threshold)
      }).toBe(true)
      const eventStart = clear.ws.events.length
      await clear.selectB()
      await expect.poll(() => appliedB(clear, eventStart).length).toBe(1)
      await expect(clear.pill).toContainText(BRAVO)
      await expect(clear.warning).toHaveCount(0)
      await expect(clear.spinner).toHaveCount(0)
    } finally {
      await clear.close()
    }
  })
})
