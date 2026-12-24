// @vitest-environment node
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const STYLES = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'styles.css'), 'utf8')

describe('CJK composer font stacks', () => {
  it.each(['zh', 'zh-hant', 'ja'])('lets the chosen chat font lead for %s', lang => {
    const rule = STYLES.split(`[data-slot='composer-rich-input']:lang(${lang}) {`)[1]?.split('}')[0]

    expect(rule).toMatch(/font-family:\s*var\(--dt-font-chosen, '[^']+'\),/)
  })
})
