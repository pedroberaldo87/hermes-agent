import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import type { ElectronApplication, Page, TestInfo } from '@playwright/test'

import { DISCOVERY_SPLASHES_SEEN, seedUiPreferences } from '../ui-preferences-seed'

import { appLogTail, coreAppEnv, type CoreSandbox, createCoreSandbox, launchCoreApp, REPO_ROOT, writeProviderHome } from './harness'
import { type ScriptedProvider, startScriptedProvider } from './provider'
import { messageRows, type RemoteBackend, startRemoteBackend } from './remote-helpers'

export const AIR = 'local'
export const MAX = 'Max'
export type Machine = typeof AIR | typeof MAX
export const PROFILE = 'default'
export const AGENT = { [AIR]: 'Lab Air Agent', [MAX]: 'Lab Max Agent' } as const

interface SeedRow {
  machine: Machine
  id: string
  title: string | null
  reply: string
  at: number
  updatedAt?: number
  pin: boolean
  parent?: string
  ended?: number
}

const chats = {
  airRoot: { machine: AIR, id: 'lab-air-001', title: null, reply: 'Lab Air root history', at: 10, pin: true, ended: 20 },
  airCompact: { machine: AIR, id: 'lab-air-002', title: 'Air continuation', reply: 'Lab Air continuation history', at: 20, pin: true, parent: 'lab-air-001' },
  airPin: { machine: AIR, id: 'lab-air-003', title: 'Air pinned', reply: 'Lab Air pinned history', at: 40, pin: true },
  airRow: { machine: AIR, id: 'lab-air-004', title: 'Air recent', reply: 'Lab Air recent history', at: 60, pin: false },
  maxPin: { machine: MAX, id: 'lab-max-001', title: 'Max pinned', reply: 'Lab Max pinned history', at: 30, pin: true },
  maxRow: { machine: MAX, id: 'lab-max-002', title: 'Max recent', reply: 'Lab Max recent history', at: 50, pin: false }
} as const satisfies Record<string, SeedRow>

export const { airRoot, airCompact, airPin, airRow, maxPin, maxRow } = chats
export type Chat = Exclude<(typeof chats)[keyof typeof chats], typeof airRoot>
export const ordinary = { [AIR]: airRow, [MAX]: maxRow } as const
export const backendPinIds = { [AIR]: [airRoot.id, airCompact.id, airPin.id], [MAX]: [maxPin.id] } as const
export const displayPins = [airPin, maxPin, airCompact] as const // Created: newest first, root's time for a lineage.

export function aliases(chat: Chat): string[] {
  return chat === airCompact ? [airRoot.id, airCompact.id] : [chat.id]
}

interface StoredRow {
  id: string
  profile: string
  title: string | null
  pinned: number
  parent: string | null
  ended: string | null
  hidden: number
}

interface WriteRow {
  id: string
  before: number
  after: number
  oldTitle: string | null
  newTitle: string | null
}

export interface DbSample {
  rows: StoredRow[]
  writes: WriteRow[]
  changes: { id: string; action: 'insert' | 'delete' }[]
}

export const largePins: SeedRow[] = Array.from({ length: 66 }, (_, i) => {
  const machine = i % 2 ? MAX : AIR
  const prefix = machine === AIR ? 'air' : 'max'
  const title = `${prefix} pin ${100 + i}`
  return { machine, id: `lab-${prefix}-${100 + i}`, title, reply: `History: ${title}`, at: 100 + i, pin: true }
})

