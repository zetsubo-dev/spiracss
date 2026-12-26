# Changelog

All notable changes to this package will be documented in this file.

## 0.7.1

- Require `postcss-selector-parser` `^7.1.8` for its security fixes. Stylelint rules are unchanged.

## 0.7.0

- Align the version with the HTML CLI. Stylelint rules are unchanged.

## 0.6.1

### Fixed

- Resolve relative imports in the published declarations under TypeScript NodeNext.

### Security

- Require Node.js >=24.24.0 <25.

## 0.6.0

### Fixed

- Attach selector parse failures to the failing source Rule, preserving repeated occurrences, line-level disable directives, and ancestor or scope locations. Report selector expansion-limit failures on the interrupted Rule without changing the 1,000-expansion cap.
- Exclude empty-valued literal Sass nested property groups from parse failures in the six structural rules. `property-placement` and `interaction-properties` still report `selectorParseFailed` because the nested declarations are not checked, with guidance to flatten them into prefixed properties in the same owning rule while preserving all values. This does not add nested-property expansion or change existing limits for valued groups, interpolation, or whitespace variants.

### Changed

- Require Node.js >= 24.22.3 and < 25 and align development to 24.22.3. Stylelint 17 and 18 remain supported.
- Remove unused internal paths and share existing selector handling without changing public APIs, configuration, or rule policies.

## 0.5.1

### Changed

- Add Stylelint 18 support while retaining Stylelint 17 compatibility. Use Stylelint 18 for development and document the peer dependency requirements of third-party SCSS plugins and configs.
- Require Node.js >= 24.22.2 and < 25 and pin development to 24.22.2, including the October 2026 security fixes.
- Refresh PostCSS and selector-parser minimum versions to patched releases and align PostCSS types with Stylelint 18. Refresh compatible dependency resolutions and update Oxfmt to remove vulnerable Tinypool versions.
- Fix the remaining development-tool advisories through parent-scoped overrides for diff, serialize-javascript, Glob, and Minimatch, with API contract tests and rationale in the workspace `SECURITY.md`.

## 0.5.0

### Added

- Recognize class-based `@scope` component roots across structure, placement, interaction, link, page-layer, and keyframes checks.
- Accept direct scope declarations, relative child selectors, `&`, and explicit `:scope` references without requiring a `:scope` wrapper. Preserve CSS output and diagnostic source locations.
- Enforce scope syntax for component roots when the shared root style setting selects scope. Reject every `@scope` in configured child Block directories for all settings, including direct rules, thematic wrappers, and index/partial files; report the Sass risk and class-form repair without moving the root include or changing generated child specificity.
- Preserve thematic scope wrappers with their own declarations when root filename matching is disabled, and classify child subtrees independently of component alias order or repeated directory names.
- Report ambiguous nested scope ownership instead of silently treating it as a theme; use matching filenames, the component directory when `rootFile: false`, or configured external classes to disambiguate.
- Prioritize explicitly configured component paths over the legacy `assets/css` page exclusion.
- Recognize subjects inside contextual `:is()` / `:where()` scope preludes so naming and property-placement checks cannot be bypassed by ancestor conditions.
- Respect custom child directories that reuse component-directory names without misclassifying child Blocks as component roots.

### Changed

- `createRules()` defaults component root lint to scope syntax, matching the generator. Set `generator.scssRootStyle: 'class'` to preserve previous root generation and root syntax lint behavior for existing projects. HTML structure rules are unchanged.
- Existing child-file scope wrappers must be migrated manually to class form; `class` preserves root generation, but does not opt out of the child scope safety restriction. Native nested scopes remain supported in component root files under the existing ownership rules.

## 0.4.5

### Changed

- Align the package version with the monorepo release.

## 0.4.4

### Changed

- Make selector parse failures errors by default while preserving explicit severity overrides.

## 0.4.3-beta

### Added

- `spiracss/property-placement`: add `marginSideTags` option (default: `true`) to apply `marginSide` checks to tag-selector rules.

### Changed

- `spiracss/property-placement`: refine `marginSideTags` tag detection to count only tags in the selector chain (pseudo-argument-only tags such as `:is(main)` are excluded).
- `spiracss/property-placement`: add regression tests for tag/class mixed selectors, `marginSide: 'bottom'` with tag selectors, and non-tag unverified selector skip behavior.

## 0.4.2-beta

### Fixed

- `spiracss/class-structure`: report repeated definitions of the same root Block as `duplicateRootBlock` when `rootSingle: true`.
- `spiracss/class-structure`: avoid duplicate root diagnostics by suppressing `rootSelectorNeedNesting` when `duplicateRootBlock` is already reported for the same selector.
- `spiracss/class-structure`: add explicit `Auto-fix` guidance for root-related diagnostics (`multipleRootBlocks`, `duplicateRootBlock`, `rootSelectorMissingBlock`, `rootSelectorNeedNesting`) to improve deterministic AI remediation.

