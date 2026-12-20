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
      await check('const render=(x:number)=><li/>;' + card('<List children={render}/>'), [missing], config)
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
          [dynamic, missing, 'ELEMENT_PARENT_OF_BLOCK', 'ELEMENT_WITHOUT_BLOCK_ANCESTOR', missing],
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
  it('does not reconnect unreachable returns or lose a returned local const', async () => {
    await check(card('<For each={items}>{x=>false && <p/>}</For>'))
    const output = await scss(card('<List>{()=>{const row=<p class="item"/>;return row}}</List>'))
    assert.ok(output.includes('> .item'), output)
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
    for (const value of ['x ?? NODE', '({k:NODE})', '({k:NODE})[x]', '(f(), NODE)', '(y=NODE)']) {
      const mapped = (node: string) => '{xs.map(x=>' + value.replace('NODE', node) + ')}'
      await check(inside(mapped(block)), [badParent])
      await check(card(mapped('<div class="Bad_Name"/>')), ['INVALID_BASE_CLASS'])
      assert.match(await scss(card(mapped('<p class="row"/>'))), /> \.row/)
    }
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
  it('links fallback and portal arguments like direct children', async () => {
    for (const name of ['Show', 'Errored']) {
      const source =
        'const fb=' +
        (name === 'Errored' ? '()=>' : '') +
        block +
        ';' +
        inside('<' + name + ' when={a} fallback={fb}>t</' + name + '>')
      await check(source, [badParent])
      assert.match(await scss(source.replace(block, '<p class="empty"/>')), /> \.empty/)
    }
    await check(importedPortal + 'const m=<p class="row"/>;' + card('{createPortal(m,t)}'), [relation])
  })
  it('checks local JSX once at the callback site', async () => {
    for (const body of [
      'let e;e=NODE;return e',
      'const e=x?NODE:null;return e',
      'const e=[NODE];return e',
      'x.push(NODE);return x',
      'const list=[];const alias=list;alias.push(NODE);return list',
      'const list=[];list["push"](NODE);return list',
      'const {e}={e:NODE};return e',
      'const render=()=>NODE;return render()',
      'function render(){return NODE}return render()',
      'const e=NODE; return x ? e : null'
    ]) {
      await check(
        inside(
          '{xs.map(x=>{const unused=<div class="other-box"/>;const bad=<li/>;' + body.replace('NODE', block) + '})}'
        ),
        [missing, badParent, badParent]
      )
    }
    const output = await scss(card('{xs.map(x=>{let e;if(x)e=<p class="first"/>;else e=<p class="last"/>;return e})}'))
    for (const name of ['first', 'last']) assert.ok(output.includes('> .' + name), output)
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
  it('links local JSX through fragments and compound children', async () => {
    for (const expression of ['x ?? item', 'x && item', 'x ? item : null', '[item]', '({k:item})[x]']) {
      await check(inside('{xs.map(x=>{const item=' + block + ';return <>{' + expression + '}</>})}'), [badParent])
      await check('const item=' + block + ';' + inside('{' + expression + '}'), [badParent])
    }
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
  it('checks JSX used only in a returned condition without emitting it as a child', async () => {
    for (const expression of ['f(<li/>) ? x : null', 'f(<li/>) && x']) {
      await check(card('{xs.map(x=>' + expression + ')}'), [missing])
    }
    const result = await scss(card('{xs.map(x=>f(<p class="unused"/>) ? <p class="row"/> : null)}'))
    assert.ok(result.includes('> .row') && !result.includes('.unused'))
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
  it('links an immutable element in a nested callback at its child position', async () => {
    const output = await scss(
      card(
        '{gs.map(g=>{const tag=<b class="tag"/>;return <ul class="list">{g.items.map(i=><li class="item">{tag}</li>)}</ul>})}'
      )
    )
    assert.match(output, /> \.item [^}]*> \.tag/)
  })
  it('does not render a member receiver in the count', async () => {
    const rows = (item: string) =>
      card(
        '<List>{()=>{const rows=items.map(i=>' +
          item +
          ');return <><p class="count">{rows.length} items</p>{rows}</>}}</List>'
      )
    await check(rows('<div class="item-box"/>'))
    const output = await scss(rows('<li class="item"/>'))
    assert.match(output, /> \.item/)
    assert.doesNotMatch(output, /> \.count [^}]*> \.item/)
    await check(app('const m=' + block, '<p class="count">{m.key}</p><Card icon={m}/>'))
  })
  it('checks constants used only in tests or props', async () => {
    await check(app('const m=<li/>', '{m != null && <Card icon={m}/>}'), [missing])
    await check(app('const m=<div class="m-box"><li/></div>', '{isValid(m) && <p class="row"/>}'), [missing])
    assert.match(await scss(app('const m=' + block, '{m != null && <Card icon={m}/>}')), /n-box\.scss/)
  })
  it('counts only the value use in a conditional', async () => {
    assert.match(await scss(app('const m=<p class="row"/>', '{m !== null ? m : null}')), /> \.row/)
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
  it('discards attributes in an unreachable named callback branch', async () => {
    await check('const render=()=>false && <Card icon={<li/>}/>;' + card('{xs.map(render)}'))
  })
  it('still checks a declaration when only its reference is unreachable', async () => {
    await check(card('{xs.map(x=>{const m=<li/>;return false && m})}'), [missing])
    await check(el('{xs.map(x=>{const m=' + block + ';return false && m})}'), [bad])
  })
  it('keeps predicate-only locals independent and skips unreachable subtrees', async () => {
    for (const test of [
      'if(f(NODE)) breakHere()',
      'while(f(NODE)) break',
      'for(;f(NODE);) break',
      'const t=f(NODE) && x'
    ]) {
      const source = el('{xs.map(x=>{' + test + ';return false ? <C icon={<li/>}/> : null})}')
      await check(source.replace('NODE', block))
      await check(source.replace('NODE', '<li/>'), [missing])
    }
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
  it('links one conditional separator across callback and module scopes', async () => {
    const sep = 'const sep=<hr class="sep"/>'
    assert.match(await scss(app(sep, '{xs.map((x,i)=><li class="item">{i>0 && sep}</li>)}')), /> \.item [^}]*> \.sep/)
    assert.match(await scss(sep + ';export const App=()=>' + card('{a && sep}')), /> \.sep/)
  })
  it('reports ambiguous element reuse and dynamic teleport placement', async () => {
    await check(
      app('const spinner=<p class="spinner"/>', '{a ? spinner : <p class="t"/>}{b ? spinner : <p class="u"/>}'),
      [relation]
    )
    await check('<template><Teleport :disabled="x">' + block + '</Teleport></template>', [relation], solid, 'vue')
  })
  it('does not let a moved reference hide an in-place child', async () => {
    for (const moved of ['<Portal>{m}</Portal>', '{createPortal(m,t)}'])
      await check(portal + 'const m=' + block + ';' + el('{a && m}' + moved), [bad])
  })
  it('checks both an inline callback result and a relocated use', async () => {
    await check('const m=' + block + ';' + el('{xs.map(x=>m)}<Portal>{m}</Portal>'), [bad])
    await check('const m=<p class="row"/>;' + card('{m}<Portal>{m}</Portal>'), [relation])
    assert.match(await scss('const m=<p class="row"/>;' + card('{xs.map(x=>x && m)}')), /> \.row/)
  })
  it('treats arguments of an unknown function as possible output', async () => {
    await check(app('const m=' + block, '<p class="count">{label(m)}</p><Card icon={m}/>'), [bad])
  })
  it('attaches unused local JSX and mutable initializers to the call site', async () => {
    await check(el('{xs.map(x=>{const unused=' + block + ';return <p class="row"/>})}'), [bad])
    const output = await scss(card('{xs.map(x=>{let e=<div class="sub-box"/>;return <div class="wrapper">{e}</div>})}'))
    assert.match(output, /> \.sub-box/)
    assert.doesNotMatch(output, /> \.wrapper [^}]*> \.sub-box/)
    await check(app('const helper=()=>' + block, '<div class="body">{xs.map(x=>x)}</div>'))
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
      codes: [invalid, 'ROOT_NOT_BLOCK', missing],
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
      generated: ['t-box.scss', 'node-box.scss', '> .node-box']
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
  it('keeps the ancestor of a possible function child across component spreads', async () => {
    const renderer = 'const fn=x=><p class="row"/>;const App=()=>'
    const child = '<Wrap children={fn} {...rest}/>'
    await check(renderer + child, ['ELEMENT_WITHOUT_BLOCK_ANCESTOR'], defaults)
    await check(renderer + card(child), [], defaults)
    assert.match(await scss(renderer + card(child)), /> \.row/)
  })
  it('retains exclusive return roots and simultaneous siblings', async () => {
    const many = Array.from({ length: 400 }, (_, i) => 'if(x===' + i + ')return <div class="a-box"/>;').join('')
    const roots = '{(()=>{' + many + 'return null})()}'
    await check('<>' + roots + '</>', [], defaults)
    await check('<>' + roots + '<div class="b-box"/></>', ['MULTIPLE_ROOT_ELEMENTS'], defaults)
  })
})

describe('Block ancestry of named JSX renderers', () => {
  const defaults = resolveProjectOptions()
  const error = 'ELEMENT_WITHOUT_BLOCK_ANCESTOR'
  const fn = 'const fn=x=><p class="row"/>;'
  const child = '<Comp children={fn} {...props}/>'
  const item = 'const item=(x:Item)=><li className="item">{x.name}</li>;'
  it('checks a named map callback under memo and a spread', async () => {
    await check(
      item + 'export const ItemList=memo((props:Props)=><List {...props}>{props.items.map(item)}</List>)',
      [error],
      defaults
    )
  })
  for (const [name, expression] of [
    ['a const returned later', 'const App=()=>{const el=' + child + ';return el}'],
    ['a let returned later', 'const App=()=>{let el=' + child + ';return el}'],
    ['memo', 'const App=memo(()=>' + child + ')'],
    ['forwardRef', 'const App=forwardRef((props,ref)=>' + child + ')'],
    ['useMemo', 'const App=()=>useMemo(()=>' + child + ',[])'],
    ['a React root', 'createRoot(el).render(' + child + ')'],
    ['a Solid root', 'render(()=>' + child + ',root)'],
    ['a wrapper call', 'const App=()=>{return wrap(' + child + ')}'],
    ['a returned array', 'const App=()=>[' + child + ']'],
    ['an array constant', 'const App=()=>{const a=[' + child + '];return a}'],
    ['a standalone array', '[' + child + ']'],
    ['a route table', 'const routes=[{element:' + child + '}]'],
    ['a later assignment', 'const App=()=>{let el;el=' + child + ';return el}'],
    ['an object', 'const App=()=>({element:' + child + '})'],
    ['an outer spread', 'const App=()=><Wrap {...p}>' + child + '</Wrap>'],
    ['a returned component', 'const App=()=>' + child],
    ['a standalone expression', child],
    ['children without a spread', 'memo(()=><Comp children={fn}/>)'],
    ['a fragment without props', 'memo(()=><>{xs.map(fn)}</>)'],
    ['a nested child after a spread', 'const App=()=><Comp {...props}>{fn}</Comp>']
  ]) {
    it('checks a renderer in ' + name, async () => {
      for (const config of [defaults, solid]) await check(fn + expression, [error], config)
    })
  }
  it('keeps checking descendants of a renderer until a Block encloses them', async () => {
    const render = (content: string) =>
      'const fn=x=><Wrap>' + content + '</Wrap>;const App=memo(()=><List {...p}>{xs.map(fn)}</List>)'
    const row = '<p class="row"/>'
    await check(render(row), [error], defaults)
    await check(render(card(row)), [], defaults)
  })
  it('accepts a Block around the use or returned by the renderer', async () => {
    const list = '<List {...props}>{xs.map(item)}</List>'
    await check(item + 'const App=memo(props=>' + card(list) + ')', [], defaults)
    await check('const item=x=><div class="item-box"/>;const App=memo(props=>' + list + ')', [], defaults)
  })
  it('treats inline JSX the same in children and nested content across a spread', async () => {
    await check('const App=()=><Comp children={<p class="row"/>} {...props}/>', [], defaults)
    await check('const App=()=><Comp {...props}><p class="row"/></Comp>', [], defaults)
  })
})

describe('JSX inside calls in a returned branch', () => {
  const defaults = resolveProjectOptions()
  it('checks a local element once when a later branch supplies the outer JSX', async () => {
    for (const test of [
      'a?xs.map(x=>{const v=<p class="row"/>;return v}):<div class="a-box"/>',
      'a?<div class="a-box"/>:xs.map(x=>{const v=<p class="row"/>;return v})'
    ]) {
      await check('const A=()=>' + test, ['ELEMENT_WITHOUT_BLOCK_ANCESTOR'], defaults)
    }
  })
  it('checks a renderer with multiple uses and a local element inside an IIFE', async () => {
    await check(
      'const fn=()=>a?(()=>{const v=<p class="row"/>;return v})():<div class="a-box"/>;const A=()=> <Wrap {...p}>{xs.map(fn)}{xs.map(fn)}</Wrap>',
      ['ELEMENT_WITHOUT_BLOCK_ANCESTOR'],
      defaults
    )
  })
})

describe('Independent returns inside a conditional', () => {
  it('checks each method once, in either branch and both AST traversal orders', async () => {
    for (const branch of [
      'a?({r(){return <p class="row"/>}}).r():<div class="a-box"/>',
      'a?<div class="a-box"/>:({r(){return <p class="row"/>}}).r()'
    ]) {
      const local = await check(
        'const App=()=>{let el;el=' + branch + ';return el}',
        ['ROOT_NOT_BLOCK', 'ELEMENT_WITHOUT_BLOCK_ANCESTOR'],
        resolveProjectOptions()
      )
      const direct = await check('const App=()=>' + branch, ['ELEMENT_WITHOUT_BLOCK_ANCESTOR'], resolveProjectOptions())
      assert.strictEqual(local.coverage.elements, 2)
      assert.strictEqual(direct.coverage.elements, 2)
    }
  })
})

describe('Nested renderer inside an attribute', () => {
  it('keeps explicit children of the renderer under their enclosing Block', async () => {
    const source =
      'const fn=x=><Wrap children={<div class="n-box"/>}/>;const App=()=><Card icon={<div class="icon-box"><p class="inner">{xs.map(fn)}</p></div>}/>'
    await check(source, ['ELEMENT_PARENT_OF_BLOCK'], resolveProjectOptions())
    assert.match(await scss(source.replace('n-box"', 'row"')), /> \.inner [^}]*> \.row/)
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
  it('keeps the Block around a named callback with a nested map', async () => {
    const source =
      'const renderGroup=(group:Group)=>group.items.map(item=><li className="item" key={item.id}/>);' +
      'export const App=()=>' +
      wrap('<ul className="load-box">{groups.map(renderGroup)}</ul>')
    for (const config of [defaults, solid])
      await check(config === solid ? source.replaceAll('className=', 'class=') : source, [], config)
  })
  it('detects a Block returned under an Element by a named callback', async () => {
    const source =
      'const card=x=><div className="n-box"/>;const App=()=>' +
      wrap('<div className="load-box"><p className="inner">{xs.map(card)}</p></div>')
    for (const config of [defaults, solid])
      await check(
        config === solid ? source.replaceAll('className=', 'class=') : source,
        ['ELEMENT_PARENT_OF_BLOCK'],
        config
      )
  })
})

describe('Named JSX with multiple uses', () => {
  const defaults = resolveProjectOptions()
  const tree = (extra = '') =>
    'const renderNode = node => {' +
    'const renderKids = kids => <div className="kids-box">{kids.map(kid=>kid.kids.map(renderKids))}{kids.map(renderNode)}</div>;' +
    'return <div className="node-box">' +
    extra +
    '{renderKids(node.kids)}</div>};' +
    'export const Tree = ({root}) => <div className="tree-box">{renderNode(root)}</div>'
  it('checks the outer renderer even when a recursive helper references it', async () => {
    await check(
      tree('<p className="label"><div className="card-box"/></p><span/>'),
      ['ELEMENT_PARENT_OF_BLOCK', missing],
      defaults
    )
  })
  it('generates all three Blocks of the recursive tree once', async () => {
    const files: { path: string }[] = JSON.parse(await scss(tree(), 'tsx', defaults))
    assert.deepStrictEqual(files.map((file) => path.basename(file.path)).sort(), [
      'kids-box.scss',
      'node-box.scss',
      'tree-box.scss'
    ])
  })
  function selectorPaths(output: string) {
    const paths = new Set<string>()
    for (const file of JSON.parse(output)) {
      const stack = [path.basename(file.path, '.scss')]
      for (const token of file.content.replace(/\/\/[^\n]*/g, '').matchAll(/([^{};]*)\{|\}/g)) {
        if (token[0] === '}') stack.pop()
        else {
          const child = token[1].match(/>\s*\.([\w-]+)/)?.[1]
          stack.push(child ?? '')
          if (child) paths.add(stack.filter(Boolean).join('>'))
        }
      }
    }
    return paths
  }

  function checkPaths(output: string) {
    const [{ content }] = JSON.parse(output)
    assert.match(content.replace(/\/\/[^\n]*/g, ''), /> \.link\s*\{\s*> \.label\s*\{\s*\}\s*\}\s*> \.label\s*\{/)
  }
  for (const format of ['tsx', 'astro'] as const) {
    it('keeps both the wrapped and bare selector paths in ' + format, async () => {
      const source =
        '<ul class="menu-box">{items.map(item=>{const label=<span class="label">{item.name}</span>;' +
        'return item.href ? <a class="link" href={item.href}>{label}</a> : label})}</ul>'
      checkPaths(await scss(source, format, defaults))
    })
  }
  it('keeps an array child and a wrapped child in the same Astro slot', async () => {
    const source =
      '<ul class="menu-box">{xs.map(x=>{const label=<span class="label"/>;' +
      'return <Card>{[label]}<a class="link">{label}</a></Card>})}</ul>'
    checkPaths(await scss(source, 'astro', defaults))
  })
  it('checks a bare Block even when another branch wraps it in a prop', async () => {
    const source =
      '<div className="menu-box"><p className="body">{items.map(item=>{const card=<div className="card-box"/>;' +
      'return item.tip ? <Tooltip content={<div className="tip-box">{card}</div>}/> : card})}</p></div>'
    await check(source, ['ELEMENT_PARENT_OF_BLOCK'], defaults)
  })
  it('prefers a plain child over a type assertion', async () => {
    const source =
      'const App=()=>{const tip=<div class="t-box"/>;return <div class="a-box"><div class="b-box">{tip as ReactNode}</div><p class="x">{tip}</p></div>}'
    await check(source, ['ELEMENT_PARENT_OF_BLOCK'], defaults)
  })
  it('keeps the bare path through a transparent fallback', async () => {
    const source =
      '<ul class="menu-box">{xs.map(x=>{const label=<span class="label"/>;' +
      'return [<a class="link">{label}</a>,<Show when={x} fallback={label}>x</Show>]})}</ul>'
    checkPaths(await scss(source))
  })
  it('prefers a returned renderer over a direct child used only in a condition', async () => {
    const source =
      '<div class="menu-box"><p class="body">{(()=>{const row=()=> <div class="node-box"/>;' +
      'return test(<List>{row}</List>) && xs.map(row)})()}</p></div>'
    await check(source, ['ELEMENT_PARENT_OF_BLOCK'])
  })
  it('keeps the independent renderer check outside a child callback', async () => {
    const source =
      'const row=x=><p class="item"/>;const App=()=>{if(c)return xs.map(row);' +
      'return <div class="a-box">{test(<List>{row}</List>) && xs.map(row)}</div>}'
    await check(source, ['ELEMENT_WITHOUT_BLOCK_ANCESTOR'], defaults)
  })
  it('does not treat a destructuring default as a second rendered Block', async () => {
    const source =
      '<div class="menu-box">{xs.map(x=>{const tip=<div class="tip-box"/>;const {item=tip}=x;' +
      'return item ? <div class="row-box">{tip}</div> : null})}</div>'
    await scss(source)
  })

  const label = 'const label=<span class="label"/>;'
  const link = '<a class="link">{label}</a>'
  for (const [name, body] of [
    ['a mapped variable', 'const rows=xs.map(x=>{' + label + 'return x.href ? ' + link + ' : label});return rows'],
    [
      'push',
      'const rows=[];xs.forEach(x=>{' + label + 'if(x.href)rows.push(' + link + ');else rows.push(label)});return rows'
    ],
    ['an inline lookup', label + 'return ({a:' + link + ',b:label})[kind]']
  ])
    for (const format of ['tsx', 'astro'] as const)
      it('keeps both paths through ' + name + ' in ' + format, async () => {
        const output = await scss('<ul class="menu-box">{(()=>{' + body + '})()}</ul>', format, defaults)
        assert.deepStrictEqual(
          selectorPaths(output),
          new Set(['menu-box>link', 'menu-box>link>label', 'menu-box>label'])
        )
      })
  it('checks a bare Block returned through a mapped variable', async () => {
    const source =
      '<div class="menu-box"><p class="body">{gs.map(g=>{const rows=g.items.map(x=>{const card=<div class="card-box"/>;' +
      'return x.tip ? <Tooltip content={<div class="tip-box">{card}</div>}/> : card});return rows})}</p></div>'
    await check(source, ['ELEMENT_PARENT_OF_BLOCK'], defaults)
  })

  const transfers: Record<string, (a: string, b: string) => string> = {
    return: (a, b) => `if (flag) return ${a}; return ${b}`,
    conditional: (a, b) => `return flag ? ${a} : ${b}`,
    variable: (a, b) => `const result = flag ? ${a} : ${b}; return result`,
    push: (a, b) => `const rows = []; if (flag) rows.push(${a}); else rows.push(${b}); return rows`,
    array: (a, b) => `return [${a}, ${b}]`,
    lookup: (a, b) => `return ({yes: ${a}, no: ${b}})[key]`,
    helper: (a, b) => `const pick = () => flag ? ${a} : ${b}; return pick()`,
    useMemo: (a, b) => `return useMemo(() => flag ? ${a} : ${b}, [flag])`
  }

  for (const scope of ['module', 'component', 'callback', 'one level down', 'two levels down']) {
    it('keeps wrapped and bare paths for declarations at ' + scope, async () => {
      // Outside a child callback only a single child use links a declaration to its parent.
      const outer = scope === 'module' || scope === 'component'
      const element = '<span class="label"/>'
      const declaration = `const label = ${element};` + (outer ? `const bare = ${element};` : '')
      const branches = ['link', ''].map((wrapper) => ({
        jsx: wrapper ? `<a class="${wrapper}">{label}</a>` : outer ? '<>{bare}</>' : 'label',
        paths: wrapper ? [`menu-box>${wrapper}`, `menu-box>${wrapper}>label`] : ['menu-box>label']
      }))
      const expected = new Set(branches.flatMap((branch) => branch.paths))
      for (const [name, transfer] of Object.entries(transfers)) {
        for (const [first, second] of [branches, [...branches].reverse()]) {
          let body = (outer ? '' : declaration) + transfer(first.jsx, second.jsx)
          if (scope === 'two levels down') body = `const items = xs.map(x => { ${body} }); return items`
          if (scope === 'one level down' || scope === 'two levels down')
            body = `const rows = groups.map(g => { ${body} }); return rows`
          const source =
            (scope === 'module' ? declaration : '') +
            `const App = () => { ${scope === 'component' ? declaration : ''}
              return <ul class="menu-box">{data.map(d => { ${body} })}</ul> }`
          const output = await scss(source, 'tsx', defaults)
          assert.deepStrictEqual(selectorPaths(output), expected, name + ': ' + source)
          if (outer) {
            const shared = source.replace(`const bare = ${element};`, '').replace('<>{bare}</>', '<>{label}</>')
            await check(shared, [relation], defaults)
          }
        }
      }
    })
  }
})