function seed(box: CoreSandbox, machine: Machine, providerUrl: string, extra: readonly SeedRow[], epoch: number): void {
  writeProviderHome(box.hermesHome, providerUrl, 'telemetry:\n  shared_metrics:\n    enabled: false\n')
  fs.writeFileSync(path.join(box.hermesHome, 'profile.yaml'), `display_name: ${AGENT[machine]}\n`)
  fs.writeFileSync(path.join(box.hermesHome, 'install_id'), `${(machine === AIR ? 'a' : 'b').repeat(32)}\n`, { mode: 0o600 })
  seedUiPreferences(box.hermesHome, {
    'hermes.desktop.agentShell.v1': 'true',
    'hermes.desktop.portalSidebarStyle.v1': 'cards',
    'hermes.desktop.sidebarSortKey': 'created',
    'hermes.desktop.guidance.v1': JSON.stringify({
      ...JSON.parse(DISCOVERY_SPLASHES_SEEN['hermes.desktop.guidance.v1']),
      usageStatsOffer: 'cleared'
    })
  })
  const python = process.env.HERMES_E2E_PYTHON || ['.venv', 'venv']
    .map(dir => path.join(REPO_ROOT, dir, 'bin', 'python'))
    .find(file => fs.existsSync(file))
  if (!python) {
    throw new Error('Set HERMES_E2E_PYTHON to the lab Python, or provide a checkout venv')
  }
  const rows: SeedRow[] = [...Object.values(chats), ...extra].filter(row => row.machine === machine)
  execFileSync(python, ['-c', `
import json, os, sqlite3, sys
from pathlib import Path
from gateway.owner_identity import host_owner_subject
from hermes_state import SessionDB

file = Path(os.environ['HERMES_HOME']) / 'state.db'
SessionDB(file).close()
owner = host_owner_subject()
rows = json.loads(sys.argv[1])
base = int(sys.argv[2])
with sqlite3.connect(file) as db:
    for row in rows:
        ts = base + row['at']
        activity = base + row['updatedAt'] if 'updatedAt' in row else ts + 1
        db.execute("""INSERT INTO sessions
          (id, source, created_source, user_id, model, profile_name, started_at, last_activity_at,
           title, title_source, message_count, pinned, parent_session_id, ended_at, end_reason)
          VALUES (?, 'desktop', 'desktop', ?, 'mock-model', 'default', ?, ?, ?, ?, 2, ?, ?, ?, ?)""",
          (row['id'], owner, ts, activity, row['title'], 'manual' if row['title'] else None,
           int(row['pin']), row.get('parent'), base + row['ended'] if 'ended' in row else None,
           'compression' if 'ended' in row else None))
        db.executemany('INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)', [
          (row['id'], 'user', 'Synthetic history for ' + row['id'], ts),
          (row['id'], 'assistant', row['reply'], activity),
        ])
    db.executescript("""
      CREATE TABLE lab_pin_title_writes (
        n INTEGER PRIMARY KEY, id TEXT, "before" INTEGER, "after" INTEGER, oldTitle TEXT, newTitle TEXT
      );
      CREATE TRIGGER lab_pin_title_update AFTER UPDATE OF pinned, title ON sessions
      WHEN OLD.pinned IS NOT NEW.pinned OR OLD.title IS NOT NEW.title
      BEGIN
        INSERT INTO lab_pin_title_writes(id, "before", "after", oldTitle, newTitle)
        VALUES (NEW.id, OLD.pinned, NEW.pinned, OLD.title, NEW.title);
      END;
      CREATE TABLE lab_session_changes (n INTEGER PRIMARY KEY, id TEXT, action TEXT);
      CREATE TRIGGER lab_session_insert AFTER INSERT ON sessions BEGIN
        INSERT INTO lab_session_changes(id, action) VALUES (NEW.id, 'insert');
      END;
      CREATE TRIGGER lab_session_delete AFTER DELETE ON sessions BEGIN
        INSERT INTO lab_session_changes(id, action) VALUES (OLD.id, 'delete');
      END;
    """)
`, JSON.stringify(rows), String(epoch)], {
    cwd: REPO_ROOT, env: coreAppEnv(box, { PYTHONPATH: REPO_ROOT }), timeout: 30_000
  })
  const db = new DatabaseSync(path.join(box.hermesHome, 'state.db'), { readOnly: true })
  try {
    const lookup = db.prepare('SELECT started_at, last_activity_at FROM sessions WHERE id = ?')
    for (const row of rows) {
      const stored = lookup.get(row.id)
      if (stored?.started_at !== epoch + row.at || stored.last_activity_at !== epoch + (row.updatedAt ?? row.at + 1)) {
        throw new Error(`Invalid fixture clock for ${row.id}`)
      }
    }
  } finally {
    db.close()
  }
}

function readDb(box: CoreSandbox): DbSample {
  const db = new DatabaseSync(path.join(box.hermesHome, 'state.db'), { readOnly: true })
  try {
    db.exec('BEGIN') // one snapshot of rows and both journals, without a writer connection
    return {
      rows: db.prepare(`SELECT id, COALESCE(profile_name, 'default') AS profile, title, pinned,
        parent_session_id AS parent, end_reason AS ended, hidden FROM sessions ORDER BY id`).all() as unknown as StoredRow[],
      writes: db.prepare('SELECT id, "before", "after", oldTitle, newTitle FROM lab_pin_title_writes ORDER BY n').all() as unknown as WriteRow[],
      changes: db.prepare('SELECT id, action FROM lab_session_changes ORDER BY n').all() as unknown as DbSample['changes']
    }
  } finally {
    db.close()
  }
}

export interface WindowHandle {
  app: ElectronApplication
  page: Page
}

export interface Lab {
  epoch: number
  primary: Machine
  maxOrigin: string
  read: (machine: Machine) => DbSample
  messages: (machine: Machine, id: string) => { role: string; content: string }[]
  provider: (machine: Machine) => ScriptedProvider
  launch: () => Promise<WindowHandle>
  closeWindow: () => Promise<void>
  registry: () => unknown
  note: (name: string, data: unknown) => void
  shot: (page: Page, name: string) => Promise<void>
}

