import { describe, expect, it } from 'vitest'

import { describesNothingNew, toolRows } from './derive-tools'

function redundant(name: string, description: string): boolean {
  const [tool] = toolRows(
    [{ categories: [], deprecated: false, description, facet: 'read', hints: [], name, slug: 'read' }],
    new Set()
  )

  return describesNothingNew(tool)
}

describe('tool description disclosure', () => {
  it('keeps a meaningful non-ASCII description', () => {
    expect(redundant('中文资料读取', '按明确地址读取项目资料并保留段落结构。')).toBe(false)
    expect(redundant('Поиск', 'Искать документы.')).toBe(false)
    expect(redundant('Read', 'Read 中文说明')).toBe(false)
  })

  it('still hides punctuation-only and name-only descriptions', () => {
    expect(redundant('Read file', '。！？ ...')).toBe(true)
    expect(redundant('读取资料', '  读取资料。')).toBe(true)
    expect(redundant('Résumé', 'Re\u0301sume\u0301!')).toBe(true)
  })
})
