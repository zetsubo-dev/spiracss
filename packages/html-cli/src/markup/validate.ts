import {
  createMarkupRuleContext,
  type ComponentStructure,
  type HtmlLintIssue,
  type HtmlLintMode
} from '../generator-core'
import { completeDiagnostic } from './repair'
import type {
  ClassAlternative,
  MarkupAttribute,
  MarkupConfig,
  MarkupDocument,
  MarkupElement,
  MarkupLintResult
} from './types'
import { combineGuards, coexistingRoot } from './expressions'
import { BranchBudgetError } from './source'
import { GuardTrail, ContextMemo, pathArray, rootConflict, type GuardChain, type PathChain } from './placement'
import type { Guard } from './types'
import { isBlockingMarkupIssue } from './failures'

const SHELL = new Set(['html', 'head', 'body'])
const METADATA = new Set(['title', 'base', 'link', 'meta', 'script', 'style', 'xmp', 'listing'])
const STRUCTURAL = new Set([
  'template',
  'slot',
  'noscript',
  'tbody',
  'thead',
  'tfoot',
  'colgroup',
  'datalist',
  'optgroup',
  'option',
  'selectedcontent'
])
const RELATIONS = new Set(['ELEMENT_WITHOUT_BLOCK_ANCESTOR', 'ELEMENT_PARENT_OF_BLOCK', 'ROOT_NOT_BLOCK'])
const INTERNAL = new Set(['datalist', 'optgroup', 'option', 'selectedcontent'])