## 0.4.1-beta

### Fixed

- `spiracss/class-structure`: with `rootSingle: true`, top-level selectors made only of `external.classes` / `external.prefixes` can no longer bypass root Block inclusion checks.

## 0.4.0-beta

### Breaking Changes

- **Stylelint v17 required**: Dropped Stylelint v16 support. Users on v16 should pin `@spiracss/stylelint-plugin@0.3.x`.
- **ESM only**: Dropped CommonJS build. The package now ships ESM only.
- **Node.js >= 20.19.0**: Minimum Node.js version raised to match Stylelint 17.
- **`moduleResolution`**: TypeScript `moduleResolution` must be `Bundler`, `Node16`, or `NodeNext` (Stylelint 17 uses `exports` for type declarations).
- **`createRules()` accepts config object only**: `createRules(path)` no longer accepts a file path string. Import `spiracss.config.js` and pass the config object directly, or use `createRulesAsync(path)` for path-based loading.

### Changed

- Simplified `helpers.ts`: removed CJS compatibility code (~80 lines), `loadConfigFromPathAsync` now uses native `import()` directly.
- Removed `tsconfig.build.cjs.json` and CJS build scripts.
- Converted dev config files from CJS to ESM (`spiracss.config.js`, `stylelint.config.js`).
- Build scripts converted from `.cjs` to `.mjs`.

## 0.3.4-beta

### Fixed

- Allow `@at-root` inside interaction sections for external-only root selectors (external classes only).

## 0.3.3-beta

### Fixed

- When using `createRules()`, default `componentsDirs` to `aliasRoots.components` if `stylelint.base.paths.components` is not configured.
- Clarify `nonComponentLink` guidance for configuring `componentsDirs`.

## 0.3.2-beta

### Changed

- Treat CSS Modules `:global` / `:local` as transparent across rules (the inner selector is linted).
- Improve selector handling for `:global` wrappers (including rightmost `:global(...)` targets and selector lists).
- `spiracss/class-structure` root filename checks accept `*.module.scss` and support `childFileCase` for files under `childDir`.

## 0.3.1-beta

### Added

- `stylelint.rel.fileCase` option to control expected file name casing for child `@rel` comments.
- Accepts `*.module.scss` for child link comments (CSS Modules).
- `stylelint.class.rootCase` now defaults `stylelint.rel.fileCase` when using `createRules()`.
- `stylelint.rel.childFileCase` option to control expected file name casing when the `@rel` path includes `childDir`.

### Changed

- Child link checks now use `childFileCase` for targets under `childDir` and `fileCase` for other targets.
- `stylelint.rel.fileCase` no longer inherits `stylelint.class.rootCase` automatically.

## 0.3.0

### Breaking Changes

- **Stylelint config restructured**: `stylelint.classStructure` replaced by `stylelint.base` / `stylelint.class`, plus new per-rule sections (`stylelint.placement`, `stylelint.pageLayer`, `stylelint.interactionProps`, `stylelint.keyframes`, `stylelint.pseudo`, `stylelint.rel`).
- **Section renames**: `interactionProperties` → `interactionProps`, `keyframesNaming` → `keyframes`, `pseudoNesting` → `pseudo`, `relComments` → `rel`.
- **Comment/cache keys renamed**: `stylelint.sectionCommentPatterns` → `stylelint.base.comments`, `stylelint.cacheSizes` → `stylelint.base.cache`, `sharedCommentPattern` / `interactionCommentPattern` → `comments.shared` / `comments.interaction`.
- **External allowlist moved**: `allowExternalClasses` / `allowExternalPrefixes` → `external.classes` / `external.prefixes`.
- **New rules enabled by default**: `spiracss/property-placement`, `spiracss/page-layer`.

### Added

- **New rule: `spiracss/page-layer`** — Validates page-layer SCSS (component link comments required for child Blocks)
- **New rule: `spiracss/property-placement`** — Validates property placement (container/item/internal) based on selector role
- `stylelint.pseudo.enabled` option

### Changed

- Improved selector parsing and validation logic
- Error messages updated for clarity
- Better support for `selectorPolicy` (data/class mode)

### Documentation

- Documentation moved to official site (spiracss.jp)
- Wording update: "AI" → "AI agents" for consistency

## 0.2.2-beta

### Added

- `keyframes.enabled` option to disable the `spiracss/keyframes-naming` rule entirely

### Documentation

- Add SpiraCSS Design Principles link to README
- Add Japanese documentation links to Docs section

## 0.2.1-beta

- First beta release.

---

## 0.1.x (Alpha)

Experimental releases during initial development.
