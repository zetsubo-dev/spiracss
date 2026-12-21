import { parse, type ParserOptions } from '@babel/parser'
import { type HtmlLintMode } from '../../generator-core'
import { HTML, applyMarkupNamespaces } from '../namespaces'
import { type ChoiceArm, type Guard, type MarkupConfig, type MarkupDocument, type MarkupElement } from '../types'
import { type Ast, child, list, range, isJsx, isFunction, createJsxContext } from './jsx-bindings'
import { createElementBuilder, placement, sequence, choice, checkDepth, DepthError } from './jsx-elements'
import { literalValue, isCall, unwrap, expressionWrappers, conditionBranches } from '../expressions'
import { BranchBudgetError, workFor } from '../source'

export type { Ast } from './jsx-bindings'
export function parseJsxSource(
  source: string,
  mode: HtmlLintMode,
  config: MarkupConfig,
  typescript = false
): MarkupDocument {
  const options: ParserOptions = {
    sourceType: 'unambiguous',
    plugins: typescript ? ['jsx', 'typescript'] : ['jsx'],
    createImportExpressions: true,
    ranges: true
  }
  let ast
  let parses = 1
  function parseSource(text: string) {
    try {
      return parse(text, options)
    } catch (error) {
      // Cold V8 stacks can overflow in Babel's TypeScript lookahead before
      // our depth check. Retry the same source only if it also parses as JSX.
      if (!typescript || !(error instanceof RangeError) || !error.message.includes('call stack')) throw error
      parses++
      try {
        return parse(text, { ...options, plugins: ['jsx'] })
      } catch {
        throw Object.assign(error, { markupMetrics: { markupParses: parses } })
      }
    }
  }
  try {
    ast = parseSource(source)
  } catch (error) {
    if (
      mode !== 'selection' ||
      !error ||
      typeof error !== 'object' ||
      !('reasonCode' in error) ||
      error.reasonCode !== 'UnwrappedAdjacentJSXElements'
    )
      throw error
    parses += 1
    Object.assign(error, { markupMetrics: { markupParses: parses } })
    let wrapped
    try {
      wrapped = parseSource(`<>${source}</>`)
    } catch {
      throw error
    }
    const expression = wrapped.program.body[0]
    if (
      wrapped.program.body.length !== 1 ||
      expression?.type !== 'ExpressionStatement' ||
      expression.expression.type !== 'JSXFragment' ||
      expression.expression.children.some(
        (node) =>
          node.type !== 'JSXElement' &&
          node.type !== 'JSXFragment' &&
          !(node.type === 'JSXText' && !node.value.trim()) &&
          !(node.type === 'JSXExpressionContainer' && node.expression.type === 'JSXEmptyExpression')
      )
    )
      throw error
    const pending: unknown[] = [wrapped]
    while (pending.length) {
      const node = pending.pop() as Record<string, unknown>
      if (typeof node.start === 'number') node.start = Math.max(0, node.start - 2)
      if (typeof node.end === 'number') node.end = Math.min(source.length, Math.max(0, node.end - 2))
      if (Array.isArray(node.range)) node.range = [node.start, node.end]
      for (const [key, value] of Object.entries(node)) {
        if (['loc', 'range', 'comments', 'tokens', 'extra'].includes(key)) continue
        if (Array.isArray(value)) pending.push(...value.filter((item) => item && typeof item.type === 'string'))
        else if (value && typeof value === 'object' && 'type' in value) pending.push(value)
      }
    }
    ast = wrapped
  }
  const document = adaptJsxAst(source, ast, mode, config)
  document.index.metrics.markupParses = parses
  return document
}

