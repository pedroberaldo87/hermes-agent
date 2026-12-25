// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { expect, it } from 'vitest'

const css = readFileSync(resolve(__dirname, 'portal-shell.css'), 'utf8')

function matchesSidePanelRule(active: string, tabs: string[]) {
  const start = css.indexOf("[data-zone-pane='portal-overview'] > *,")
  const open = css.lastIndexOf(':is(', start)
  const end = css.indexOf('{', start)
  const strip = `[data-tree-group] > [data-panel-header]${css.slice(open, end).replace(/\/\*[\s\S]*?\*\//g, '')}`

  document.body.innerHTML = `
    <div data-tree-group="side" data-zone-pane="${active}">
      <div data-panel-header>${tabs.map(id => `<div data-tree-tab="${id}"></div>`).join('')}</div>
    </div>`

  return document.querySelector('[data-panel-header]')!.matches(strip)
}

it('keeps the side-panel close placement when a plugin tab is the active one', () => {
  for (const tool of ['files', 'preview-tile:docs', 'plugin-workspace:hermes-bots:screen:ops']) {
    expect(matchesSidePanelRule('plugin:scribe', [tool, 'plugin:scribe'])).toBe(true)
  }
})

it('leaves a chat strip that also holds a tool tab alone', () => {
  expect(matchesSidePanelRule('workspace', ['workspace', 'terminal'])).toBe(false)
})
