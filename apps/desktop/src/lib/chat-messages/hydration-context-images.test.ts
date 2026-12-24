import { describe, expect, it } from 'vitest'

import { toChatMessages } from './hydration'

describe('toChatMessages with images and an @url context block', () => {
  it('keeps the images in the attachment row after reload', () => {
    const content = [
      'Compare these with @url:https://example.com',
      '',
      '--- Attached Context ---',
      '',
      '@url:https://example.com',
      'page text',
      '',
      '[Image attached at: /tmp/a.png]',
      '[Image attached at: /tmp/b.png]',
      '[screenshot]',
      '[screenshot]'
    ].join('\n')

    const [message] = toChatMessages([{ content, role: 'user', timestamp: 100 }] as never)
    const text = message.parts.map(part => ('text' in part ? part.text : '')).join('')

    expect(message.attachmentRefs).toEqual(['@image:/tmp/a.png', '@image:/tmp/b.png'])
    expect(text).toBe('Compare these with @url:https://example.com')
  })
})
