import { combineGuards, guardKey } from './expressions'
import { BranchBudgetError, createBranchBudget } from './source'
import type { MarkupDocument, MarkupElement, Guard } from './types'

// Move content only after expression guards and root rules have been assigned.
// Nested portals have independent destinations and never count as sibling roots.
export function separatePortalRoots(document: MarkupDocument) {
  const moved: MarkupElement[] = []
  // Conditional placements share descendants. Only paths to a portal need
  // inherited guards. Memoize negative results too, before expanding paths.
  const contains = new Map<MarkupElement, boolean>()
  function hasPortal(node: MarkupElement): boolean {
    if (!contains.has(node)) contains.set(node, Boolean(node.portal) || node.children.some(hasPortal))
    return contains.get(node)!
  }
  const budgets = new Map<MarkupElement, ReturnType<typeof createBranchBudget>>()
  function budgetFor(node: MarkupElement) {
    const site = node.origin ?? node
    if (!budgets.has(site)) budgets.set(site, createBranchBudget(document.index, node.openRange, 'portal'))
    return budgets.get(site)!
  }
  const destCache = new WeakMap<MarkupElement, MarkupElement>()
  function destination(node: MarkupElement): MarkupElement {
    const cached = destCache.get(node)
    if (cached) return cached
    const transparent = node.component || node.classes.every((value) => !value.tokens.length && !value.unresolved)
    const result: MarkupElement = {
      ...node,
      origin: node.origin ?? node,
      ancestryUnknown: true,
      relationUnknown: node.openRange,
      children: transparent ? node.children.map(destination) : node.children
    }
    destCache.set(node, result)
    return result
  }
  const splitCache = new WeakMap<MarkupElement, Map<string, MarkupElement[]>>()
  function splitNode(node: MarkupElement, inherited: Guard, top: boolean, validationOnly: boolean): MarkupElement[] {
    if (!hasPortal(node)) return [node]
    const budget = budgetFor(node)
    budget.pair()
    const guard = combineGuards(inherited, node.guard ?? {})
    if (!guard) return []
    const key = String(validationOnly) + `${top ? '1' : '0'}|${guardKey(guard)}`
    let byKey = splitCache.get(node)
    if (!byKey) splitCache.set(node, (byKey = new Map()))
    const hit = byKey.get(key)
    if (hit) return hit
    budget.emit(node.origin ?? node)
    let result: MarkupElement[]
    if (!node.portal) {
      result = [
        {
          ...node,
          origin: node.origin ?? node,
          children: split(node.children, guard, false, validationOnly)
        }
      ]
    } else {
      const roots: MarkupElement[] = []
      for (const child of split(node.children, guard, true, validationOnly)) {
        budget.pair()
        const combined = combineGuards(guard, child.guard ?? {})
        if (!combined) continue
        budget.emit(child.origin ?? child)
        roots.push({
          ...destination(child),
          guard: combined,
          rootRule: top ? node.rootRule : false,
          validationOnly: validationOnly || node.validationOnly,
          detached: !top || node.detached
        })
      }
      if (top) {
        result = roots
      } else {
        moved.push(...roots)
        result = []
      }
    }
    byKey.set(key, result)
    return result
  }
  function split(nodes: MarkupElement[], inherited: Guard, top: boolean, validationOnly: boolean): MarkupElement[] {
    return nodes.flatMap((node) => splitNode(node, inherited, top, validationOnly || Boolean(node.validationOnly)))
  }
  try {
    document.roots = [...split(document.roots, {}, true, false), ...moved]
  } catch (error) {
    if (!(error instanceof BranchBudgetError)) throw error
    document.roots = []
    document.issues.push({
      code: 'SOURCE_RELATION_UNRESOLVED',
      kind: 'unresolved',
      message: error.message,
      baseClass: '',
      path: [],
      range: error.range
    })
  }
}
