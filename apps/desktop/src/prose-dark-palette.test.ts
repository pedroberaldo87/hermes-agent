// @vitest-environment node
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { compile } from '@tailwindcss/node'
import { expect, it } from 'vitest'

const SRC = dirname(fileURLToPath(import.meta.url))

it('repoints the typography key-cap and inline-code colours at the skin foreground in dark mode', async () => {
  const { build } = await compile('@import "./styles.css";\n', { base: SRC, onDependency() {} })
  const rule = build(['prose']).match(/:root\.dark \.prose\s*\{([^}]*)\}/)?.[1] ?? ''

  for (const name of ['kbd', 'kbd-shadows', 'code']) {
    expect(rule).toMatch(new RegExp(`--tw-prose-${name}:[^;]*var\\(--dt-foreground\\)`))
  }
})
