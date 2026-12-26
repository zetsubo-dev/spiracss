# SpiraCSS

**No More Memorizing CSS Architecture.**

The parent decides the child's layout; the child only styles its internals.

SpiraCSS is a CSS architecture based on this single principle — design resilience, not rules.

> [See How It Works](https://spiracss.jp/architecture/principles/)

CSS design tends to rely on conventions, and consistency erodes as teams scale.
SpiraCSS keeps the architecture intact — structure and Stylelint enforce it.
No new CSS features like `@scope` or `@layer` required. Just familiar SCSS.

Not a better ruleset — a fundamentally different approach.

## Features

- **Structure decides placement** — No judgment calls. The answer lies in HTML structure.
- **Designed to hold** — Not conventions to memorize. An architecture that stays intact.
- **AI-agent ready** — Error messages designed for AI agents. Supports AI-driven fixes.

## Solid 2

With SpiraCSS 0.7.0 or later, set `jsx: { dialect: 'solid' }` in the Solid package's `spiracss.config.js`. The [HTML CLI](packages/html-cli/README.md), ESLint rule and VS Code generator share the same JSX analysis. Other JSX projects keep the default dialect. React DOM portals and Vue Teleport content need their own Block.

Write each Element directly under its intended parent. JSX children include fragments, arrays, `?:`, `&&`, `||`, `??`, inline function returns and JSX inside calls, including optional calls. A single same-scope `const x = <Item/>` can link through one direct `{x}` child. Reuse, aliases, data lookups such as `item.body`, calls to local renderers and values passed by `Show` or `For` do not establish a parent. Make shared UI a separate Block component. Even `describe(<div class="icon-box"/>)` places JSX at the call site. For text, use `describe(title)`.

Wrap React `createPortal` and Solid `Portal` content in a separate Block. Split Vue `<Teleport :disabled="x">` into local and moved branches. Astro now parses closing tags inside JSX attributes. `<Card children={v}/>` passes a prop. Use `<Card>{v}</Card>` for a slot.

For safety, SpiraCSS limits how many combinations of conditions it explores. If there are too many, normal generation stops with `SOURCE_RELATION_UNRESOLVED` or `DYNAMIC_CLASS_UNRESOLVED`. Nesting beyond 256 levels, including arrays and fragments, triggers `MAX_DEPTH_EXCEEDED`.

For JSX or TSX on stdin, pass `--format jsx` or `--format tsx` to the formatter. It preserves existing attribute names and adds `class` in Solid mode regardless of `htmlFormat.classAttribute`.

## Companion Tool

[PixelPerfect CSS Diff](https://chromewebstore.google.com/detail/pixelperfect-css-diff/nmidjkccpfpdgnimghefhbgjgeoilldg) is a Chrome extension by the creator of SpiraCSS for visual QA: overlay a reference image, align with guides, capture browser-side CSS changes, and copy the diff as AI-ready fix instructions.

## Articles

### Related

- [The CSS Fundamental You Won't Learn from BEM/SMACSS Alone — Property Responsibility](https://dev.to/zetsubo/the-css-fundamental-you-wont-learn-from-bemsmacss-alone-property-responsibility-5ahf)

### CSS Architecture in the AI Agent Era

1. [CSS Design Is Breaking Down — Why AI Agents Need a New Approach](https://dev.to/zetsubo/how-should-css-architecture-evolve-in-the-age-of-ai-coding-agents-317k)
2. [CSS Drift — Why Conventions Break Down](https://dev.to/zetsubo/what-does-resilient-mean-defining-drift-and-invariants-16ne)
3. [CSS Architecture Lint — TypeScript-Style Errors](https://dev.to/zetsubo/css-architecture-lint-in-the-ai-era-typescript-style-errors-that-tell-you-how-to-fix-it-32cg)
4. [Parent Owns Layout — A New CSS Architecture for the AI Era (Drift-Resistant by Design)](https://dev.to/zetsubo/parent-owns-layout-a-new-css-architecture-for-the-ai-era-drift-resistant-by-design-b62)
5. [Same Lint, Same Result — A Stylelint Toolchain for Humans and AI Agents](https://dev.to/zetsubo/same-lint-same-result-a-stylelint-toolchain-for-humans-and-ai-agents-k02)

## Status

Beta

## Monorepo Development

- Version 0.7.1 requires Node.js >= 24.24.0 and < 25.
- Node.js: 24.24.0 (Node.js 24 LTS; `.node-version`)
- Package manager: `pnpm` (`pnpm-workspace.yaml`)
- Install workspace dependencies from the repo root: `pnpm install`
- The Stylelint plugin is developed against Stylelint 18 and also supports 17.
  Stylelint 18 support is available from 0.5.1; version 0.5.0 supports Stylelint 17 only.
- Run `pnpm test:tooling` to verify the security-patched development dependencies.
- See [SECURITY.md](SECURITY.md) for runtime security updates and the scoped
  development-tool overrides.
