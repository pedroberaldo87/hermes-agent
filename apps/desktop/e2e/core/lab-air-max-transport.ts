import type * as NodeHttp from 'node:http'
import * as net from 'node:net'

import { type ElectronApplication, expect, type Page } from '@playwright/test'

import { AIR, type Machine, MAX, PROFILE } from './lab-air-max-fixture'

interface BackendObservation {
  request: number
  connection: Machine
  phase: 'request' | 'held' | 'done'
  path: string
  status: number
  ids: string[]
  exists?: boolean
  query?: string
}

interface Observer {
  reads: BackendObservation[]
  routes: Array<{ connectionId: string | null; profile: string | null }>
  release: () => void
}

export async function localOrigin(page: Page, maxOrigin: string): Promise<string> {
  const origin = await page.evaluate(async ({ connectionId, profile }) => {
    const desktop = window as unknown as { hermesDesktop: { getConnectionFor?: (p: { connectionId: string; profile: string }) => Promise<{ baseUrl: string }> } }
    const get = desktop.hermesDesktop.getConnectionFor
    if (!get) {throw new Error('Missing registry-scoped Desktop getConnectionFor')}
    return new URL((await get({ connectionId, profile })).baseUrl).origin
  }, { connectionId: AIR, profile: PROFILE })
  expect(new URL(origin).hostname).toBe('127.0.0.1')
  expect(origin).not.toBe(maxOrigin)
  return origin
}

/** Observe both real HTTP responses below the merged sidebar IPC. Hold only an opted-in GET
 * response from the selected sandbox, without replacing a byte or changing routing. */
export async function watchBackendReads(app: ElectronApplication, airOrigin: string, maxOrigin: string, hold?: Machine) {
  await app.evaluate(({ ipcMain }, { air, max, hold }) => {
    const state = globalThis as typeof globalThis & { __labObserver?: Observer }
    if (state.__labObserver) {throw new Error('Lab HTTP observer is already installed')}
    const http = process.getBuiltinModule('node:http') as typeof NodeHttp
    const original = http.request
    const reads: Observer['reads'] = []
    const routes: Observer['routes'] = []
    const held: Array<() => void> = []
    let requestId = 0
    let delayed = hold
    state.__labObserver = {
      reads, routes,
      release: () => {
        delayed = undefined
        held.splice(0).forEach(resume => resume())
      }
    }
    ipcMain.on('hermes:connection:active-route', (_event, route) => {
      routes.push({ connectionId: route?.connectionId ?? null, profile: route?.profile ?? null })
    })
    const catalogs = new Set(['/api/sessions', '/api/profiles/sessions', '/api/profiles/sessions/sidebar'])
    const observedRequest = (...args: unknown[]) => {
      const [url, options, callback] = args
      const opts = options as NodeHttp.RequestOptions | undefined
      if (!(url instanceof URL) || typeof callback !== 'function' || (opts?.method ?? 'GET') !== 'GET' ||
          (!catalogs.has(url.pathname) && url.pathname !== '/api/sessions/search' &&
           !/^\/api\/sessions\/lab-(air|max)-\d+\/mutation-snapshot$/.test(url.pathname))) {
        return Reflect.apply(original, http, args)
      }
      const connection = url.origin === air ? 'local' : url.origin === max ? 'Max' : null
      if (!connection) {return Reflect.apply(original, http, args)}
      const request = ++requestId
      reads.push({ request, connection, phase: 'request', path: url.pathname, status: 0, ids: [] })
      return Reflect.apply(original, http, [url, opts, (res: NodeHttp.IncomingMessage) => {
        const status = res.statusCode ?? 0
        const answer = () => {
          const chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => chunks.push(chunk))
          res.on('end', () => {
            const ids = new Set<string>()
            const scan = (item: unknown) => {
              if (Array.isArray(item)) {
                item.forEach(scan)
              } else if (item && typeof item === 'object') {
                const row = item as Record<string, unknown>
                if (typeof row.id === 'string' && /^lab-(air|max)-\d+$/.test(row.id)) {ids.add(row.id)}
                if (typeof row.session_id === 'string' && /^lab-(air|max)-\d+$/.test(row.session_id)) {ids.add(row.session_id)}
                Object.values(row).forEach(scan)
              }
            }
            let exists: boolean | undefined
            try {
              const result = JSON.parse(Buffer.concat(chunks).toString('utf8'))
              scan(result)
              if (typeof result?.exists === 'boolean') {exists = result.exists}
            } catch { /* status is still evidence */ }
            reads.push({ request, connection, phase: 'done', path: url.pathname, status, ids: [...ids].sort(),
              exists, query: url.searchParams.get('q') ?? undefined })
          })
          callback(res)
        }
        if (connection === delayed && status === 200 && catalogs.has(url.pathname)) {
          res.pause()
          reads.push({ request, connection, phase: 'held', path: url.pathname, status, ids: [] })
          held.push(() => { answer(); res.resume() })
        } else {
          answer()
        }
      }])
    }
    Object.defineProperty(http, 'request', { value: observedRequest })
  }, { air: airOrigin, max: maxOrigin, hold })
  const read = () => app.evaluate(() => {
    const state = (globalThis as typeof globalThis & { __labObserver?: Observer }).__labObserver!
    return { reads: state.reads, routes: state.routes }
  })
  const release = () => app.evaluate(() => {
    (globalThis as typeof globalThis & { __labObserver?: Observer }).__labObserver!.release()
  })
  return { read, release }
}

