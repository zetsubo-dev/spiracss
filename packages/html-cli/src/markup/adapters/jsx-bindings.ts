import { createMarkupRuleContext } from '../../generator-core'
import { isCall, unwrap, type ExpressionContext, type ExpressionNode } from '../expressions'
import { SourceIndex, type SourceRange } from '../source'
import { type MarkupConfig, type MarkupDocument } from '../types'

export type Ast = ExpressionNode & { [key: string]: unknown }
type Scope = {
  fn?: Ast
  id: string
  parent?: Scope
  bindings: Map<string, Ast>
  helpers: Set<Ast>
  varBoundary?: boolean
}
export const child = (node: Ast, key: string): Ast | undefined =>
  node[key] && typeof node[key] === 'object' && !Array.isArray(node[key]) ? (node[key] as Ast) : undefined
export const list = (node: Ast, key: string): Ast[] => (Array.isArray(node[key]) ? (node[key] as Ast[]) : [])
export const range = (node: Ast): SourceRange => [node.start ?? node.range?.[0] ?? 0, node.end ?? node.range?.[1] ?? 0]
export const isJsx = (node?: Ast) =>
  node?.type === 'JSXElement' || node?.type === 'JSXFragment' || node?.type === 'AstroFragment'
export const isFunction = (node: Ast) =>
  /^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression|ObjectMethod|ClassMethod|ClassPrivateMethod)$/.test(
    node.type
  )

