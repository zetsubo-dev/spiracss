import { workFor, BranchBudgetError, SOURCE_BRANCH_LIMIT, type SourceIndex } from './source'
import type { Guard, MarkupElement } from './types'

export type GuardChain = {
  parent?: GuardChain
  key: string
  value: boolean
  hash1: number
  hash2: number
  size: number
}

export type PathChain = { parent?: PathChain; base: string; id: number }
export function pathArray(path?: PathChain) {
  const parts: string[] = []
  for (let p = path; p; p = p.parent) parts.push(p.base)
  return parts.reverse()
}

// The hash only chooses a bucket. Verify collisions against the live map.
export class GuardTrail {
  private readonly placements = new Map<MarkupElement, number>()
  private readonly values = new Map<string, boolean>()
  chain?: GuardChain
  readonly work
  constructor(readonly index: SourceIndex) {
    this.work = workFor(index)
  }
  has(key: string) {
    return this.values.has(key)
  }
  allows(delta?: Guard) {
    for (const key in delta) {
      this.work.guardKeyChecks++
      const previous = this.values.get(key)
      if (previous !== undefined && previous !== delta[key]) return false
    }
    return true
  }
  push(delta?: Guard) {
    const mark = this.chain
    for (const key in delta) {
      this.work.guardKeyChecks++
      const previous = this.values.get(key),
        value = delta[key]
      if (previous !== undefined) {
        if (previous !== value) {
          this.rewind(mark)
          return false
        }
        continue
      }
      let h = value ? 1 : 2,
        j = value ? 3 : 4
      for (let i = 0; i < key.length; i++) {
        h = Math.imul(h ^ key.charCodeAt(i), 16777619)
        j = Math.imul(j + key.charCodeAt(i), 0x9e3779b1)
      }
      this.values.set(key, value)
      const parent: GuardChain | undefined = this.chain
      this.chain = {
        parent,
        key,
        value,
        hash1: (parent?.hash1 ?? 0) ^ h,
        hash2: (parent?.hash2 ?? 0) ^ j,
        size: this.values.size
      }
    }
    return true
  }
  rewind(mark?: GuardChain) {
    while (this.chain !== mark) {
      this.values.delete(this.chain!.key)
      this.chain = this.chain!.parent
    }
  }
  matches(other?: GuardChain) {
    let here = this.chain
    if (other?.size !== here?.size) return false
    while (other && other !== here) {
      this.work.guardKeyChecks++
      if (this.values.get(other.key) !== other.value) return false
      here = here?.parent
      other = other.parent
    }
    return true
  }
  condition(delta: Guard) {
    const mark = this.chain
    this.push(delta)
    this.work.guardKeyCopies += this.values.size
    const text = Array.from(
      this.values,
      ([key, value]) => (value ? '' : '!') + '(' + key.slice(key.indexOf(':') + 1) + ')'
    ).join(' && ')
    this.rewind(mark)
    return text || undefined
  }
  // Each arm starts at the current failure prefix. Single-exit Switch arms
  // extend it in place, and leaving the choice rolls back the entire prefix.
  arms(element: MarkupElement, visit: (children: MarkupElement[]) => void) {
    const count = (this.placements.get(element) ?? 0) + 1
    if (count > SOURCE_BRANCH_LIMIT) throw new BranchBudgetError(element.openRange, 'placement')
    this.placements.set(element, count)
    if (!element.arms) {
      visit(element.children)
      return
    }
    const start = this.chain
    for (const arm of element.arms) {
      const mark = this.chain
      if (this.push(arm.guard)) visit(arm.children)
      this.rewind(mark)
      if (arm.failDelta && !this.push(arm.failDelta)) break
    }
    this.rewind(start)
  }
}

type Bucket<T> = { chain?: GuardChain; value: T }
type Site<T> = Bucket<T> & { key: string; count: number; more?: Map<string, Bucket<T>[]> }
export class ContextMemo<T> {
  private readonly sites = new Map<MarkupElement, Site<T>>()
  constructor(private readonly trail: GuardTrail) {}
  get(element: MarkupElement, key: string, create: () => T): T {
    const origin = element.origin ?? element
    const site = this.sites.get(origin)
    const chain = this.trail.chain
    const hash = chain ? key + '|' + chain.hash1 + '|' + chain.hash2 + '|' + chain.size : key
    if (!site) {
      const value = create()
      this.sites.set(origin, { chain, key: hash, value, count: 1 })
      return value
    }
    if (site.key === hash && this.trail.matches(site.chain)) return site.value
    const keys = (site.more ??= new Map())
    let bucket = keys.get(hash)
    if (!bucket) keys.set(hash, (bucket = []))
    for (const entry of bucket) if (this.trail.matches(entry.chain)) return entry.value
    if (++site.count > SOURCE_BRANCH_LIMIT) throw new BranchBudgetError(element.openRange, 'placement')
    const value = create()
    bucket.push({ chain, value })
    return value
  }
}

// A sequence can have coexisting children. A choice returns the union of
// candidates, but its distinct arms are never siblings.
export function rootConflict(trail: GuardTrail, groups: (GuardChain | undefined)[][]) {
  const { index } = trail
  for (let i = 0; i < groups.length - 1; i++)
    for (const left of groups[i]) {
      const values = new Map<string, boolean>()
      for (let p = left; p && p !== trail.chain; p = p.parent) {
        workFor(index).guardKeyCopies++
        values.set(p.key, p.value)
      }
      for (let j = i + 1; j < groups.length; j++)
        for (const right of groups[j]) {
          workFor(index).rootGuardChecks++
          if (groups[i] === groups[j]) workFor(index).sameChoiceRootChecks++
          let ok = true
          for (let p = right; p && p !== trail.chain; p = p.parent) {
            workFor(index).guardKeyChecks++
            if (values.has(p.key) && values.get(p.key) !== p.value) {
              ok = false
              break
            }
          }
          if (ok) return true
        }
    }
  return false
}
