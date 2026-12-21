import assert from 'node:assert/strict'
import { it } from 'mocha'
import { grammar, cross } from './support/jsx-grammar'
import { generateFromMarkupDocument, lintMarkup, loadMarkupParsers, resolveProjectOptions } from '../src'
import { SourceIndex, workFor, createBranchBudget, BranchBudgetError } from '../src/markup/source'

const config = resolveProjectOptions({ jsx: { dialect: 'solid' } })
const box = (x: string) => '<div class="root-box">{' + x + '}</div>'

it('preserves an outer condition across detached, local and deferred placements', async function () {
  this.timeout(10000)
  const parsers = await loadMarkupParsers(['tsx'])
  const parser = parsers.tsx!
  assert.ok(parser.available)
  for (const outer of Object.keys(grammar.outer) as (keyof typeof grammar.outer)[])
    for (const inner of ['show', 'attribute', 'local', 'test', 'and'] as const)
      for (const predicate of ['a', '!a'])
        for (const payload of ['invalid', 'dynamic', 'renderer', 'spread', 'block'] as const) {
          const source = box(cross(outer, inner, predicate, payload))
          const result = lintMarkup(source, { config, parsers, mode: 'root', format: 'tsx' })
          const live = predicate === 'a'
          assert.deepEqual(
            result.errors.map((e) => e.code),
            !live || payload === 'block'
              ? []
              : [payload === 'invalid' ? 'INVALID_BASE_CLASS' : 'SOURCE_RELATION_UNRESOLVED'],
            source
          )
          if (payload === 'block') {
            const files = generateFromMarkupDocument(parser.parse(source, 'root', config), '/test', true, config)
            assert.equal(
              files.some((f) => f.path.endsWith('b-box.scss')),
              live && inner !== 'local' && inner !== 'test',
              source
            )
          }
        }
})
it('uses the selected zero ranges and the first available Match', async () => {
  const parsers = await loadMarkupParsers(['tsx'])
  const lint = (source: string) => lintMarkup(source, { config, parsers, mode: 'root', format: 'tsx' }).errors
  const source = '// 🌸\r\n<div class={["a-box",(a?0:-0)&&"row"]}/>'
  assert.deepEqual(
    lint(source)
      .filter((e) => e.code === 'INVALID_BASE_CLASS')
      .map((e) => source.slice(...e.range!)),
    ['0', '-0']
  )
  for (const wrapper of grammar.matchWrap) {
    const x = wrapper.replace('H', '<Match when/>')
    const s = box('<Switch><Match when/>{' + x + '}<Match when={f(' + grammar.payload.invalid + ')}/></Switch>')
    assert.deepEqual(lint(s), [], s)
  }
  assert.deepEqual(lint('<Switch fallback={<Dynamic/>}>{a?<Match when/>:<Match when/>}</Switch>'), [])
  assert.deepEqual(lint('<For each={[]}>{renderer}</For>'), [])
  assert.deepEqual(lint('<Show when={a}>{!a&&<><i/><i/></>}</Show>'), [])
  assert.deepEqual(
    lint('<>{a&&<Show when={a}><div class="a-box"/><div class="b-box"/></Show>}</>').map((e) => e.code),
    ['MULTIPLE_ROOT_ELEMENTS']
  )
})
it('keeps an unknown mount parent while respecting a guard around the call', async () => {
  const parsers = await loadMarkupParsers(['tsx'])
  for (const source of [
    'mount(<Card><div class="title"/></Card>)',
    'false && mount(<Card><div class="Bad_Name"/></Card>)'
  ]) {
    const res = lintMarkup(source, { config, parsers, mode: 'root', format: 'tsx' })
    assert.deepEqual(res.errors, [])
  }
})
it('enforces source depth after array and Fragment expansion, also on direct generation', async () => {
  const parsers = await loadMarkupParsers(['tsx'])
  const parser = parsers.tsx!
  assert.ok(parser.available)
  for (const n of [250, 256, 257])
    for (const [open, close] of [
      ['[', ']'],
      ['<>', '</>'],
      ['(a?', ':null)']
    ]) {
      const leaf = '<i class="b-box"/>'
      const source =
        '<Switch>{' + open.repeat(n - 3) + '<Match when>' + leaf + '</Match>' + close.repeat(n - 3) + '}</Switch>'
      const errors = lintMarkup(source, { config, parsers, mode: 'root', format: 'tsx' }).errors
      assert.deepEqual(
        errors.map((e) => [e.code, source.slice(...e.range!)]),
        n === 257 ? [['MAX_DEPTH_EXCEEDED', leaf]] : []
      )
      const generate = () => generateFromMarkupDocument(parser.parse(source, 'root', config), '/test', true, config)
      if (n === 257) assert.throws(generate)
      else assert.equal(generate()[0].path, 'b-box.scss')
    }
})
it('charges state, operation and document limits before expansion', () => {
  for (const length of [10, 5000]) {
    const index = new SourceIndex(' '.repeat(length))
    const budget = () => createBranchBudget(index, [0, 1], 'test')
    const first = budget()
    for (let i = 0; i < 256; i++) {
      first.emit('site')
      first.emit('other')
    }
    assert.throws(() => first.emit('other'), BranchBudgetError)
    assert.throws(() => first.emit('site'), BranchBudgetError)
    for (let i = 0; i < 4096; i++) first.pair()
    assert.throws(() => first.pair(), BranchBudgetError)
    const limit = Math.max(65536, 16 * length)
    while (workFor(index).guardPairChecks < limit) {
      const op = budget()
      for (let j = 0; j < 4096 && workFor(index).guardPairChecks < limit; j++) op.pair()
    }
    assert.throws(() => budget().pair(), BranchBudgetError)
  }
})