export const transparent = new Set([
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
export const fallbackControls = new Set(['Show', 'Switch', 'For', 'Repeat', 'Loading', 'Errored'])
export type JsxContext = ReturnType<typeof createJsxContext>
export function createJsxContext(
  source: string,
  supplied: unknown,
  config: MarkupConfig,
  semantics: 'jsx' | 'astro' = 'jsx'
) {
  const solid = semantics === 'jsx' && config.jsx?.dialect === 'solid'
  const classMode: 'solid' | 'jsx' | 'scalar' = solid ? 'solid' : semantics === 'jsx' ? 'jsx' : 'scalar'
  const root = supplied as Ast
  if (!root || !['File', 'Program'].includes(root.type))
    throw Object.assign(new Error('Unsupported supplied JSX AST family.'), { code: 'PARSER_UNAVAILABLE' })
  const index = new SourceIndex(source)
  const classRules = createMarkupRuleContext(config)
  const document: MarkupDocument = { roots: [], issues: [], index, outOfScope: 0, checkRootCount: false }
  const scopes = new Map<Ast, Scope>()
  const parents = new Map<Ast, Ast>()
  // Only these sites need a second look after declarations and mutations are known.
  const declarations: Ast[] = []
  const childExpressions: Ast[] = []
  const jsxChildren = new Map<Ast, Ast[]>()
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
  const visit = (node: Ast, scope: Scope, parent?: Ast) => {
    // Leaf names need lexical lookup but cannot contain detached JSX.
    if (node.type === 'JSXIdentifier' || (node.type === 'Identifier' && !node.typeAnnotation && !node.decorators)) {
      if (scope !== top) scopes.set(node, scope)
      return
    }
    if (node.type === 'JSXClosingElement' || node.type === 'JSXText' || node.type === 'JSXEmptyExpression') return
    if (node.type === 'JSXAttribute') {
      const value = child(node, 'value')
      if (!value || value.type === 'StringLiteral' || value.type === 'Literal') return
    }
    if (parents.has(node) || (node === root && parent)) return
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
    if (scope !== top) scopes.set(node, scope)
    if (node.type === 'VariableDeclarator' || node.type === 'ReturnStatement') declarations.push(node)
    if (node.type === 'JSXExpressionContainer' && isJsx(parent)) childExpressions.push(node)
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
    for (const key of Object.keys(node)) {
      if (['parent', 'loc', 'range', 'tokens', 'comments', 'extra'].includes(key)) continue
      const value = node[key]
      const referenceScope =
        (key === 'key' && isFunction(node)) || (node.type === 'SwitchStatement' && key === 'discriminant')
          ? outerScope
          : scope
      if (Array.isArray(value)) {
        for (const item of value)
          if (item && typeof item === 'object' && typeof item.type === 'string')
            visit(item as Ast, referenceScope, node)
      } else if (value && typeof value === 'object' && typeof (value as Ast).type === 'string')
        visit(value as Ast, referenceScope, node)
    }
    if (parent && (isJsx(node) || jsxChildren.has(node))) {
      const siblings = jsxChildren.get(parent)
      if (siblings) siblings.push(node)
      else jsxChildren.set(parent, [node])
    }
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
    name = unwrap(name)
    if (!name || semantics !== 'jsx') return
    const member =
      name.type === 'JSXMemberExpression' ||
      name.type === 'MemberExpression' ||
      name.type === 'OptionalMemberExpression'
    const local = member ? unwrap(child(name, 'object')) : name
    if (!local?.name) return
    const binding = lookup(local.name, scopes.get(name) ?? top)?.binding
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
    if (!isCall(node)) return false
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
    node?.type === 'Identifier' && node.name ? lookup(node.name, scopes.get(node) ?? top)?.binding : undefined
  const inAstroTemplate = (node: Ast): boolean => {
    let current: Ast | undefined = node
    while (current && current.type !== 'AstroFragment') {
      if (current.astroPartialContext || current.astroUnverified) return false
      current = parents.get(current)
    }
    return Boolean(current)
  }
  for (const node of declarations) {
    if (node.type === 'ReturnStatement') {
      const fn = scopes.get(node)?.fn
      const result = child(node, 'argument')
      if (fn && result) append(returns, fn, result)
    }
    if (node.type === 'VariableDeclarator') {
      const id = child(node, 'id')
      const init = unwrap(child(node, 'init'))
      if (semantics === 'jsx' && parents.get(node)?.kind === 'const' && init && isCall(init) && id) {
        const ref = imported(child(init, 'callee'))
        if (ref?.module === 'solid-js') {
          if (id.type === 'Identifier' && (ref.name === 'createMemo' || ref.name === 'createDeferred'))
            accessors.add(node)
          if (id.type === 'ArrayPattern' && (ref.name === 'createSignal' || ref.name === 'createOptimistic')) {
            const getter = list(id, 'elements')[0]
            if (getter?.type === 'Identifier') accessors.add(getter)
          }
        }
      }
    }
  }
  const entries: Ast[] = []
  function collect(node: Ast) {
    if (isJsx(node) || isPortalCall(node)) {
      entries.push(node)
      return
    }
    for (const x of jsxChildren.get(node) ?? []) collect(x)
  }
  collect(root)
  const flags = { uncertainAstroTree: false }
  const importedHelpers = [...top.bindings.entries()].filter(([, binding]) => top.helpers.has(binding))
  const contextCache = new Map<Scope, ExpressionContext>()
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
        const callee = unwrap(call.callee)
        if (!isCall(call) || call.arguments?.length !== 0 || callee?.type !== 'Identifier' || !callee.name) return
        const binding = lookup(callee.name, scope)?.binding
        if (binding && accessors.has(binding) && !mutatedBindings.has(binding)) return 'accessor@' + range(binding)[0]
      },
      bindingKey: (name) => {
        const found = lookup(name, scope)
        return found ? `${found.scope.id}:${name}` : `unbound:${name}`
      },
      isUnbound: (name) => !lookup(name, scope),
      classifyBase: classRules.classify,
      inertClassExtra: classRules.inertClassExtra
    }
    contextCache.set(scope, context)
    return context
  }
  // 0.6.1 single-use same-scope `const x = <JSX/>` in direct JSX child position.
  const childIdRefs = new Map<Ast, Ast[]>()
  for (const node of childExpressions) {
    const expr = unwrap(child(node, 'expression'))
    if (expr?.type !== 'Identifier' || !expr.name) continue
    const b = bindingOf(expr)
    if (b) append(childIdRefs, b, node)
  }
  const linkedChildren = new Map<Ast, Ast>()
  for (const [b, refs] of childIdRefs) {
    const decl = parents.get(b)
    const init = unwrap(child(b, 'init'))
    if (
      decl?.kind === 'const' &&
      list(decl, 'declarations').length === 1 &&
      refs.length === 1 &&
      init &&
      isJsx(init) &&
      (semantics !== 'astro' || inAstroTemplate(init)) &&
      scopes.get(b) === scopes.get(refs[0]) &&
      !mutatedBindings.has(b)
    )
      linkedChildren.set(unwrap(child(refs[0], 'expression'))!, init)
  }
  const returnValues = (fn: Ast) => {
    const body = child(fn, 'body')
    return body && body.type !== 'BlockStatement' ? [body] : (returns.get(fn) ?? [])
  }
  const componentName = (name: Ast | undefined, tag?: string) =>
    name?.type === 'JSXMemberExpression' || /^[A-Z]/.test(tag ?? String(name?.name ?? ''))
  return {
    source,
    semantics,
    solid,
    classMode,
    index,
    classRules,
    document,
    scopeOf: (node: Ast) => scopes.get(node) ?? top,
    parents,
    entries,
    jsxChildren,
    lookup,
    builtin,
    isPortalCall,
    bindingOf,
    inAstroTemplate,
    expressionContext,
    returnValues,
    componentName,
    accessors,
    childIdRefs,
    linkedChildren,
    flags
  }
}
