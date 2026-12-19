# Security status and runtime updates

## Node.js 24 LTS

The v0.6.1 npm packages require Node.js `>=24.24.0 <25`. Development uses
[Node.js 24.24.0](https://nodejs.org/en/blog/release/v24.24.0). Keep Node.js
current within the 24.x LTS line. A dependency audit does not check the runtime.

## Dependency audit

The HTML CLI bundles Cheerio. Both cheerio-select 2.1.0 and css-select 5.2.2
resolve [css-what 8.1.0](https://github.com/advisories/GHSA-2xp8-p559-r942).
Cheerio is a build dependency. The published declarations describe the DOM
operations used by the generator without importing Cheerio.
The workspace also uses cross-spawn 7.1.2 for npm-run-all and older 7.x resolutions.
Remove each override when its parent requires a fixed release.

### Tested, parent-scoped security overrides

The latest `@vscode/test-cli` 0.0.15 requires Mocha 11 and uses its CommonJS
constructor. Mocha 12 changes that API, so overriding Mocha itself would break
the VS Code runner. Several latest tooling packages also still request vulnerable
Glob and Minimatch majors. `pnpm-workspace.yaml` therefore overrides only the
specific parent versions inspected during this migration:

| Replacement                  | Parents                                                               | Fixed advisories                                                                                                                                                                        |
| ---------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `diff@8.0.3`                 | Mocha 11.8.0                                                          | [DoS](https://github.com/advisories/GHSA-73rr-hh4g-fpgx)                                                                                                                                |
| `serialize-javascript@7.1.4` | Mocha 11.8.0                                                          | [RCE](https://github.com/advisories/GHSA-5c6j-r48x-rmvq), [CPU exhaustion](https://github.com/advisories/GHSA-qj8w-gfj5-8c6v), [XSS](https://github.com/advisories/GHSA-m5mm-p8h7-m29v) |
| `glob@14.0.7`                | Mocha 11.8.0, VS Code test CLI 0.0.15, VSCE 3.9.2, test-exclude 8.0.0 | [Cancellation bypass](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4)                                                                                                                |
| `minimatch@11.0.10`           | The same four parents                                                 | [DoS](https://github.com/advisories/GHSA-g3hv-75wg-m249)                                                                                                                                |
| `minimatch@11.0.10`           | ESLint 10.14.0, `@eslint/config-array` 0.23.5                            | [Globparts amplification DoS](https://github.com/advisories/GHSA-g3hv-75wg-m249) |
| `minimatch@11.0.10`           | `@typescript-eslint/typescript-estree` 8.72.1                           | [Globparts amplification DoS](https://github.com/advisories/GHSA-g3hv-75wg-m249) |

These are major-version substitutions, not an assumption of semver compatibility.
The inspected parents do not use the removed `Minimatch.makeRe` or
`Pattern.isRegExp` APIs. `pnpm test:tooling` checks the APIs they do use: CommonJS
and ESM glob discovery, ignores and dotfiles, Mocha watch Pattern traversal,
include/exclude matching, reporter diffs, option serialization, and coverage
file filtering. Also run the package suites, VS Code integration tests, and VSIX
packaging before accepting a change to these pins.

The optional markup ESLint host adds the two ESLint parents above. They request
Minimatch 10, which is still affected by the same advisory; only these exact
parent versions are redirected to 11.0.10. The contract tests resolve Minimatch
from each parent, check the matcher APIs used by the parents, and exercise real
flat-config inclusion and exclusion/ignored-file cases. The markup host suite
also verifies actual HTML/WebC file matching and diagnostic output. Audit zero
alone is not compatibility evidence for this major substitution. Remove each
ESLint-parent override when that parent requires a patched release, updating
the parent-resolution and file-selection expectations together.

The TSX supplied-AST host uses `@typescript-eslint/parser` 8.72.1 for testing.
Its exact `typescript-estree` 8.72.1 parent also requests the vulnerable major
for project-file pattern matching. That parent alone is redirected to 11.0.10;
the parent-resolved matcher contract and the real TSX ESLint suite must pass.
Remove this override when that parent requires a patched version, and rerun
both the project-pattern and actual host tests rather than relying on audit zero.

There are no global dependency overrides or audit suppressions. When an upstream
parent adopts the patched dependency, remove its override and update the contract
test expectations together, then rerun all checks. Recheck the audit whenever a
parent version changes. Do not run untrusted test code in a credential-bearing
environment, regardless of audit results.

Reproduce from the workspace root with its pinned Node.js and pnpm versions:

```sh
pnpm install --frozen-lockfile
pnpm test:tooling
pnpm audit --prod
pnpm audit
```
