import { spawnSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'assert'
import { describe, it } from 'mocha'
import { resolveProjectOptions } from '../src/config-options'
import { generateFromMarkupDocument } from '../src/generator-core'
import { insertPlaceholdersWithInfo } from '../src/html-format'
import { loadMarkupParsers, type MarkupFormat } from '../src/markup'
import { assertEntryParity, lintBothEntries } from './markup-host-helpers'

const solid = resolveProjectOptions({ jsx: { dialect: 'solid' } })
const card = (children: string) => '<div class="card-box">' + children + '</div>'
async function check(
  source: string,
  codes: string[] = [],
  config = solid,
  format: MarkupFormat = 'tsx',
  mode: 'root' | 'selection' = 'root'
) {
  const result = await lintBothEntries(source, format, config, mode)
  assertEntryParity(source, result)
  assert.deepStrictEqual(result.native.errors.map((e) => e.code).sort(), codes.sort(), source)
  return result.native
}
async function scss(source: string, format: MarkupFormat = 'tsx', config = solid) {
  await check(source, [], config, format)
  const parser = (await loadMarkupParsers([format]))[format]!
  assert.ok(parser.available)
  const document = parser.parse(source, 'root', config)
  return JSON.stringify(generateFromMarkupDocument(document, '/test', true, config))
}
const missing = 'CLASSLESS_TAG_NOT_ALLOWED',
  dynamic = 'DYNAMIC_CLASS_UNRESOLVED',
  relation = 'SOURCE_RELATION_UNRESOLVED'
describe('Solid 2 JSX and source relationships', () => {
  it('validates the dialect and explains default JSX arrays', async () => {
    for (const jsx of ['solid', { dialect: 'Solid' }, { runtime: 'solid' }])
      assert.throws(() => resolveProjectOptions({ jsx }), /jsx/)
    const result = await check('<div class={["card-box"]}/>', [dynamic], resolveProjectOptions())
    assert.match(result.errors[0].message, /jsx.dialect/)
  })
  it('flattens whole keys in assignment order before splitting or classifying', async () => {
    await check(`<div class={['card-box',{'card-box':false}]}/>`, [missing, 'INVALID_BASE_CLASS'])
    await check(
      `<div class={['card-box',[{'card-box':true}, {'-active':true},{'-active':false}],null,false,undefined]}/>`
    )
    await check(
      `<div {...{class:['card-box',{'u-hidden':ok()}]}}/>`,
      [],
      resolveProjectOptions({ jsx: { dialect: 'solid' }, stylelint: { base: { external: { prefixes: ['u-'] } } } })
    )
    await check(`<div class={['card-box',{[key]:false}]}/>`, [dynamic])
    await check(`<Card class={['Bad_Name']}/>`, ['INVALID_BASE_CLASS'])
    await check(`<div className="card-box" classList={{'card-box':true}}/>`, [missing, 'INVALID_BASE_CLASS'])
  })
  it('keeps signed numbers in their original key order', async () => {
    const parser = (await loadMarkupParsers(['tsx'])).tsx!
    assert.ok(parser.available)
    const source = '<div class={["card-box",-1,+2,{"-1":true}]}/>'
    const [result] = parser.parse(source, 'root', solid).roots[0].classes
    assert.deepStrictEqual(
      result.tokens.map((token) => token.value),
      ['2', 'card-box', '-1']
    )
    assert.ok(!result.unresolved)
    assertEntryParity(source, await lintBothEntries(source, 'tsx', solid))
  })
  it('orders numeric keys first', async () => {
    const result = await lintBothEntries('<div class={["card-box",0]}/>', 'tsx', solid)
    assertEntryParity('<div class={["card-box",0]}/>', result)
    assert.ok(result.native.errors.some((e) => e.code === 'INVALID_BASE_CLASS' && e.baseClass === '0'))
  })
  it('expands imported branches, including namespace aliases and error callbacks', async () => {
    const source =
      `import {Show as S} from 'solid-js'; import * as W from '@solidjs/web'; export const App=()=>` +
      card(
        '<S when={v} fallback={<p class="empty"/>}><W.Errored fallback={e=><p class="retry"/>}><p class="body"/></W.Errored></S>'
      )
    const output = await scss(source)
    for (const name of ['empty', 'retry', 'body']) assert.ok(output.includes('> .' + name), output)
    await check(source.replace(' class="empty"', ''), [missing], resolveProjectOptions())
    await check('function App(Portal){return ' + card('<Portal><p class="body"/></Portal>') + '}')
  })
  it('checks exclusive control roots and simultaneous siblings', async () => {
    await check('<Show when={ok} fallback={<div class="more-box"/>}><div class="card-box"/></Show>')
    await check('<Show when={ok}><div class="more-box"/><div class="card-box"/></Show>', ['MULTIPLE_ROOT_ELEMENTS'])
    await check(
      '<Switch fallback={<div class="alt-box"/>}><Match when={a}><div class="card-box"/></Match><Match when={b}><div class="body-box"/></Match></Switch>'
    )
  })
  it('separates portal roots for all adapters', async () => {
    for (const [prefix, start, end, format] of [
      ['', '<Portal>', '</Portal>', 'tsx'],
      ['import {createPortal as mount} from "react-dom";', '{mount(', ',target)}', 'tsx'],
      ['<template>', '<Teleport to="body">', '</Teleport>', 'vue']
    ] as const) {
      const source = (content: string) =>
        prefix + card('<div class="body">' + start + content + end + '</div>') + (format === 'vue' ? '</template>' : '')
      await check(source('<p class="row"/>'), [relation], solid, format)
      const output = await scss(source('<div class="modal-box"/>'), format)
      assert.match(output, /ModalBox.scss|modal-box.scss/)
    }
    await check('<template><Teleport disabled><div class="card-box"/></Teleport></template>', [relation], solid, 'vue')
    await check('<Portal><div class="card-box"/></Portal>')
  })
  it('checks static and unknown Dynamic tags', async () => {
    await check('<Dynamic component="div"/>', [missing, 'INVALID_BASE_CLASS'])
    await check('<Dynamic component={tag()}/>', [relation])
    await check(card('<Dynamic component={tag()} class="body"><div class="new-box"/></Dynamic>'), [
      'ELEMENT_PARENT_OF_BLOCK'
    ])
  })
  it('checks JSX in child functions once', async () => {
    for (const config of [solid, resolveProjectOptions()]) {
      await check(card('<List>{x=><li/>}</List>'), [missing], config)
      await check(
        card('<List children={function(x){const a=<li/>; function f(){return <p/>} return <div/>}}/>'),
        [missing, missing, missing],
        config
      )
      await check(
        'const render=(x:number)=><li class="Bad_Name"/>;' + card('<List children={render}/>'),
        ['INVALID_BASE_CLASS', 'ROOT_NOT_BLOCK'],
        config
      )
      await check(card('<List render={()=> <div class="Bad_Name"/>}/>'), ['INVALID_BASE_CLASS'], config)
    }
    const output = await scss(
      card(
        '<For each={xs} fallback={<p class="empty"/>}>{((x:number)=>x ? <><li class="row"/></> : ok && <li class="item"/>) as Fn}</For>'
      )
    )
    for (const name of ['row', 'item', 'empty']) assert.ok(output.includes('> .' + name), output)
  })
  it('continues checking after unresolved external values', async () => {
    await check('<div class={["card-box",props.class]}><li/></div>', [dynamic, missing])
  })
  it('correlates only proven accessors', async () => {
    const imports = 'import {createSignal as signal} from "solid-js";const [on]=signal(false);'
    const fragment = '<>{on() && <div class="card-box"/>}{!on() && <div class="modal-box"/>}</>'
    await check(imports + fragment)
    await check(fragment, ['MULTIPLE_ROOT_ELEMENTS'])
    await check(imports + '<div class={{"card-box":on(),"more-box":!on()}}/>')
    await check(imports + '<div class="card-box" data-state={on()}/>', [relation])
  })
  it('does not lose uncertain cancellations or a numeric short circuit', async () => {
    await check('<div class={["card-box","u-a",{"u-a":on()}]}/>', [dynamic])
    await check('<div class={["card-box",{"card-box":on()},{"card-box":true}]}/>')
    await check('<div class={["card-box",{"card-box":false},"card-box"]}/>')
    await check('<div class={["card-box",{"card-box":true},{"card-box":on()}]}/>', [dynamic])
    const zero = await lintBothEntries('<div class={["card-box",0 && "u-a"]}/>', 'tsx', solid)
    assert.ok(zero.native.errors.some((e) => e.baseClass === '0'))
  })
  it('recognizes accessors by binding and keyed callback shape', async () => {
    const body = '<p class={{"item":on(),"title":!on()}}/>'
    await check('import * as S from "solid-js";const on=S.createMemo(()=>true);' + card(body))
    await check(card('<Show when={ok}>{on=>' + body + '}</Show>'))
    await check(card('<For each={items} keyed={false}>{on=>' + body + '}</For>'))
    await check(card('<For each={items}>{(x,on)=>' + body + '}</For>'))
    for (const input of [
      card('<Show keyed when={ok}>{on=>' + body + '}</Show>'),
      card('<For each={items}>{on=>' + body + '}</For>'),
      'import {createMemo} from "other";const on=createMemo(fn);' + card(body)
    ]) {
      const result = await lintBothEntries(input, 'tsx', solid)
      assertEntryParity(input, result)
      assert.strictEqual(result.native.status, 'failed')
    }
  })
  it('keeps only reachable control branches and preserves placement through nested controls', async () => {
    const branches = await scss(card('<Show when={false} fallback={<p class="empty"/>}><p class="body"/></Show>'))
    assert.ok(!branches.includes('.body') && branches.includes('> .empty'))
    const output = await scss(
      card(
        '<NoHydration><Hydration><Reveal><Loading fallback={<p class="waiting"/>}><Repeat count={n}>{i=><p class="row"/>}</Repeat></Loading></Reveal></Hydration></NoHydration>'
      )
    )
    for (const name of ['row', 'waiting']) assert.ok(output.includes('> .' + name), output)
    await check(card('<For each={xs} fallback={<p class="empty"/>} {...props}>{x=><p class="item"/>}</For>'), [
      relation
    ])
    await check(card('<For each={xs}>{renderer}</For>'), [relation])
  })
  it('uses the same diagnostic ranges in CLI file, stdin, generation, and ESTree', async function () {
    this.timeout(30000)
    const input =
      '// 🌱\n<div class={["card-box",props.class]}><For each={rows}>{x=>x.name ?? <li/>}</For><p class="body">{xs.map(x=>{const rows=[];xs.forEach(y=>rows.push(<div class="n-box"/>));return <Card icon={<span/>}>{rows}</Card>})}</p></div>;const item=x=><li class="entry"/>;const ItemList=memo(props=><List {...props}>{xs.map(item)}</List>)'
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'spiracss-solid-'))
    try {
      await fs.writeFile(path.join(dir, 'spiracss.config.js'), "module.exports={jsx:{dialect:'solid'}}")
      await fs.writeFile(path.join(dir, 'source.tsx'), input)
      const cli = (entry: string, args: string[], text = input) =>
        spawnSync(process.execPath, [path.resolve('dist', entry + '.js'), ...args], {
          cwd: dir,
          input: text,
          encoding: 'utf8'
        })
      for (const mode of ['root', 'selection'] as const) {
        const expected = await check(
          input,
          [
            dynamic,
            missing,
            'ELEMENT_PARENT_OF_BLOCK',
            missing,
            'ELEMENT_WITHOUT_BLOCK_ANCESTOR',
            ...(mode === 'root' ? ['ROOT_NOT_BLOCK'] : [])
          ],
          solid,
          'tsx',
          mode
        )
        const ranges = (errors: typeof expected.errors) => errors.map((e) => [e.code, e.range, e.position])
        for (const args of [['source.tsx'], ['--stdin', '--format', 'tsx']])
          for (const bin of ['html-lint', 'cli']) {
            const result = cli(bin, ['--json', '--' + mode, ...(bin === 'cli' ? ['--dry-run'] : []), ...args])
            const json = JSON.parse(result.stdout)
            assert.deepStrictEqual(ranges(json.errors), ranges(expected.errors))
            if (bin === 'cli') assert.deepStrictEqual(json.files, [])
          }
      }
      const ignored = JSON.parse(cli('cli', ['--json', '--dry-run', '--ignore-structure-errors', 'source.tsx']).stdout)
      assert.ok(ignored.files.length > 0 && !ignored.ok)
      for (const args of [['source.tsx'], ['--stdin', '--format', 'tsx']]) {
        const formatted = cli('html-format', args)
        assert.strictEqual(formatted.stdout, input)
        assert.match(formatted.stderr, /skipped/i)
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
  it('keeps an unknown leading class distinct from a known prefix', async () => {
    await check('<div class={[props.class,"card-box"]}><p class="row"/></div>', [dynamic, relation])
    await check('<Card class={["card-box",{[key]:false}]}/>', [dynamic])
  })
  it('skips unreachable JSX in a direct callback', async () => {
    await check(card('<For each={items}>{x=>false && <p/>}</For>'))
  })
  it('follows relocated elements through component wrappers', async () => {
    await check(card('<Portal><Child><p class="body"/></Child></Portal>'), [relation])
    await check('import {createPortal} from "react-dom";const App=()=>createPortal(<p class="body"/>,target)', [
      relation
    ])
    await check('<Portal><p class="body"/></Portal>', [relation])
    await check('<template><Teleport :disabled="false"><div class="card-box"/></Teleport></template>', [], solid, 'vue')
  })
  it('protects component and expression syntax in explicit TSX fragments', () => {
    for (const source of [
      '<div><Card><p>t</p></Card></div>',
      '<ul>{items.map(i=><li>{i}</li>)}</ul>',
      '<div>{a > b && <p/>}</div>',
      '<div {...props}><p/></div>'
    ]) {
      const result = insertPlaceholdersWithInfo(source, {}, 'class', { format: 'tsx' })
      assert.strictEqual(result.html, source)
      assert.ok(result.hasTemplateSyntax)
    }
  })
  it('rejects structural changes when formatting JSX', () => {
    const html = '<Card><p/></Card>'
    const result = insertPlaceholdersWithInfo(html, {}, 'class', { format: 'tsx' })
    assert.strictEqual(result.html, html)
    assert.strictEqual(result.hasTemplateSyntax, true)
    const safe = '<div class="card-box"><p></p></div>'
    assert.strictEqual(
      insertPlaceholdersWithInfo(safe, {}, 'class', { format: 'jsx' }).html,
      safe.replace('<p>', '<p class="element">')
    )
  })
  const inside = (content: string) => card('<div class="body">' + content + '</div>')
  const block = '<div class="nested-box"/>'
  const badParent = 'ELEMENT_PARENT_OF_BLOCK'
  const importedPortal = 'import {createPortal} from "react-dom";'
  it('checks JSX in opaque expressions and optional calls', async () => {
    for (const value of ['x ?? NODE', '({k:NODE}).k', '({k:NODE})[x]', '(f(), NODE)', '(y=NODE)']) {
      const mapped = (node: string) => '{xs.map(x=>' + value.replace('NODE', node) + ')}'
      await check(inside(mapped(block)), [badParent])
      await check(card(mapped('<div class="Bad_Name"/>')), ['INVALID_BASE_CLASS'])
      assert.match(await scss(card(mapped('<p class="row"/>'))), /> \.row/)
    }
    await check(inside('{xs.map(x=>({k:' + block + '}))}'), [badParent])
    await check(card('{xs.map(x=>({k:<div class="Bad_Name"/>}))}'), ['INVALID_BASE_CLASS'])
    assert.match(await scss(card('{xs.map(x=>({k:<p class="row"/>}))}')), /> \.row/)
    await check(inside('{xs?.map(x=>' + block + ')}'), [badParent])
    await check(card('<For each={xs}>{x=>x.n ?? <li/>}</For>'), [missing])
    await check(card('<Show when={a} fallback={x ?? <li/>}>t</Show>'), [missing])
  })
  it('keeps a single child link when another branch returns the same const', async () => {
    const app = (wrapper: typeof card) =>
      'const App=()=>{const m=' + block + ';if(a)return ' + wrapper('{m}') + ';return m}'
    await check(app(inside), [badParent], resolveProjectOptions())
    const output = await scss(app(card))
    assert.match(output, /> \.nested-box/)
    assert.match(output, /scss\/nested-box.scss/)
  })
  it('checks secondary portal arguments separately', async () => {
    await check(importedPortal + inside('{createPortal(' + block + ',t.q(<li/>))}'), [missing])
  })
  it('recognizes a padded false binding on Teleport', async () => {
    await check('<template><Teleport :disabled=" false ">' + block + '</Teleport></template>', [], solid, 'vue')
  })
  it('preserves HTML formatting for HTML, Astro and Vue file inputs', async function () {
    this.timeout(15000)
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'spiracss-format-'))
    try {
      for (const ext of ['html', 'astro', 'vue']) {
        const file = path.join(dir, 'example.' + ext)
        await fs.writeFile(file, ext === 'html' ? '<DIV><P>t</P></DIV>' : card('{x}<img src="a"/><p>t</p>'))
        const result = spawnSync(process.execPath, [path.resolve('dist/html-format.js'), file], {
          cwd: dir,
          encoding: 'utf8'
        })
        assert.strictEqual(result.status, 0, result.stderr)
        assert.match(result.stdout, /<p class="element">t<\/p>/)
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
  it('accepts adjacent TSX siblings only when the fragment is preserved', () => {
    const format = (s: string) => insertPlaceholdersWithInfo(s, {}, 'class', { format: 'tsx' }).html
    assert.strictEqual(format('<p>a</p>\n<p>b</p>'), '<p class="block-box">a</p>\n<p class="block-box">b</p>')
    const unsafe = '<Card/>\n<p>b</p>'
    assert.strictEqual(format(unsafe), unsafe)
  })
  it('checks namespaced JSX tag names in both parsers', async () => {
    const result = await check('<a:b/>', [missing, 'INVALID_BASE_CLASS'])
    assert.ok(result.errors.some((e) => e.message.includes('<a:b>')))
    await check('<a:b class="card-box"/>')
  })
  it('keeps the guards of long short-circuit attributes', async () => {
    const operands = Array.from({ length: 12 }, (_, i) => 'a' + i)
    await check(
      '<div class="card-box" data-state={' + operands.join('||') + '}/>',
      operands.map(() => relation)
    )
    await check(card('<Show when={' + operands.join('||') + '}><p class="row"/></Show>'))
  })
  it('preserves the direct child link alongside new reference sites', async () => {
    for (const extra of [
      '<C children={m}/>',
      '<Show fallback={m}>t</Show>',
      '{createPortal(m,t)}',
      '{ok?m:null}',
      '{f(m)}'
    ]) {
      await check(importedPortal + 'const m=' + block + ';' + inside('{m}' + extra), [badParent])
    }
  })
  it('recognizes optional portal calls in both parsers', async () => {
    await check(importedPortal + card('{createPortal?.(<p class="row"/>,t)}'), [relation])
    await check('import * as DOM from "react-dom";' + card('{DOM?.createPortal(<p class="row"/>,t)}'), [relation])
  })
})

describe('JSX child structure', () => {
  const el = (children: string) => card('<div class="body">' + children + '</div>')
  const block = '<div class="n-box"/>'
  const bad = 'ELEMENT_PARENT_OF_BLOCK'
  const portal = "import {createPortal} from 'react-dom';"
  const app = (declaration: string, children: string) =>
    'const App=()=>{' + declaration + ';return ' + card(children) + '}'
  for (const [name, value, code] of [
    ['icon', '{xs.map(x=><Card icon={<li/>}/>)}', missing],
    ['invalid icon', '{xs.map(x=><Card icon={<div class="Bad_Name"/>}/>)}', 'INVALID_BASE_CLASS'],
    ['spread', '{xs.map(x=><Item {...{icon:<span/>}}/>)}', missing],
    ['portal target', '{xs.map(x=>createPortal(<div class="m-box"/>,t.q(<li/>)))}', missing],
    ['Solid For', '<For each={xs}>{x=><Item icon={<span/>}/>}</For>', missing],
    ['plain icon', '<Card icon={<li/>}/>', missing]
  ])
    it('checks detached ' + name, async () => {
      await check(portal + card(value), [code])
    })
  it('generates an independent icon block once', async () => {
    const output = await scss(card('{xs.map(x=><Card icon={<div class="icon-box"><p class="t"/></div>}/>)}'))
    assert.match(output, /icon-box\.scss/)
    assert.doesNotMatch(output, /> \.icon-box/)
  })
  for (const expression of [
    '(()=>{const rows=[]; xs.forEach(x=>rows.push(NODE)); return rows})()',
    '(()=>{let e; xs.forEach(x=>{e=NODE}); return e})()',
    'useMemo(()=>{const out=[]; xs.forEach(x=>out.push(NODE)); return out},[])',
    'xs.map(x=>{const e=NODE; return ys.map(y=>e)})',
    'xs.map(x=>{const {icon=NODE}=x; return icon})',
    'xs.map(({icon=NODE})=>icon)'
  ])
    it('connects ' + expression, async () => {
      const child = '{' + expression + '}'
      await check(el(child.replace('NODE', block)), [bad], resolveProjectOptions())
      assert.match(await scss(card(child.replace('NODE', '<li class="item"/>'))), /> \.item/)
    })
  it('checks constants used only in tests or props', async () => {
    await check(app('const m=<li/>', '{m != null && <Card icon={m}/>}'), [missing])
    await check(app('const m=<div class="m-box"><li/></div>', '{isValid(m) && <p class="row"/>}'), [missing])
    assert.match(await scss(app('const m=' + block, '{m != null && <Card icon={m}/>}')), /n-box\.scss/)
  })
  it('preserves exclusive and predicate branches nested in opaque expressions', async () => {
    await check('<>{x ?? (a ? <div class="a-box"/> : <div class="b-box"/>)}</>')
    await check(el('{x ?? (f(' + block + ') && x)}'))
    await check(el('{x ?? (f(<li/>) && x)}'), [missing])
  })
  it('ignores type wrappers when reading a property', async () => {
    for (const receiver of ['(m as any).key', 'm!.key', 'm?.key'])
      await check(app('const m=' + block, '<p class="count">{' + receiver + '}</p><Card icon={m}/>'))
  })
  for (const [name, n, statement] of [
    ['branches', 20, (i: number) => 'const v' + (i + 1) + '=c?v' + i + ':[v' + i + ',<p class="b"/>];'],
    ['objects', 20, (i: number) => 'const v' + (i + 1) + '={...v' + i + ',k:v' + i + '};'],
    ['assignments', 200, () => 'a=[b,d,<p class="a"/>];b=[a,d];d=[a,b];']
  ] as const)
    it('does not re-expand ' + name, async () => {
      const body = Array.from({ length: n }, (_, i) => statement(i)).join('')
      const source = n === 20 ? 'const v0=<p class="a"/>;' + body + 'return v20' : 'let a,b,d;' + body + 'return a'
      await check('const App=()=>' + card('{xs.map(x=>{' + source + '})}'))
    })
  it('resolves element reuse but reports dynamic teleport placement', async () => {
    await check(
      app('const spinner=<p class="spinner"/>', '{a ? spinner : <p class="t"/>}{b ? spinner : <p class="u"/>}')
    )
    await check('<template><Teleport :disabled="x">' + block + '</Teleport></template>', [relation], solid, 'vue')
  })
  it('keeps optional accessor reads correlated at both parser entries', async () => {
    const item = '<i class={{row:on?.(),name:!on()}}/>'
    for (const source of [
      card('<Show>{on=>' + item + '}</Show>'),
      card('<For keyed={false}>{on=>' + item + '}</For>'),
      'import {createSignal} from "solid-js";const [on]=createSignal?.(true);' + card(item),
      'import {createMemo} from "solid-js";const on=createMemo?.(()=>true);' + card(item)
    ]) {
      const output = await scss(source)
      assert.match(output, /> \.row/)
      assert.match(output, /> \.name/)
    }
  })
  it('retains the selected Solid operand and distinguishes array assignment from own keys', async () => {
    await check('<div class={0 && "card-box"}/>', [missing, 'INVALID_BASE_CLASS'], resolveProjectOptions())
    const source = '<div class={["card-box",(true ? -0 : 1) && 1 && "u-a"]}/>'
    const result = await check(source, ['INVALID_BASE_CLASS', 'ROOT_NOT_BLOCK'])
    assert.deepStrictEqual(result.errors[0].range, [source.indexOf('-0'), source.indexOf('-0') + 2])
    await check('<div class={["card-box",["__proto__", {["__proto__"]:true}]]}/>')
    await check('<div class={{"card-box":true,["__proto__"]:true}}/>', ['UNCLASSIFIED_CLASS_TOKEN'])
  })
  it('selects only reachable children, attributes and first matches in source order', async () => {
    const bad = '<i class="Bad_Name"/>'
    const imports = 'import {Switch,Match,Show,For} from "solid-js";'
    for (const cfg of [solid, resolveProjectOptions()]) {
      for (const content of [
        '{(true?false:true)&&' + bad + '}<Card icon={`` ?? ' + bad + '}/>',
        '<Show when={x ? 0n : (`` ?? true)}>' + bad + '</Show>',
        '<Show when={x ? false : (x && !' + bad + ')}/>',
        '<Card icon={x ?? (x && !' + bad + ')}/>',
        '<Card children={' + bad + '} {...{...p,children:null}}/>',
        '<Show when={false} {...{fallback:' + bad + ',...{},foo(){}}} fallback={null}/>',
        '<For {...{...p,each:true ? [] : [0]}}>{x=>' + bad + '}</For>',
        '<Switch fallback={' +
          bad +
          '}>{/*x*/}<>{[<Match when={x}/>,<Match when={!x}/>]}</><Match when={true}>' +
          bad +
          '</Match></Switch>',
        '<Switch><Match when={x}/><Match when={true}>{x && ' + bad + '}</Match></Switch>'
      ])
        await check(imports + card(content), [], cfg)
      const output = await scss(imports + card('<Card {...{...p, children:<i class="row"/>,foo(){}}}/>'), 'tsx', cfg)
      assert.match(output, /> \.row/)
      await check(
        card('<span class="slot"><Card {...{...p,children:<b class="b-box"/>}}/></span>'),
        ['ELEMENT_PARENT_OF_BLOCK'],
        cfg
      )
    }
  })
  it('shares failed conditions across long Switch arms and keeps their roots exclusive', async () => {
    const items = Array.from({ length: 200 }, (_, i) => '<Match when={a' + i + '}><div class="a-box"/></Match>').join(
      ''
    )
    await check('<Switch fallback={<div class="b-box"/>}>' + items + '</Switch>')
  })
  it('keeps the Switch branch limit at 256', async () => {
    for (const n of [7, 8])
      await check(
        card(
          '<Switch>' +
            Array.from({ length: n }, (_, i) => '<Match when={a' + i + ' && b' + i + '}><p class="row"/></Match>').join(
              ''
            ) +
            '</Switch>'
        ),
        n === 7 ? [] : [relation]
      )
  })
})

describe('JSX initializer ownership', () => {
  const invalid = 'INVALID_BASE_CLASS'
  const defaults = resolveProjectOptions()
  const examples = [
    {
      name: 'recursive React renderer',
      source: `export const Tree = ({ root }: { root: Node }) => {
        const renderNode = (node: Node) => (
          <div className="Bad_Name">
            <p>{node.name}</p>
            {node.children.map(renderNode)}
          </div>
        )
        return <div className="tree-box">{renderNode(root)}</div>
      }`,
      codes: [invalid, missing, 'ROOT_NOT_BLOCK'],
      generated: ['node-box.scss', 'tree-box.scss', '> .name']
    },
    {
      name: 'component passed to its own map',
      source: 'const Tree=({n})=><div class="tree-box"><li/>{n.map(Tree)}</div>',
      codes: [missing],
      generated: ['tree-box.scss', '> .item']
    },
    {
      name: 'mutually recursive renderers',
      source:
        'const A=()=><div class="a-box"><li/>{x.map(B)}</div>; const B=()=><div class="b-box"><span/>{x.map(A)}</div>',
      codes: [missing, missing],
      generated: ['a-box.scss', 'b-box.scss', '> .item', '> .label']
    },
    {
      name: 'another constant used by a recursive component',
      source: 'const a=<div class="Bad_Name"/>; const T=()=><div class="t-box">{xs.map(T)}{a}</div>',
      codes: [invalid],
      generated: ['t-box.scss', 'node-box.scss']
    },
    {
      name: 'recursive Solid For',
      source: 'const Node=p=><div class="node-box"><p/><For each={p.cs}>{Node}</For></div>',
      config: solid,
      codes: [missing],
      generated: ['node-box.scss', '> .row']
    },
    {
      name: 'children followed by an unknown spread',
      source: 'const m=<div class="Bad_Name"/>; <Card children={m} {...p}/>',
      codes: [invalid],
      generated: ['node-box.scss']
    },
    {
      name: 'children replaced by text',
      source: 'const m=<li/>; <div class="card-box" children={m}>text</div>',
      codes: [missing],
      generated: ['node-box.scss', 'card-box.scss'],
      replacement: '<li class="node-box"/>'
    }
  ]
  for (const { name, source, config = defaults, codes, generated, replacement } of examples) {
    it('checks ' + name + ' once', async () => {
      await check(source, codes, config)
    })
    it('generates ' + name + ' once', async () => {
      const valid = source
        .replace('Bad_Name', 'node-box')
        .replace('<p>', '<p className="name">')
        .replace('<li/>', replacement ?? '<li class="item"/>')
        .replace('<span/>', '<span class="label"/>')
        .replace('<p/>', '<p class="row"/>')
      await check(valid, [], config)
      const parser = (await loadMarkupParsers(['tsx'])).tsx!
      assert.ok(parser.available)
      const files = generateFromMarkupDocument(parser.parse(valid, 'root', config), '/test', true, config)
      for (const value of generated) {
        const count = files.reduce(
          (n, file) =>
            n +
            (value.endsWith('.scss')
              ? Number(path.basename(file.path) === value)
              : file.content.split(value).length - 1),
          0
        )
        assert.strictEqual(count, 1, value)
      }
      if (name === 'mutually recursive renderers')
        assert.deepStrictEqual(files.map((file) => file.path).sort(), ['a-box.scss', 'b-box.scss'])
      if (replacement) assert.ok(files.every((file) => !file.content.includes('> .node-box')))
    })
  }
  it('keeps the inner child of a replaced initializer under its original parent', async () => {
    const source =
      'const m=<div class="test-box"/>; const n=<div class="n-box"><p class="row">{m}</p></div>; <div class="card-box" children={n}>text</div>'
    await check(source, ['ELEMENT_PARENT_OF_BLOCK'], defaults)
    const output = await scss(source.replace('test-box', 'label'))
    assert.match(output, /> \.row [^}]*> \.label/)
  })
  it('keeps a local child that may be overwritten by a spread', async () => {
    for (const result of ['return <Wrap children={k} {...rest}/>', 'const w=<Wrap children={k} {...rest}/>;return w']) {
      const source = card('<p class="body">{xs.map(x=>{const k=<div class="n-box"/>;' + result + '})}</p>')
      await check(source, ['ELEMENT_PARENT_OF_BLOCK'], defaults)
      assert.match(await scss(source.replace('n-box', 'row')), /> \.body [^}]*> \.row/)
    }
  })
  it('checks the return of a renderer whose only use was replaced', async () => {
    const renderer = 'const fn=x=><p class="row"/>;const App=()=>'
    await check(
      renderer + card('<Wrap children={fn}>text</Wrap>'),
      ['ROOT_NOT_BLOCK', 'ELEMENT_WITHOUT_BLOCK_ANCESTOR'],
      defaults
    )
  })
})
describe('Named children of a Block in Suspense fallback', () => {
  const defaults = resolveProjectOptions()
  const wrap = (body: string) => '<Suspense fallback={' + body + '}><Body /></Suspense>'
  it('generates the child selector in the fallback Block', async () => {
    const source =
      'const App=()=>{const item=<p className="message"/>;return ' +
      wrap('<div className="load-box">{item}</div>') +
      '}'
    assert.match(await scss(source, 'tsx', defaults), /\.load-box\)[\s\S]*> \.message/)
  })
})
