import { selectedNode, literalValue, unwrap, combineGuards, conditionBranches } from '../expressions'
import { createBranchBudget, type SourceRange } from '../source'
import { HTML, markupNamespace, markupChildNamespace } from '../namespaces'
import type { Guard, MarkupElement, ChoiceArm } from '../types'
import { readJsxAttributes } from './jsx-attributes'
import {
  type Ast,
  type JsxContext,
  child,
  list,
  range,
  isJsx,
  isFunction,
  transparent,
  fallbackControls
} from './jsx-bindings'

export class DepthError extends Error {
  constructor(readonly range: SourceRange) {
    super('Source traversal exceeded the implementation safety limit of 256 nested elements.')
  }
}
export function checkDepth(node: Ast, depth: number) {
  if (depth > 256) throw new DepthError(range(node))
}
export const placement = (node: Ast, children: MarkupElement[], extra: Partial<MarkupElement>): MarkupElement => ({
  placement: true,
  implicit: true,
  tag: '',
  range: range(node),
  openRange: range(node),
  children,
  attributes: [],
  classes: [],
  ...extra
})
export function choice(node: Ast, arms: ChoiceArm[]) {
  if (!arms.length) return []
  const children = arms.length === 1 ? arms[0].children : [...new Set(arms.flatMap((a) => a.children))]
  return [placement(node, children, { arms })]
}
export function sequence(node: Ast, values: MarkupElement[], check: boolean) {
  return check && values.length > 1
    ? [
        placement(node, values, {
          sequence:
            node.type === 'ArrayExpression'
              ? 'Root array contains multiple source elements.'
              : node.type === 'JSXFragment'
                ? 'Root Fragment contains multiple coexisting source elements.'
                : 'Control component has multiple coexisting source roots.'
        })
      ]
    : values
}
const childExpressions = (item: Ast) => {
  const expression = item.type === 'JSXExpressionContainer' ? child(item, 'expression') : isJsx(item) ? item : undefined
  return expression && expression.type !== 'JSXEmptyExpression' ? [expression] : []
}
type Renderer = (node: Ast | undefined, root: boolean, depth: number, namespace?: string) => MarkupElement[]
type Attributes = ReturnType<typeof readJsxAttributes>
export function createElementBuilder(
  context: JsxContext,
  render: Renderer,
  detached: (node: Ast | undefined, depth: number, local: boolean) => MarkupElement[]
) {
  const { index, semantics, scopeOf, lookup, builtin, expressionContext, accessors, flags } = context
  const issue = (node: Ast, message: string, at = range(node)) =>
    placement(node, [], {
      issue: { code: 'SOURCE_RELATION_UNRESOLVED', kind: 'unresolved', message, baseClass: '', path: [], range: at }
    })
  function inputsFor(node: Ast, attrs: Attributes) {
    const items = list(node, 'children')
    const nested = items.some((item) => {
      if (item.type === 'JSXText') {
        const text = String(item.value ?? '')
        return semantics === 'jsx' ? /[^ \t\r\n]/.test(text) || (!!text && !/[\r\n]/.test(text)) : !!text.trim()
      }
      return item.type !== 'JSXExpressionContainer' || child(item, 'expression')?.type !== 'JSXEmptyExpression'
    })
    return (!attrs.component || semantics !== 'astro') && attrs.explicitChildren && !nested
      ? [attrs.explicitChildren]
      : items.flatMap(childExpressions)
  }
  function sideValues(attrs: Attributes, depth: number, control?: string) {
    const values: MarkupElement[] = []
    for (const { key, value } of attrs.side) {
      if (!isJsx(value) && !context.jsxChildren.has(value)) continue
      values.push(...detached(value, depth + 2, !!control && ['when', 'each', 'component'].includes(key)))
    }
    if (semantics === 'astro' && attrs.component) values.push(...detached(attrs.explicitChildren, depth + 2, false))
    return values
  }
  function register(control: string, attrs: Attributes, inputs: Ast[], opening: Ast) {
    const { props, unknownSpreads } = attrs
    for (const item of inputs) {
      const fn = selectedNode(item, expressionContext(item))
      if (!isFunction(fn)) continue
      const keyed = selectedNode(props.get('keyed'), expressionContext(opening))
      const keyValue = literalValue(keyed)
      const getter =
        unknownSpreads && !keyed
          ? undefined
          : control === 'For'
            ? !keyed || keyValue === true
              ? 1
              : keyValue === false
                ? 0
                : undefined
            : !keyed || keyValue === false
              ? 0
              : undefined
      const params = list(fn, 'params')
      if (getter !== undefined && params[getter]?.type === 'Identifier') accessors.add(params[getter])
      if (control === 'For' && keyed && isFunction(keyed))
        for (const param of params.slice(0, 2)) if (param.type === 'Identifier') accessors.add(param)
    }
  }
  const test = (expr: Ast | undefined, node: Ast) =>
    expr
      ? conditionBranches(expr, expressionContext(expr))
      : [true, false].map((when) => ({ when, guard: { ['branch@' + range(node)[0]]: when } }))
  function switchArms(
    node: Ast,
    inputs: Ast[],
    fallback: Ast | undefined,
    root: boolean,
    depth: number,
    namespace: string
  ) {
    const arms: ChoiceArm[] = []
    const add = (guards: Guard[], values: MarkupElement[]) => {
      if (values.length) for (const guard of guards) arms.push({ guard, children: values })
    }
    // Paths are relative to the common failure prefix. Only a straight-line
    // Match can extend that prefix across the rest of the entire Switch.
    function step(input: Ast, paths: Guard[], level: number, linear: boolean): Guard[] {
      if (!input || !paths.length) return paths
      const item = unwrap(input)
      checkDepth(item, level)
      if (item.type === 'ArrayExpression' || item.type === 'JSXFragment') {
        const children =
          item.type === 'ArrayExpression' ? list(item, 'elements') : list(item, 'children').flatMap(childExpressions)
        for (const x of children) paths = step(x, paths, level + 1, linear)
        return paths
      }
      if (item.type === 'SpreadElement') return step(item.argument!, paths, level + 1, linear)
      const head = child(item, 'openingElement')
      const attrs =
        head && builtin(child(head, 'name')) === 'Match'
          ? readJsxAttributes(context, head, 'Match', namespace)
          : undefined
      const expression = item.type === 'ConditionalExpression' || item.type === 'LogicalExpression'
      const predicate = expression ? (item.test ?? item.left) : attrs?.props.get('when')
      const budget = createBranchBudget(index, range(item), 'switch')
      if (expression && item.operator !== '||' && item.operator !== '??')
        add(paths, detached(predicate, level + 1, true))
      if (attrs) add(paths, sideValues(attrs, level, 'Match'))
      const branches = expression
        ? conditionBranches(predicate!, expressionContext(item), item.operator === '??')
        : test(predicate, item)
      const yes: Guard[] = [],
        no: Guard[] = []
      const failure =
        linear && attrs && branches.filter((b) => !b.when).length === 1
          ? branches.find((b) => !b.when)?.guard
          : undefined
      for (const path of paths)
        for (const b of branches) {
          budget.pair()
          const guard = combineGuards(path, b.guard, index)
          if (!guard) continue
          budget.emit(item)
          if (b.when) yes.push(guard)
          else no.push(failure ? path : guard)
        }
      if (expression) {
        if (item.operator === '||' || item.operator === '??')
          add(item.operator === '||' ? no : yes, detached(predicate, level + 1, true))
        const a = item.test ? item.consequent : item.operator === '||' ? item.left : item.right
        const b = item.test
          ? item.alternate
          : item.operator === '??'
            ? item.left
            : item.operator === '||'
              ? item.right
              : undefined
        const remaining = [...(a ? step(a, yes, level + 1, false) : yes), ...(b ? step(b, no, level + 1, false) : no)]
        const merge = createBranchBudget(index, range(item), 'switch-join')
        remaining.forEach(() => merge.emit(item))
        return remaining
      }
      if (yes.length) {
        if (attrs) {
          const inputs = inputsFor(item, attrs)
          register('Match', attrs, inputs, head!)
          add(
            yes,
            sequence(
              item,
              inputs.flatMap((x) => render(x, root, level + 1, namespace)),
              root
            )
          )
        } else add(yes, render(item, root, level, namespace))
      }
      if (failure) arms.push({ children: [], failDelta: failure })
      return no
    }
    let remaining: Guard[] = [{}]
    for (const item of inputs) {
      if (!remaining.length) break
      remaining = step(item, remaining, depth + 1, true)
    }
    if (fallback && remaining.length) add(remaining, render(fallback, root, depth + 1, namespace))
    return choice(node, arms)
  }
  return function build(node: Ast, rootRule: boolean, depth: number, inheritedNamespace = HTML): MarkupElement[] {
    if (node.astroPartialContext) {
      flags.uncertainAstroTree = true
      const opening = child(node, 'openingElement'),
        name = opening && child(opening, 'name')
      const tag = String(name?.name ?? '')
      const ns =
        tag.toLowerCase() === 'annotation-xml'
          ? 'unknown'
          : markupChildNamespace(markupNamespace(tag, inheritedNamespace), tag, [])
      const verified = list(node, 'children')
        .flatMap(childExpressions)
        .flatMap((x) => render(x, false, depth + 1, ns))
      return [placement(node, verified, { detached: true, ancestryUnknown: true, rootRule: false })]
    }
    const opening = child(node, 'openingElement')!
    const name = opening && child(opening, 'name')
    const fragmentAttributes = opening ? list(opening, 'attributes') : []
    const astroFragment =
      semantics === 'astro' &&
      name?.type === 'JSXIdentifier' &&
      name.name === 'Fragment' &&
      !lookup('Fragment', scopeOf(name)) &&
      fragmentAttributes.length <= 1 &&
      fragmentAttributes.every((attribute) => {
        const attrName = child(attribute, 'name'),
          value = child(attribute, 'value')
        return (
          attribute.type === 'JSXAttribute' &&
          attrName?.type === 'JSXIdentifier' &&
          attrName.name === 'slot' &&
          value &&
          ['StringLiteral', 'Literal'].includes(value.type) &&
          typeof value.value === 'string'
        )
      })
    const next = (x: Ast) => render(x, rootRule, depth + 1, inheritedNamespace)
    if (node.type === 'JSXFragment' || node.type === 'AstroFragment' || astroFragment)
      return sequence(
        node,
        list(node, 'children').flatMap(childExpressions).flatMap(next),
        rootRule && semantics === 'jsx'
      )
    const control = builtin(name)
    const attrs = readJsxAttributes(context, opening, control, inheritedNamespace)
    const { tag, component, dynamic, classes, attributes, namespace, props, overwrittenFallback } = attrs
    const inputs = inputsFor(node, attrs)
    const side = sideValues(attrs, depth, control)
    if (control === 'Portal')
      return [
        ...side,
        placement(
          node,
          sequence(
            node,
            inputs.flatMap((x) => render(x, rootRule, depth + 1)),
            rootRule
          ),
          { portal: true, rootRule }
        )
      ]
    if (control && transparent.has(control)) {
      if (['Show', 'Match', 'For'].includes(control)) register(control, attrs, inputs, opening)
      const fallback = fallbackControls.has(control) ? attrs.lastFallback : undefined
      if (overwrittenFallback) side.push(issue(node, 'A spread may replace the fallback branch.', overwrittenFallback))
      if (control === 'Switch')
        return [...side, ...switchArms(node, inputs, fallback, rootRule, depth, inheritedNamespace)]
      const branches = () => {
        if (control === 'For') {
          const each = selectedNode(props.get('each'), expressionContext(opening))
          if (each?.type === 'ArrayExpression' && !list(each, 'elements').some((x) => x?.type === 'SpreadElement'))
            return [{ when: !!list(each, 'elements').length, guard: {} }]
        }
        return control === 'Match' || fallbackControls.has(control)
          ? test(['Show', 'Match'].includes(control) ? props.get('when') : undefined, node)
          : [{ when: true, guard: {} }]
      }
      const cache = new Map<boolean, MarkupElement[]>()
      const arms = branches().map(({ when, guard }) => {
        if (!cache.has(when)) {
          const values = when
            ? inputs.flatMap((x) => {
                const renderer = unwrap(x)
                if (control === 'For' && renderer.type === 'Identifier' && !context.bindingOf(renderer))
                  return [issue(renderer, 'Unknown iteration renderer.')]
                return next(x)
              })
            : fallback
              ? next(fallback)
              : []
          cache.set(when, sequence(node, values, rootRule))
        }
        return { guard, children: cache.get(when)! }
      })
      return [...side, ...choice(node, arms)]
    }
    const unknown = dynamic && !tag && !props.has('class')
    if (unknown) side.push(issue(opening, 'Dynamic needs a static tag or a class to establish the source hierarchy.'))
    const ns = markupChildNamespace(namespace, String(tag), attributes)
    return [
      {
        tag: unknown ? 'Dynamic' : tag,
        range: range(node),
        openRange: range(opening),
        classes,
        attributes,
        children: [...side, ...inputs.flatMap((x) => render(x, false, depth + 1, ns))],
        component: component || unknown,
        rootRule,
        namespace
      }
    ]
  }
}
