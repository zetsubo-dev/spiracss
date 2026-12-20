import { combineGuards } from './expressions'
import type { MarkupDocument, MarkupElement, Guard } from './types'

// Move content only after expression guards and root rules have been assigned.
// Nested portals have independent destinations and never count as sibling roots.
export function separatePortalRoots(document: MarkupDocument) {
  const moved: MarkupElement[] = []
  function destination(node: MarkupElement): MarkupElement {
    const transparent = node.component || node.classes.every((value) => !value.tokens.length && !value.unresolved)
    return {
      ...node,
      ancestryUnknown: true,
      relationUnknown: node.openRange,
      children: transparent ? node.children.map(destination) : node.children
    }
  }
  function split(nodes: MarkupElement[], inherited: Guard, top: boolean): MarkupElement[] {
    return nodes.flatMap((node) => {
      const guard = combineGuards(inherited, node.guard ?? {})
      if (!guard) return []
      if (!node.portal) {
        return [{ ...node, children: split(node.children, guard, false) }]
      }
      const roots = split(node.children, guard, true).map((child) => ({
        ...destination(child),
        guard: combineGuards(guard, child.guard ?? {}),
        rootRule: top ? node.rootRule : false,
        detached: !top || node.detached
      }))
      if (top) return roots
      moved.push(...roots)
      return []
    })
  }
  document.roots = [...split(document.roots, {}, true), ...moved]
}
