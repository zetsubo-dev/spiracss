import { parse as parseEstree } from '@typescript-eslint/parser'
import { adaptJsxAst, parseJsxSource } from '../src/markup/adapters/jsx'
import { validateMarkup } from '../src/markup/validate'
import { expressionWrappers, unwrap } from '../src/markup/expressions'
import assert from 'node:assert/strict'
import { describe, it } from 'mocha'
import { resolveProjectOptions } from '../src/config-options'
import { generateFromMarkupDocument } from '../src/generator-core'
import { loadMarkupParsers } from '../src/markup'
import { assertEntryParity, lintBothEntries } from './markup-host-helpers'

const solid = resolveProjectOptions({ jsx: { dialect: 'solid' } })
const connected = {
  JSXElement: 'X',
  JSXFragment: '<>X</>',
  ArrayExpression: '[X]',
  ConditionalExpression: 'ok ? X : null',
  LogicalExpression: 'ok && X',
  ArrowFunctionExpression: '() => X',
  FunctionExpression: 'function(){return X}',
  CallExpression: 'ignore(X)',
  OptionalCallExpression: 'xs?.map(x=>X)',
  ParenthesizedExpression: '(X)',
  TSAsExpression: '(X as any)',
  TSSatisfiesExpression: '(X satisfies any)',
  TSNonNullExpression: '(X)!'
}
const local = {
  AssignmentExpression: '(y=X)',
  BinaryExpression: 'X === x',
  MemberExpression: '(X).key',
  OptionalMemberExpression: '(X)?.key',
  NewExpression: 'new F(X)',
  ObjectExpression: '({k:X})',
  SequenceExpression: '(0,X)',
  UnaryExpression: 'void X',
  UpdateExpression: 'obj[X]++',
  ClassExpression: 'class { render(){return X} }',
  ImportExpression: 'import(X)',
  TaggedTemplateExpression: 'tag`${X}`',
  TemplateLiteral: '`${X}`',
  YieldExpression: 'yield X',
  AwaitExpression: 'await X',
  TSInstantiationExpression: '(X)<T>'
}
// Leaves cannot contain a JSX operand. A direct Identifier has a separate binding test below.
const leaves =
  'Identifier StringLiteral NumericLiteral NullLiteral BooleanLiteral RegExpLiteral ThisExpression MetaProperty Super Import BigIntLiteral'
// Syntax unavailable with the JSX / TSX parser options (Flow, angle casts, proposals).
const unavailable =
  'TypeCastExpression BindExpression DoExpression RecordExpression TupleExpression DecimalLiteral ModuleExpression TopicReference PipelineTopicExpression PipelineBareFunction PipelinePrimaryTopicReference TSTypeAssertion'