export function adaptJsxAst(
  source: string,
  supplied: unknown,
  mode: HtmlLintMode,
  config: MarkupConfig,
  semantics: 'jsx' | 'astro' = 'jsx'
): MarkupDocument {
  const context = createJsxContext(source, supplied, config, semantics)
  const { document, index, parents, flags, linkedChildren, expressionContext, isPortalCall, childIdRefs, jsxChildren } =
    context
  const linked = new Set(linkedChildren.values())
  const children = (node: Ast) => jsxChildren.get(node) ?? []
  const builder = createElementBuilder(context, render, detached)
  function detached(input: Ast | undefined, depth: number, local: boolean, skip?: Set<Ast>): MarkupElement[] {
    if (!input || (!isJsx(input) && !jsxChildren.has(input))) return []
    const roots = local ? scan(input, depth, HTML, false, skip) : render(input, false, depth, HTML, true)
    if (!roots.length) return []
    document.outOfScope++
    return [placement(input, roots, { detached: true, validationOnly: local, ancestryUnknown: true })]
  }
  // Follow syntax, never references, in detached expressions and ordinary calls.
  function scan(
    input: Ast,
    depth: number,
    namespace: string,
    call: boolean,
    skip?: Set<Ast>,
    opaque = false
  ): MarkupElement[] {
    if (skip?.has(input) || input.astroUnverified) return []
    const node: Ast | undefined = unwrap(input)
    if (isJsx(node) || isPortalCall(node)) return render(node, false, depth, namespace)
    if (!jsxChildren.has(node)) return []
    checkDepth(node, depth)
    if (!opaque && (node.type === 'LogicalExpression' || node.type === 'ConditionalExpression'))
      return branch(node, depth, (x) => scan(x, depth + 1, namespace, call, skip))
    return children(node).flatMap((x) =>
      scan(x, depth + 1, namespace, call, skip, opaque || (call && isFunction(node)))
    )
  }
  function branch(node: Ast, depth: number, visit: (x: Ast) => MarkupElement[], rendering = false) {
    checkDepth(node, depth)
    const test = node.test ?? node.left!
    const logicalLeft = node.operator === '||' || node.operator === '??'
    // A scan visits the left operand regardless of its value. With no JSX on
    // the right, projecting every prefix into guards would do redundant work.
    if (!rendering && logicalLeft && !isJsx(node.right) && !jsxChildren.has(node.right!)) return visit(test)
    // In a left-associative conjunction only the all-true path reaches
    // the final operand. Do not enumerate every shorter failure prefix.
    if (node.operator === '&&' && unwrap(test).operator === '&&') {
      const terms: Ast[] = []
      let cursor = unwrap(test)
      while (cursor.operator === '&&' && cursor.left && cursor.right) {
        terms.push(cursor.right)
        cursor = unwrap(cursor.left)
      }
      terms.push(cursor)
      if (
        terms.every(
          (term) => unwrap(term).type === 'Identifier' && literalValue(term, expressionContext(term)) === undefined
        )
      ) {
        const guard: Guard = {}
        for (const term of terms) {
          const active = conditionBranches(term, expressionContext(term)).find((b) => b.when)!
          Object.assign(guard, active.guard)
          workFor(index).guardKeyCopies++
        }
        checkDepth(cursor, depth + terms.length)
        return choice(node, [{ guard, children: visit(node.right!) }])
      }
    }
    const local = rendering && !logicalLeft ? detached(test, depth + 1, true) : []
    const branches = conditionBranches(test, expressionContext(node), node.operator === '??')
    const cache = new Map<Ast, MarkupElement[]>()
    function valuesFor(x: Ast) {
      if (!cache.has(x)) cache.set(x, visit(x))
      return cache.get(x)!
    }
    const arms: ChoiceArm[] = []
    for (const { guard, when } of branches) {
      const x = node.test
        ? when
          ? node.consequent
          : node.alternate
        : when === (node.operator === '||')
          ? logicalLeft
            ? test
            : undefined
          : node.right
      if (!x) continue
      const values = valuesFor(x)
      if (values.length) arms.push({ guard, children: values })
    }
    if (!rendering && !logicalLeft) local.push(...visit(test))
    if (logicalLeft && jsxChildren.has(test)) {
      const skipped = branches.filter((b) => b.when !== (node.operator === '||'))
      if (skipped.length) {
        const values = rendering ? detached(test, depth + 1, true) : valuesFor(test)
        if (values.length) for (const branch of skipped) arms.push({ guard: branch.guard, children: values })
      }
    }
    return [...local, ...choice(node, arms)]
  }
  function render(
    input: Ast | undefined,
    rootRule: boolean,
    depth: number,
    namespace = HTML,
    prop = false
  ): MarkupElement[] {
    const node: Ast | undefined = unwrap(input)
    if (!node || node.astroUnverified || node.type === 'JSXEmptyExpression') return []
    checkDepth(node, depth)
    const next = (x: Ast) => render(x, rootRule, depth + 1, namespace, prop)
    if (isJsx(node)) return builder(node, rootRule, depth, namespace)
    if (node.type === 'Identifier' && linkedChildren.has(node)) return next(linkedChildren.get(node)!)
    if (node.type === 'SpreadElement') return next(node.argument!)
    // Carry the prop position through data, call chains and returned values.
    // A member used to invoke a method can pass its receiver along, whereas
    // a bare lookup such as icon.key only inspects the value.
    if (prop) {
      if (node.type === 'ObjectExpression' || (isCall(node) && !isPortalCall(node))) return children(node).flatMap(next)
      const method =
        (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') &&
        parents.get(input!)?.callee === input
      if (method || node.type === 'ObjectProperty' || node.type === 'Property') {
        const key = method ? node.property : node.key
        return children(node).flatMap((x) => (x === key ? detached(x, depth + 1, true) : next(x)))
      }
    }
    if (node.type === 'ArrayExpression')
      return sequence(node, list(node, 'elements').flatMap(next), rootRule && semantics === 'jsx')
    if (node.type === 'LogicalExpression' || node.type === 'ConditionalExpression')
      return branch(node, depth, next, true)
    if (isFunction(node)) {
      const returns = context.returnValues(node)
      return [
        ...detached(node, depth + 1, true, new Set(returns)),
        ...choice(
          node,
          returns.map((x) => ({ children: next(x) }))
        )
      ]
    }
    if (isPortalCall(node)) {
      const args = list(node, 'arguments')
      return [
        ...args.slice(1).flatMap((x) => detached(x, depth + 1, true)),
        placement(node, render(args[0], rootRule, depth + 1), { portal: true, rootRule })
      ]
    }
    if (isCall(node)) {
      const output = scan(node, depth, namespace, true)
      if (output.length) return output
    }
    document.outOfScope++
    return detached(node, depth, true)
  }

  // The binding pass records outermost sites only. Everything below an entry
  // (including attributes and non-rendering operands) belongs to its builder.
  const handled = new Set<Ast>()
  try {
    for (const node of context.entries) {
      if (linked.has(node) || (semantics === 'astro' && !context.inAstroTemplate(node))) continue
      let candidate = node,
        parent = parents.get(node)
      while (
        parent &&
        (isCall(parent) ||
          expressionWrappers.has(parent.type) ||
          ['ConditionalExpression', 'LogicalExpression', 'ArrayExpression', 'SpreadElement'].includes(parent.type))
      ) {
        candidate = parent
        parent = parents.get(candidate)
      }
      if (handled.has(candidate)) continue
      handled.add(candidate)
      let fn = parent
      while (fn && !isFunction(fn)) fn = parents.get(fn)
      let outer = fn && parents.get(fn)
      while (outer && expressionWrappers.has(outer.type)) outer = parents.get(outer)
      const returned =
        !(outer && isCall(outer)) &&
        (parent?.type === 'ReturnStatement' ||
          (parent?.type === 'ArrowFunctionExpression' && child(parent, 'body') === candidate))
      // A standalone call can mount JSX into an unknown parent. Keep the call
      // in the expression for reachability without imposing a new root.
      const value = unwrap(candidate)
      const independent =
        (!isCall(value) || isPortalCall(value)) && (returned || (!fn && parent?.type === 'ExpressionStatement'))
      const roots = render(candidate, mode === 'root' && !!independent, 1)
      if (!independent)
        for (const element of roots) {
          element.ancestryUnknown = true
          if (parent && childIdRefs.has(parent) && unwrap(child(parent, 'init')) === node)
            element.relationUnknown = range(node)
        }
      document.roots.push(...roots)
    }
  } catch (error) {
    if (!(error instanceof BranchBudgetError) && !(error instanceof DepthError)) throw error
    const limit = error instanceof DepthError
    document.generationBudgetExceeded = !limit
    document.issues.push({
      code: limit ? 'MAX_DEPTH_EXCEEDED' : 'SOURCE_RELATION_UNRESOLVED',
      ...(!limit ? { kind: 'unresolved' as const } : {}),
      message: error.message,
      baseClass: '',
      path: [],
      range: error.range
    })
  }
  if (semantics === 'astro') {
    document.checkRootCount = !flags.uncertainAstroTree
    const top = new Set(document.roots)
    for (const element of top) {
      if (element.detached) continue
      if (element.placement) for (const x of element.children) top.add(x)
      element.rootRule = mode === 'root'
      element.ancestryUnknown = false
      element.relationUnknown = undefined
    }
  }
  const nodes = new Set(document.roots)
  for (const element of nodes) for (const x of element.children) nodes.add(x)
  workFor(index).placementNodes = nodes.size
  applyMarkupNamespaces(document.roots)
  return document
}