export function validateMarkup(
  document: MarkupDocument,
  config: MarkupConfig,
  mode: HtmlLintMode
): Omit<MarkupLintResult, 'format'> {
  const rules = createMarkupRuleContext(config)
  const { index } = document
  const errors = [...document.issues]
  const policyDependent = new Set<HtmlLintIssue>()
  let elements = 0
  const rootsForCount = (nodes: MarkupElement[]): MarkupElement[] =>
    nodes.flatMap((node) => {
      if (node.detached) return []
      if (METADATA.has(node.tag)) return []
      return node.implicit || SHELL.has(node.tag) ? rootsForCount(node.children) : [node]
    })
  const usesChoices = document.checkRootCount !== false && document.roots.some((x) => x.placement)
  const countRoots = document.checkRootCount === false ? [] : rootsForCount(document.roots)
  const rootUnits = new Set(countRoots)
  if (document.checkRootCount !== false && mode === 'root' && !usesChoices && countRoots.length > 1) {
    const coexisting = coexistingRoot(countRoots, index)
    if (coexisting)
      errors.push({
        code: 'MULTIPLE_ROOT_ELEMENTS',
        message: 'Root mode expects a single source root.',
        baseClass: '',
        path: [],
        range: coexisting.openRange
      })
  }
  if (document.checkRootCount !== false && !countRoots.length)
    errors.push({
      code: 'INVALID_BASE_CLASS',
      message: 'No source element found.',
      baseClass: '',
      path: [],
      range: [0, 0]
    })
  type Frame = {
    element: MarkupElement
    parent: ComponentStructure | null
    ancestor: ComponentStructure | null
    depth: number
    path?: PathChain
    classlessSuppressed: boolean
    guard?: Guard
    top: boolean
    destination: boolean
    ancestorUnknown: boolean
    parentUnknown: boolean
  }
  const counted = new Set<string>()
  const slots = new Set<number>()
  const generationUnenumeratedSites = new Set<string>()
  const trail = new GuardTrail(index)
  const seen = new ContextMemo<{ visited: boolean }>(trail)
  const paths = new Map<string, PathChain>()
  const extend = (parent: PathChain | undefined, base: string) => {
    const key = (parent?.id ?? 0) + ':' + base
    let path = paths.get(key)
    if (!path) paths.set(key, (path = { parent, base, id: paths.size + 1 }))
    return path
  }
  type StateFrame = Omit<Frame, 'element'>
  const initial: StateFrame = {
    parent: null,
    ancestor: null,
    depth: 0,
    classlessSuppressed: false,
    ancestorUnknown: false,
    parentUnknown: false,
    top: true,
    destination: false
  }
  type Roots = (GuardChain | undefined)[]
  function descend(element: MarkupElement, state: StateFrame): Roots {
    const mark = trail.chain
    if (!trail.push(element.guard)) return []
    const roots = visit(element, state)
    trail.rewind(mark)
    return roots
  }
  function visit(element: MarkupElement, state: StateFrame): Roots {
    index.metrics.validationFrames++
    if (METADATA.has(element.tag))
      return state.top && element.rootRule && document.checkRootCount === false ? [trail.chain] : []
    if (element.placement) {
      if (element.issue) {
        errors.push({ ...element.issue, condition: trail.condition({}) })
        return []
      }
      const reset = element.detached || element.portal
      const next = reset
        ? {
            ...initial,
            depth: state.depth,
            ancestorUnknown: true,
            destination: !!element.portal,
            top: !!element.portal && state.top
          }
        : element.ancestryUnknown
          ? { ...state, ancestorUnknown: true }
          : state
      const result: Roots = []
      trail.arms(element, (children) => {
        const groups: Roots[] = []
        for (const child of children) {
          const roots = descend(child, next)
          if (next.top && roots.length) {
            if (element.sequence) groups.push(roots)
            result.push(...roots)
          }
        }
        if (groups.length > 1 && rootConflict(trail, groups))
          errors.push({
            code: 'MULTIPLE_ROOT_ELEMENTS',
            message: element.sequence!,
            baseClass: '',
            path: [],
            range: element.range,
            condition: trail.condition({})
          })
      })
      return result
    }
    const frame = state
    const { parent, ancestor, depth } = frame
    if (depth > 256) {
      errors.push({
        code: 'MAX_DEPTH_EXCEEDED',
        message: 'Source traversal exceeded the implementation safety limit of 256 nested elements.',
        baseClass: '',
        path: pathArray(frame.path),
        range: element.openRange
      })
      return []
    }
    const relationUnknown = element.relationUnknown ?? (frame.destination ? element.openRange : undefined)
    const contextKey = [
      parent?.baseClass,
      ancestor?.baseClass,
      frame.path?.id,
      frame.classlessSuppressed,
      frame.ancestorUnknown,
      frame.parentUnknown,
      element.rootRule,
      element.ancestryUnknown,
      relationUnknown?.[0],
      element.detached,
      frame.top
    ].join('|')
    const entry = seen.get(element, contextKey, () => ({ visited: false }))
    if (entry.visited) return frame.top ? [trail.chain] : []
    entry.visited = true
    const occurrence = `${element.openRange[0]}:${element.openRange[1]}`
    if (!element.implicit && !counted.has(occurrence)) {
      elements += 1
      counted.add(occurrence)
    }
    if (element.tag === 'slot') slots.add(element.openRange[0])
    type State = { alternative: ClassAlternative; attributes: MarkupAttribute[]; unknown: MarkupAttribute[] }
    let alternatives: State[] = element.classes.map((alternative) => ({ alternative, attributes: [], unknown: [] }))
    const needsInputType =
      element.tag === 'input' &&
      !element.component &&
      !frame.classlessSuppressed &&
      rules.htmlLint.classlessTagCheck &&
      !rules.htmlLint.classlessTagAllowlist.has(element.tag) &&
      (!element.namespace || element.namespace === 'http://www.w3.org/1999/xhtml') &&
      element.classes.some((value) => !value.tokens.length && !value.unresolved && !value.ownerUnknown)
    for (const attribute of element.attributes) {
      const reserved =
        rules.policy.variant.dataKeys.includes(attribute.name) ||
        attribute.name === rules.policy.state.dataKey ||
        rules.policy.state.ariaKeys.includes(attribute.name) ||
        (needsInputType && attribute.name === 'type')
      if (!reserved) continue
      if (!attribute.alternatives) {
        for (const state of alternatives) {
          state.attributes = [...state.attributes.filter((existing) => existing.name !== attribute.name), attribute]
          state.unknown = state.unknown.filter((existing) => existing.name !== attribute.name)
        }
        continue
      }
      const next: State[] = []
      for (const state of alternatives)
        for (const value of attribute.alternatives) {
          const guard = combineGuards(state.alternative.guard, value.guard, index)
          if (!guard) continue
          const resolved = {
            ...attribute,
            value: value.value ?? '',
            valueRange: value.range,
            range: value.attributeRange ?? attribute.range,
            present: value.present,
            winnerUnknown: value.winnerUnknown,
            overwrittenBy: value.overwrittenBy ?? attribute.overwrittenBy
          }
          const previous = state.attributes.filter((existing) => existing.name !== attribute.name)
          const unknown = state.unknown.filter((existing) => existing.name !== attribute.name)
          next.push({
            alternative: { ...state.alternative, guard },
            attributes: value.value !== undefined || value.unresolved ? [...previous, resolved] : previous,
            unknown: value.unresolved ? [...unknown, resolved] : unknown
          })
          if (next.length > 256) break
        }
      alternatives = next.slice(0, 256)
      if (next.length > 256)
        errors.push({
          code: 'SOURCE_RELATION_UNRESOLVED',
          kind: 'unresolved',
          message: 'Attribute alternative analysis reached its implementation safety budget.',
          baseClass: '',
          path: pathArray(frame.path),
          range: attribute.range
        })
    }
    const descendants: Array<Omit<Frame, 'element'>> = []
    for (const state of alternatives) {
      const alternative = state.alternative
      const guard = alternative.guard
      if (!trail.allows(guard)) continue
      const tokens = alternative.tokens
      const values = Object.fromEntries(
        state.attributes
          .filter(
            (attribute) => attribute.present === true || attribute.overwrittenBy || !state.unknown.includes(attribute)
          )
          .map((attribute) => [attribute.name, attribute.value])
      )
      const base = tokens[0]?.value ?? ''
      const targetPath = element.targetPath
      const issueStart = errors.length
      const node: ComponentStructure = {
        baseClass: base,
        isIndependent: rules.classify(base) === 'block',
        modifiers: tokens.slice(1).map((token) => token.value),
        ...rules.attributes(values),
        nestedChildren: [],
        independentChildren: [],
        orderedChildren: [],
        elementTag: element.tag,
        targetPath
      }
      const root =
        mode === 'root' &&
        frame.top &&
        (rootUnits.has(element) || element.rootRule === true) &&
        element.rootRule !== false
      const unresolved = alternative.unresolved
      const ownerUnknown = Boolean(alternative.ownerUnknown || (unresolved && !base))
      if (unresolved && (!element.component || alternative.jsxList === 'solid'))
        errors.push({
          code: 'DYNAMIC_CLASS_UNRESOLVED',
          kind: 'unresolved',
          message:
            'The effective class value cannot be established statically.' +
            (alternative.jsxList === 'default'
              ? " For Solid 2, set jsx.dialect to 'solid' in spiracss.config.js."
              : ''),
          baseClass: base || element.tag,
          path: pathArray(frame.path),
          range: unresolved
        })
      for (const attribute of state.unknown) {
        const applicable = ['block', 'element'].includes(rules.classify(base))
        if (applicable && rules.policy.state.mode === 'data' && rules.policy.state.ariaKeys.includes(attribute.name))
          generationUnenumeratedSites.add(`${occurrence}:${attribute.name}`)
        const needsValue =
          (rules.policy.variant.mode === 'data' && rules.policy.variant.dataKeys.includes(attribute.name)) ||
          (rules.policy.state.mode === 'data' && attribute.name === rules.policy.state.dataKey) ||
          (!attribute.overwrittenBy &&
            ((rules.policy.variant.mode === 'class' && rules.policy.variant.dataKeys.includes(attribute.name)) ||
              (rules.policy.state.mode === 'class' &&
                (attribute.name === rules.policy.state.dataKey ||
                  rules.policy.state.ariaKeys.includes(attribute.name)))))
        if (['block', 'element'].includes(rules.classify(base)) && needsValue) {
          const issue: HtmlLintIssue = {
            code: 'SOURCE_RELATION_UNRESOLVED',
            kind: 'unresolved',
            message: `The configured selectorPolicy value of attribute "${attribute.name}" cannot be established statically.`,
            reason: 'The effective selectorPolicy attribute needs static presence, value or provenance evidence.',
            baseClass: base,
            path: pathArray(frame.path),
            range: attribute.valueRange,
            repair: {
              conditions: [
                'Establish the effective presence, value and producing attribute for this existing selectorPolicy key on the reported branch before generating SCSS.'
              ],
              effective: { selectorPolicy: rules.policy }
            }
          }
          policyDependent.add(issue)
          errors.push(issue)
        }
      }
      if (base) {
        for (const issue of rules.validate(node, parent, ancestor, frame.top && (element.rootRule ?? root))) {
          if (alternative.ownerUnknown && !issue.attributeName) continue
          if (element.htmlRecovery && RELATIONS.has(issue.code)) continue
          if (issue.code === 'ELEMENT_PARENT_OF_BLOCK' && frame.parentUnknown) continue
          if (element.component && RELATIONS.has(issue.code)) continue
          if (issue.code === 'ROOT_NOT_BLOCK' && relationUnknown && rules.classify(base) === 'element') continue
          if (issue.code === 'ELEMENT_WITHOUT_BLOCK_ANCESTOR' && (element.ancestryUnknown ?? frame.ancestorUnknown))
            continue
          if (
            RELATIONS.has(issue.code) &&
            alternative.correlationUnknown &&
            trail.chain &&
            Object.keys(alternative.guard).some((key) => !trail.has(key))
          ) {
            issue.code = 'SOURCE_RELATION_UNRESOLVED'
            issue.kind = 'unresolved'
            issue.message = `Coexistence of conditional parent/child alternatives is unknown: ${issue.message}`
          }
          let token = tokens[0]
          if (issue.code === 'UNCLASSIFIED_CLASS_TOKEN')
            token = tokens.find((candidate) => issue.reason === `Unclassified token: ${candidate.value}`) ?? token
          else if (issue.code === 'MULTIPLE_BASE_CLASSES')
            token =
              tokens.slice(1).find((candidate) => ['block', 'element'].includes(rules.classify(candidate.value))) ??
              token
          else if (/MODIFIER/.test(issue.code))
            token = tokens.find((candidate) => issue.message.includes(`"${candidate.value}"`)) ?? token
          const attribute = issue.attributeName
            ? state.attributes.find((candidate) => candidate.name === issue.attributeName)
            : undefined
          const attributeValueIssue = /INVALID_.*_VALUE/.test(issue.code)
          if (attribute?.overwrittenBy) {
            issue.code = 'SOURCE_RELATION_UNRESOLVED'
            issue.kind = 'unresolved'
            issue.message = `The explicit value of "${attribute.name}" may be superseded by an unknown spread.`
            policyDependent.add(issue)
          }
          if (attribute?.winnerUnknown && !attributeValueIssue && issue.code.startsWith('DISALLOWED_')) {
            delete issue.range
            issue.reason =
              'The reserved selectorPolicy attribute is certainly present, but its producing attribute is not unique under the current static evidence.'
          } else issue.range = attribute ? (attributeValueIssue ? attribute.valueRange : attribute.range) : token.range
          issue.path = [...pathArray(frame.path), base]
          errors.push(issue)
        }
        if (
          !element.component &&
          frame.parentUnknown &&
          (rules.classify(base) === 'block' || (rules.classify(base) === 'element' && !ancestor))
        )
          errors.push({
            code: 'SOURCE_RELATION_UNRESOLVED',
            kind: 'unresolved',
            message:
              'The nearest style-owning parent or Block ancestor may be supplied by an unknown attribute transfer.',
            baseClass: base,
            path: [...pathArray(frame.path), base],
            range: tokens[0].range
          })
      } else if (
        !element.implicit &&
        !unresolved &&
        !alternative.ownerUnknown &&
        !element.component &&
        !SHELL.has(element.tag)
      ) {
        if (root)
          errors.push({
            code: 'INVALID_BASE_CLASS',
            message: 'Root element does not have a class base.',
            baseClass: '',
            path: pathArray(frame.path),
            range: element.openRange
          })
        const checkNamespace =
          !element.namespace ||
          element.namespace === 'http://www.w3.org/1999/xhtml' ||
          element.tag === 'svg' ||
          element.tag === 'math'
        if (
          checkNamespace &&
          !STRUCTURAL.has(element.tag) &&
          !frame.classlessSuppressed &&
          rules.htmlLint.classlessTagCheck &&
          !rules.htmlLint.classlessTagAllowlist.has(element.tag) &&
          !(element.tag === 'input' && values.type?.toLowerCase() === 'hidden')
        ) {
          const unknownType =
            element.tag === 'input' ? state.unknown.find((attribute) => attribute.name === 'type') : undefined
          errors.push(
            unknownType
              ? {
                  code: 'SOURCE_RELATION_UNRESOLVED',
                  kind: 'unresolved',
                  message: 'The source input type cannot be established for the classless hidden-input exception.',
                  reason:
                    'Static evidence or the intended hidden/non-hidden input type is needed before deciding this exception.',
                  baseClass: element.tag,
                  path: pathArray(frame.path),
                  range: unknownType.valueRange,
                  repair: {
                    conditions: [
                      'Establish whether this source input type is hidden on the reported branch, then rerun lint.'
                    ],
                    effective: { htmlLint: { classlessTagCheck: true } },
                    missingInformation: ['Static evidence or the intended hidden/non-hidden input type.']
                  }
                }
              : {
                  code: 'CLASSLESS_TAG_NOT_ALLOWED',
                  message: `Source tag <${element.tag}> has no style-owning class.`,
                  baseClass: element.tag,
                  path: pathArray(frame.path),
                  range: element.openRange
                }
          )
        }
      }
      const nextParent = base && !element.component && !ownerUnknown ? node : parent
      const nextAncestor =
        base && !element.component && !ownerUnknown && rules.classify(base) === 'block' ? node : ancestor
      if (relationUnknown && rules.classify(base) === 'element')
        errors.push({
          code: 'SOURCE_RELATION_UNRESOLVED',
          kind: 'unresolved',
          message: 'The owning Block at the destination of this element cannot be established from its source.',
          baseClass: base,
          path: pathArray(frame.path),
          range: relationUnknown
        })
      for (let issueIndex = issueStart; issueIndex < errors.length; issueIndex += 1) {
        errors[issueIndex].targetPath ??= targetPath
        const condition = trail.condition(guard)
        if (condition) errors[issueIndex].condition = condition
      }
      descendants.push({
        parent: nextParent,
        ancestor: nextAncestor,
        depth: depth + (element.implicit ? 0 : 1),
        path: base ? extend(frame.path, base) : frame.path,
        top: frame.top && (!!element.implicit || SHELL.has(element.tag)),
        destination: frame.destination && (!!element.component || !base),
        classlessSuppressed: frame.classlessSuppressed || INTERNAL.has(element.tag),
        guard,
        ancestorUnknown: nextAncestor ? false : (element.ancestryUnknown ?? frame.ancestorUnknown) || ownerUnknown,
        parentUnknown:
          !element.component && ownerUnknown ? true : base && !element.component ? false : frame.parentUnknown
      })
    }
    // Only an exhaustive invariant context may forget local modifier guards.
    // Never broaden a non-exhaustive group of owner-changing alternatives.
    const first = descendants[0]
    const invariant =
      first &&
      descendants.every(
        (next) =>
          next.parent?.baseClass === first.parent?.baseClass &&
          next.ancestor?.baseClass === first.ancestor?.baseClass &&
          next.ancestorUnknown === first.ancestorUnknown &&
          next.parentUnknown === first.parentUnknown &&
          next.classlessSuppressed === first.classlessSuppressed &&
          next.path === first.path
      )
    const contexts = invariant ? [{ ...first, guard: undefined }] : descendants
    for (const context of contexts) {
      const mark = trail.chain
      if (!trail.push(context.guard)) continue
      for (const child of element.children) {
        index.metrics.childPropagations++
        descend(child, context)
      }
      trail.rewind(mark)
    }
    return frame.top ? [trail.chain] : []
  }
  try {
    const siblings: Roots = []
    let conflict = false
    for (const root of document.roots) {
      const candidates = descend(root, initial)
      if (!conflict && usesChoices && mode === 'root' && candidates.length) {
        if (rootConflict(trail, [siblings, candidates])) {
          errors.push({
            code: 'MULTIPLE_ROOT_ELEMENTS',
            message: 'Root mode expects a single source root.',
            baseClass: '',
            path: [],
            range: root.openRange
          })
          conflict = true
        }
        siblings.push(...candidates)
      }
    }
  } catch (error) {
    if (!(error instanceof BranchBudgetError)) throw error
    errors.push({
      code: 'SOURCE_RELATION_UNRESOLVED',
      kind: 'unresolved',
      message: error.message,
      baseClass: '',
      path: [],
      range: error.range
    })
  }
  for (const issue of errors) completeDiagnostic(issue, config, index, { selectorPolicy: policyDependent.has(issue) })
  const unique = new Map<string, HtmlLintIssue>()
  for (const issue of errors) {
    const key = JSON.stringify([issue.code, issue.range, issue.reason])
    const previous = unique.get(key)
    if (!previous) unique.set(key, issue)
    else if (previous.condition && issue.condition && previous.condition !== issue.condition)
      previous.condition = `(${previous.condition}) || (${issue.condition})`
  }
  const diagnostics = [...unique.values()]
  const blocked = diagnostics.some(isBlockingMarkupIssue)
  return {
    ok: diagnostics.length === 0,
    status: blocked ? 'blocked' : diagnostics.length ? 'failed' : 'pass',
    errors: diagnostics,
    coverage: {
      scope: 'source',
      path: 'parser',
      elements,
      unresolved: diagnostics.filter((issue) => issue.kind === 'unresolved').length,
      outOfScope: document.outOfScope + slots.size,
      generationUnenumeratedSites: generationUnenumeratedSites.size
    },
    metrics: index.metrics
  }
}
