# SpiraCSS HTML to SCSS

VS Code extension that generates SpiraCSS SCSS files from HTML structure and can insert placeholder classes.

## Demo

![Demo](https://github.com/zetsubo-dev/spiracss/raw/master/vscode/spiracss-html-to-scss/demo.gif)

## About SpiraCSS

[SpiraCSS](https://spiracss.jp) is a CSS architecture designed to stay intact. HTML structure decides where styles belong, and Stylelint enforces it — no matter who writes, human or AI.

This extension is designed to be used with the [SpiraCSS Design Principles](https://spiracss.jp/architecture/principles/).

→ [See how it works](https://spiracss.jp)

## Requirements

- VS Code >= 1.99.0

## Features

- Generate SCSS from a selected HTML fragment or root block
- Insert placeholder classes (block-box / element)
- Reads naming and generator options from `spiracss.config.js`
- Generation logic is powered by `@spiracss/html-cli`

## Solid 2

In 0.7.0 or later, set `jsx: { dialect: 'solid' }` in the workspace folder's `spiracss.config.js` for Solid 2. Select the imports along with the JSX when aliases or namespace imports determine placement. The extension checks the selected source. You can select adjacent JSX or TSX siblings together. Placeholder insertion leaves JSX unchanged if the syntax tree would change beyond adding class attributes. Solid always inserts `class`.

For Solid 2, set `jsx: { dialect: 'solid' }` in `spiracss.config.js`. Only `class` counts. Nested arrays and objects assign keys in order. A later `false` removes the matching key. SpiraCSS recognizes `For`, `Repeat`, `Show`, `Switch`, `Match`, `Loading`, `Errored`, `Reveal`, `NoHydration` and `Hydration` without adding a DOM level. For an unkeyed list, use `For` with `keyed={false}`. A supported `fallback` shares the parent. `Switch` checks inline `Match` children in source order, including those in arrays, fragments and conditional expressions. The first match rules out later branches and `fallback`. Matches returned by variables or calls leave those branches open. A bare `when` means true. For `children` and supported `fallback` props, only the last explicit value is checked, including values in inline object spreads. Recognized accessors, including local signal and memo getters, can share a condition across `on()` and `on?.()`. Give `Dynamic` a static tag or a class.

SpiraCSS skips statically dead branches and contradictions on the same unchanged binding or registered zero-argument accessor in children, props and local checks, including `Dynamic` and `For`. Separate comparisons, property reads and unregistered calls are independent, so checks can include extra branches while retaining reachable ones.

Solid `class` preserves literal `0` through branches and short circuits, ignores `__proto__` in arrays and does not infer a runtime zero for `a` in `a && "x"`.

Write each Element directly under its intended parent. JSX children include fragments, arrays, `?:`, `&&`, `||`, `??`, inline function returns and JSX inside calls, including optional calls. A single same-scope `const x = <Item/>` can link through one direct `{x}` child. Reuse, aliases, data lookups such as `item.body`, calls to local renderers and values passed by `Show` or `For` do not establish a parent. Make shared UI a separate Block component. Even `describe(<div class="icon-box"/>)` places JSX at the call site. For text, use `describe(title)`.

Wrap React `createPortal` and Solid `Portal` content in a separate Block. Split Vue `<Teleport :disabled="x">` into local and moved branches. Astro now parses closing tags inside JSX attributes. `<Card children={v}/>` passes a prop. Use `<Card>{v}</Card>` for a slot.

For safety, SpiraCSS limits how many combinations of conditions it explores. If there are too many, normal generation stops with `SOURCE_RELATION_UNRESOLVED` or `DYNAMIC_CLASS_UNRESOLVED`. Nesting beyond 256 levels, including arrays and fragments, triggers `MAX_DEPTH_EXCEEDED`.

For JSX or TSX on stdin, pass `--format jsx` or `--format tsx` to the formatter. It preserves existing attribute names and adds `class` in Solid mode regardless of `htmlFormat.classAttribute`.

## Source-aware validation in 0.6.0

Version 0.6.0 uses the shared HTML CLI engine for HTML, WebC, JSX, TSX, Astro, and Vue, selected by editor language or file format. Parser assets are bundled. Diagnostics show original UTF-16 ranges when proven, with reasons and repair conditions; reports without a proven position remain in Output without a fabricated squiggle.

Generation reuses the parsed core document and stops by default on source violations or unresolved evidence. Dynamic configured data values can therefore produce different results from 0.5.1. Validation covers source, not component props forwarding, slots, rendered DOM, or complete language grammar. See the [source-aware HTML CLI reference](https://spiracss.jp/tooling/html-cli/#source-aware-engine-060) for API and parser boundaries.

## Commands

| Command                                            | Keybinding   |
| -------------------------------------------------- | ------------ |
| Generate SpiraCSS SCSS from Root                   | `Cmd+Ctrl+A` |
| Generate SpiraCSS SCSS from Selection              | `Cmd+Ctrl+S` |
| Insert SpiraCSS placeholders (block-box / element) | `Cmd+Ctrl+D` |

## Quick Start

1. Create `spiracss.config.js` in your project root.
2. Select an HTML fragment.
3. Run a SpiraCSS command from the Command Palette or use the keybinding.

## SCSS root syntax

When upgrading an existing v0.4.x project, set `generator.scssRootStyle: 'class'` to retain previous root generation and root syntax lint behavior without rewriting existing stylesheets. This does not disable the child scope prohibition: existing child scopes require manual migration. The new default is `scope-explicit`; choosing it is a deliberate component-root migration, not a conversion of every child file.

Version 0.5.0 reads `generator.scssRootStyle` from the same `spiracss.config.js` as the HTML CLI:

```js
generator: {
  scssRootStyle: 'scope-explicit' // Default: @scope with a :scope body
}
```

Root mode applies this setting only to the component root SCSS. Independent child Block files loaded through `meta.load-css()` retain class selectors. A component without independent children still follows the root setting; it simply omits the unnecessary `meta.load-css()` call. Selection mode retains class-form output for Blocks to be loaded by a component root.

Choose `scope` for direct scope contents or `class` for the previous root syntax. Existing files are not migrated automatically. Child and descendant Block files under configured `childDir` must stay in class form: Stylelint rejects every child-file `@scope`, including thematic wrappers, for all root style settings. When configured through `createRules()`, scope settings require scope on component roots but do not require a `:scope` wrapper in lint. HTML classes and HTML structure rules are unchanged. Versions before v0.5.0 do not support this option.

The child restriction prevents Sass from prepending the parent's `:scope` to a child scope and producing the non-matching `:scope :scope`. Keep the root's include placement unchanged; moving it would lower child specificity. Existing child scopes require a manual migration, not an automatic fix. See the [child scope policy](https://spiracss.jp/configuration/options/#scope-root-syntax).

## Docs

- [HTML to SCSS](https://spiracss.jp/tooling/html-to-scss/)
- [Configuration](https://spiracss.jp/configuration/)

## Related Tools

- [SpiraCSS Stylelint Plugin (npm)](https://www.npmjs.com/package/@spiracss/stylelint-plugin)
- [SpiraCSS HTML CLI (npm)](https://www.npmjs.com/package/@spiracss/html-cli)
- SpiraCSS Comment Links ([VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=spiracss.spiracss-comment-links) / [Open VSX](https://open-vsx.org/extension/spiracss/spiracss-comment-links))

## Development Notes

- In this monorepo, `@spiracss/html-cli` is linked as a workspace dependency.
- Install dependencies from the repository root with `pnpm install`.
- Build `packages/html-cli` before compiling or packaging this extension; generation logic remains in the CLI package, not duplicated here.