/** Rewrite only native Air dial results, like routePrimaryWebSocket in the harness but including
 * the registry-scoped secondary door. The native ticket and nonce cross unmodified. */
export async function divertAirSockets(app: ElectronApplication, localPort: number, proxyPort: number) {
  await app.evaluate(({ ipcMain }, { localPort, proxyPort }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
    const rewrite = (value: unknown): unknown => {
      if (typeof value === 'string') {
        const prefix = `ws://127.0.0.1:${localPort}/api/ws`
        return value === prefix || value.startsWith(`${prefix}?`) ? `ws://127.0.0.1:${proxyPort}/api/ws${value.slice(prefix.length)}` : value
      }
      if (Array.isArray(value)) {return value.map(rewrite)}
      if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewrite(item)]))
      }
      return value
    }
    for (const channel of ['hermes:connection', 'hermes:connection:for', 'hermes:gateway:ws-url', 'hermes:gateway:ws-url-for']) {
      const original = handlers.get(channel)
      if (!original) {throw new Error(`Missing Desktop IPC handler ${channel}`)}
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, async (...args) => rewrite(await original(...args)))
    }
  }, { localPort, proxyPort })
}

export async function startAirLink(localPort: number) {
  const live = new Set<net.Socket>()
  let blocked = false
  let refused = 0
  let opened = 0
  const server = net.createServer(client => {
    client.on('error', () => client.destroy())
    if (blocked) {
      refused++
      client.resetAndDestroy()
      return
    }
    const upstream = net.connect(localPort, '127.0.0.1')
    live.add(client)
    opened++
    const clean = () => {
      live.delete(client)
      client.destroy()
      upstream.destroy()
    }
    client.once('close', clean)
    upstream.once('error', clean)
    upstream.once('close', clean)
    client.pipe(upstream)
    upstream.pipe(client)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = (server.address() as net.AddressInfo).port
  return {
    port,
    sample: () => ({ blocked, refused, opened, live: live.size }),
    cut: () => {
      blocked = true
      const count = live.size
      for (const client of live) {client.resetAndDestroy()}
      return count
    },
    restore: () => { blocked = false },
    close: () => new Promise<void>(resolve => {
      for (const client of live) {client.destroy()}
      server.close(() => resolve())
    })
  }
}

/** A dial/close is not a recovered conversation: retain real received frame counts, no URLs/tickets. */
export function watchSockets(page: Page, ports: Record<Machine, number>, directAirPort: number) {
  const sockets: Array<{ id: number; connection: Machine; closed: boolean; received: number }> = []
  const sent: Array<{ connection: Machine; method: string; socket: number }> = []
  let bypassedAir = 0
  page.on('websocket', socket => {
    const url = new URL(socket.url())
    if (url.pathname !== '/api/ws' || url.hostname !== '127.0.0.1') {return}
    if (Number(url.port) === directAirPort) {bypassedAir++}
    const connection = Number(url.port) === ports[AIR] ? AIR : Number(url.port) === ports[MAX] ? MAX : null
    if (!connection) {return}
    const entry: (typeof sockets)[number] = { id: sockets.length, connection, closed: false, received: 0 }
    sockets.push(entry)
    socket.on('close', () => { entry.closed = true })
    socket.on('framereceived', () => { entry.received++ })
    socket.on('framesent', ({ payload }) => {
      try {
        const { method } = JSON.parse(String(payload))
        if (typeof method === 'string') {sent.push({ connection, method, socket: entry.id })}
      } catch { /* non-JSON frame */ }
    })
  })
  return { sockets, sent, bypassedAir: () => bypassedAir }
}
