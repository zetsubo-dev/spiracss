import type { HtmlLintIssue } from '../generator-core'

export type SourceRange = [number, number]

export const SOURCE_BRANCH_LIMIT = 256
export const SOURCE_GUARD_PAIR_LIMIT = 4096

export class BranchBudgetError extends Error {
  constructor(
    readonly range: SourceRange,
    readonly stage: string
  ) {
    super(`Conditional branch analysis reached its implementation safety budget (${SOURCE_BRANCH_LIMIT}).`)
  }
}

export function createBranchBudget(index: SourceIndex, at: SourceRange, stage: string) {
  // Most operations emit at only one site. Allocate a map only for additional sites.
  let firstSite: unknown
  let firstCount = 0
  let counts: Map<unknown, number> | undefined
  let localPairs = 0
  const work = workFor(index)
  const docPairLimit = Math.max(65536, index.source.length * 16)
  return {
    pair() {
      localPairs += 1
      work.guardPairChecks += 1
      if (localPairs > SOURCE_GUARD_PAIR_LIMIT || work.guardPairChecks > docPairLimit)
        throw new BranchBudgetError(at, stage)
    },
    emit(site: unknown) {
      if (!firstCount) firstSite = site
      if (Object.is(site, firstSite)) {
        if (++firstCount > SOURCE_BRANCH_LIMIT) throw new BranchBudgetError(at, stage)
        return
      }
      counts ??= new Map()
      const next = (counts.get(site) ?? 0) + 1
      if (next > SOURCE_BRANCH_LIMIT) throw new BranchBudgetError(at, stage)
      counts.set(site, next)
    }
  }
}

// Private per-document accounting. No new fields on public results or SourceIndex.
const workByIndex = new WeakMap<SourceIndex, ReturnType<typeof createWork>>()
function createWork() {
  return {
    placementNodes: 0,
    guardKeyCopies: 0,
    guardKeyChecks: 0,
    sameChoiceRootChecks: 0,
    rootGuardChecks: 0,
    guardPairChecks: 0
  }
}
export function workFor(index: SourceIndex) {
  let work = workByIndex.get(index)
  if (!work) {
    work = createWork()
    workByIndex.set(index, work)
  }
  return work
}

/** One source revision shares a line index for diagnostic locations. */
export class SourceIndex {
  readonly lineStarts = [0]
  readonly metrics = {
    markupParses: 0,
    expressionParses: 0,
    scriptParses: 0,
    validationFrames: 0,
    childPropagations: 0,
    generationVisits: 0,
    astroConversions: 0,
    generatedParses: 0,
    classExpressionProducts: 0,
    inertOptionalTokens: 0
  }

  constructor(readonly source: string) {
    for (let offset = 0; offset < source.length; offset += 1) {
      const character = source.charCodeAt(offset)
      if (character === 13) {
        if (source.charCodeAt(offset + 1) === 10) offset += 1
        this.lineStarts.push(offset + 1)
      } else if (character === 10 || character === 0x2028 || character === 0x2029) {
        this.lineStarts.push(offset + 1)
      }
    }
  }

  location(offset: number): { line: number; column: number } {
    let low = 0
    let high = this.lineStarts.length
    while (low + 1 < high) {
      const middle = (low + high) >>> 1
      if (this.lineStarts[middle] <= offset) low = middle
      else high = middle
    }
    return { line: low + 1, column: offset - this.lineStarts[low] + 1 }
  }

  position(range: SourceRange): NonNullable<HtmlLintIssue['position']> {
    const start = this.location(range[0])
    const end = this.location(range[1])
    return { offset: range[0], ...start, endOffset: range[1], endLine: end.line, endColumn: end.column }
  }
}
