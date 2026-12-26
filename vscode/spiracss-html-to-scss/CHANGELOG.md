# Change Log

All notable changes to this extension will be documented in this file.

## 0.7.1

- Bundle HTML CLI 0.7.1 with parse5 8.1.1 for validation, placeholder insertion and SCSS generation. Remove Cheerio and domutils from the extension bundle.

## 0.7.0

- Bundle HTML CLI 0.7.0 for validation and SCSS generation from the current selection.
- Enable Solid 2 with `jsx: { dialect: 'solid' }`. SpiraCSS reads only `class`, processes nested arrays and objects in order and removes keys assigned `false`. Zero-argument reads of local signal and memo getters and recognized child function parameters can share a condition.
- Check `For`, `Repeat`, `Show`, `Switch`, `Match`, `Loading`, `Errored`, `Reveal`, `NoHydration` and `Hydration` without adding a DOM level. Use `For` with `keyed={false}` for unkeyed lists. Supported fallbacks are separate branches. `Dynamic` needs a static tag or a class.
- Check JSX at its source position, including fragments, arrays, `?:`, `&&`, `||`, `??`, inline function children and ordinary or optional calls. Newly checked children can expose class and hierarchy errors. JSX in conditions, non-rendering expressions and portal targets gets local checks only. A single same-scope `const x = <Item/>` can link through one direct `{x}` child. Reuse, aliases, data lookups such as `item.body`, local renderer calls and runtime arguments from `Show` or `For` do not establish a parent.
- Write Elements directly under their parent and extract shared UI into a Block component. Even discarded JSX arguments count at the call site. Use `describe(title)` for text to avoid placing `describe(<div class="icon-box"/>)` under an Element.
- Wrap moved content in a separate Block for React `createPortal` and Solid `Portal`. A lone Element or a possibly disabled Vue `Teleport` triggers `SOURCE_RELATION_UNRESOLVED`. Split `<Teleport :disabled="x">` into local and moved branches.
- Preserve JSX relationships through type assertions and parenthesized portal calls. Recognize optional accessor calls in both parsers. SpiraCSS skips statically dead branches and contradictions on the same unchanged binding or registered zero-argument accessor in children, props and local checks, including `Dynamic` and `For`. Separate comparisons, property reads and unregistered calls are independent, so checks can include extra branches while retaining reachable ones.
- `Switch` checks inline `Match` children in source order, including those in arrays, fragments and conditional expressions. The first match rules out later branches and `fallback`. Matches returned by variables or calls leave those branches open. A bare `when` means true. For `children` and supported `fallback` props, only the last explicit value is checked, including values in inline object spreads.
- Solid `class` preserves literal `0` through branches and short circuits, ignores `__proto__` in arrays and does not infer a runtime zero for `a` in `a && "x"`.
- Share unchanged subtrees when separating portals and enforce the branch limits before copying.
- Fix JSX closing tags inside Astro attributes. `<Card children={v}/>` passes a prop and `<Card>{v}</Card>` supplies a slot. Correct checks for `0n`, single-space children, namespaced tags and optional map callbacks.
- For safety, SpiraCSS limits how many combinations of conditions it explores. If there are too many, normal generation stops with `SOURCE_RELATION_UNRESOLVED` or `DYNAMIC_CLASS_UNRESOLVED`. Nesting beyond 256 levels, including arrays and fragments, triggers `MAX_DEPTH_EXCEEDED`.
- Preserve attribute names and adjacent sibling syntax when formatting JSX or TSX. Solid adds `class` regardless of `htmlFormat.classAttribute`. Use the CLI's `--format` option to select the input format.

## 0.6.1

### Changed

- Use Node.js 24.24.0 for development and packaging. The VS Code host requirement is unchanged.
- Update the bundled HTML CLI to 0.6.1 with css-what 8.1.0.

## 0.6.0

### Added

- Integrate the shared source-aware HTML CLI validator for HTML, WebC, JSX, TSX, Astro and Vue, using editor language or file format and bundled parser assets.
- Show shared diagnostic codes at supported original UTF-16 ranges, with reasons and effective-config repair conditions in output. Selection diagnostics retain document-relative positions; reports without a proven position remain in output without a fabricated squiggle.

### Changed

