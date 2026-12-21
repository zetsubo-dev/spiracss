import { workFor, BranchBudgetError, createBranchBudget, type SourceIndex, type SourceRange } from './source'
import { isStaticClassMemberBase } from '../jsx-class-bindings'
import type { AttributeAlternative, ClassAlternative, ClassToken, Guard, MarkupElement } from './types'

export const expressionWrappers = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'ParenthesizedExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'ChainExpression'
])

/** The small syntax surface shared by Babel and supplied ESTree expression nodes. */
export type ExpressionNode = {
  type: string
  start?: number
  end?: number
  range?: SourceRange
  name?: string
  regex?: unknown
  value?: unknown
  operator?: string
  computed?: boolean
  method?: boolean
  kind?: string
  key?: ExpressionNode
  object?: ExpressionNode
  property?: ExpressionNode
  argument?: ExpressionNode
  callee?: ExpressionNode
  arguments?: Array<ExpressionNode | null>
  elements?: Array<ExpressionNode | null>
  properties?: ExpressionNode[]
  expressions?: ExpressionNode[]
  quasis?: Array<{ value: { cooked?: string | null; raw: string }; start?: number; end?: number }>
  test?: ExpressionNode
  consequent?: ExpressionNode
  alternate?: ExpressionNode
  left?: ExpressionNode
  right?: ExpressionNode
  expression?: ExpressionNode
  params?: ExpressionNode[]
}

export function patternBindingNames(node: ExpressionNode | undefined): string[] {
  if (!node) return []
  if (node.type === 'Identifier') return node.name ? [node.name] : []
  if (node.type === 'AssignmentPattern') return patternBindingNames(node.left)
  if (node.type === 'RestElement') return patternBindingNames(node.argument)
  if (node.type === 'ArrayPattern')
    return (node.elements ?? []).flatMap((value) => patternBindingNames(value ?? undefined))
  if (node.type === 'ObjectPattern')
    return (node.properties ?? []).flatMap((property) =>
      patternBindingNames(
        property.type === 'RestElement' ? property.argument : (property.value as ExpressionNode | undefined)
      )
    )
  if (node.type === 'ArrowFunctionExpression') return (node.params ?? []).flatMap(patternBindingNames)
  return []
}

/** The already-supported class-list object subset, with JavaScript key order. */
export function effectiveListProperties(node: ExpressionNode): ExpressionNode[] | undefined {
  node = unwrap(node)
  if (node.type !== 'ObjectExpression') return undefined
  const selected = new Map<string, ExpressionNode>()
  for (const property of node.properties ?? []) {
    const key = propertyKey(property)
    if (
      !['ObjectProperty', 'Property'].includes(property.type) ||
      property.computed ||
      property.method ||
      (property.kind && property.kind !== 'init') ||
      typeof key !== 'string'
    )
      return undefined
    selected.set(key, property)
  }
  return [...selected.values()]
}

export type ExpressionContext = {
  index: SourceIndex
  offset: number
  scope: string
  helpers: ReadonlySet<string>
  members: readonly string[] | undefined
  unstableNames?: ReadonlySet<string>
  accessorKey?: (node: ExpressionNode) => string | undefined
  bindingKey?: (name: string) => string
  isUnstableBinding?: (name: string) => boolean
  isUnbound?: (name: string) => boolean
  classifyBase?: (value: string) => string
  inertClassExtra?: (value: string) => boolean
}

export const expressionRange = (node: ExpressionNode, context: ExpressionContext): SourceRange => [
  context.offset + (node.start ?? node.range?.[0] ?? 0),
  context.offset + (node.end ?? node.range?.[1] ?? 0)
]

export function compatibleGuards(left: Guard, right: Guard, index?: SourceIndex): boolean {
  for (const key in left) {
    if (index) workFor(index).guardKeyChecks++
    if (Object.hasOwn(right, key) && right[key] !== left[key]) return false
  }
  return true
}

// Guards are immutable once passed to another branch.
export function combineGuards(left: Guard, right: Guard, index?: SourceIndex): Guard | undefined {
  if (left === right || !Object.keys(right).length) return left
  if (!Object.keys(left).length) return right
  if (!compatibleGuards(right, left, index)) return
  if (index) workFor(index).guardKeyCopies += Object.keys(left).length + Object.keys(right).length
  return { ...left, ...right }
}

