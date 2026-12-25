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

  it('keeps the images when the reference only left a warning', () => {
    const content = [
      'Compare this with @url:https://example.com',
      '',
      '--- Context Warnings ---',
      '- @url:https://example.com: no content extracted',
      '',
      '[Image attached at: /tmp/a.png]',
      '[screenshot]'
    ].join('\n')

    const [message] = toChatMessages([{ content, role: 'user', timestamp: 100 }] as never)
    const text = message.parts.map(part => ('text' in part ? part.text : '')).join('')

    expect(message.attachmentRefs).toEqual(['@image:/tmp/a.png'])
    expect(text).toBe('Compare this with @url:https://example.com')
  })

  it('keeps the `@image:` lines the desktop gateway stores after a warning', () => {
    const content = [
      'Compare this with @url:https://example.com',
      '',
      '--- Context Warnings ---',
      '- @url:https://example.com: no content extracted',
      '@image:/tmp/a.png',
      '[screenshot]'
    ].join('\n')

    const [message] = toChatMessages([{ content, role: 'user', timestamp: 100 }] as never)
    const text = message.parts.map(part => ('text' in part ? part.text : '')).join('')

    expect(message.attachmentRefs).toEqual(['@image:/tmp/a.png'])
    expect(text.trim()).toBe('Compare this with @url:https://example.com')
  })
})
