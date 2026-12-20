import { parse, type ParserOptions } from '@babel/parser'
import { createMarkupRuleContext, type HtmlLintMode } from '../../generator-core'
import { separatePortalRoots } from '../portals'
import { htmlClassTokens } from '../class-values'
import {
  composeClassAlternatives,
  combineGuards,
  conditionBranches,
  evaluateAttributeExpression,
  evaluateBranches,
  evaluateClassExpression,
  expressionWrappers as wrappers,
  type ExpressionContext,
  type ExpressionNode
} from '../expressions'
import { SourceIndex, type SourceRange } from '../source'
import { applyMarkupNamespaces, markupNamespace, markupChildNamespace } from '../namespaces'
import { astroAttributes, astroAttributeName, astroListEmission, firstAstroEmission } from './astro-attributes'
import type {
  AttributeAlternative,
  ClassAlternative,
  Guard,
  MarkupAttribute,
  MarkupConfig,
  MarkupDocument,
  MarkupElement
} from '../types'

export type Ast = ExpressionNode & { [key: string]: unknown }
type Scope = {
  fn?: Ast
  id: string
  parent?: Scope
  bindings: Map<string, Ast>
  helpers: Set<Ast>
  varBoundary?: boolean
}
const child = (node: Ast, key: string): Ast | undefined =>
  node[key] && typeof node[key] === 'object' && !Array.isArray(node[key]) ? (node[key] as Ast) : undefined
const list = (node: Ast, key: string): Ast[] => (Array.isArray(node[key]) ? (node[key] as Ast[]) : [])
const range = (node: Ast): SourceRange => [node.start ?? node.range?.[0] ?? 0, node.end ?? node.range?.[1] ?? 0]
const isJsx = (node?: Ast) =>
  node?.type === 'JSXElement' || node?.type === 'JSXFragment' || node?.type === 'AstroFragment'
const isFunction = (node: Ast) =>
  /^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression|ObjectMethod|ClassMethod|ClassPrivateMethod)$/.test(
    node.type
  )

