import { workFor } from '../src/markup/source'
import { validateMarkup } from '../src/markup/validate'
import assert from 'assert'
import { describe, it } from 'mocha'
import { resolveProjectOptions } from '../src/config-options'
import { assertEntryParity, lintBothEntries } from './markup-host-helpers'
import { generateFromMarkupDocument } from '../src/generator-core'
import { lintMarkup, loadMarkupParsers } from '../src/markup'

const react = resolveProjectOptions({})

describe('Structural branch budgets', () => {
  it('bounds a single condition in JSX, class expressions and Vue', async () => {
    const condition = Array.from({ length: 12 }, (_, i) => `(a${i}||b${i})`).join('&&')
    for (const [format, source, code] of [
      ['tsx', `<div class="a-box">{${condition} && <b class="name"/>}</div>`, 'SOURCE_RELATION_UNRESOLVED'],
      ['tsx', `<div class={${condition} ? "a-box":"b-box"}/>`, 'DYNAMIC_CLASS_UNRESOLVED'],
      [
        'vue',
        `<template><div class="a-box"><b v-if="${condition}" class="name"/></div></template>`,
        'SOURCE_RELATION_UNRESOLVED'
      ]
    ] as const) {
      const parsers = await loadMarkupParsers([format])
      const parser = parsers[format]!
      assert.ok(parser.available)
      const doc = parser.parse(source, 'root', react)
      const result = validateMarkup(doc, react, 'root')
      assert.ok(
        result.errors.some((e) => e.code === code),
        source
      )
      assert.ok(workFor(doc.index).guardPairChecks <= 4097)
    }
  })
  const vue = (depth: number) =>
    '<template><div class="a-box">' +
    Array.from({ length: depth }, (_, i) => `<div class="x" v-if="a${i} || b${i}">`).join('') +
    '<b class="name"/>' +
    '</div>'.repeat(depth + 1) +
    '</template>'
  it('limits Vue v-if states per source element across different parents', async () => {
    for (const depth of [8, 9, 20]) {
      const source = vue(depth)
      const r = await lintBothEntries(source, 'vue', react)
      assertEntryParity(source, r)
      assert.deepStrictEqual(
        r.native.errors.map((e) => e.code),
        depth === 8 ? [] : ['SOURCE_RELATION_UNRESOLVED']
      )
    }
  })
  it('counts Vue conditions separately for distinct source elements', async () => {
    const siblings = Array.from({ length: 300 }, (_, i) => `<b class="name" v-if="a${i} || b${i}"/>`).join('')
    const source = `<template><div class="a-box">${siblings}</div></template>`
    const r = await lintBothEntries(source, 'vue', react)
    assertEntryParity(source, r)
    assert.deepStrictEqual(r.native.errors, [])
  })
  it('rejects Vue generation beyond the same limit even when called directly', async () => {
    const parser = (await loadMarkupParsers(['vue'])).vue!
    assert.ok(parser.available)
    const generate = (depth: number) =>
      generateFromMarkupDocument(parser.parse(vue(depth), 'root', react), '/test', true, react)
    assert.ok(generate(8).some((f) => f.path === 'a-box.scss'))
    assert.throws(() => generate(9), /safety budget/)
  })
})
describe('coexisting source roots', () => {
  it('indexes contradictory guard values once per placement instead of merging every pair', async () => {
    const parsers = await loadMarkupParsers(['tsx', 'vue'])
    for (const n of [40, 80, 160]) {
      const branches = (item: (i: number) => string) => Array.from({ length: n }, (_, i) => item(i)).join('')
      const a = '<div class="a-box"/>'
      const arms = branches((i) => `if(x===${i})return <>{y?${a}:<div class="b-box"/>}</>;`)
      const ternaries = branches((i) => `x===${i}?${a}:`)
      const vue = branches((i) => `<div ${i ? 'v-else-if' : 'v-if'}="c${i}" class="a-box"></div>`)
      for (const source of [`<>{()=>{${arms}return null}}</>`, `<>{${ternaries}null}</>`, vue]) {
        const parser = parsers[source === vue ? 'vue' : 'tsx']!
        assert.ok(parser.available)
        const doc = parser.parse(source, 'root', react)
        assert.deepStrictEqual(validateMarkup(doc, react, 'root').errors, [])
        const checks = workFor(doc.index).rootGuardChecks
        assert.ok(checks <= 7 * n, `${n} branches: ${checks} checks`)
      }
    }
  })
  it('preserves the first conflicting pair in left-first order', async () => {
    const source =
      '<div v-if="a" class="a-box"></div><div v-else-if="b" class="b-box"></div><div v-if="!a" class="c-box"></div><div v-if="a" class="d-box"></div>'
    const result = lintMarkup(source, {
      format: 'vue',
      mode: 'root',
      config: react,
      parsers: await loadMarkupParsers(['vue'])
    })
    assert.deepStrictEqual(
      result.errors.map((e) => [e.code, e.range?.[0]]),
      [['MULTIPLE_ROOT_ELEMENTS', source.lastIndexOf('<div')]]
    )
  })
})

it('shares conditional subtrees with and without a portal', async () => {
  const parser = (await loadMarkupParsers(['tsx'])).tsx!
  assert.ok(parser.available)
  const config = resolveProjectOptions({ jsx: { dialect: 'solid' } })
  for (const depth of [8, 10, 12, 15])
    for (const portal of ['', '<Portal/>']) {
      let body = '<b class="item"/>'
      for (let i = 0; i < depth; i++) body = `{(a${i}||b${i})&&<i class="x">${body}</i>}`
      const doc = parser.parse(`<div class="root-box">${body}${portal}</div>`, 'root', config)
      const elements = new Set(doc.roots)
      for (const element of elements) for (const child of element.children) elements.add(child)
      assert.equal(elements.size, depth * 2 + 2 + Number(!!portal))
    }
})

it('scans a call argument once as its fallback chain grows', async () => {
  const parser = (await loadMarkupParsers(['tsx'])).tsx!
  assert.ok(parser.available)
  for (const op of ['||', '??']) {
    let previous = 0
    for (const n of [8, 16, 32, 64]) {
      const fallbacks = Array.from({ length: n }, (_, i) => op + 'a' + i).join('')
      const source = '<div class="root-box">{wrap(get(<i class="icon-box"/>)' + fallbacks + ')}</div>'
      const doc = parser.parse(source, 'root', react)
      assert.deepStrictEqual(validateMarkup(doc, react, 'root').errors, [])
      const files = generateFromMarkupDocument(doc, '/test', true, react)
      assert.deepStrictEqual(files.map((f) => f.path).sort(), [
        'root-box.scss',
        'scss/icon-box.scss',
        'scss/index.scss'
      ])
      const work = workFor(doc.index)
      const count =
        work.placementNodes +
        work.guardKeyCopies +
        work.guardKeyChecks +
        doc.index.metrics.validationFrames +
        doc.index.metrics.generationVisits
      if (previous) assert.ok(count <= 2.2 * previous, op + ': ' + previous + ' -> ' + count)
      previous = count
    }
  }
})
