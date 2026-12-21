import assert from 'node:assert/strict'
import { it } from 'mocha'
import ts from 'typescript'
import { SourceIndex } from '../src/markup/source'
import type { MarkupDocument, MarkupLintResult, MarkupParsers, MarkupParser } from '../src/markup'
const metrics = {
  markupParses: 0,
  expressionParses: 0,
  scriptParses: 0,
  validationFrames: 0,
  childPropagations: 0,
  generationVisits: 0,
  astroConversions: 0,
  generatedParses: 0,
  classExpressionProducts: 0,
  inertOptionalTokens: 0
}

// A 0.6.1 parser returns an index with exactly these ten public counters.
type LegacyIndex = Omit<SourceIndex, 'metrics'> & { metrics: typeof metrics }
type LegacyDocument = Omit<MarkupDocument, 'index'> & { index: LegacyIndex }
type LegacyResult = Omit<MarkupLintResult, 'metrics'> & { metrics: typeof metrics }
type LegacyParsers = Partial<
  Record<
    keyof MarkupParsers,
    | Extract<MarkupParser, { available: false }>
    | {
        available: true
        parse(...args: Parameters<Extract<MarkupParser, { available: true }>['parse']>): LegacyDocument
      }
  >
>
type Compatible<A extends B, B> = A
export type Check = [
  Compatible<LegacyDocument, MarkupDocument>,
  Compatible<MarkupDocument, LegacyDocument>,
  Compatible<LegacyParsers, MarkupParsers>,
  Compatible<MarkupParsers, LegacyParsers>,
  Compatible<LegacyResult, MarkupLintResult>,
  Compatible<MarkupLintResult, LegacyResult>
]

// The test runner transpiles without checking assignability.
it('accepts the 0.6.1 metrics shape', function () {
  this.timeout(15000)
  const program = ts.createProgram([__filename], {
    module: ts.ModuleKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
    strict: true,
    skipLibCheck: true,
    noEmit: true
  })
  const diagnostics = program.getSemanticDiagnostics(program.getSourceFile(__filename))
  assert.deepEqual(
    diagnostics.map((d) => d.messageText),
    []
  )
  assert.deepEqual(new SourceIndex('').metrics, metrics)
})
