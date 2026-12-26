import type { AnyNode, Document, Element, ParentNode } from 'domhandler'
import { escapeAttribute, escapeText } from 'entities'
import { html, parse, parseFragment } from 'parse5'
import { adapter as treeAdapter } from 'parse5-htmlparser2-tree-adapter'

export function parseHtmlDocument(
  source: string,
  isDocument: boolean,
  options: { scriptingEnabled?: boolean; sourceCodeLocationInfo?: boolean } = {}
): Document {
  const parserOptions = { ...options, treeAdapter }
  // The adapter uses domhandler 6 internally. The public generator accepts domhandler 5 nodes.
  return (isDocument ? parse(source, parserOptions) : parseFragment(source, parserOptions)) as unknown as Document
}

export function isTagElement(node: AnyNode): node is Element {
  return node.type === 'tag'
}

export const childElements = (parent: ParentNode): Element[] => parent.children.filter(isTagElement)

/** Walk in document order, including template contents. */
export function* tags(root: ParentNode): Generator<Element> {
  const stack = [...root.children].reverse()
  while (stack.length) {
    const node = stack.pop()!
    if (isTagElement(node)) yield node
    if ('children' in node) {
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i])
    }
  }
}

export function findTags(root: ParentNode, name: string): Element[] {
  const matches: Element[] = []
  for (const tag of tags(root)) if (tag.name === name) matches.push(tag)
  return matches
}

const VOID_ELEMENTS = new Set(
  'area base basefont bgsound br col embed frame hr img input keygen link meta param source track wbr'.split(' ')
)

/** Keep angle brackets in source attributes, including arrow functions. */
export function serializeChildren(parent: ParentNode): string {
  const rawText = 'name' in parent && parent.namespace === html.NS.HTML && html.hasUnescapedText(parent.name, true)
  return parent.children
    .map((node) => {
      if (node.type === 'text') return rawText ? node.data : escapeText(node.data)
      if (node.type === 'comment') return `<!--${node.data}-->`
      if (node.type === 'directive') return `<${node.data}>`
      if (node.type === 'root' || node.type === 'cdata') return serializeChildren(node)
      const attributes = node.attributes
        .map(({ name, value, prefix }) => ` ${prefix ? `${prefix}:` : ''}${name}="${escapeAttribute(value)}"`)
        .join('')
      const open = `<${node.name}${attributes}>`
      return node.namespace === html.NS.HTML && VOID_ELEMENTS.has(node.name)
        ? open
        : `${open}${serializeChildren(node)}</${node.name}>`
    })
    .join('')
}