const expressions = [
  ...Object.values(connected),
  'ok || X',
  'a && (b && X)',
  'x ?? X',
  'x ?? X ?? null',
  'null ?? X',
  'undefined ?? X',
  'ok ? null : X',
  'wrap?.(X)',
  'xs.map(x=>({k:X}))',
  'xs.map(x=>false && X)',
  '()=>{if(ok)return X;return null}',
  '1n && X',
  '-1n && X',
  ...['Show', 'Match', 'For', 'Loading', 'Errored', 'Repeat', 'Reveal', 'NoHydration', 'Hydration'].map(
    (tag) => `<${tag}>X</${tag}>`
  ),
  '<Switch><Match when={true}>X</Match></Switch>',
  '<Card {...{children:X}}/>'
]
const opaque = [
  ...Object.values(local),
  'f(X) ? null : null',
  'f(X) && y',
  'xs.map(x=>X).length',
  '(()=>{const unused=X;return null})',
  '(<Card icon={X}/>).key',
  '(<Card><Portal>X</Portal></Card>).key'
]
const dead = [
  'false && X',
  'true || X',
  '0n ? X : null',
  '-0n && X',
  'false ?? X',
  '0 ?? X',
  '0n ?? X',
  '-0n ?? X',
  '(0n as bigint) && X',
  '"" ?? X',
  '(false && X).key',
  '(false && f(X)).key',
  '(false && f(X)) ? y : z',
  '(false && X as any).key',
  '<Show when={false}>X</Show>',
  '<Match when={false}>X</Match>',
  '<For each={[]}>{()=>X}</For>',
  '<For each={[1]} fallback={X}/>',
  '<Switch fallback={X}><Match when={true}>text</Match></Switch>',
  '<Switch><Match when={true}>text</Match><Match when={true}>X</Match></Switch>'
]
const slots = {
  block: '{E}',
  element: '<span class="slot">{E}</span>',
  component: '<span class="slot"><Card>{E}</Card></span>',
  children: '<span class="slot"><Card children={E}/></span>',
  fallback: '<span class="slot"><Show when={visible} fallback={E}/></span>',
  portal: '<Portal>{E}</Portal>',
  root: '<>{E}</>',
  prop: '<Card icon={<>{E}</>}/>',
  unreachable: '{false && (E)}'
}
function paths(files: { path: string; content: string }[]) {
  return files
    .flatMap(({ path, content }) => {
      const stack: string[] = [],
        paths = [path]
      for (const [brace, name] of content.replace(/\/\/[^\n]*/g, '').matchAll(/> \.([\w-]+)\s*\{|[{}]/g)) {
        if (brace === '}') stack.pop()
        else {
          stack.push(name)
          if (name) paths.push([path, ...stack.filter(Boolean)].join('>'))
        }
      }
      return paths
    })
    .sort()
}
const dialects = [solid, resolveProjectOptions()]
const wrap = ['E', '(E)', '((E) as any)', '((E) satisfies unknown)', '((E)!)']
const imports =
  'import {Show,Match,Switch,For,Loading,Errored,Repeat,Reveal,NoHydration,Hydration,Portal} from "@solidjs/web";import {createPortal} from "react-dom";'
function checkTrees(source: string, config: typeof solid, expected: unknown[], files?: string[]) {
  const native = parseJsxSource(source, 'root', config, true)
  const supplied = adaptJsxAst(
    source,
    parseEstree(source, { range: true, jsx: true, filePath: 'case.tsx', sourceType: 'module' }),
    'root',
    config
  )
  for (const doc of [native, supplied]) {
    const { errors } = validateMarkup(doc, config, 'root')
    assert.deepEqual(
      errors.map((e) => [e.code, ...e.range!]),
      expected,
      source
    )
    if (errors.length) continue
    const generate = () => generateFromMarkupDocument(doc, '/test', true, config)
    if (!files) assert.throws(generate, /No source Block/, source)
    else assert.deepEqual(paths(generate()), files, source)
  }
}
describe('JSX source positions', () => {
  it('classifies every Babel Expression kind', () => {
    // Angle assertions are not TSX grammar. Check all transparent AST shells independently.
    const inner = { type: 'Identifier', name: 'item' }
    for (const type of expressionWrappers) assert.equal(unwrap(Object.freeze({ type, expression: inner })), inner)
    const types = require(require.resolve('@babel/types', { paths: [require.resolve('@babel/parser')] }))
    assert.deepEqual(
      [...types.FLIPPED_ALIAS_KEYS.Expression].sort(),
      [...Object.keys(connected), ...Object.keys(local), ...leaves.split(' '), ...unavailable.split(' ')].sort()
    )
  })
  for (const [position, slot] of Object.entries(slots))
    it('checks ranges and complete paths at ' + position, async function () {
      this.timeout(15000)
      const nested = slot.includes('class="slot"')
      const root = 'root-box.scss'
      const base = position === 'root' ? [] : nested ? [root, root + '>slot'] : [root]
      for (const expr of [...expressions, ...opaque, ...dead]) {
        const skipped = position === 'unreachable' || dead.includes(expr)
        const linked = !skipped && expressions.includes(expr)
        for (const name of ['node-box', 'Bad_Name', ...(linked && nested ? ['row'] : [])]) {
          const code =
            name === 'Bad_Name' && !skipped
              ? 'INVALID_BASE_CLASS'
              : linked && nested && name === 'node-box'
                ? 'ELEMENT_PARENT_OF_BLOCK'
                : undefined
          const extra = !linked
            ? []
            : nested
              ? [root + '>slot>row']
              : position === 'block'
                ? [root + '>node-box', 'scss/node-box.scss', 'scss/index.scss']
                : ['node-box.scss']
          const files = position === 'root' && !linked ? undefined : [...base, ...extra].sort()
          for (const config of dialects)
            for (const wrapper of wrap) {
              const value = wrapper.replace('E', () => expr.replace('X', `<b class="${name}"/>`))
              const view = slot.replace('E', () => value)
              const body = position === 'root' ? view : `<div class="root-box">${view}</div>`
              const source =
                '// 🌱\r\n' + (config === solid ? '' : imports) + 'async function* App(){return ' + body + '}'
              const at = source.indexOf('"' + name + '"') + 1
              const expected = code ? [[code, at, at + name.length]] : []
              if (code && position === 'root' && linked && !/^(ignore|xs|wrap|<Card)/.test(expr))
                expected.push(['ROOT_NOT_BLOCK', at, at + name.length])
              if (config === solid && wrapper === 'E')
                assertEntryParity(source, await lintBothEntries(source, 'tsx', config))
              checkTrees(source, config, expected, files)
            }
        }
      }
    })
  it('preserves short-circuit reachability in every JSX context', function () {
    this.timeout(30000)
    const positions = [
      '{E}',
      '<Card icon={E}/>',
      '<Card children={E}/>',
      '<Show when={false} fallback={E}/>',
      '{f(E)}',
      '{createPortal(E,target)}',
      '{createPortal(null,E)}',
      '<Switch><Match when={E}><b class="Dead_Name"/></Match></Switch>'
    ]
    const literals = ['0', '-0', '0n', '-0n', '0x10n', '1n', '""', 'null', 'undefined', 'false', 'true', '/a/', 'NaN']
    for (const config of dialects)
      for (const literal of literals)
        for (const wrapper of wrap)
          for (const position of positions) {
            const active = ['0x10n', '1n', 'true', '/a/'].includes(literal)
            const test = wrapper.replace('E', literal)
            const expr = `${test} && f(<b class="Bad_Name"/>)`
            const source =
              imports +
              '<div class="a-box">' +
              position.replace('E', () => (position.includes('Match') ? `(${expr}) && false` : expr)) +
              '</div>'
            const at = source.indexOf('Bad_Name')
            checkTrees(source, config, active ? [['INVALID_BASE_CLASS', at, at + 8]] : [], ['a-box.scss'])
          }
  })
})

describe('JSX binding and control boundaries', () => {
  const block = '<b class="node-box"/>'
  const row = '<i class="row"/>'
  const slot = (body: string) => '<div class="root-box"><span class="slot">' + body + '</span></div>'
  const invalid = 'ELEMENT_PARENT_OF_BLOCK',
    unknown = 'SOURCE_RELATION_UNRESOLVED'
  async function expect(source: string, code?: string, token = 'node-box', config = solid) {
    const r = await lintBothEntries(source, 'tsx', config)
    assertEntryParity(source, r)
    const start = source.indexOf(token)
    assert.deepEqual(
      r.native.errors.map((e) => [e.code, ...e.range!]),
      code ? [[code, start, start + token.length]] : [],
      source
    )
  }
  it('only links a single same-scope direct const child', async () => {
    for (const x of ['x', 'x as any', 'x!']) await expect('const x=' + block + ';' + slot('{' + x + '}'), invalid)
    for (const decl of [
      'let x=' + block,
      'const x=' + block + ';x=other',
      'const x=' + block + ', y=1',
      'const x=[' + block + ']'
    ])
      await expect(decl + ';' + slot('{x}'))
    await expect('const x=' + block + ';function App(){return ' + slot('{x}') + '}')
    await expect('const x=' + row + ';' + slot('{x}{x}'), unknown, row)
    await expect('const rows=xs?.map(x=>' + row + ');' + slot('{rows}'))
    for (const value of [
      '{x}{x}',
      '{obj.body}',
      '{fn()}',
      '<Show when={{node:x}}>{v=>v().node}</Show>',
      '<For each={[x]}>{v=>v}</For>',
      '<For each={[1]}>{(v,i=()=>1)=>i()?null:x}</For>'
    ])
      await expect('const x=' + block + ';' + slot(value))
  })
  it('resolves only value imports or unbound Solid controls', async () => {
    for (const prefix of [
      "import type {Portal} from '@solidjs/web';",
      "import {Portal} from 'solid-js';",
      "import {Portal} from 'solid-js/web';",
      'const Portal=Other;'
    ])
      await expect(prefix + slot('<Portal>' + block + '</Portal>'), invalid)
    for (const tag of ['Suspense', 'ErrorBoundary']) await expect(slot(`<${tag} fallback={${block}}/>`))
    await expect(
      "import {Show as S} from 'solid-js';" + slot('<S when={false} fallback={' + block + '}/>'),
      invalid,
      'node-box',
      resolveProjectOptions()
    )
    for (const prefix of ['import * as DOM from "react-dom";', 'import DOM from "react-dom";'])
      await expect(prefix + slot('{DOM?.createPortal(<Card>' + row + '</Card>,target)}'), unknown, row)
    await expect(
      slot('<Switch><Match when={true}>ok</Match><Match when={true}><Dynamic component={tag()}/></Match></Switch>')
    )
    await expect(slot('<Dynamic component={`div`} class="row">' + block + '</Dynamic>'), invalid)
    await expect(slot('<For>{renderer}</For>'), unknown, 'renderer')
  })
  it('honors single-line text, blank lines and JSX comments in both dialects', async () => {
    for (const config of [solid, resolveProjectOptions()])
      for (const text of [' ', '\u00a0', '\n  ', '{/*x*/}'])
        await expect(
          slot(`<Card children={${block}}>${text}</Card>`),
          text.length === 1 ? undefined : invalid,
          'node-box',
          config
        )
  })
  it('correlates only the getter parameters selected by keyed', async () => {
    for (const [tag, keyed, args] of [
      ['Show', '', 'on'],
      ['Match', ' keyed={false}', 'on'],
      ['For', ' keyed', 'x,on'],
      ['For', ' keyed={true}', 'x,on'],
      ['For', ' keyed={false}', 'on'],
      ['For', ' keyed={x=>x}', 'on,i'],
      ['For', ' keyed={x=>x}', 'x,on']
    ]) {
      await expect(slot(`<${tag}${keyed}>{(${args})=><i class={{row:on(),name:!on()}}/>}</${tag}>`))
    }
  })
})

describe('JSX reachability and literal ranges', () => {
  const invalid = 'INVALID_BASE_CLASS',
    root = 'ROOT_NOT_BLOCK',
    relation = 'SOURCE_RELATION_UNRESOLVED'
  const file = 'a-box.scss'
  const examples: [string, string[], string?, string[]?][] = [
    ['<div class="a-box">{ok && <Portal>{!ok && <b class="Bad_Name"/>}</Portal>}</div>', []],
    ['<div class="a-box"><Switch><Match when={true}/><Match when={f(<b class="Bad_Name"/>)} /></Switch></div>', []],
    [
      '<div class="a-box"><Switch><Match when={f(<b class="node-box"/>) && false}><b class="Bad_Name"/></Match></Switch></div>',
      []
    ],
    ['<div class="a-box">{f(false && <b class="Bad_Name"/>)}</div>', []],
    [
      '<div class="a-box"><Switch><Match when={f(<b class="Bad_Name"/>) && false}/></Switch></div>',
      [invalid],
      'Bad_Name'
    ],
    ['<div class="a-box"><Card icon={false && f(<b class="Bad_Name"/>)}/></div>', []],
    ['<div class="a-box"><Card icon={false && f(<b class="node-box"/>)}/></div>', []],
    [
      'import * as D from "react-dom";<div class="a-box">{(D?.createPortal)(<i class="row"/>,d)}</div>',
      [relation],
      '<i class="row"/>'
    ],
    ['<div class={["a-box", (0x10n as bigint)]}/>', [invalid, root], '0x10n'],
    ['<div class={["a-box", 0x10n, {16:false}]}/>', []],
    ['<div class={{0n:true}}/>', [invalid, root], '0n'],
    ['<div class={["a-box", {0x10n:true}]}/>', [invalid, root], '0x10n'],
    ['<div class="a-box">{/a/ || <b class="Bad_Name"/>}</div>', []],
    ['<div class="a-box"><Show when={/a/} fallback={<b class="Bad_Name"/>}/></div>', []],
    ['<div class={[(0 as number) && "x","a-box"]}/>', [invalid, root], '0'],
    ['<div class={["a-box",{"a-box":false as const}]}/>', [invalid, 'CLASSLESS_TAG_NOT_ALLOWED']],
    ['<div class={["a-box",{"a-box":true as const}]}/>', []],
    ['<div class="a-box">{-(0n as bigint) && <b class="Bad_Name"/>}</div>', []],
    ['const x=(<i class="row"/> as any);<div class="a-box">{x}{x}</div>', [relation], '<i class="row"/>'],
    [
      '<div class="a-box"><Card {...({children:<i class="row"/>} as const)}/></div>',
      [],
      undefined,
      [file, file + '>row']
    ]
  ]
  for (const [source, codes, token = source, expected = [file]] of examples)
    it(source, async () => {
      const entries = await lintBothEntries(source, 'tsx', solid)
      assertEntryParity(source, entries)
      const start = source.indexOf(token)
      assert.deepEqual(
        entries.native.errors.map((e) => [e.code, ...e.range!]),
        codes.map((code) => [code, start, start + token.length])
      )
      if (!codes.length) {
        const parser = (await loadMarkupParsers(['tsx'])).tsx!
        assert.ok(parser.available)
        assert.deepEqual(
          paths(generateFromMarkupDocument(parser.parse(source, 'root', solid), '/test', true, solid)),
          expected
        )
      }
    })
})

it('keeps ordinary prop values detached through data and renderer returns', () => {
  const icon = '<i class="icon-box"/>'
  for (const value of [
    '{icon:X}',
    '[{nested:{icon:a && X}}]',
    '[{render:() => X}]',
    '[{render(){return X}}]',
    'xs.map(x => ({icon:x ? X : null}))',
    'xs.map(x => ({icon:X})).filter(Boolean)',
    'useMemo(() => [{render:() => {return X}}], [])'
  ]) {
    const source = '<div class="root-box"><Card options={' + value + '}/></div>'
    checkTrees(source.replace('X', icon), dialects[1], [], ['icon-box.scss', 'root-box.scss'])
    const bad = source.replace('X', '<i class="Bad_Name"/>')
    const start = bad.indexOf('Bad_Name')
    checkTrees(bad, dialects[1], [['INVALID_BASE_CLASS', start, start + 8]])
  }
  const source =
    '<div class="root-box">{a && <Card options={{icon:!a && X, key:(X).key, test:X ? null : null, render(){X;return null}}}/>}</div>'
  checkTrees(source.replaceAll('X', icon), solid, [], ['root-box.scss'])
})

it('places spread array children under the surrounding element', () => {
  const config = dialects[1]
  for (const rows of ['...xs.map(x => <p class="row"/>)', '...(a ? [<p class="row"/>] : [])'])
    checkTrees(
      `<div class="card-box">{[${rows}, <p class="total"/>]}</div>`,
      config,
      [],
      ['card-box.scss', 'card-box.scss>row', 'card-box.scss>total']
    )
  const nested = '<div class="card-box"><p class="list">{[...xs.map(x => <p class="row-box"/>)]}</p></div>'
  const start = nested.indexOf('row-box')
  checkTrees(nested, config, [['ELEMENT_PARENT_OF_BLOCK', start, start + 7]])
})

it('keeps the first match when Match elements are spread into an array', () => {
  const source =
    '<div class="page-box"><div class={preview ? "preview" : "card-box"}><Switch>{[...(preview ? [<Match when><p class="label"/></Match>] : []), <Match when={ready}><p class="live-box"/></Match>]}</Switch></div></div>'
  const trees = (value: string) =>
    paths(generateFromMarkupDocument(parseJsxSource(value, 'root', solid, true), '/test', true, solid))
  checkTrees(source, solid, [], trees(source.replace('...', '')))
})
