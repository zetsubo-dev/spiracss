import { htmlClassTokens } from '../class-values'
import {
  combineGuards,
  unwrap,
  selectedNode,
  propertyKey,
  literalValue,
  composeClassAlternatives,
  evaluateAttributeExpression,
  evaluateClassExpression
} from '../expressions'
import { type SourceRange } from '../source'
import { HTML, markupNamespace } from '../namespaces'
import { astroAttributes, astroAttributeName, astroListEmission, firstAstroEmission } from './astro-attributes'
import type { AttributeAlternative, ClassAlternative, Guard, MarkupAttribute } from '../types'
import { type Ast, type JsxContext, fallbackControls, child, list, range } from './jsx-bindings'

// Resolve attributes in emission order before deciding which children a tag renders.
export function readJsxAttributes(
  context: JsxContext,
  opening: Ast,
  control: string | undefined,
  inheritedNamespace: string
) {
  const { source, semantics, solid, classMode, classRules, document, expressionContext, componentName } = context
  const name = child(opening, 'name')
  const side: { key: string; value: Ast }[] = []
  const props = new Map<string, Ast>()
  const dynamic = control === 'Dynamic'
  let tag = typeof name?.name === 'string' ? name.name : source.slice(...range(name ?? opening))
  const component = !dynamic && componentName(name, tag)
  // A spread that provably contributes no props equals an omitted spread.
  // Astro native spreadAttributes selects its default object only for undefined.
  const attributeNodes = list(opening, 'attributes').filter((attribute) => {
    if (attribute.type !== 'JSXSpreadAttribute') return true
    const argument = unwrap(child(attribute, 'argument'))
    return (
      literalValue(argument, expressionContext(attribute)) !== null ||
      (semantics === 'astro' && !component && argument?.type !== 'Identifier')
    )
  })
  let namespace = markupNamespace(String(tag), inheritedNamespace)
  let overwrittenFallback: SourceRange | undefined
  const attributes: MarkupAttribute[] = []
  const nativeAttributeStarts = semantics === 'astro' ? new Map<MarkupAttribute, number>() : undefined
  let classes: ClassAlternative[] = [{ tokens: [], guard: {} }]
  let explicitChildren: Ast | undefined
  let lastFallback: Ast | undefined
  const record = (key: string, input: Ast) => {
    const value = unwrap(input)
    if (key === 'children') {
      explicitChildren = value
    } else if (key === 'fallback' && control && fallbackControls.has(control)) {
      lastFallback = value
      overwrittenFallback = undefined
    }
    if (key !== 'children' && !(key === 'fallback' && control && fallbackControls.has(control)))
      side.push({ key, value })
    if (control) props.set(key, value)
    if (key === 'type') unknownInputType = undefined
  }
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
    record(attrName, (value && child(value, 'expression')) || value || attribute)
    if (control && !dynamic) return
    const isList = semantics === 'astro' && (component ? attrName === 'class:list' : attribute.astroClassList === true)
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
  const astro = semantics === 'astro' ? astroAttributes(attributeNodes, component, namespace === HTML) : undefined

  function writeAttributes() {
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
            nativeAttributeStarts!.set(
              value,
              typeof attribute.astroEmissionStart === 'number' ? attribute.astroEmissionStart : range(attribute)[0]
            )
        continue
      }
      spread(attribute)
    }
  }
  function spread(attribute: Ast) {
    const argument = selectedNode(child(attribute, 'argument'), expressionContext(attribute))
    if (argument?.type === 'ObjectExpression') {
      for (const property of list(argument, 'properties')) {
        if (property.type === 'SpreadElement') {
          spread(property)
          continue
        }
        const name = propertyKey(property)
        if (name === undefined) {
          unknown(property)
          continue
        }
        if (typeof name !== 'string') continue
        const value = child(property, 'value') ?? property
        record(name, value)
        if (control && !dynamic) continue
        if ((!solid && name === 'className') || name === 'class')
          classes = composeClassAlternatives(
            classes,
            expressionContext(value),
            () => evaluateClassExpression(value, expressionContext(value), classMode),
            false
          )
        else
          attributes.push({
            name,
            value: '',
            range: range(property),
            valueRange: range(value),
            alternatives: evaluateAttributeExpression(value, expressionContext(value))
          })
      }
    } else if (literalValue(argument, expressionContext(attribute)) === undefined) unknown(attribute)
  }
  function unknown(attribute: Ast) {
    side.push({ key: '', value: child(attribute, 'argument') ?? attribute })
    const transfer = range(attribute)
    if (props.has('fallback')) overwrittenFallback = transfer
    props.clear()
    unknownSpreads++
    unknownInputType = unknownInputType ? [unknownInputType[0], transfer[1]] : transfer
    document.outOfScope++
    for (const value of attributes) value.overwrittenBy = transfer
    classes = classes.map((value) => ({ ...value, ownerUnknown: true, unresolved: transfer }))
    if (astro) explicitChildren = undefined
  }
  function applyNativeAttributes(astro: ReturnType<typeof astroAttributes>) {
    const classAttributes = astro.attributes.filter(
      (attribute) => astroAttributeName(child(attribute, 'name')) === 'class' || attribute.astroClassList === true
    )
    const events = [
      ...classAttributes.map((attribute) => ({
        start: typeof attribute.astroEmissionStart === 'number' ? attribute.astroEmissionStart : range(attribute)[0],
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
      namespace === HTML &&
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
            start: nativeAttributeStarts!.get(attribute) ?? attribute.range[0],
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
  writeAttributes()
  if (astro) {
    if (component) {
      if (astro.ordinary) write(astro.ordinary)
      if (astro.listPrefix) write(astro.listPrefix)
      if (astro.list) write(astro.list)
    } else {
      applyNativeAttributes(astro)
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
    const staticTag = literalValue(target, expressionContext(opening))
    tag = typeof staticTag === 'string' ? staticTag : ''
    namespace = markupNamespace(tag, inheritedNamespace)
  }
  if (
    !astro &&
    !component &&
    tag === 'input' &&
    unknownInputType &&
    namespace === HTML &&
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

  return {
    tag,
    component,
    dynamic,
    props,
    classes,
    attributes,
    namespace,
    explicitChildren,
    unknownSpreads,
    overwrittenFallback,
    side,
    lastFallback
  }
}