export async function withLab(
  info: TestInfo, primary: Machine, run: (lab: Lab) => Promise<void>, extra: readonly SeedRow[] = []
): Promise<void> {
  const target = process.env.HERMES_E2E_LAB_AIR_MAX_EVIDENCE_DIR
  if (target) {fs.mkdirSync(target, { recursive: true })}
  const evidence = target
    ? fs.mkdtempSync(path.join(path.resolve(target), 'lab-air-max-'))
    : info.outputPath('lab-air-max')
  fs.mkdirSync(evidence, { recursive: true })
  const samples = path.join(evidence, 'samples.ndjson')
  const note: Lab['note'] = (name, data) => fs.appendFileSync(samples, `${JSON.stringify({ at: new Date().toISOString(), name, data })}\n`)
  const shot: Lab['shot'] = async (page, name) => { await page.screenshot({ path: path.join(evidence, `${name}.png`), timeout: 8_000 }) }
  note('run', { title: info.title, primary, evidence })
  info.annotations.push({ type: 'lab-evidence', description: evidence })

  const boxes = { [AIR]: createCoreSandbox('lab-air'), [MAX]: createCoreSandbox('lab-max') }
  const providers: Partial<Record<Machine, ScriptedProvider>> = {}
  const registryFile = path.join(boxes[AIR].userDataDir, 'connections.json')
  let remote: RemoteBackend | undefined
  let window: WindowHandle | undefined
  const closeWindow = async () => {
    if (window) {
      await window.app.close()
      window = undefined
    }
  }

  try {
    // Both DBs must use one epoch: launching Python between seeds can take
    // longer than the one-second spacing of adjacent pins on different machines.
    const epoch = Math.floor(Date.now() / 1000) - 60 * 60
    for (const machine of [AIR, MAX] as const) {
      const provider = await startScriptedProvider()
      providers[machine] = provider
      seed(boxes[machine], machine, provider.url, extra, epoch)
      note('seed-clock', { machine, epoch })
    }
    remote = await startRemoteBackend(boxes[MAX])
    fs.writeFileSync(registryFile, JSON.stringify({
      version: 2, primary, launchMode: 'primary', lastUsed: primary,
      connections: [
        { id: AIR, kind: 'local', label: 'Lab Air' },
        { id: MAX, kind: 'remote', label: 'Lab Max', url: remote.url, authMode: 'token', token: { encoding: 'plain', value: remote.token } }
      ]
    }), { mode: 0o600 })
    const registry = () => {
      const raw = JSON.parse(fs.readFileSync(registryFile, 'utf8'))
      return {
        primary: raw.primary, launchMode: raw.launchMode,
        connections: raw.connections.map(({ id, kind, label, url, authMode }: Record<string, unknown>) => ({ id, kind, label, url, authMode }))
      }
    }
    await run({
      epoch, primary, maxOrigin: remote.url, registry, note, shot,
      read: machine => readDb(boxes[machine]),
      messages: (machine, id) => messageRows(boxes[machine], id),
      provider: machine => providers[machine]!,
      closeWindow,
      launch: async () => {
        if (window) {throw new Error('Close the current lab window before reopening')}
        window = await launchCoreApp(coreAppEnv(boxes[AIR], { HERMES_DESKTOP_ISOLATED_BACKEND: '1' }))
        window.page.setDefaultTimeout(12_000)
        return window
      }
    })
  } catch (error) {
    note('failure', { message: (error as Error).message })
    if (window && !window.page.isClosed()) {
      const dom = await window.page.evaluate(() => ({
        shell: document.documentElement.dataset.shell, path: location.hash,
        groups: Array.from(document.querySelectorAll('[data-slot="agent-group"]'), el => [el.getAttribute('aria-label'), el.textContent?.slice(0, 90)]),
        rows: Array.from(document.querySelectorAll('[data-session-key]'), el => [el.getAttribute('data-session-key'), el.textContent?.slice(0, 70)]),
        tabs: Array.from(document.querySelectorAll('[data-tree-tab]'), el => [el.getAttribute('data-tree-tab'), el.getAttribute('aria-selected'), el.textContent?.slice(0, 65)]),
        panes: Array.from(document.querySelectorAll('[data-chat-surface]'), el => [el.getAttribute('data-session-anchor'), el.textContent?.slice(0, 120)]),
        botMode: JSON.parse(localStorage.getItem('hermes.desktop.pluginDecisions.v2') ?? '{}')['hermes-bots']
      })).catch(() => null)
      note('failure-dom', dom)
      await shot(window.page, 'failure').catch(captureError => note('screenshot-failed', String(captureError)))
      fs.writeFileSync(path.join(evidence, 'electron.log'), appLogTail(window.app))
    }
    throw error
  } finally {
    // Nested finally keeps independent resources from leaking if an earlier teardown fails.
    try {
      await closeWindow()
    } finally {
      try {
        await remote?.kill()
      } finally {
        try {
          await Promise.all(Object.values(providers).map(provider => provider?.close()))
        } finally {
          // A late cache write during sandbox teardown can race recursive removal.
          // Retry only ENOTEMPTY, never a failed scenario, and always stop both homes.
          const cleanup = async (machine: Machine) => {
            try {
              boxes[machine].cleanup()
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') {throw error}
              note('sandbox-cleanup-retry', { machine })
              await new Promise(resolve => setTimeout(resolve, 250))
              boxes[machine].cleanup()
            }
          }
          try {
            await cleanup(AIR)
          } finally {
            await cleanup(MAX)
          }
        }
      }
    }
  }
}