// Postings are indexed by the value a root requires. Opposite values rule
// out all the listed roots at once, without merging a guard for every pair.
export function coexistingRoot(roots: MarkupElement[], index: SourceIndex): MarkupElement | undefined {
  if (roots.length < 2) return
  const group = roots[0].exclusiveGroup
  if (group && roots.every((root) => root.exclusiveGroup === group)) return
  const required = new Map<string, [number[], number[]]>()
  const excluded = new Uint32Array(roots.length)
  let firstLeft = roots.length
  let match: MarkupElement | undefined
  for (let right = 0; right < roots.length; right++) {
    const guard = roots[right].guard
    for (const key in guard) {
      workFor(index).rootGuardChecks++
      let positions = required.get(key)
      if (!positions) required.set(key, (positions = [[], []]))
      const value = Number(guard[key])
      positions[value].push(right)
      for (const left of positions[1 - value]) {
        workFor(index).rootGuardChecks++
        excluded[left] = right
      }
    }
    // Preserve the original left-first diagnostic order, including its range.
    for (let left = 0; left < right && left < firstLeft; left++) {
      workFor(index).rootGuardChecks++
      if (excluded[left] === right) continue
      if (guard && roots[left].guard && !compatibleGuards(guard, roots[left].guard!)) continue
      firstLeft = left
      match = roots[right]
      if (!left) return match
      break
    }
  }
  return match
}

export function combineClasses(
  left: ClassAlternative[],
  right: ClassAlternative[],
  index?: SourceIndex
): ClassAlternative[] {
  const result: ClassAlternative[] = []
  for (const a of left)
    for (const b of right) {
      if (index) index.metrics.classExpressionProducts++
      const guard = combineGuards(a.guard, b.guard, index)
      if (!guard) continue
      result.push({
        tokens: [...a.tokens, ...b.tokens],
        guard,
        unresolved: a.unresolved ?? b.unresolved,
        correlationUnknown: a.correlationUnknown || b.correlationUnknown,
        ownerUnknown: a.ownerUnknown || b.ownerUnknown
      })
      if (result.length > 256)
        return [{ tokens: [], guard: {}, unresolved: b.tokens[0]?.range ?? a.tokens[0]?.range ?? [0, 0] }]
    }
  return result
}

const empty = (): ClassAlternative[] => [{ tokens: [], guard: {} }]
// Never rewrite the host AST: ranges and lexical bindings belong to the original nodes.
export function unwrap(node: ExpressionNode): ExpressionNode
export function unwrap(node?: ExpressionNode): ExpressionNode | undefined
export function unwrap(node?: ExpressionNode) {
  while (node && expressionWrappers.has(node.type) && node.expression) node = node.expression
  return node
}

export const isCall = (node: ExpressionNode) => node.type === 'CallExpression' || node.type === 'OptionalCallExpression'

const regexp = Symbol('regexp')
const objectLiteral = Symbol('object')
type Literal = string | number | bigint | boolean | null | typeof regexp | typeof objectLiteral | undefined

// Keep the chosen operand (including its source range), never a synthetic literal.
// Unknown expressions stop selection. Do not look through identifiers or calls.
export function selectedNode(input: ExpressionNode, context?: ExpressionContext): ExpressionNode
export function selectedNode(
  input?: ExpressionNode,
  context?: ExpressionContext,
  omitFalsyAnd?: boolean
): ExpressionNode | undefined
export function selectedNode(
  input?: ExpressionNode,
  context?: ExpressionContext,
  omitFalsyAnd = false
): ExpressionNode | undefined {
  let node = unwrap(input)
  while (node && (node.type === 'ConditionalExpression' || node.type === 'LogicalExpression')) {
    const test = selectedNode(node.test ?? node.left, context)
    const value = readLiteral(test, context)
    if (value === undefined) {
      if (node.operator === '??' && test?.operator === '!') return test
      break
    }
    if (node.test) node = unwrap(value ? node.consequent : node.alternate)
    else if (node.operator === '??' ? value === null : node.operator === '&&' ? value : !value)
      node = unwrap(node.right)
    else return omitFalsyAnd && node.operator === '&&' ? undefined : test
  }
  return node
}

export function literalValue(input?: ExpressionNode, context?: ExpressionContext): Literal {
  return readLiteral(selectedNode(input, context), context)
}

