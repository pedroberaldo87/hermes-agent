import { describe, expect, it } from 'vitest'

import { type ProseNode, proseRoleOf, remarkProseRoles } from './remark-prose-roles'

const text = (value: string): ProseNode => ({ type: 'text', value })
const strong = (value: string): ProseNode => ({ type: 'strong', children: [text(value)] })
const brk: ProseNode = { type: 'break' }
const para = (...children: ProseNode[]): ProseNode => ({ type: 'paragraph', children })
const root = (...children: ProseNode[]): ProseNode => ({ type: 'root', children })

const run = (tree: ProseNode) => {
  remarkProseRoles()(tree)

  return tree.children ?? []
}

const role = (node: ProseNode | undefined) => node?.data?.hProperties?.['data-md-role']

describe('proseRoleOf', () => {
  it('reads a short line as a label and a sentence as a lead', () => {
    expect(proseRoleOf('Next steps')).toBe('label')
    expect(proseRoleOf('What I checked:')).toBe('label')
    expect(proseRoleOf('Not a patch of ours.')).toBe('lead')
    expect(proseRoleOf('Does it need a restart?')).toBe('lead')
    expect(proseRoleOf('x'.repeat(81))).toBe('lead')
  })
})

describe('remarkProseRoles', () => {
  it('marks a paragraph that is one bold run', () => {
    const [label, lead] = run(root(para(strong('Next steps')), para(strong('It works.'))))

    expect(role(label)).toBe('label')
    expect(role(lead)).toBe('lead')
  })

  it('keeps a colon written after the bold run on the label', () => {
    const [node] = run(root(para(strong('Caveats'), text(':'))))

    expect(role(node)).toBe('label')
    expect(node?.children).toEqual([strong('Caveats'), text(':')])
  })

  it('accepts an emoji before the bold run', () => {
    const [node] = run(root(para(text('▶️ '), strong('Status'))))

    expect(role(node)).toBe('label')
  })

  it('splits a bold line followed by a line break from the text under it', () => {
    const nodes = run(root(para(strong('Caveats'), brk, text('I did not run the build.'))))

    expect(nodes).toHaveLength(2)
    expect(role(nodes[0])).toBe('label')
    expect(nodes[0]?.children).toEqual([strong('Caveats')])
    expect(nodes[1]).toEqual(para(text('I did not run the build.')))
  })

  it('leaves a bold run inside a sentence alone', () => {
    const plain = para(strong('Cause:'), text(' the cache keeps the old value.'))
    const word = para(text('It is '), strong('not'), text(' ours.'))
    const nodes = run(root(plain, word))

    expect(nodes.map(role)).toEqual([undefined, undefined])
  })

  it('does not look inside lists or quotes', () => {
    const item: ProseNode = { type: 'listItem', children: [para(strong('Inside a list'))] }
    const list: ProseNode = { type: 'list', children: [item] }
    const quote: ProseNode = { type: 'blockquote', children: [para(strong('Inside a quote'))] }

    run(root(list, quote))

    expect(role(item.children?.[0])).toBeUndefined()
    expect(role(quote.children?.[0])).toBeUndefined()
  })
})