- Reuse the parsed core document for generation instead of duplicating markup parsing or structure rules in the extension. Host-specific class composition and selector winners come from the shared core.
- Stop default generation on newly detected source violations; report in-scope unknowns as failed and parser, configuration or safety-limit failures as blocked. Dynamic configured data values remain unresolved, so results can differ from published 0.5.1.
- Allow configured dynamic ARIA in data mode and generate reachable known selectors without forcing a boolean rewrite. Show a nonzero-only informational Output line from preflight `coverage.generationUnenumeratedSites`, without reparsing or recounting.
- Declare the bundled l10n directory for the unenumerated-selector notification and existing dictionary translations. The same 10 existing message keys missing from the dictionaries still fall back to English.
- Keep naming, scope generation, leaf Blocks, unlimited design-level Block depth, the VS Code minimum and existing files unchanged. Validation covers source rather than component props forwarding, slots, rendered DOM or complete language grammar.
- Include updated bundled JavaScript and WASM third-party notices and pin development Node to 24.22.3.
- Align the bundled `@spiracss/html-cli` dependency and extension version to 0.6.0.

### Fixed

- Use the shared validator's corrected WebC dynamic input type and finite attribute-object handling, retaining parser-owned first expression parsing and avoiding unrelated type diagnostics.
- Avoid duplicate bare `@use` statements for the same URL despite quote or tab differences when merging `index.scss`. Preserve existing content and indentation, and leave content and modification time unchanged when no entries are missing. Multiline statements, comments, `as` or `with` clauses, trailing comments, and relative-URL resolution retain their existing limits.

## 0.5.1

### Changed

- Update the extension development and packaging Node.js pin to 24.22.2. The VS Code host requirement and extension behavior are unchanged.
- Refresh compatible development dependencies and update Oxfmt to remove vulnerable Tinypool versions. Fix the remaining test/packaging-tool advisories through tested, parent-scoped security overrides documented in the workspace `SECURITY.md`.

## 0.5.0

### Added

- Use the shared HTML CLI's `generator.scssRootStyle` selection for conventional, direct-scope, and explicit-scope SCSS generation.
- Document the shared root setting and verify root, child Block, and selection output through the extension commands.

### Changed

- Default newly generated component root SCSS to `scope-explicit` through the shared HTML CLI. The Block files loaded by `meta.load-css()` and selection-mode output retain class selectors; existing files are not converted automatically.
- Update the bundled `@spiracss/html-cli` dependency to `0.5.0` and align the extension version with the monorepo release.
- Document Stylelint's child scope prohibition and manual migration; generated child classes and include placement are unchanged.

### Fixed

- Exclude verification logs and compiled tests from the distributed VSIX.

## 0.4.5

### Fixed

- Update the shared `@spiracss/html-cli` dependency to `0.4.5`, including the timeout and custom-component handling fixes.

### Changed

- Align the extension version with the monorepo release.

## 0.4.4

### Changed

- Use the shared `@spiracss/html-cli` configuration, lint, and diagnostic logic.
- Align the extension version with the monorepo release.

## 0.4.3-beta

### Changed

- Update `@spiracss/html-cli` dependency to `^0.4.3`.
- Align extension version with the monorepo release.

## 0.4.2-beta

### Changed

- Update `@spiracss/html-cli` dependency to `^0.4.2`.
- Align extension version with the monorepo release.

## 0.4.1-beta

### Changed

- Update `@spiracss/html-cli` dependency to `^0.4.1`.
- Align extension version with the monorepo release.

## 0.4.0-beta

### Changed

- Update `@spiracss/html-cli` dependency to `^0.4.0`.
- Align extension version with the monorepo release.

## 0.3.4-beta

### Changed

- Update `@spiracss/html-cli` dependency to `^0.3.4`.
- Align extension version with the monorepo release.

## 0.3.3-beta

### Changed

- Update `@spiracss/html-cli` dependency to `^0.3.3`.
- Align extension version with the monorepo release.

## 0.3.2-beta

### Changed

- Update `@spiracss/html-cli` dependency to `^0.3.2`.
- Default `generator.layoutMixins` to an empty array (disabled) when not configured.

## 0.3.1-beta

### Changed

- Support `childFileCase` when generating child SCSS files and `@rel` comments.
- Update `@spiracss/html-cli` dependency to `^0.3.1`.

## 0.3.0

### Breaking Changes

- Config schema aligned with the new stylelint config: naming/external settings now read from `stylelint.base` / `stylelint.class` (old `stylelint.classStructure` keys removed).
- External allowlist renamed to `external.classes` / `external.prefixes`.

### Changed

- Config loading aligned with HTML CLI.
- Update `@spiracss/html-cli` dependency to `^0.3.0`.

### Documentation

- Documentation moved to official site (spiracss.jp)
- Wording update: "AI" → "AI agents" for consistency

## 0.2.2-beta

### Documentation

- Add SpiraCSS Design Principles link to README
- Add Japanese documentation links to Docs section

## 0.2.1-beta

- First beta release.

---

## 0.1.x (Alpha)

Experimental releases during initial development.