function readLiteral(node?: ExpressionNode, context?: ExpressionContext): Literal {
  if (!node) return
  switch (node.type) {
    case 'JSXAttribute':
      return true
    case 'Identifier':
      if (node.name === 'undefined' && context?.isUnbound?.('undefined')) return null
      if (node.name === 'NaN' && context?.isUnbound?.('NaN')) return NaN
      return
    case 'ArrayExpression':
    case 'ObjectExpression':
    case 'JSXElement':
    case 'JSXFragment':
      return objectLiteral
    case 'TemplateLiteral':
      if (!node.expressions?.length) return node.quasis?.[0]?.value.cooked ?? undefined
      return
    case 'RegExpLiteral':
      return regexp
    case 'NullLiteral':
      return null
    case 'BigIntLiteral':
      return BigInt(String(node.value))
    case 'Literal':
    case 'NumericLiteral':
    case 'StringLiteral':
    case 'BooleanLiteral':
      if (node.regex) return regexp
      return node.value as string | number | bigint | boolean | null
    case 'UnaryExpression': {
      if (!['-', '+', '!'].includes(node.operator ?? '')) return
      const arg = selectedNode(node.argument, context)
      const value = readLiteral(arg, context)
      if (node.operator === '!') return value === undefined ? undefined : !value
      if (value === regexp || (arg?.type === 'ObjectExpression' && !arg.properties?.length)) return NaN
      if (arg?.type === 'ArrayExpression' && !arg.elements?.length) return node.operator === '-' ? -0 : 0
      if (value !== undefined && typeof value !== 'symbol' && typeof value !== 'bigint') {
        const number = arg?.name === 'undefined' ? NaN : Number(value)
        return node.operator === '-' ? -number : number
      }
      if (typeof value === 'bigint' && node.operator === '-') return -value
    }
  }
}

export function propertyKey(property: ExpressionNode) {
  const key = unwrap(property.key)
  if (!property.computed && key?.type === 'Identifier') return key.name
  const value = literalValue(key)
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return value
}

function truth(node: ExpressionNode | undefined, context: ExpressionContext) {
  const value = literalValue(node, context)
  return value === undefined ? undefined : Boolean(value)
}

