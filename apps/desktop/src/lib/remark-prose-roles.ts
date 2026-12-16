export interface ProseNode {
  children?: ProseNode[]
  data?: { hProperties?: Record<string, unknown> }
  type: string
  value?: string
}

/** `data-md-role` on a paragraph: a bold line standing in for a heading, or a bold statement. */
export type ProseRole = 'label' | 'lead'

// A leading emoji or symbol ("▶️ **Title**"), the way replies written for Telegram open a block.
const SYMBOL_PREFIX = /^[\p{Extended_Pictographic}\p{S}\p{M}\u200D\s]{1,12}$/u
// A statement ends like a sentence; a label is short and does not.
const SENTENCE_END = /[.!?…]["'”’)]*$/
const LABEL_MAX_CHARS = 80

const blank = (node: ProseNode) => node.type === 'text' && !node.value?.trim()
const isColon = (node: ProseNode | undefined) => node?.type === 'text' && /^\s*:\s*$/.test(node.value ?? '')

function plainText(node: ProseNode): string {
  if (node.type === 'text' || node.type === 'inlineCode') {
    return node.value ?? ''
  }

  return (node.children ?? []).map(plainText).join('')
}

/** `label` for a short bold line, `lead` for a bold sentence or a long bold line. */
export function proseRoleOf(text: string): ProseRole {
  const value = text.trim()

  return SENTENCE_END.test(value) || value.length > LABEL_MAX_CHARS ? 'lead' : 'label'
}

/** The paragraph's opening bold run, when nothing but an emoji or symbol sits before it. */
function openingStrong(children: ProseNode[]): number {
  const index = children.findIndex(child => !blank(child))

  if (index < 0) {
    return -1
  }

  const first = children[index]!

  if (first.type === 'strong') {
    return index
  }

  const next = index + 1

  return first.type === 'text' && SYMBOL_PREFIX.test(first.value ?? '') && children[next]?.type === 'strong'
    ? next
    : -1
}

function withRole(node: ProseNode, role: ProseRole): ProseNode {
  return { ...node, data: { ...node.data, hProperties: { ...node.data?.hProperties, 'data-md-role': role } } }
}

/**
 * Mark the bold lines a reply uses as structure, so the stylesheet can give them a heading's weight.
 *
 * Models write "**Next steps**" on its own line far more often than "## Next steps" (a third of long
 * replies against under a tenth), and a reply written for a chat app that has no headings (Telegram)
 * brings the habit along. Such a line renders as a paragraph in the body's size, so it reads as one
 * more line of the wall. This plugin finds, at the top level of the reply only:
 *
 * - a paragraph that is one bold run, optionally after an emoji ("▶️ **Title**"): `data-md-role`
 *   becomes `label` for a short line and `lead` for a sentence ("**Not a patch of ours.**");
 * - a bold run that opens a paragraph and is followed by a line break ("**Title**\ntext"): it is
 *   split off into a paragraph of its own with the same role, and the text after the break stays a
 *   plain paragraph.
 *
 * A bold run inside a sentence ("**Cause:** the cache") is left alone, and so is everything inside
 * lists, quotes and tables. Must run after `remarkSoftBreaks`, which turns the newline into a
 * `break` node. The markup stays a `<p>`: only an attribute is added.
 */
export function remarkProseRoles() {
  return (tree: ProseNode) => {
    if (!tree.children) {
      return
    }

    tree.children = tree.children.flatMap((node): ProseNode[] => {
      if (node.type !== 'paragraph' || !node.children?.length) {
        return [node]
      }

      const children = node.children
      const strong = openingStrong(children)

      if (strong < 0) {
        return [node]
      }

      const role = proseRoleOf(plainText(children[strong]!))
      // "**Title**:" keeps its colon on the label.
      const headEnd = isColon(children[strong + 1]) ? strong + 2 : strong + 1
      const head = children.slice(0, headEnd)
      const rest = children.slice(headEnd)

      if (rest.every(blank)) {
        return [withRole(node, role)]
      }

      const breakAt = rest.findIndex(child => !blank(child))

      if (rest[breakAt]?.type !== 'break') {
        return [node]
      }

      const body = rest.slice(breakAt + 1)

      if (body.every(blank)) {
        return [withRole({ ...node, children: head }, role)]
      }

      return [withRole({ type: 'paragraph', children: head }, role), { type: 'paragraph', children: body }]
    })
  }
}