const transparent = new Set([
  'For',
  'Repeat',
  'Show',
  'Switch',
  'Match',
  'Loading',
  'Errored',
  'Reveal',
  'NoHydration',
  'Hydration'
])
const fallbackControls = new Set(['Show', 'Switch', 'For', 'Repeat', 'Loading', 'Errored'])
function unwrap(node?: Ast) {
  while (node && wrappers.has(node.type)) node = child(node, 'expression')
  return node
}
export function parseJsxSource(
  source: string,
  mode: HtmlLintMode,
  config: MarkupConfig,
  typescript = false
): MarkupDocument {
  const options: ParserOptions = {
    sourceType: 'unambiguous',
    plugins: typescript ? ['jsx', 'typescript'] : ['jsx'],
    ranges: true
  }
  let ast
  let parses = 1
  try {
    ast = parse(source, options)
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
      wrapped = parse(`<>${source}</>`, options)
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

/** Babel CLI and ESTree host entry points share this syntax adapter, not a reparse. */
export function adaptJsxAst(
  source: string,
  supplied: unknown,
  mode: HtmlLintMode,
  config: MarkupConfig,
  semantics: 'jsx' | 'astro' = 'jsx'
): MarkupDocument {
  const solid = semantics === 'jsx' && config.jsx?.dialect === 'solid'
  const classMode = solid ? 'solid' : semantics === 'jsx' ? 'jsx' : 'scalar'
  const root = supplied as Ast
  if (!root || !['File', 'Program'].includes(root.type))
    throw Object.assign(new Error('Unsupported supplied JSX AST family.'), { code: 'PARSER_UNAVAILABLE' })
  const index = new SourceIndex(source)
  const classRules = createMarkupRuleContext(config)
  const document: MarkupDocument = { roots: [], issues: [], index, outOfScope: 0, checkRootCount: false }
  const scopes = new Map<Ast, Scope>()
  const parents = new Map<Ast, Ast>()
  const all: Ast[] = []
  const subtree = new Map<Ast, [number, number]>()
  const top: Scope = { id: 'module', bindings: new Map(), helpers: new Set() }
  const mutations: Array<{ name: string; scope: Scope }> = []
  const mutatedBindings = new Set<Ast>()
  const patternNames = (pattern: Ast | undefined): Ast[] => {
    if (!pattern) return []
    if (pattern.type === 'Identifier') return [pattern]
    if (pattern.type === 'TSParameterProperty') return patternNames(child(pattern, 'parameter'))
    if (pattern.type === 'AssignmentPattern') return patternNames(child(pattern, 'left'))
    if (pattern.type === 'RestElement') return patternNames(child(pattern, 'argument'))
    if (pattern.type === 'ArrayPattern') return list(pattern, 'elements').flatMap((item) => patternNames(item))
    if (pattern.type === 'ObjectPattern')
      return list(pattern, 'properties').flatMap((item) =>
        patternNames(child(item, item.type === 'RestElement' ? 'argument' : 'value'))
      )
    return []
  }
  const seen = new Set<object>()
  const visit = (node: Ast, scope: Scope, parent?: Ast) => {
    if (seen.has(node)) return
    seen.add(node)
    if (parent) parents.set(node, parent)
    const outerScope = scope
    if (['FunctionDeclaration', 'ClassDeclaration', 'TSEnumDeclaration', 'TSModuleDeclaration'].includes(node.type)) {
      const id = child(node, 'id')
      if (id?.name) scope.bindings.set(id.name, node)
    }
    if (
      isFunction(node) ||
      node.type === 'BlockStatement' ||
      node.type === 'CatchClause' ||
      node.type === 'ClassExpression' ||
      node.type === 'ClassDeclaration' ||
      node.type === 'SwitchStatement' ||
      node.type === 'StaticBlock' ||
      node.type === 'TSModuleDeclaration' ||
      node.type === 'TSModuleBlock' ||
      /^For(?:In|Of)?Statement$/.test(node.type)
    )
      scope = {
        fn: isFunction(node) ? node : scope.fn,
        id: `scope@${range(node)[0]}`,
        parent: scope,
        bindings: new Map(),
        helpers: new Set(),
        varBoundary:
          isFunction(node) ||
          node.type === 'StaticBlock' ||
          node.type === 'TSModuleBlock' ||
          (node.type === 'BlockStatement' && Boolean(parent && isFunction(parent) && parent.body === node))
      }
    scopes.set(node, scope)
    const start = all.length
    all.push(node)
    if (['FunctionExpression', 'ClassExpression', 'ClassDeclaration'].includes(node.type)) {
      const id = child(node, 'id')
      if (id?.name) scope.bindings.set(id.name, node)
    }
    if (isFunction(node))
      for (const pattern of list(node, 'params'))
        for (const parameter of patternNames(pattern)) if (parameter.name) scope.bindings.set(parameter.name, parameter)
    if (node.type === 'CatchClause')
      for (const parameter of patternNames(child(node, 'param')))
        if (parameter.name) scope.bindings.set(parameter.name, parameter)
    if (node.type === 'VariableDeclarator') {
      const id = child(node, 'id')
      let declarationScope = scope
      if (parent?.kind === 'var')
        while (declarationScope.parent && !declarationScope.varBoundary) declarationScope = declarationScope.parent
      for (const identifier of patternNames(id))
        if (identifier.name)
          declarationScope.bindings.set(identifier.name, id?.type === 'Identifier' ? node : identifier)
    }
    if (node.type === 'ImportDeclaration') {
      const packageName = child(node, 'source')?.value
      for (const specifier of list(node, 'specifiers')) {
        const local = child(specifier, 'local')
        if (!local?.name) continue
        scope.bindings.set(local.name, specifier)
        const imported = child(specifier, 'imported')?.name
        if (
          (packageName === 'clsx' || packageName === 'classnames') &&
          node.importKind !== 'type' &&
          node.importKind !== 'typeof' &&
          specifier.importKind !== 'type' &&
          specifier.importKind !== 'typeof' &&
          (specifier.type === 'ImportDefaultSpecifier' ||
            imported === 'default' ||
            (packageName === 'clsx' && imported === 'clsx'))
        )
          scope.helpers.add(specifier)
      }
    }
    if (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression') {
      const target = child(node, 'left') ?? child(node, 'argument')
      for (const identifier of patternNames(target))
        if (identifier.name) mutations.push({ name: identifier.name, scope })
    }
    for (const [key, value] of Object.entries(node)) {
      if (['parent', 'loc', 'range', 'tokens', 'comments', 'extra'].includes(key)) continue
      const referenceScope =
        (isFunction(node) && key === 'key') || (node.type === 'SwitchStatement' && key === 'discriminant')
          ? outerScope
          : scope
      if (Array.isArray(value)) {
        for (const item of value)
          if (item && typeof item === 'object' && typeof item.type === 'string')
            visit(item as Ast, referenceScope, node)
      } else if (value && typeof value === 'object' && typeof (value as Ast).type === 'string')
        visit(value as Ast, referenceScope, node)
    }
    subtree.set(node, [start, all.length])
  }
  visit(root, top)
  const lookup = (name: string, scope: Scope | undefined): { scope: Scope; binding: Ast } | undefined => {
    while (scope) {
      const binding = scope.bindings.get(name)
      if (binding) return { scope, binding }
      scope = scope.parent
    }
    return undefined
  }
  for (const mutation of mutations) {
    const target = lookup(mutation.name, mutation.scope)?.binding
    if (target) mutatedBindings.add(target)
  }
  // Resolve value imports against the scope at the use site, including shadowing.
  const imported = (name?: Ast) => {
    if (!name || semantics !== 'jsx') return
    const member =
      name.type === 'JSXMemberExpression' ||
      name.type === 'MemberExpression' ||
      name.type === 'OptionalMemberExpression'
    const local = member ? child(name, 'object') : name
    if (!local?.name) return
    const binding = lookup(local.name, scopes.get(name))?.binding
    if (!binding) return solid && !member ? { module: '', name: local.name } : undefined
    const declaration = parents.get(binding)
    if (
      declaration?.type !== 'ImportDeclaration' ||
      mutatedBindings.has(binding) ||
      [binding.importKind, declaration.importKind].some((k) => k === 'type' || k === 'typeof')
    )
      return
    const module = child(declaration, 'source')?.value
    if (
      member &&
      (binding.type === 'ImportNamespaceSpecifier' ||
        (module === 'react-dom' && binding.type === 'ImportDefaultSpecifier')) &&
      !name.computed
    )
      return { module, name: child(name, 'property')?.name }
    if (!member && binding.type === 'ImportSpecifier') return { module, name: child(binding, 'imported')?.name }
  }
  const builtin = (name?: Ast) => {
    const ref = imported(name)
    if (!ref?.name || !['', 'solid-js', '@solidjs/web'].includes(String(ref.module))) return
    if (transparent.has(ref.name) || (ref.module !== 'solid-js' && ['Portal', 'Dynamic'].includes(ref.name)))
      return ref.name
  }
  const isPortalCall = (node: Ast) => {
    if (node.type !== 'CallExpression' && node.type !== 'OptionalCallExpression') return false
    const ref = imported(child(node, 'callee'))
    return ref?.module === 'react-dom' && ref.name === 'createPortal'
  }
  const accessors = new Set<Ast>()
  const returns = new Map<Ast, Ast[]>()
  const append = (map: Map<Ast, Ast[]>, key: Ast, value: Ast) => {
    const values = map.get(key) ?? []
    values.push(value)
    map.set(key, values)
  }
  const bindingOf = (node?: Ast) =>
    node?.type === 'Identifier' && node.name ? lookup(node.name, scopes.get(node))?.binding : undefined
  if (semantics === 'jsx')
    for (const node of all) {
      const fn = scopes.get(node)?.fn
      if (fn && node.type === 'ReturnStatement') {
        const result = child(node, 'argument')
        if (result) append(returns, fn, result)
      }
      if (node.type !== 'VariableDeclarator' || parents.get(node)?.kind !== 'const') continue
      const init = unwrap(child(node, 'init')),
        id = child(node, 'id')
      if (init?.type !== 'CallExpression' || !id) continue
      const ref = imported(child(init, 'callee'))
      if (ref?.module !== 'solid-js') continue
      if (id.type === 'Identifier' && (ref.name === 'createMemo' || ref.name === 'createDeferred')) accessors.add(node)
      if (id.type === 'ArrayPattern' && (ref.name === 'createSignal' || ref.name === 'createOptimistic')) {
        const getter = list(id, 'elements')[0]
        if (getter?.type === 'Identifier') accessors.add(getter)
      }
    }
  const importedHelpers = [...top.bindings.entries()].filter(([, binding]) => top.helpers.has(binding))
  const contextCache = new Map<Scope, ExpressionContext>()
  const builtNodes = new Set<Ast>()
  const matchConditions = new Map<Ast, Ast>()
  let hasPortals = false
  let uncertainAstroTree = false
  const expressionContext = (node: Ast): ExpressionContext => {
    const scope = scopes.get(node) ?? top
    const cached = contextCache.get(scope)
    if (cached) return cached
    const helpers = new Set<string>()
    for (const [name, binding] of importedHelpers)
      if (lookup(name, scope)?.binding === binding && !mutatedBindings.has(binding)) helpers.add(name)
    const context: ExpressionContext = {
      index,
      offset: 0,
      scope: scope.id,
      helpers,
      members: config.jsxClassBindings?.memberAccessAllowlist,
      isUnstableBinding: (name) => {
        const binding = lookup(name, scope)?.binding
        return binding ? mutatedBindings.has(binding) : false
      },
      accessorKey: (call) => {
        if (
          call.type !== 'CallExpression' ||
          call.arguments?.length !== 0 ||
          call.callee?.type !== 'Identifier' ||
          !call.callee.name
        )
          return
        const binding = lookup(call.callee.name, scope)?.binding
        if (binding && accessors.has(binding) && !mutatedBindings.has(binding)) return 'accessor@' + range(binding)[0]
      },
      bindingKey: (name) => `${lookup(name, scope)?.scope.id ?? scope.id}:${name}`,
      isUnbound: (name) => !lookup(name, scope),
      classifyBase: classRules.classify,
      inertClassExtra: classRules.inertClassExtra
    }
    contextCache.set(scope, context)
    return context
  }
  // The scope pass indexes nodes in preorder. Stop at each render unit so
  // only its own builder decides which branches, props and results to visit.
  const predicateOnly = (parent: Ast, node: Ast) =>
    parent.test === node || (parent.operator === '&&' && parent.left === node)
  const returnValues = (fn: Ast) => {
    const body = child(fn, 'body')
    return body && body.type !== 'BlockStatement' ? [body] : (returns.get(fn) ?? [])
  }
  const childCallbacks = new Set<Ast>()
  const renderUnits = (expression: Ast, references = false): Ast[] => {
    const units: Ast[] = []
    const [start, end] = subtree.get(expression) ?? [0, 0]
    for (let i = start; i < end; i++) {
      const item = all[i]
      const parent = parents.get(item)
      if (
        references &&
        parent &&
        (predicateOnly(parent, item) || (parent.object === item && unwrap(item)?.type === 'Identifier'))
      ) {
        i = subtree.get(item)![1] - 1
        continue
      }
      const branch = item.type === 'ConditionalExpression' || item.operator === '&&' || item.operator === '||'
      if (isJsx(item) || isPortalCall(item) || (semantics === 'jsx' && (isFunction(item) || (!references && branch)))) {
        if (references && isFunction(item)) {
          childCallbacks.add(item)
          for (const value of returnValues(item)) units.push(...renderUnits(value, true))
        } else units.push(item)
        i = subtree.get(item)![1] - 1
      } else if (
        semantics === 'jsx' &&
        item.type === 'Identifier' &&
        parent &&
        (parent.computed || (parent.property !== item && parent.key !== item))
      ) {
        units.push(item)
      }
    }
    // Preserve the previous stack traversal order for opaque expressions.
    return units.reverse()
  }
  const childReferences = new Map<Ast, Ast[]>()
  const predicateNodes = new Set<Ast>()
  const directReferences = new Set<Ast>()
  const plainReferences = new Set<Ast>()
  const movedReferences = new Set<Ast>()
  const componentName = (name: Ast | undefined, tag?: string) =>
    name?.type === 'JSXMemberExpression' || /^[A-Z]/.test(tag ?? String(name?.name ?? ''))
  const isChildProp = (attribute?: Ast) => {
    if (semantics !== 'jsx' || attribute?.type !== 'JSXAttribute') return false
    const prop = child(attribute, 'name')?.name
    const opening = parents.get(attribute)
    return (
      prop === 'children' ||
      (prop === 'fallback' && opening && fallbackControls.has(builtin(child(opening, 'name')) ?? ''))
    )
  }
  for (const node of all) {
    const parent = parents.get(node)
    if (semantics === 'jsx' && parent && (predicateNodes.has(parent) || predicateOnly(parent, node)))
      predicateNodes.add(node)
    let expression: Ast | undefined
    if (node.type === 'JSXExpressionContainer') {
      if (!isJsx(parent) && !isChildProp(parent)) continue
      expression = unwrap(child(node, 'expression'))
    } else if (isPortalCall(node)) expression = unwrap(list(node, 'arguments')[0])
    if (!expression) continue
    const opening = parent && child(parent, 'openingElement')
    const moved = isPortalCall(node) || (opening && builtin(child(opening, 'name')) === 'Portal')
    for (const ref of semantics === 'jsx' ? renderUnits(expression, true) : [expression]) {
      const binding = bindingOf(ref)
      if (!binding || parents.get(ref)?.callee === ref) continue
      append(childReferences, binding, ref)
      if (moved) movedReferences.add(ref)
      else if (ref === expression && isJsx(parent)) {
        directReferences.add(ref)
        if (child(node, 'expression') === ref) plainReferences.add(ref)
      }
    }
  }
  const linked = new Map<Ast, Ast>()
  const otherDestination = new Map<Ast, SourceRange>()
  const useByInitializer = new Map<Ast, Ast>()
  const recursiveReferences = new Set<Ast>()
  const inAstroTemplate = (node: Ast): boolean => {
    let current: Ast | undefined = node
    while (current && current.type !== 'AstroFragment') {
      if (current.astroPartialContext || current.astroUnverified) return false
      current = parents.get(current)
    }
    return Boolean(current)
  }
  const prefer = (uses: Ast[], matches: (ref: Ast) => boolean) => {
    if (uses.length === 1) return uses
    const preferred = uses.filter(matches)
    return preferred.length ? preferred : uses
  }
  for (const [binding, refs] of childReferences) {
    // Only a child callback supplies a parent for its local return values.
    const fn = scopes.get(binding)?.fn
    const uses = fn && childCallbacks.has(fn) ? prefer(refs, (ref) => !predicateNodes.has(ref)) : refs
    const inPlace = uses.filter((ref) => !movedReferences.has(ref))
    const direct = prefer(inPlace.length ? inPlace : uses, (ref) => directReferences.has(ref))
    const references = prefer(direct, (ref) => plainReferences.has(ref))
    const declaration = parents.get(binding)
    const initializer = unwrap(child(binding, 'init'))
    if (
      declaration?.kind !== 'const' ||
      list(declaration, 'declarations').length !== 1 ||
      references.length !== 1 ||
      !initializer ||
      (!isJsx(initializer) && !(semantics === 'jsx' && isFunction(initializer))) ||
      (semantics === 'astro' && (!inAstroTemplate(initializer) || scopes.get(binding) !== scopes.get(references[0])))
    )
      continue
    const name = child(binding, 'id')?.name
    if (!name || mutatedBindings.has(binding)) continue
    // A direct child has priority, but it cannot provide a Block at a portal destination.
    const moved = uses.find((ref) => movedReferences.has(ref))
    if (moved && inPlace.length) otherDestination.set(references[0], range(moved))
    useByInitializer.set(initializer, references[0])
  }
  // A nested helper can itself be recursive. Follow the enclosing initializer
  // in the declaration scope so that the helper cannot hide an outer cycle.
  const visited = new Set<Ast>()
  for (const init of useByInitializer.keys()) {
    if (visited.has(init)) continue
    const path: Ast[] = []
    let current: Ast | undefined = init
    while (current && !visited.has(current)) {
      visited.add(current)
      path.push(current)
      const scope = scopes.get(parents.get(current)!)
      current = parents.get(useByInitializer.get(current)!)
      while (current && (!useByInitializer.has(current) || scopes.get(parents.get(current)!) !== scope))
        current = parents.get(current)
    }
    const cycle = current ? path.indexOf(current) : -1
    if (cycle >= 0) for (const member of path.splice(cycle)) recursiveReferences.add(useByInitializer.get(member)!)
    for (const member of path) linked.set(useByInitializer.get(member)!, member)
  }
  const linkedInitializers = new Set(linked.values())
  // A local value can be both a wrapped child and a bare result of the callback.
  const shared = new Map<Ast, MarkupElement[] | undefined>()
  for (const ref of all) {
    const binding = bindingOf(ref)
    if (!binding || linked.has(ref)) continue
    const init = unwrap(child(binding, 'init'))
    if (!init || !isJsx(init) || !linkedInitializers.has(init)) continue
    const fn = scopes.get(binding)?.fn
    if (!fn) continue
    let item = ref
    while (item !== fn) {
      const parent = parents.get(item)
      if (!parent || predicateOnly(parent, item) || isPortalCall(parent)) break
      if (
        parent.id === item ||
        (parent.object === item && unwrap(item) === ref) ||
        (!parent.computed && (parent.property === item || parent.key === item))
      )
        break
      if (parent.type === 'JSXSpreadAttribute' || (parent.type === 'JSXAttribute' && !isChildProp(parent))) break
      if (parent.type === 'JSXElement') {
        const name = child(child(parent, 'openingElement')!, 'name')
        const control = builtin(name)
        if (control ? !transparent.has(control) : !componentName(name)) break
      }
      item = parent
    }
    if (item === fn) shared.set(init, undefined)
  }
  const withGuard = (nodes: MarkupElement[], guard: Guard): MarkupElement[] =>
    nodes.flatMap((node) => {
      const combined = combineGuards(node.guard ?? {}, guard)
      return combined ? [{ ...node, guard: combined }] : []
    })
  // Single roots from separate returns of one function are mutually exclusive.
  const soleReturn = new WeakMap<MarkupElement, Ast>()
  const coexist = (roots: MarkupElement[]): boolean =>
    roots.some((left, a) => {
      const fn = soleReturn.get(left)
      return roots
        .slice(a + 1)
        .some((right) => (!fn || fn !== soleReturn.get(right)) && combineGuards(left.guard ?? {}, right.guard ?? {}))
    })
  const portal = (node: Ast, children: MarkupElement[], rootRule: boolean): MarkupElement => ({
    tag: 'portal',
    portal: true,
    classes: [],
    attributes: [],
    children,
    range: range(node),
    openRange: range(node),
    rootRule
  })
  const independentFunctions = new Set<Ast>()
  const predicates = new Set<Ast>()
  const skippedNodes = new Set<Ast>()
  const handled = (node: Ast) => skippedNodes.has(node) || builtNodes.has(node) || linkedInitializers.has(node)
  const buildLocal = (node: Ast, rootRule: boolean, depth: number, namespace: string): MarkupElement[] => {
    if (!shared.has(node)) return buildExpression(node, rootRule, depth, namespace)
    let roots = shared.get(node)
    if (!roots) shared.set(node, (roots = buildExpression(node, rootRule, depth, namespace)))
    return roots.map((root) => ({ ...root }))
  }
  const buildExpression = (
    expression: Ast | undefined,
    rootRule: boolean,
    depth: number,
    namespace = 'http://www.w3.org/1999/xhtml'
  ): MarkupElement[] => {
    if (!expression || builtNodes.has(expression) || independentFunctions.has(expression)) return []
    if (expression.astroUnverified) return []
    if (depth > 256) {
      document.issues.push({
        code: 'MAX_DEPTH_EXCEEDED',
        message: 'Source expression traversal exceeded the implementation safety limit of 256.',
        baseClass: '',
        path: [],
        range: range(expression)
      })
      return []
    }
    if (expression.type === 'JSXEmptyExpression') return []
    const initializer = linked.get(expression)
    if (initializer) {
      const roots = buildLocal(initializer, rootRule, depth + 1, namespace)
      const destination = otherDestination.get(expression)
      if (destination) for (const root of roots) root.relationUnknown = destination
      // A named renderer is checked like an independent function until a Block encloses it.
      if (isFunction(initializer)) for (const root of roots) root.ancestryUnknown = false
      return roots
    }
    if (semantics === 'jsx' && isFunction(expression)) {
      builtNodes.add(expression)
      const values = returnValues(expression)
      const rendered = values.flatMap((value, i) => {
        const roots = buildExpression(value, rootRule, depth + 1, namespace)
        if (values.length < 2) return roots
        const guard: Guard = {}
        for (let j = 0; j <= i; j++) guard['return@' + range(values[j])[0]] = j === i
        const guarded = withGuard(roots, guard)
        if (guarded.length === 1) soleReturn.set(guarded[0], expression)
        return guarded
      })
      // Return expressions own their guards and child positions. Collect the
      // remaining outermost JSX once, including defaults and nested closures.
      const [start, end] = subtree.get(expression)!
      for (let i = start + 1; i < end; i++) {
        const unit = all[i]
        if (handled(unit)) {
          if (shared.has(unit) && linkedInitializers.has(unit))
            rendered.push(...buildLocal(unit, false, depth + 1, namespace))
          i = subtree.get(unit)![1] - 1
          continue
        }
        // Skip complete subtrees: attributes and secondary portal arguments
        // are detached by the outer source walk, never by their caller.
        if (predicateOnly(parents.get(unit)!, unit)) predicates.add(unit)
        else if (isJsx(unit) || isPortalCall(unit)) rendered.push(...buildExpression(unit, false, depth + 1, namespace))
        else continue
        i = subtree.get(unit)![1] - 1
      }
      return rendered
    }
    if (isPortalCall(expression)) {
      hasPortals = true
      builtNodes.add(expression)
      return [portal(expression, buildExpression(list(expression, 'arguments')[0], rootRule, depth + 1), rootRule)]
    }
    if (isJsx(expression)) return build(expression, rootRule, depth, namespace)
    if (expression.type === 'ConditionalExpression' || expression.type === 'LogicalExpression') {
      // Predicate-only JSX is checked separately, never emitted as a returned child.
      const predicate = expression.test ?? (expression.operator === '&&' ? expression.left : undefined)
      if (predicate && semantics === 'jsx') predicates.add(predicate as Ast)
      const pending = new Set([expression.consequent, expression.alternate, expression.left, expression.right])
      const branches = evaluateBranches<MarkupElement>(expression, expressionContext(expression), (value) => {
        pending.delete(value)
        return value === predicate ? [] : buildExpression(value as Ast, rootRule, depth + 1, namespace)
      })
      // The declaration is still live when only its child reference was pruned.
      if (branches && semantics === 'jsx')
        for (const branch of pending) {
          if (!branch || branch === predicate) continue
          const [start, end] = subtree.get(branch as Ast)!
          for (let i = start; i < end; i++) {
            skippedNodes.add(all[i])
            const init = linked.get(all[i])
            if (init) linkedInitializers.delete(init)
          }
        }
      if (branches) return branches
    }
    if (expression.type === 'ArrayExpression') {
      const values = list(expression, 'elements')
        .filter(Boolean)
        .flatMap((element) => buildExpression(element, rootRule, depth + 1, namespace))
      if (rootRule && semantics !== 'astro' && coexist(values))
        document.issues.push({
          code: 'MULTIPLE_ROOT_ELEMENTS',
          message: 'Root array contains multiple source elements.',
          baseClass: '',
          path: [],
          range: range(expression)
        })
      return values
    }
    if (wrappers.has(expression.type))
      return buildExpression(child(expression, 'expression'), rootRule, depth + 1, namespace)
    const descendants =
      expression.type === 'Identifier'
        ? []
        : renderUnits(expression).filter((item) => item.type !== 'Identifier' || linked.has(item))
    if (!descendants.length) document.outOfScope += 1
    return descendants.flatMap((node) => buildLocal(node, false, depth + 1, namespace))
  }
  const build = (
    node: Ast,
    rootRule: boolean,
    depth: number,
    inheritedNamespace = 'http://www.w3.org/1999/xhtml'
  ): MarkupElement[] => {
    builtNodes.add(node)
    if (node.astroUnverified) return []
    if (depth > 256) {
      document.issues.push({
        code: 'MAX_DEPTH_EXCEEDED',
        message: 'Source traversal exceeded the implementation safety limit of 256 nested elements.',
        baseClass: '',
        path: [],
        range: range(node)
      })
      return []
    }
    if (node.astroPartialContext) {
      uncertainAstroTree = true
      const opening = child(node, 'openingElement'),
        name = opening && child(opening, 'name')
      const namespace = markupNamespace(String(name?.name ?? ''), inheritedNamespace)
      const childNamespace =
        String(name?.name ?? '').toLowerCase() === 'annotation-xml'
          ? 'unknown'
          : markupChildNamespace(namespace, String(name?.name ?? ''), [])
      const verified = list(node, 'children').flatMap((item) =>
        isJsx(item)
          ? build(item, false, depth + 1, childNamespace)
          : item.type === 'JSXExpressionContainer'
            ? buildExpression(child(item, 'expression'), false, depth + 1, childNamespace)
            : []
      )
      for (const element of verified) {
        element.detached = true
        element.rootRule = false
        element.ancestryUnknown = true
      }
      return verified
    }
    const opening = child(node, 'openingElement')!
    const name = opening && child(opening, 'name')
    const fragmentAttributes = opening ? list(opening, 'attributes') : []
    const astroFragment =
      semantics === 'astro' &&
      name?.type === 'JSXIdentifier' &&
      name.name === 'Fragment' &&
      !lookup('Fragment', scopes.get(name)) &&
      fragmentAttributes.length <= 1 &&
      fragmentAttributes.every((attribute) => {
        const name = child(attribute, 'name'),
          value = child(attribute, 'value')
        return (
          attribute.type === 'JSXAttribute' &&
          name?.type === 'JSXIdentifier' &&
          name.name === 'slot' &&
          value &&
          ['StringLiteral', 'Literal'].includes(value.type) &&
          typeof value.value === 'string'
        )
      })
    if (node.type === 'JSXFragment' || node.type === 'AstroFragment' || astroFragment) {
      const roots = list(node, 'children').flatMap((item) =>
        item.type === 'JSXExpressionContainer'
          ? buildExpression(child(item, 'expression'), rootRule, depth + 1, inheritedNamespace)
          : isJsx(item)
            ? build(item, rootRule, depth + 1, inheritedNamespace)
            : []
      )
      if (rootRule && mode === 'root' && semantics !== 'astro' && coexist(roots))
        document.issues.push({
          code: 'MULTIPLE_ROOT_ELEMENTS',
          message: 'Root Fragment contains multiple coexisting source elements.',
          baseClass: '',
          path: [],
          range: range(node)
        })
      return roots
    }
    const control = builtin(name)
    const props = new Map<string, Ast>()
    const dynamic = control === 'Dynamic'
    let tag = typeof name?.name === 'string' ? name.name : source.slice(...range(name ?? opening))
    const component = !dynamic && componentName(name, tag)
    // A spread that provably contributes no props equals an omitted spread.
    // Astro native spreadAttributes selects its default object only for undefined.
    const attributeNodes = list(opening, 'attributes').filter((attribute) => {
      if (attribute.type !== 'JSXSpreadAttribute') return true
      const argument = child(attribute, 'argument')
      if (argument?.type === 'Identifier' && argument.name === 'undefined')
        return !expressionContext(attribute).isUnbound?.('undefined')
      const isNull = argument?.type === 'NullLiteral' || (argument?.type === 'Literal' && argument.value === null)
      return !(isNull && (semantics !== 'astro' || component))
    })
    let namespace = markupNamespace(String(tag), inheritedNamespace)
    let overwrittenFallback: SourceRange | undefined
    const attributes: MarkupAttribute[] = []
    const nativeAttributeStarts = new Map<MarkupAttribute, number>()
    let classes: ClassAlternative[] = [{ tokens: [], guard: {} }]
    let explicitChildren: Ast | undefined
    let unknownSpreads = 0
    let unknownInputType: SourceRange | undefined
    const write = (attribute: Ast, folded = false) => {
      const nameNode = child(attribute, 'name')
      const attrName =
        nameNode?.type === 'JSXNamespacedName'
          ? `${child(nameNode, 'namespace')?.name}:${child(nameNode, 'name')?.name}`
          : nameNode?.name
      const value = child(attribute, 'value')
      const literalRange = (literal: Ast): SourceRange => {
        const [start, end] = range(literal)
        return semantics === 'astro' && !['"', "'"].includes(source[start]) ? [start, end] : [start + 1, end - 1]
      }
      if (!attrName) return
      if (control) props.set(attrName, unwrap(value && (child(value, 'expression') ?? value)) ?? attribute)
      if (attrName === 'type') unknownInputType = undefined
      if (attrName === 'children') explicitChildren = child(value ?? attribute, 'expression') ?? value
      if (control && !dynamic) return
      const isList =
        semantics === 'astro' && (component ? attrName === 'class:list' : attribute.astroClassList === true)
      if ((!solid && attrName === 'className') || attrName === 'class' || isList) {
        const expression = value && (child(value, 'expression') ?? value)
        const originalContext = expressionContext(expression ?? attribute)
        const hasSpread =
          semantics === 'astro'
            ? Boolean(astro?.transfers.length)
            : attributeNodes.some((item) => item.type === 'JSXSpreadAttribute')
        const context = hasSpread ? { ...originalContext, inertClassExtra: undefined } : originalContext
        let literal: ClassAlternative[] | undefined
        if (!value) literal = [{ tokens: [], guard: {}, unresolved: range(attribute) }]
        else if (['StringLiteral', 'Literal'].includes(value.type) && typeof value.value === 'string')
          literal = [
            {
              tokens: htmlClassTokens(source.slice(...literalRange(value)), literalRange(value)[0]),
              guard: {}
            }
          ]
        classes = composeClassAlternatives(
          classes,
          context,
          (prefix) => {
            const evaluated =
              literal ?? evaluateClassExpression(expression, context, isList ? 'list' : classMode, 0, prefix)
            if (semantics !== 'astro' || component || isList || folded || literal) return evaluated
            const scalar = evaluateAttributeExpression(expression, context)
            return evaluated.flatMap((value) =>
              scalar.flatMap((output) => {
                const guard = combineGuards(value.guard, output.guard)
                return guard
                  ? [
                      {
                        ...value,
                        guard,
                        ...(!value.tokens.length && !value.unresolved && output.value !== undefined
                          ? { tokens: htmlClassTokens(output.value, output.range[0]) }
                          : {})
                      }
                    ]
                  : []
              })
            )
          },
          semantics === 'astro',
          !hasSpread
        )
      } else if (value && typeof value.value === 'string')
        attributes.push({
          name: attrName,
          value: value.value,
          range: range(attribute),
          valueRange: literalRange(value)
        })
      else if (value)
        attributes.push({
          name: attrName,
          value: '',
          range: range(attribute),
          valueRange: range(value),
          alternatives: evaluateAttributeExpression(
            child(value, 'expression') ?? value,
            expressionContext(child(value, 'expression') ?? value)
          )
        })
      else attributes.push({ name: attrName, value: '', range: range(attribute), valueRange: range(attribute) })
    }
    const astro =
      semantics === 'astro'
        ? astroAttributes(attributeNodes, component, namespace === 'http://www.w3.org/1999/xhtml')
        : undefined
    for (const attribute of astro?.attributes ?? attributeNodes) {
      if (attribute.type !== 'JSXSpreadAttribute') {
        if (
          astro &&
          (astroAttributeName(child(attribute, 'name')) === 'class' ||
            (component
              ? astroAttributeName(child(attribute, 'name')) === 'class:list'
              : attribute.astroClassList === true))
        )
          continue
        const before = attributes.length
        write(attribute)
        if (astro && !component)
          for (const value of attributes.slice(before))
            nativeAttributeStarts.set(
              value,
              typeof attribute.astroEmissionStart === 'number' ? attribute.astroEmissionStart : range(attribute)[0]
            )
        continue
      }
      const argument = child(attribute, 'argument')
      if (
        argument?.type === 'ObjectExpression' &&
        list(argument, 'properties').every(
          (property) =>
            ['ObjectProperty', 'Property'].includes(property.type) &&
            !property.computed &&
            !property.method &&
            (!property.kind || property.kind === 'init')
        )
      ) {
        for (const property of list(argument, 'properties')) {
          const key = child(property, 'key')
          const name = key?.name ?? key?.value
          const value = child(property, 'value')
          if (control && typeof name === 'string' && value) props.set(name, unwrap(value)!)
          if (control && !dynamic) {
            if (name === 'children') explicitChildren = value
            continue
          }
          if ((!solid && name === 'className') || name === 'class')
            classes = composeClassAlternatives(
              classes,
              expressionContext(value ?? attribute),
              () => evaluateClassExpression(value, expressionContext(value ?? attribute), classMode),
              false
            )
          else if (typeof name === 'string' && value) {
            if (name === 'type') unknownInputType = undefined
            if (name === 'children') explicitChildren = value
            attributes.push({
              name,
              value: '',
              range: range(property),
              valueRange: range(value),
              alternatives: evaluateAttributeExpression(value, expressionContext(attribute))
            })
          }
        }
      } else {
        if (props.has('fallback')) overwrittenFallback = range(attribute)
        props.clear()
        unknownSpreads += 1
        const transfer = range(attribute)
        unknownInputType = unknownInputType ? [unknownInputType[0], transfer[1]] : transfer
        document.outOfScope += 1
        for (const value of attributes) value.overwrittenBy = range(attribute)
        classes = classes.map((value) => ({ ...value, ownerUnknown: true, unresolved: range(attribute) }))
        // An unknown spread may preserve the earlier child. A later explicit
        // children prop or nested content still replaces it unconditionally.
        if (astro) explicitChildren = undefined
      }
    }
    if (astro) {
      if (component) {
        if (astro.ordinary) write(astro.ordinary)
        if (astro.listPrefix) write(astro.listPrefix)
        if (astro.list) write(astro.list)
      } else {
        const classAttributes = astro.attributes.filter(
          (attribute) => astroAttributeName(child(attribute, 'name')) === 'class' || attribute.astroClassList === true
        )
        const events = [
          ...classAttributes.map((attribute) => ({
            start:
              typeof attribute.astroEmissionStart === 'number' ? attribute.astroEmissionStart : range(attribute)[0],
            attribute
          })),
          ...astro.transfers.map((transfer) => ({ start: transfer[0], transfer }))
        ].sort((a, b) => a.start - b.start)
        let pending: Guard[] = [{}]
        const selected: ClassAlternative[] = []
        for (const event of events) {
          if (!pending.length) break
          if ('transfer' in event) {
            selected.push(
              ...pending.map((guard) => ({ tokens: [], guard, ownerUnknown: true, unresolved: event.transfer }))
            )
            pending = []
            break
          }
          const attribute = event.attribute
          const isList = attribute.astroClassList === true
          const ordinary = isList ? child(attribute, 'astroDirectOrdinary') : undefined
          classes = [{ tokens: [], guard: {} }]
          if (ordinary) write(ordinary, true)
          write(attribute, isList)
          const candidates = classes
          const expressionOf = (item: Ast) => {
            const value = child(item, 'value')
            return value && (child(value, 'expression') ?? value)
          }
          let emission: AttributeAlternative[] | undefined
          const next: Guard[] = []
          for (const candidate of candidates) {
            const values: AttributeAlternative[] = candidate.tokens.length
              ? [{ value: ' ', range: range(attribute), guard: {} }]
              : (emission ??= (() => {
                  const expression = expressionOf(attribute),
                    context = expressionContext(expression ?? attribute)
                  const values = isList
                    ? astroListEmission(expression, context)
                    : evaluateAttributeExpression(expression, context)
                  if (!ordinary) return values
                  const prefix = expressionOf(ordinary),
                    prefixContext = expressionContext(prefix ?? ordinary)
                  const combined: AttributeAlternative[] = []
                  for (const left of astroListEmission(prefix, prefixContext))
                    for (const right of values) {
                      const guard = combineGuards(left.guard, right.guard)
                      if (!guard) continue
                      const value = left.value ?? right.value
                      combined.push({
                        range: range(attribute),
                        guard,
                        ...(value === undefined ? { unresolved: left.unresolved || right.unresolved } : { value })
                      })
                      if (combined.length > 256) return [{ range: range(attribute), guard: {}, unresolved: true }]
                    }
                  return combined
                })())
            for (const parent of pending)
              for (const value of values) {
                const own = combineGuards(candidate.guard, value.guard),
                  guard = own && combineGuards(parent, own)
                if (!guard) continue
                if (value.unresolved)
                  selected.push({
                    ...candidate,
                    guard,
                    ownerUnknown: true,
                    unresolved: candidate.unresolved ?? value.range
                  })
                else if (value.value !== undefined) selected.push({ ...candidate, guard })
                else if (candidate.unresolved) selected.push({ ...candidate, guard })
                else next.push(guard)
              }
          }
          if (next.length + selected.length > 256) {
            selected.splice(0, selected.length, {
              tokens: [],
              guard: {},
              ownerUnknown: true,
              unresolved: range(attribute)
            })
            pending = []
            break
          }
          pending = next
        }
        classes = [...selected, ...pending.map((guard) => ({ tokens: [], guard }))]
        const inspected = new Set([
          ...classRules.policy.variant.dataKeys,
          classRules.policy.state.dataKey,
          ...classRules.policy.state.ariaKeys,
          ...(tag === 'input' &&
          namespace === 'http://www.w3.org/1999/xhtml' &&
          classRules.htmlLint.classlessTagCheck &&
          !classRules.htmlLint.classlessTagAllowlist.has('input') &&
          classes.some((value) => !value.tokens.length && !value.unresolved && !value.ownerUnknown)
            ? ['type']
            : [])
        ])
        const first = new Map<string, MarkupAttribute[]>()
        for (const attribute of attributes) {
          const group = first.get(attribute.name)
          if (!group) first.set(attribute.name, [attribute])
          else if (inspected.has(attribute.name)) group.push(attribute)
        }
        attributes.splice(
          0,
          attributes.length,
          ...[...first.values()].map((group) => {
            if (!inspected.has(group[0].name)) return group[0]
            const events = [
              ...group.map((attribute) => ({
                start: nativeAttributeStarts.get(attribute) ?? attribute.range[0],
                values: (
                  attribute.alternatives ?? [{ value: attribute.value, range: attribute.valueRange, guard: {} }]
                ).map((value) => ({ ...value, attributeRange: attribute.range }))
              })),
              ...astro.transfers.map((transfer) => ({
                start: transfer[0],
                values: [{ range: transfer, guard: {}, unresolved: true, overwrittenBy: transfer }]
              }))
            ].sort((a, b) => a.start - b.start)
            return { ...group[0], alternatives: firstAstroEmission(events.map((event) => event.values)) }
          })
        )
      }
      document.outOfScope += astro.transfers.length
      unknownSpreads = astro.transfers.length
      if (component) {
        if (astro.transfers.length) classes = classes.map((alternative) => ({ ...alternative, ownerUnknown: true }))
        for (const attribute of attributes) {
          const transfer = astro.transfers.find((transfer) => transfer[0] > attribute.range[0])
          if (transfer) attribute.overwrittenBy = transfer
        }
      }
    }
    if (dynamic) {
      const target = props.get('component')
      const staticTag =
        target &&
        (['StringLiteral', 'Literal'].includes(target.type)
          ? target.value
          : target.type === 'TemplateLiteral' && !target.expressions?.length
            ? target.quasis?.[0].value.cooked
            : undefined)
      tag = typeof staticTag === 'string' ? staticTag : ''
      namespace = markupNamespace(tag, inheritedNamespace)
    }
    if (
      !astro &&
      !component &&
      tag === 'input' &&
      unknownInputType &&
      namespace === 'http://www.w3.org/1999/xhtml' &&
      classRules.htmlLint.classlessTagCheck &&
      !classRules.htmlLint.classlessTagAllowlist.has('input') &&
      classes.some((value) => !value.tokens.length && !value.unresolved && !value.ownerUnknown)
    )
      attributes.push({
        name: 'type',
        value: '',
        range: unknownInputType,
        valueRange: unknownInputType,
        alternatives: [
          { range: unknownInputType, guard: {}, unresolved: true, winnerUnknown: true, overwrittenBy: unknownInputType }
        ]
      })
    if (component && unknownSpreads === 0 && classes.some((value) => value.unresolved && value.jsxList !== 'solid'))
      document.outOfScope += 1
    const sourceChildren = list(node, 'children')
    const childNamespace = markupChildNamespace(namespace, String(tag), attributes)
    const hasNestedChildren = sourceChildren.some(
      (item) => item.type !== 'JSXText' || Boolean(item.value?.toString().trim())
    )
    const inputs =
      (!component || !astro) && explicitChildren && !hasNestedChildren
        ? [explicitChildren]
        : sourceChildren
            .flatMap((item) =>
              isJsx(item) ? [item] : item.type === 'JSXExpressionContainer' ? [child(item, 'expression')!] : []
            )
            .filter(Boolean)
    const nested = (item: Ast) => buildExpression(item, false, depth + 1, childNamespace)
    const unresolvedRelation = (message: string, at: Ast = opening) => {
      document.issues.push({
        code: 'SOURCE_RELATION_UNRESOLVED',
        kind: 'unresolved',
        message,
        baseClass: '',
        path: [],
        range: range(at)
      })
    }
    if (control === 'Portal') {
      hasPortals = true
      return [
        portal(
          node,
          inputs.flatMap((item) => buildExpression(item, rootRule, depth + 1)),
          rootRule
        )
      ]
    }
    if (control && transparent.has(control)) {
      const fallback = fallbackControls.has(control) ? props.get('fallback') : undefined
      if (overwrittenFallback && !fallback)
        document.issues.push({
          code: 'SOURCE_RELATION_UNRESOLVED',
          kind: 'unresolved',
          message: 'A spread may replace the fallback branch.',
          baseClass: '',
          path: [],
          range: overwrittenFallback
        })
      const render = (item: Ast) => {
        const value = unwrap(item)
        const fn = value && (linked.get(value) ?? value)
        if (fn && isFunction(fn)) {
          const keyed = props.get('keyed')
          const getter =
            unknownSpreads && !keyed
              ? undefined
              : control === 'For'
                ? !keyed || keyed.type === 'JSXAttribute' || keyed.value === true
                  ? 1
                  : keyed.value === false
                    ? 0
                    : undefined
                : ['Match', 'Show'].includes(control) && (!keyed || keyed.value === false)
                  ? 0
                  : undefined
          const params = list(fn, 'params')
          if (getter !== undefined && params[getter]?.type === 'Identifier') accessors.add(params[getter])
          if (control === 'For' && keyed && isFunction(keyed))
            for (const param of params.slice(0, 2)) if (param.type === 'Identifier') accessors.add(param)
        }
        const result = buildExpression(item, rootRule, depth + 1, inheritedNamespace)
        if (!result.length && control === 'For' && fn?.type === 'Identifier' && !recursiveReferences.has(fn))
          unresolvedRelation('Cannot resolve the renderer of this For.', item)
        return result
      }
      const guarded = (values: MarkupElement[], conditions: Guard[]) =>
        conditions.flatMap((guard) => withGuard(values, guard))
      const test = (expr: Ast | undefined, at: Ast) =>
        expr
          ? conditionBranches(expr, expressionContext(expr))
          : [true, false].map((when) => ({ when, guard: { ['branch@' + range(at)[0]]: when } }))
      const values: MarkupElement[] = []
      let remaining: Guard[] = [{}]
      if (control === 'Switch') {
        for (const item of inputs) {
          const rendered = render(item)
          const branches = test(matchConditions.get(item), item)
          const next: Guard[] = []
          const active: Guard[] = []
          for (const previous of remaining)
            for (const branch of branches) {
              const guard = combineGuards(previous, branch.guard)
              if (guard) (branch.when ? active : next).push(guard)
            }
          if (next.length + active.length > 256) {
            unresolvedRelation('Switch conditions exceed the branch limit.', item)
            return values
          }
          values.push(...guarded(rendered, active))
          remaining = next
        }
      } else {
        const when = ['Show', 'Match'].includes(control) ? props.get('when') : undefined
        // The enclosing Switch applies each Match once in first-match order.
        const outer = parents.get(node)
        const grouped =
          control === 'Match' &&
          outer?.type === 'JSXElement' &&
          builtin(child(child(outer, 'openingElement')!, 'name')) === 'Switch'
        if (grouped && when) matchConditions.set(node, when)
        const branches = !grouped && (when || fallback) ? test(when, node) : [{ when: true, guard: {} }]
        values.push(
          ...guarded(
            inputs.flatMap(render),
            branches.filter((b) => b.when).map((b) => b.guard)
          )
        )
        remaining = branches.filter((b) => !b.when).map((b) => b.guard)
      }
      if (fallback)
        values.push(...guarded(buildExpression(fallback, rootRule, depth + 1, inheritedNamespace), remaining))
      if (rootRule && inputs.length > 1 && coexist(values))
        document.issues.push({
          code: 'MULTIPLE_ROOT_ELEMENTS',
          message: 'Control component has multiple coexisting source roots.',
          baseClass: '',
          path: [],
          range: range(node)
        })
      return values
    }
    const unknownDynamic = dynamic && !tag && !props.has('class')
    if (unknownDynamic) {
      unresolvedRelation('Dynamic needs a static tag or a class to establish the source hierarchy.')
      tag = 'Dynamic'
    }
    const children = inputs.flatMap(nested)
    return [
      {
        tag,
        range: range(node),
        openRange: range(opening),
        classes,
        attributes,
        children,
        component: component || unknownDynamic,
        rootRule,
        ...(semantics === 'astro' ? { namespace } : {})
      }
    ]
  }
  const candidates = new Map<Ast, { node: Ast; detached: boolean; rootRule: boolean; returned: boolean }>()
  for (const node of all) {
    if ((!isJsx(node) && !isPortalCall(node)) || linkedInitializers.has(node)) continue
    if (semantics === 'astro' && node.type !== 'AstroFragment') {
      let template = parents.get(node)
      while (template && template.type !== 'AstroFragment' && !template.astroUnverified)
        template = parents.get(template)
      if (template?.astroUnverified) continue
      if (!template) continue
    }
    let parent = parents.get(node)
    let ancestor = node
    let detached = false
    while (parent) {
      if (isPortalCall(parent)) {
        detached = list(parent, 'arguments')[0] !== ancestor
        break
      }
      if (parent.type === 'JSXAttribute' || parent.type === 'JSXSpreadAttribute') detached = true
      if (isJsx(parent) || (isFunction(parent) && linkedInitializers.has(parent))) break
      ancestor = parent
      parent = parents.get(parent)
    }
    if (parent && !detached) continue
    let candidate = node
    parent = parents.get(candidate)
    while (
      parent &&
      (wrappers.has(parent.type) ||
        ['ConditionalExpression', 'LogicalExpression', 'ArrayExpression'].includes(parent.type))
    ) {
      candidate = parent
      parent = parents.get(parent)
    }
    if (candidates.has(candidate)) continue
    const fn = scopes.get(candidate)?.fn
    const callback = fn && parents.get(fn)?.type === 'CallExpression'
    const returned = Boolean(
      !detached &&
      !callback &&
      (parent?.type === 'ReturnStatement' ||
        (parent?.type === 'ArrowFunctionExpression' && child(parent, 'body') === candidate))
    )
    candidates.set(candidate, {
      node,
      detached,
      returned,
      rootRule: mode === 'root' && (returned || (!fn && parent?.type === 'ExpressionStatement'))
    })
  }
  // Independent expressions belong to their enclosing unit. A linked
  // initializer belongs to the unit containing its use, not its declaration.
  const children = new Map<Ast, Ast[]>()
  const ready: Ast[] = []
  const stack: Ast[] = []
  for (const node of all) {
    const start = subtree.get(node)![0]
    while (stack.length && subtree.get(stack[stack.length - 1])![1] <= start) stack.pop()
    const unit = linked.get(node) ?? (candidates.has(node) ? node : undefined)
    if (unit) {
      const owner = stack.at(-1)
      if (owner) {
        append(children, owner, unit)
        // A local assignment cannot supply a root for a nested method.
        const outer = candidates.get(owner)
        const fn = scopes.get(node)?.fn
        if (outer && !outer.returned && !outer.detached && fn && candidates.get(node)?.returned)
          independentFunctions.add(fn)
      } else ready.push(unit)
    }
    if (candidates.has(node) || linkedInitializers.has(node)) stack.push(node)
  }
  const output = new Map<Ast, MarkupElement[]>()
  const inspect = (unit: Ast) => {
    const entry = candidates.get(unit)
    const node = entry?.node ?? unit
    if (builtNodes.has(node) || skippedNodes.has(node)) return
    const renderer = isFunction(unit) && useByInitializer.has(unit)
    const roots = buildExpression(unit, entry?.rootRule ?? (renderer && mode === 'root'), 0)
    const declaration = parents.get(node)
    for (const element of roots) {
      if (!entry?.returned && !renderer) element.ancestryUnknown ??= true
      if (entry && !entry.detached && declaration && childReferences.has(declaration))
        element.relationUnknown = range(node)
      if (!entry || entry.detached) {
        element.detached = true
        document.outOfScope++
      }
    }
    output.set(unit, roots)
  }
  // Only unclaimed units need independent inspection. Release their children
  // even when the enclosing unit was already rendered at a use site.
  for (const unit of ready) {
    inspect(unit)
    for (const predicate of predicates) inspect(predicate)
    predicates.clear()
    for (const nested of children.get(unit) ?? []) ready.push(nested)
  }
  for (const unit of [...output.keys()].sort((a, b) => range(a)[0] - range(b)[0]))
    document.roots.push(...output.get(unit)!)
  if (hasPortals) separatePortalRoots(document)
  if (semantics === 'astro') {
    document.checkRootCount = !uncertainAstroTree
    for (const element of document.roots) {
      if (element.detached) continue
      element.rootRule = mode === 'root'
      element.ancestryUnknown = undefined
      element.relationUnknown = undefined
    }
  }
  applyMarkupNamespaces(document.roots)
  return document
}