function jsStringTokens(value: string, node: ExpressionNode, context: ExpressionContext): ClassToken[] {
  const range = expressionRange(node, context)
  const source = context.index.source
  const raw = source.slice(range[0] + 1, range[1] - 1)
  const escape = /\\(?:u\{[\da-fA-F]+\}|u[\da-fA-F]{4}|x[\da-fA-F]{2}|\r\n|[\s\S])/y
  const decoded: Array<{ value: string; start: number; end: number }> = []
  let actual = ''
  for (let cursor = 0; cursor < raw.length;) {
    escape.lastIndex = cursor
    const encoded = raw[cursor] === '\\' ? escape.exec(raw)?.[0] : undefined
    const text = encoded ?? raw[cursor]
    let character = text
    if (encoded) {
      const body = encoded.slice(1)
      if (/^u\{/.test(body)) character = String.fromCodePoint(parseInt(body.slice(2, -1), 16))
      else if (/^[ux]/.test(body)) character = String.fromCharCode(parseInt(body.slice(1), 16))
      else
        character =
          (
            {
              n: '\n',
              r: '\r',
              t: '\t',
              b: '\b',
              f: '\f',
              v: '\v',
              '0': '\0',
              '\n': '',
              '\r': '',
              '\r\n': ''
            } as Record<string, string>
          )[body] ?? body
    }
    for (const unit of character)
      decoded.push({ value: unit, start: range[0] + 1 + cursor, end: range[0] + 1 + cursor + text.length })
    actual += character
    cursor += text.length
  }
  if (actual !== value) return (value.match(/[^\t\n\f\r ]+/g) ?? []).map((value) => ({ value, range }))
  const tokens: ClassToken[] = []
  let token: ClassToken | undefined
  for (const unit of decoded) {
    if (/[\t\n\f\r ]/.test(unit.value)) token = undefined
    else if (token) {
      token.value += unit.value
      token.range[1] = unit.end
    } else {
      token = { value: unit.value, range: [unit.start, unit.end] }
      tokens.push(token)
    }
  }
  return tokens
}

function guardFor(
  node: ExpressionNode,
  context: ExpressionContext
): { key: string; inverted: boolean; unknown: boolean } {
  node = unwrap(node)
  if (node.type === 'UnaryExpression' && node.operator === '!' && node.argument) {
    const inner = guardFor(node.argument, context)
    return { ...inner, inverted: !inner.inverted }
  }
  const accessor = context.accessorKey?.(node)
  if (accessor) return { key: accessor, inverted: false, unknown: false }
  const range = expressionRange(node, context)
  const text = context.index.source.slice(...range)
  const stable =
    node.type === 'Identifier' &&
    !context.unstableNames?.has(node.name ?? '') &&
    !context.isUnstableBinding?.(node.name ?? '')
  return {
    key: stable
      ? (context.bindingKey?.(node.name ?? '') ?? `${context.scope}:${node.name}`)
      : `${context.scope}:@${range[0]}:${text}`,
    inverted: false,
    unknown: !stable
  }
}

function underGuard(
  values: ClassAlternative[],
  test: ExpressionNode,
  when: boolean,
  context: ExpressionContext
): ClassAlternative[] {
  const budget = createBranchBudget(context.index, expressionRange(test, context), 'class')
  return conditionBranches(test, context)
    .filter((branch) => branch.when === when)
    .flatMap((branch) =>
      values.flatMap((value) => {
        budget.pair()
        const combined = combineGuards(value.guard, branch.guard, context.index)
        if (combined) budget.emit(test)
        return combined
          ? [{ ...value, guard: combined, correlationUnknown: value.correlationUnknown || branch.unknown }]
          : []
      })
    )
}

// Serialize pairs, since guard names can themselves contain delimiters.
export function guardKey(guard: Guard = {}): string {
  return JSON.stringify(
    Object.keys(guard)
      .sort()
      .map((key) => [key, guard[key]])
  )
}

type Branch = { when: boolean; guard: Guard; unknown: boolean }
type Operand = Omit<Branch, 'when'> & { node: ExpressionNode; shortFalsy?: boolean }
type Budget = ReturnType<typeof createBranchBudget>

// Keep the source operand until the consumer chooses a projection. Truth and
// nullish are different tests of the same value, even under nested short circuits.
function operands(input: ExpressionNode, context: ExpressionContext, budget: Budget, depth = 0): Operand[] {
  const node = selectedNode(input, context)
  const test =
    node.type === 'ConditionalExpression' ? node.test : node.type === 'LogicalExpression' ? node.left : undefined
  if (!test) return [{ node, guard: {}, unknown: false }]
  if (depth > 256) throw new BranchBudgetError(expressionRange(node, context), 'expression')
  const result: Operand[] = []
  const cache = new Map<ExpressionNode, Operand[]>()
  for (const left of operands(test, context, budget, depth + 1)) {
    for (const branch of project(left, context, node.operator === '??', budget, depth)) {
      const target = node.test
        ? branch.when
          ? node.consequent
          : node.alternate
        : branch.when === (node.operator === '||')
          ? undefined
          : node.right
      if (!target) {
        budget.emit(node)
        result.push({ ...branch, node: left.node, shortFalsy: left.shortFalsy || node.operator === '&&' })
        continue
      }
      if (!cache.has(target)) cache.set(target, operands(target, context, budget, depth + 1))
      for (const right of cache.get(target)!) {
        budget.pair()
        const guard = combineGuards(branch.guard, right.guard, context.index)
        if (!guard) continue
        budget.emit(node)
        result.push({ ...right, guard, unknown: branch.unknown || right.unknown })
      }
    }
  }
  return result
}

function project(
  value: Operand,
  context: ExpressionContext,
  nullish: boolean,
  budget: Budget,
  depth: number
): Branch[] {
  const { node, guard, unknown } = value
  const fixed = (when: boolean) => [{ when, guard, unknown }]
  const known = readLiteral(node, context)
  if (known !== undefined) return fixed(nullish ? known === null : Boolean(known))
  if (node.operator === '!' && node.argument) {
    if (nullish) return fixed(false)
    return conditionBranches(node.argument, context, false, depth + 1, budget).flatMap((b) => {
      const combined = combineGuards(guard, b.guard, context.index)
      return combined ? [{ when: !b.when, guard: combined, unknown: unknown || b.unknown }] : []
    })
  }
  const atom = guardFor(node, context)
  return [true, false].flatMap((when) => {
    const delta = nullish
      ? { ['nullish@' + atom.key]: when, ...(when ? { [atom.key]: false } : {}) }
      : { [atom.key]: when }
    const combined = combineGuards(guard, delta, context.index)
    return combined ? [{ when, guard: combined, unknown: unknown || atom.unknown }] : []
  })
}
export function conditionBranches(
  test: ExpressionNode,
  context: ExpressionContext,
  nullish = false,
  depth = 0,
  budget = createBranchBudget(context.index, expressionRange(test, context), 'condition')
): Branch[] {
  return operands(test, context, budget, depth).flatMap((value) => project(value, context, nullish, budget, depth))
}

function solidOperands(node: ExpressionNode, context: ExpressionContext) {
  const budget = createBranchBudget(context.index, expressionRange(node, context), 'solid-class')
  return operands(node, context, budget).map((value) => ({
    ...value,
    node: value.shortFalsy && readLiteral(value.node, context) === undefined ? undefined : value.node
  }))
}

// Conditional and logical expressions can select the same operand under many
// guards. Evaluate each reachable operand once, then apply its guards in order.
export function evaluateBranches<T extends { guard?: Guard; origin?: unknown }>(
  node: ExpressionNode,
  context: ExpressionContext,
  evaluate: (value: ExpressionNode | undefined) => T[]
): T[] | undefined {
  const conditional = node.type === 'ConditionalExpression'
  const logical = node.type === 'LogicalExpression' && ['&&', '||'].includes(node.operator ?? '')
  const test = conditional ? node.test : logical ? node.left : undefined
  if (!test) return
  const yes = conditional ? node.consequent : node.operator === '&&' ? node.right : node.left
  const no = conditional ? node.alternate : node.operator === '&&' ? node.left : node.right
  let truthy: T[] | undefined, falsy: T[] | undefined
  const budget = createBranchBudget(context.index, expressionRange(node, context), 'branch')
  const result: T[] = []
  for (const branch of conditionBranches(test, context)) {
    const values = branch.when ? (truthy ??= evaluate(yes)) : (falsy ??= evaluate(no))
    for (const value of values) {
      budget.pair()
      const guard = combineGuards(branch.guard, value.guard ?? {}, context.index)
      if (!guard) continue
      budget.emit(value.origin ?? value)
      result.push({ ...value, origin: value.origin ?? value, guard })
    }
  }
  return result
}

/** Scalar attribute values are not class lists: preserve their complete values. */
export function evaluateAttributeExpression(
  node: ExpressionNode | undefined,
  context: ExpressionContext,
  depth = 0
): AttributeAlternative[] {
  if (depth === 0) {
    try {
      return evaluateAttributeExpressionInner(node, context, 0)
    } catch (error) {
      if (error instanceof BranchBudgetError) return [{ range: error.range, guard: {}, unresolved: true }]
      throw error
    }
  }
  return evaluateAttributeExpressionInner(node, context, depth)
}

function evaluateAttributeExpressionInner(
  node: ExpressionNode | undefined,
  context: ExpressionContext,
  depth: number
): AttributeAlternative[] {
  node = selectedNode(node, context)
  const range: SourceRange = node ? expressionRange(node, context) : [context.offset, context.offset]
  const unknown = (): AttributeAlternative[] => [{ range, guard: {}, unresolved: true }]
  if (!node || depth > 64) return unknown()
  const value = literalValue(node, context)
  if (value === null) return [{ range, guard: {} }]
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    return [
      { value: String(value), range: typeof value === 'string' ? [range[0] + 1, range[1] - 1] : range, guard: {} }
    ]
  const branches = evaluateBranches(node, context, (value) => evaluateAttributeExpression(value, context, depth + 1))
  if (branches) return branches
  return unknown()
}

/** Compose only after the adapter has established effective order and overwrite semantics. */
export function composeClassAlternatives(
  current: ClassAlternative[],
  context: ExpressionContext,
  evaluate: (prefix?: string) => ClassAlternative[],
  append: boolean,
  permitPrefix = true
): ClassAlternative[] {
  const first = current.length === 1 ? current[0] : undefined
  const base = first?.tokens[0]?.value
  const prefix =
    append &&
    permitPrefix &&
    first &&
    !Object.keys(first.guard).length &&
    !first.unresolved &&
    !first.ownerUnknown &&
    !first.correlationUnknown &&
    base &&
    ['block', 'element'].includes(context.classifyBase?.(base) ?? '')
      ? base
      : undefined
  const next = evaluate(prefix)
  return append ? combineClasses(current, next, context.index) : next
}

export function evaluateClassExpression(
  node: ExpressionNode | undefined,
  context: ExpressionContext,
  semantics: 'scalar' | 'list' | 'solid' | 'jsx' = 'scalar',
  depth = 0,
  prefix?: string
): ClassAlternative[] {
  if (depth === 0) {
    try {
      return evaluateClassExpressionInner(node, context, semantics, 0, prefix)
    } catch (error) {
      if (error instanceof BranchBudgetError) return [{ tokens: [], guard: {}, unresolved: error.range }]
      throw error
    }
  }
  return evaluateClassExpressionInner(node, context, semantics, depth, prefix)
}

function evaluateClassExpressionInner(
  node: ExpressionNode | undefined,
  context: ExpressionContext,
  semantics: 'scalar' | 'list' | 'solid' | 'jsx',
  depth: number,
  prefix?: string
): ClassAlternative[] {
  // Only Solid preserves a numeric zero from a short-circuited class.
  node = selectedNode(node, context, semantics !== 'solid')
  if (!node) return empty()
  const literal = readLiteral(node, context)
  const range = expressionRange(node, context)
  const unknown = (): ClassAlternative[] => [{ tokens: [], guard: {}, unresolved: range }]
  if (depth > 64) return unknown()
  const evaluate = (value: ExpressionNode | undefined, mode = semantics, base: string | null | undefined = prefix) =>
    evaluateClassExpression(value, context, mode, depth + 1, base ?? undefined)
  const stableCondition = (input?: ExpressionNode, remaining = 64): boolean => {
    const value = unwrap(input)
    return Boolean(
      remaining >= 0 &&
      value &&
      (value.type === 'Identifier'
        ? !context.isUnstableBinding?.(value.name ?? '') && !context.unstableNames?.has(value.name ?? '')
        : value.type === 'UnaryExpression' && value.operator === '!' && stableCondition(value.argument, remaining - 1))
    )
  }
  const transparent = (value: ExpressionNode | null | undefined, remaining = 64): boolean => {
    if (remaining < 0) return false
    if (!value) return true
    value = unwrap(value)
    const scalar = literalValue(value)
    if (typeof scalar === 'string' || typeof scalar === 'boolean' || scalar === null) return true
    if (value.type === 'ObjectExpression') {
      const properties = effectiveListProperties(value)
      return (
        !!properties &&
        properties.length === value.properties?.length &&
        properties.every(
          (property) =>
            truth(property.value as ExpressionNode, context) !== undefined ||
            stableCondition(property.value as ExpressionNode)
        )
      )
    }
    if (value.type === 'ArrayExpression')
      return (value.elements ?? []).every((item) => transparent(item, remaining - 1))
    return (
      value.type === 'LogicalExpression' &&
      value.operator === '&&' &&
      stableCondition(value.left) &&
      transparent(value.right, remaining - 1)
    )
  }
  const guaranteed = (values: ClassAlternative[]) => {
    if (!values.length || values.some((value) => value.unresolved || value.ownerUnknown || value.correlationUnknown))
      return undefined
    if (prefix) return prefix
    const base = values[0].tokens[0]?.value
    return base &&
      ['block', 'element'].includes(context.classifyBase?.(base) ?? '') &&
      values.every((value) => value.tokens[0]?.value === base)
      ? base
      : undefined
  }
  const inert = (values: ClassAlternative[]) =>
    values.every(
      (value) =>
        !value.unresolved &&
        !value.ownerUnknown &&
        !value.correlationUnknown &&
        value.tokens.every((token) => context.inertClassExtra?.(token.value))
    )
  if (typeof literal === 'string') return [{ tokens: jsStringTokens(literal, node, context), guard: {} }]
  if (literal === null || typeof literal === 'boolean') return empty()
  if (semantics === 'solid' && (node.type === 'ConditionalExpression' || node.type === 'LogicalExpression')) {
    return solidOperands(node, context).flatMap((branch) =>
      evaluate(branch.node).flatMap((value) => {
        const guard = combineGuards(value.guard, branch.guard, context.index)
        return guard ? [{ ...value, guard, correlationUnknown: value.correlationUnknown || branch.unknown }] : []
      })
    )
  }
  if (node.type === 'ConditionalExpression' && node.test) {
    return [
      ...underGuard(evaluate(node.consequent), node.test, true, context),
      ...underGuard(evaluate(node.alternate), node.test, false, context)
    ]
  }
  if (node.type === 'LogicalExpression' && node.left && (node.operator === '&&' || node.operator === '||')) {
    if (prefix && node.operator === '&&' && stableCondition(node.left)) {
      const values = evaluate(node.right)
      if (inert(values)) {
        context.index.metrics.inertOptionalTokens += values.reduce((sum, value) => sum + value.tokens.length, 0)
        return empty()
      }
    }
    return node.operator === '&&'
      ? [
          ...underGuard(evaluate(node.right), node.left, true, context),
          ...underGuard(empty(), node.left, false, context)
        ]
      : [
          ...underGuard(evaluate(node.left), node.left, true, context),
          ...underGuard(evaluate(node.right), node.left, false, context)
        ]
  }
  if (
    node.type === 'MemberExpression' &&
    unwrap(node.object)?.type === 'Identifier' &&
    isStaticClassMemberBase(unwrap(node.object)?.name ?? '', context.members)
  ) {
    const property = unwrap(node.property)
    const name = !node.computed && property?.type === 'Identifier' ? property.name : literalValue(property)
    if (typeof name === 'string' && name && property)
      return [{ tokens: [{ value: name, range: expressionRange(property, context) }], guard: {} }]
  }
  if (
    isCall(node) &&
    unwrap(node.callee)?.type === 'Identifier' &&
    context.helpers.has(unwrap(node.callee)?.name ?? '')
  ) {
    const prune = (node.arguments ?? []).every((item) => transparent(item))
    return (node.arguments ?? []).reduce<ClassAlternative[]>(
      (values, argument) =>
        combineClasses(
          values,
          argument ? evaluate(argument, 'list', prune ? (guaranteed(values) ?? null) : null) : unknown(),
          context.index
        ),
      empty()
    )
  }
  if (semantics === 'jsx' && (node.type === 'ObjectExpression' || node.type === 'ArrayExpression'))
    return [{ tokens: [], guard: {}, unresolved: range, jsxList: 'default' }]
  if (semantics === 'solid') {
    if (literal === regexp || literal === 0n || Number.isNaN(literal)) return empty()
    if (typeof literal === 'number' || typeof literal === 'bigint')
      return [{ tokens: [{ value: String(literal), range }], guard: {} }]
    if (node.type === 'ArrayExpression' || node.type === 'ObjectExpression')
      return solidList(node, context, depth).map((value) => ({ ...value, jsxList: 'solid' }))
  }
  if (semantics === 'list' && node.type === 'ArrayExpression') {
    const prune = (node.elements ?? []).every((item) => transparent(item))
    return (node.elements ?? []).reduce<ClassAlternative[]>(
      (values, element) =>
        combineClasses(
          values,
          element ? evaluate(element, 'list', prune ? (guaranteed(values) ?? null) : null) : empty(),
          context.index
        ),
      empty()
    )
  }
  if (semantics === 'list' && node.type === 'ObjectExpression') {
    const properties = effectiveListProperties(node)
    if (!properties) return unknown()
    let result = empty()
    const prune = Boolean(prefix && transparent(node))
    for (const property of properties) {
      const key = property.key!
      const name = propertyKey(property)
      if (typeof name !== 'string') return unknown()
      const value =
        key.type === 'Identifier'
          ? [{ tokens: [{ value: name, range: expressionRange(key, context) }], guard: {} }]
          : evaluate(key, 'scalar')
      const condition = property.value as ExpressionNode | undefined
      if (!condition || typeof condition !== 'object') return unknown()
      const known = truth(condition, context)
      if (prune && known === undefined && stableCondition(condition) && inert(value)) {
        context.index.metrics.inertOptionalTokens += value.reduce(
          (sum, alternative) => sum + alternative.tokens.length,
          0
        )
        continue
      }
      const alternatives =
        known === true
          ? value
          : known === false
            ? empty()
            : [...underGuard(value, condition, true, context), ...underGuard(empty(), condition, false, context)]
      result = combineClasses(result, alternatives, context.index)
    }
    return result
  }
  return unknown()
}

// Solid assigns whole keys into one object, then enumerates enabled keys in JS order.
// Keep conditions unevaluated until the last write, including across nested arrays.
function solidList(root: ExpressionNode, context: ExpressionContext, depth: number): ClassAlternative[] {
  type Entry = { tokens: ClassToken[]; condition?: ExpressionNode; overwrite?: boolean }
  type State = {
    keys: Map<string, Entry>
    guard: Guard
    unresolved?: SourceRange
    correlationUnknown?: boolean
    ownerUnknown?: boolean
  }
  const unknown = (state: State, node: ExpressionNode) => ({
    ...state,
    unresolved: state.unresolved ?? expressionRange(node, context),
    ownerUnknown: state.ownerUnknown || state.keys.size === 0
  })
  const assign = (state: State, key: string, entry: Entry) => {
    if (key && key !== 'undefined' && (key !== '__proto__' || root.type !== 'ArrayExpression')) {
      const previous = state.keys.get(key)
      const overwrite = previous && (!previous.condition || truth(previous.condition, context) !== false)
      state.keys.set(key, { ...entry, overwrite })
    }
    return state
  }
  const visit = (states: State[], node: ExpressionNode, level: number): State[] => {
    if (level > 64) return states.map((state) => unknown(state, node))
    node = selectedNode(node, context)
    if (node.type === 'ArrayExpression') {
      for (const item of node.elements ?? []) if (item) states = visit(states, item, level + 1)
      return states
    }
    if (node.type === 'ObjectExpression') {
      for (const property of node.properties ?? []) {
        const key = unwrap(property.key)
        const value = propertyKey(property)
        if (
          !key ||
          !['Property', 'ObjectProperty'].includes(property.type) ||
          property.method ||
          (property.kind && property.kind !== 'init') ||
          value === undefined
        ) {
          states = states.map((state) => unknown(state, property))
          continue
        }
        if (value === '__proto__' && !property.computed) continue
        const tokens =
          typeof value === 'string' && key.type !== 'Identifier'
            ? jsStringTokens(value, key, context)
            : [{ value: String(value), range: expressionRange(key, context) }]
        for (const state of states)
          assign(state, String(value), { tokens, condition: unwrap(property.value as ExpressionNode) })
      }
      return states
    }
    if (node.type === 'ConditionalExpression' || node.type === 'LogicalExpression') {
      const next: State[] = []
      const budget = createBranchBudget(context.index, expressionRange(node, context), 'solid-class')
      for (const branch of solidOperands(node, context)) {
        const selected = branch.node
        const compatible = states.flatMap((state) => {
          budget.pair()
          const guard = combineGuards(state.guard, branch.guard, context.index)
          if (guard) budget.emit(node)
          return guard
            ? [
                {
                  ...state,
                  keys: new Map(state.keys),
                  guard,
                  correlationUnknown: state.correlationUnknown || branch.unknown
                }
              ]
            : []
        })
        if (compatible.length) next.push(...(selected ? visit(compatible, selected, level + 1) : compatible))
        if (next.length > 256) return states.map((state) => unknown(state, node))
      }
      return next
    }
    const values = evaluateClassExpression(node, context, 'solid', level + 1)
    const next: State[] = []
    for (const state of states)
      for (const value of values) {
        const guard = combineGuards(state.guard, value.guard, context.index)
        if (!guard) continue
        const current = {
          ...state,
          guard,
          keys: values.length === 1 ? state.keys : new Map(state.keys),
          correlationUnknown: state.correlationUnknown || value.correlationUnknown
        }
        const literal = literalValue(node)
        const key = typeof literal === 'string' ? literal : value.tokens.map((t) => t.value).join(' ')
        next.push(value.unresolved ? unknown(current, node) : assign(current, key ?? '', { tokens: value.tokens }))
        if (next.length > 256) return states.map((state) => unknown(state, node))
      }
    return next
  }
  const result: ClassAlternative[] = []
  for (const { keys, ...state } of visit([{ keys: new Map(), guard: {} }], root, depth)) {
    let values: ClassAlternative[] = [{ tokens: [], ...state }]
    const ordered = Object.fromEntries(keys)
    for (const key of Object.keys(ordered)) {
      const { tokens, condition, overwrite } = ordered[key]
      const enabled = [{ tokens, guard: {} }]
      if (!condition) {
        values = combineClasses(values, enabled, context.index)
        continue
      }
      if (overwrite && truth(condition, context) === undefined) {
        values = values.map((value) => ({
          ...value,
          unresolved: value.unresolved ?? expressionRange(condition, context)
        }))
        continue
      }
      if (
        truth(condition, context) === undefined &&
        !guardFor(condition, context).unknown &&
        values.every(
          (v) =>
            !v.unresolved &&
            v.tokens.length &&
            ['block', 'element'].includes(context.classifyBase?.(v.tokens[0].value) ?? '')
        ) &&
        tokens.every((t) => context.inertClassExtra?.(t.value))
      ) {
        context.index.metrics.inertOptionalTokens += tokens.length
        continue
      }
      values = combineClasses(
        values,
        [...underGuard(enabled, condition, true, context), ...underGuard(empty(), condition, false, context)],
        context.index
      )
    }
    result.push(...values)
    if (result.length > 256) return [{ tokens: [], guard: {}, unresolved: expressionRange(root, context) }]
  }
  return result
}
