/* =========================================================
 *  SpiraCSS HTML to SCSS - Core Generator (VS Code agnostic)
 * ========================================================= */

import { type CheerioAPI, load } from 'cheerio'
import type { AnyNode, Element } from 'domhandler'
import { lstatSync, readdirSync, realpathSync } from 'fs'
import * as path from 'path'
import { assertJsx } from './config-options'
import { htmlClassTokens } from './markup/class-values'
import { completeDiagnostic } from './markup/repair'
import { SourceIndex } from './markup/source'
import { aggregateComponents as dedup } from './generate/aggregate'
import type { MarkupDocument, MarkupElement } from './markup/types'
import { compatibleGuards } from './markup/expressions'
import { GuardTrail, ContextMemo } from './markup/placement'

import {
  type JsxClassBindingOptions,
  readJsxBracedExpressionEnd,
  replaceJsxClassBindings,
  stripJsxClassBindings
} from './jsx-class-bindings'

/* ---------- type guards ---------- */
const hasClassAttribute = (node: Element): boolean => {
  const value = node.attribs?.class
  return typeof value === 'string' && value.trim() !== ''
}

function isTagElement(node: AnyNode): node is Element {
  return node.type === 'tag'
}

function isRootCandidate(node: AnyNode): node is Element {
  if (!isTagElement(node)) return false
  return !ROOT_IGNORED_TAGS.has(node.tagName)
}

function isElement(node: AnyNode): node is Element {
  return isTagElement(node) && hasClassAttribute(node as Element)
}

const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g
const CDATA_RE = /<!\[CDATA\[[\s\S]*?\]\]>/g
const QUOTED_VALUE_RE = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g
const TEXT_CONTAINER_RE = /<\s*(template|textarea|noscript|xmp|listing|foreignObject)\b[^>]*>[\s\S]*?<\/\s*\1\s*>/gi
const SCRIPT_STYLE_RE = /<\s*(script|style)\b[^>]*>[\s\S]*?<\/\s*\1\s*>/gi
const ROOT_IGNORED_TAGS = new Set(['template', 'textarea', 'script', 'style', 'head', 'noscript', 'xmp', 'listing'])

const stripForRootScan = (html: string): string =>
  html
    .replace(HTML_COMMENT_RE, '')
    .replace(CDATA_RE, '')
    .replace(SCRIPT_STYLE_RE, '')
    .replace(QUOTED_VALUE_RE, '""')
    .replace(TEXT_CONTAINER_RE, '')

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr'
])

const TAG_RE = /<\/?([A-Za-z][\w:-]*)(?:\s[^<>]*?)?>/g

const P_IMPLICIT_END_TAG_TRIGGERS = [
  'address',
  'article',
  'aside',
  'blockquote',
  'body',
  'details',
  'div',
  'dl',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'main',
  'menu',
  'nav',
  'ol',
  'p',
  'pre',
  'search',
  'section',
  'table',
  'ul'
]

const IMPLIED_END_TAGS_ON_START = new Map<string, Set<string>>([
  ['li', new Set(['li'])],
  ['dt', new Set(['dt', 'dd'])],
  ['dd', new Set(['dt', 'dd'])],
  ['p', new Set(['p'])],
  ['rt', new Set(['rt', 'rp'])],
  ['rp', new Set(['rt', 'rp'])],
  ['option', new Set(['option'])],
  ['optgroup', new Set(['option', 'optgroup'])],
  ['thead', new Set(['thead', 'tbody', 'tfoot'])],
  ['tbody', new Set(['thead', 'tbody', 'tfoot'])],
  ['tfoot', new Set(['thead', 'tbody', 'tfoot'])],
  ['tr', new Set(['tr'])],
  ['td', new Set(['td', 'th'])],
  ['th', new Set(['td', 'th'])]
])

P_IMPLICIT_END_TAG_TRIGGERS.forEach((tag) => {
  IMPLIED_END_TAGS_ON_START.set(tag, new Set(['p']))
})

const IMPLIED_END_TAGS_ON_END = new Map<string, Set<string>>([
  ['ul', new Set(['li'])],
  ['ol', new Set(['li'])],
  ['dl', new Set(['dt', 'dd'])],
  ['select', new Set(['option', 'optgroup'])],
  ['optgroup', new Set(['option'])],
  ['table', new Set(['caption', 'colgroup', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th'])],
  ['thead', new Set(['tr'])],
  ['tbody', new Set(['tr'])],
  ['tfoot', new Set(['tr'])],
  ['tr', new Set(['td', 'th'])]
])

P_IMPLICIT_END_TAG_TRIGGERS.forEach((tag) => {
  if (tag === 'p') return
  const current = IMPLIED_END_TAGS_ON_END.get(tag) ?? new Set<string>()
  current.add('p')
  IMPLIED_END_TAGS_ON_END.set(tag, current)
})

const OPTIONAL_END_TAGS = new Set([
  'li',
  'dt',
  'dd',
  'p',
  'rt',
  'rp',
  'optgroup',
  'option',
  'colgroup',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'td',
  'th'
])

// `wrapper` is synthetic and only exists around selection fragments. Its closing
// tag must apply the same optional-end-tag rules as an end-of-document boundary.
IMPLIED_END_TAGS_ON_END.set('wrapper', OPTIONAL_END_TAGS)

const detectExplicitRoot = (html: string): 'html' | 'body' | null => {
  const cleaned = stripForRootScan(html)
  TAG_RE.lastIndex = 0
  let depth = 0

  let match: RegExpExecArray | null
  while ((match = TAG_RE.exec(cleaned)) !== null) {
    const full = match[0]
    const tag = match[1].toLowerCase()
    const isClosing = full.startsWith('</')
    const isSelfClosing = full.endsWith('/>')

    if (isClosing) {
      if (depth > 0) depth -= 1
      continue
    }

    if (isSelfClosing || VOID_TAGS.has(tag)) {
      continue
    }

    if (depth === 0) {
      if (tag === 'html') return 'html'
      if (tag === 'body') return 'body'
    }

    depth += 1
  }

  return null
}

const findExplicitRoot = ($: CheerioAPI, root: 'html' | 'body' | null): Element | undefined => {
  if (root === 'html') return $('html').get().find(isTagElement)
  if (root === 'body') return $('body').get().find(isTagElement)
  return undefined
}

const findFirstElement = ($: CheerioAPI): Element | undefined => $('*').get().find(isTagElement)

/* ---------- RegExp cache (for sanitize) ---------- */
const RX = {
  CLASS_TEMPLATE: /class\s*=\s*\{\s*`([^`]*)`\s*\}/g,
  CLASSNAME_TEMPLATE: /className\s*=\s*\{\s*`([^`]*)`\s*\}/g,
  CLASSNAME_DQ: /className\s*=\s*"([^"]*)"/g,
  CLASSNAME_SQ: /className\s*=\s*'([^']*)'/g,
  CLASSNAME_BRACE_DQ: /className\s*=\s*\{\s*"([^"]*)"\s*\}/g,
  CLASSNAME_BRACE_SQ: /className\s*=\s*\{\s*'([^']*)'\s*\}/g,
  CLASS_BRACE_DQ: /class\s*=\s*\{\s*"([^"]*)"\s*\}/g,
  CLASS_BRACE_SQ: /class\s*=\s*\{\s*'([^']*)'\s*\}/g,
  CLASSNAME_REST: /className\s*=\s*(?:"[^"]*"|'[^']*'|\{[^}]*\})/g,
  ASTRO_FRONTMATTER: /^---[\s\S]*?---\s*/,
  BACKTICK_ATTR: /=`([^`]*)`/g,
  SELF_CLOSING: /<([A-Z][\w.-]*)([^>]*)\/>/g,
  CLASS_CLEAN: /class="([^"]*)"/g,
  EJS: /<%[\s\S]*?%>/g,
  NUN_VAR: /\{\{[\s\S]*?\}\}/g,
  NUN_TAG: /\{%[\s\S]*?%\}/g,
  NUN_COMM: /\{#[\s\S]*?#\}/g,
  JSX_COMMENT: /\{\/\*[\s\S]*?\*\/\}/g,
  JSX_FRAGMENT: /<>\s*|<\/>/g,
  DIR_ATTR:
    /\s+(?:(?:on|bind|class|use|transition|in|out|animate|let|client|set):[\w-]+|v-[\w-]+|[:@#][\w-]+)(?:=(?:"[^"]*"|'[^']*'))?/g,
  REACT_EVENT: /\s+on[A-Z][\w-]*(?:=(?:"[^"]*"|'[^']*'))?/g,
  DANGEROUS_HTML: /\s+dangerouslySetInnerHTML=(?:"[^"]*"|\{[\s\S]*?\})/g,
  PLACEHOLDER: /\$\{[\s\S]*?\}/g,
  MULTI_SPACE: /\s{2,}/g,
  TRIM_ATTR: /=\s*"([^"]*?)"/g
} as const

const DYNAMIC_CLASS_VALUE_RE = /\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|<%[\s\S]*?%>|\$\{[\s\S]*?\}/
const DYNAMIC_CLASS_TOKEN_RE = /\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|<%[\s\S]*?%>|\$\{[\s\S]*?\}/g
const DYNAMIC_UNQUOTED_CLASS_RE =
  /\bclass\s*=\s*(?:\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|<%[\s\S]*?%>|\$\{[\s\S]*?\}|\{[^}]*\})/gi
const VUE_CLASS_BINDING_RE = /\s+(?::class|v-bind:class)\s*=\s*("[^"]*"|'[^']*')/gi

/** Patterns removed at the attribute level. */
const REMOVE_PATTERNS: RegExp[] = [
  RX.EJS,
  RX.NUN_VAR,
  RX.NUN_TAG,
  RX.NUN_COMM,
  RX.JSX_COMMENT,
  RX.JSX_FRAGMENT,
  RX.DIR_ATTR,
  RX.REACT_EVENT,
  RX.DANGEROUS_HTML,
  RX.PLACEHOLDER
]

/* ---------- Utils ---------- */
const INDENTS: string[] = ['']
function indent(lv: number): string {
  if (!INDENTS[lv]) INDENTS[lv] = '  '.repeat(lv)
  return INDENTS[lv]
}

function camelize(s: string): string {
  return s
    .split(/[-_]/)
    .map((p) => (p ? p[0].toUpperCase() + p.slice(1) : ''))
    .join('')
}

export type WordCase = 'kebab' | 'snake' | 'camel' | 'pascal'
export type FileNameCase = 'preserve' | WordCase
export type VariantMode = 'data' | 'class'
export type StateMode = 'data' | 'class'
export type ValueNamingOptions = {
  case?: WordCase
  maxWords?: number
}

type ValueNaming = {
  case: WordCase
  maxWords: number
}

function normalizeFileNameCase(value: unknown): FileNameCase {
  if (value === 'preserve') return value
  if (value === 'kebab' || value === 'snake' || value === 'camel' || value === 'pascal') {
    return value
  }
  return 'preserve'
}

function isWordCase(value: unknown): value is WordCase {
  return value === 'kebab' || value === 'snake' || value === 'camel' || value === 'pascal'
}

function normalizeValueNaming(raw: unknown, fallback: ValueNaming, fieldName: string): ValueNaming {
  if (!raw || typeof raw !== 'object') return { ...fallback }
  const value = raw as ValueNamingOptions
  if (value.case !== undefined && !isWordCase(value.case)) {
    throw new Error(`${fieldName}.case must be "kebab" | "snake" | "camel" | "pascal".`)
  }
  if (value.maxWords !== undefined) {
    if (typeof value.maxWords !== 'number' || !Number.isInteger(value.maxWords) || value.maxWords < 1) {
      throw new Error(`${fieldName}.maxWords must be a positive integer.`)
    }
  }
  return {
    case: value.case ?? fallback.case,
    maxWords: value.maxWords ?? fallback.maxWords
  }
}

function splitWords(input: string): string[] {
  if (!input.trim()) return []
  const normalized = input
    .replace(/[-_]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
  return normalized.trim().split(/\s+/).filter(Boolean)
}

function formatFileBase(input: string, fileCase: FileNameCase): string {
  if (!input) return input
  if (fileCase === 'preserve') return input

  const words = splitWords(input)
  if (words.length === 0) return input

  const lower = words.map((w) => w.toLowerCase())
  const capitalize = (word: string): string => (word ? word[0].toUpperCase() + word.slice(1) : '')

  switch (fileCase) {
    case 'kebab':
      return lower.join('-')
    case 'snake':
      return lower.join('_')
    case 'camel': {
      const [head, ...rest] = lower
      return head + rest.map(capitalize).join('')
    }
    case 'pascal':
      return lower.map(capitalize).join('')
    default:
      return input
  }
}

export type NamingOptions = {
  /**
   * Block name style (default: 'kebab' = hero-banner).
   */
  blockCase?: WordCase
  /**
   * Max words for Block name (default: 2). Minimum is fixed at 2.
   */
  blockMaxWords?: number
  /**
   * Element name style (default: 'kebab' = title).
   */
  elementCase?: WordCase
  /**
   * Modifier style (default: 'kebab' = primary-large).
   */
  modifierCase?: WordCase
  /**
   * Modifier prefix (default: '-' -> .block.-primary). Can be changed to '_' etc.
   */
  modifierPrefix?: string
  /**
   * Escape hatch for fully custom patterns.
   * If set, overrides block/element/modifier regexes.
   */
  customPatterns?: {
    block?: RegExp
    element?: RegExp
    modifier?: RegExp
  }
}

function normalizeBlockMaxWords(value: unknown): number {
  const normalized = typeof value === 'number' && Number.isInteger(value) ? value : 2
  if (normalized < 2) return 2
  if (normalized > 100) return 100
  return normalized
}

function normalizeCustomPattern(value: unknown): RegExp | undefined {
  if (!(value instanceof RegExp)) return undefined
  if (value.flags.includes('g') || value.flags.includes('y')) return undefined
  return value
}

export type SelectorPolicy = {
  valueNaming?: ValueNamingOptions
  variant?: {
    mode?: VariantMode
    dataKeys?: string[]
    valueNaming?: ValueNamingOptions
  }
  state?: {
    mode?: StateMode
    dataKey?: string
    ariaKeys?: string[]
    valueNaming?: ValueNamingOptions
  }
}

type NormalizedSelectorPolicy = {
  valueNaming: ValueNaming
  variant: {
    mode: VariantMode
    dataKeys: string[]
    valueNaming: ValueNaming
  }
  state: {
    mode: StateMode
    dataKey: string
    ariaKeys: string[]
    valueNaming: ValueNaming
  }
}

export type ScssRootStyle = 'class' | 'scope' | 'scope-explicit'

export type GeneratorOptions = {
  globalScssModule: string
  pageEntryPrefix: string
  childScssDir: string
  layoutMixins: string[]
  naming: NamingOptions
  rootFileCase?: FileNameCase
  scssRootStyle?: ScssRootStyle
  childFileCase?: FileNameCase
  selectorPolicy?: SelectorPolicy
  external?: ExternalOptions
  jsx?: JsxConfig
  jsxClassBindings?: JsxClassBindingsConfig
  htmlLint?: HtmlLintOptions
}

export type ExternalOptions = {
  classes?: string[]
  prefixes?: string[]
}

type NormalizedExternalOptions = {
  classes: string[]
  prefixes: string[]
}

export type JsxConfig = { dialect?: 'default' | 'solid' }
export type JsxClassBindingsConfig = Pick<JsxClassBindingOptions, 'memberAccessAllowlist'>

export type GeneratedFile = {
  path: string
  content: string
}

function isMissingPathError(error: unknown): boolean {
  return Boolean(
    error && typeof error === 'object' && 'code' in error && (error as { code?: string }).code === 'ENOENT'
  )
}

function resolvePathWithExistingSymlinks(targetPath: string): string {
  const missingSuffix: string[] = []
  let current = path.resolve(targetPath)

  while (true) {
    try {
      lstatSync(current)
    } catch (error) {
      if (!isMissingPathError(error)) throw error
      const parent = path.dirname(current)
      if (parent === current) return path.resolve(current, ...missingSuffix)
      missingSuffix.unshift(path.basename(current))
      current = parent
      continue
    }

    // realpathSync also resolves the current entry when it is a symlink. A dangling
    // symlink is deliberately rejected instead of being treated as a new path.
    const resolved = realpathSync.native(current)
    return path.resolve(resolved, ...missingSuffix)
  }
}

function swapAsciiCase(value: string): string {
  return value.replace(/[A-Za-z]/g, (character) =>
    character === character.toUpperCase() ? character.toLowerCase() : character.toUpperCase()
  )
}

function isCaseInsensitiveDirectory(directory: string): boolean {
  let current = path.resolve(directory)
  while (true) {
    try {
      const entries = readdirSync(current)
      for (const entry of entries) {
        const swapped = swapAsciiCase(entry)
        if (swapped === entry) continue
        try {
          const originalPath = realpathSync.native(path.join(current, entry))
          const swappedPath = realpathSync.native(path.join(current, swapped))
          if (originalPath === swappedPath) return true
        } catch {
          // A missing case-swapped entry is expected on case-sensitive filesystems.
        }
      }
    } catch {
      // Continue with the nearest existing parent when the directory is not readable.
    }
    const parent = path.dirname(current)
    if (parent === current) return false
    current = parent
  }
}

function generatedPathCollisionKey(realPath: string, caseInsensitive: boolean): string {
  return caseInsensitive ? realPath.toLowerCase() : realPath
}

function normalizeGeneratedPath(filePath: string): string {
  return path.posix.normalize(filePath.replace(/\\/g, '/'))
}

export function isGeneratedIndexFile(filePath: string, childScssDir: string): boolean {
  return normalizeGeneratedPath(filePath) === normalizeGeneratedPath(`${childScssDir}/index.scss`)
}

export function assertGeneratedFilesWithinDirectory(
  files: GeneratedFile[],
  docDir: string,
  childScssDir?: string
): void {
  const root = path.resolve(docDir)
  const rootPrefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`
  const realRoot = resolvePathWithExistingSymlinks(root)
  const realRootPrefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`
  const caseInsensitive = isCaseInsensitiveDirectory(realRoot)
  const seenPaths = new Map<string, string>()
  const aggregateIndexPath = childScssDir
    ? path.resolve(root, normalizeGeneratedPath(`${childScssDir}/index.scss`).replace(/\//g, path.sep))
    : undefined

  for (const file of files) {
    if (file.path.includes('\0') || path.posix.isAbsolute(file.path) || path.win32.isAbsolute(file.path)) {
      throw new Error(`Generated file path escapes the document directory: ${file.path}`)
    }
    const normalizedPath = normalizeGeneratedPath(file.path).replace(/\//g, path.sep)
    const resolved = path.resolve(root, normalizedPath)
    if (resolved !== root && !resolved.startsWith(rootPrefix)) {
      throw new Error(`Generated file path escapes the document directory: ${file.path}`)
    }

    const realResolved = resolvePathWithExistingSymlinks(resolved)
    if (realResolved !== realRoot && !realResolved.startsWith(realRootPrefix)) {
      throw new Error(`Generated file path escapes the document directory through a symbolic link: ${file.path}`)
    }
    const collisionKey = generatedPathCollisionKey(realResolved, caseInsensitive)
    const previous = seenPaths.get(collisionKey)
    if (previous) {
      const reason =
        aggregateIndexPath && path.resolve(root, normalizedPath) === aggregateIndexPath
          ? 'Generated aggregate index path collision'
          : 'Generated file path collision'
      throw new Error(`${reason}: ${previous} and ${file.path}`)
    }
    seenPaths.set(collisionKey, file.path)
  }
}

export type RootBlockSummary = {
  baseClass: string
  count: number
}

type AttributeSelector = {
  key: string
  value: string
}

const defaultSelectorPolicy: NormalizedSelectorPolicy = {
  valueNaming: { case: 'kebab', maxWords: 2 },
  variant: {
    mode: 'data',
    dataKeys: ['data-variant'],
    valueNaming: { case: 'kebab', maxWords: 2 }
  },
  state: {
    mode: 'data',
    dataKey: 'data-state',
    ariaKeys: ['aria-expanded', 'aria-selected', 'aria-disabled'],
    valueNaming: { case: 'kebab', maxWords: 2 }
  }
}

function normalizeSelectorPolicy(raw?: SelectorPolicy): NormalizedSelectorPolicy {
  if (!raw || typeof raw !== 'object') return { ...defaultSelectorPolicy }
  const variant = raw.variant || {}
  const state = raw.state || {}
  if (Array.isArray(variant.dataKeys)) {
    const invalid = variant.dataKeys.find((key) => typeof key !== 'string')
    if (invalid !== undefined) {
      throw new Error('selectorPolicy.variant.dataKeys must be an array of strings.')
    }
  }
  if (Array.isArray(state.ariaKeys)) {
    const invalid = state.ariaKeys.find((key) => typeof key !== 'string')
    if (invalid !== undefined) {
      throw new Error('selectorPolicy.state.ariaKeys must be an array of strings.')
    }
  }
  const variantModeRaw = variant.mode
  const hasVariantMode = Object.prototype.hasOwnProperty.call(variant, 'mode')
  if (hasVariantMode && variantModeRaw !== 'data' && variantModeRaw !== 'class') {
    throw new Error('selectorPolicy.variant.mode must be "data" or "class".')
  }
  const variantMode: VariantMode = variantModeRaw ?? defaultSelectorPolicy.variant.mode

  const stateModeRaw = state.mode
  const hasStateMode = Object.prototype.hasOwnProperty.call(state, 'mode')
  if (hasStateMode && stateModeRaw !== 'data' && stateModeRaw !== 'class') {
    throw new Error('selectorPolicy.state.mode must be "data" or "class".')
  }
  const stateMode: StateMode = stateModeRaw ?? defaultSelectorPolicy.state.mode

  const normalizeKeyList = (value: unknown, fallback: string[], fieldName: string): string[] => {
    if (!Array.isArray(value)) return [...fallback]
    if (value.length === 0) return [...fallback]
    const list: string[] = []
    value.forEach((item) => {
      if (typeof item !== 'string') {
        throw new Error(`${fieldName} must be an array of non-empty strings.`)
      }
      const trimmed = item.trim()
      if (!trimmed) {
        throw new Error(`${fieldName} must be an array of non-empty strings.`)
      }
      list.push(trimmed)
    })
    return list
  }

  const dataKeys = normalizeKeyList(
    variant.dataKeys,
    defaultSelectorPolicy.variant.dataKeys,
    'selectorPolicy.variant.dataKeys'
  )
  const dataKeyRaw = typeof state.dataKey === 'string' ? state.dataKey.trim() : ''
  const dataKey = dataKeyRaw ? dataKeyRaw : defaultSelectorPolicy.state.dataKey
  const ariaKeys = normalizeKeyList(
    state.ariaKeys,
    defaultSelectorPolicy.state.ariaKeys,
    'selectorPolicy.state.ariaKeys'
  )

  const baseValueNaming = normalizeValueNaming(
    (raw as SelectorPolicy).valueNaming,
    defaultSelectorPolicy.valueNaming,
    'selectorPolicy.valueNaming'
  )
  const variantValueNaming = normalizeValueNaming(
    variant.valueNaming,
    baseValueNaming,
    'selectorPolicy.variant.valueNaming'
  )
  const stateValueNaming = normalizeValueNaming(state.valueNaming, baseValueNaming, 'selectorPolicy.state.valueNaming')

  return {
    valueNaming: baseValueNaming,
    variant: {
      mode: variantMode,
      dataKeys,
      valueNaming: variantValueNaming
    },
    state: {
      mode: stateMode,
      dataKey,
      ariaKeys,
      valueNaming: stateValueNaming
    }
  }
}

/* ---------- sanitizeHtml ---------- */
export function sanitizeHtml(raw: string, jsxOptions?: JsxClassBindingsConfig): string {
  const jsxProcessed = replaceJsxClassBindings(raw, {
    memberAccessAllowlist: jsxOptions?.memberAccessAllowlist,
    markUnsupportedOnEmpty: true,
    strict: true
  })
  let html = stripJsxClassBindings(jsxProcessed.html)
    .replace(RX.CLASSNAME_TEMPLATE, (_m, inner) => `class="${inner}"`)
    .replace(RX.CLASS_TEMPLATE, (_m, inner) => `class="${inner}"`)
    .replace(RX.ASTRO_FRONTMATTER, '')
    .replace(CDATA_RE, '')

  html = preserveDynamicClassAttributes(html)
  html = preserveVueClassBindings(html)
  html = mergeClassAttributes(html)
  html = preserveDynamicClassBindings(html)

  // Remove <script> / <style> tags (exclude inline JS/CSS)
  html = html.replace(SCRIPT_STYLE_RE, '')

  html = REMOVE_PATTERNS.reduce((acc, re) => acc.replace(re, ''), html)
  html = html.replace(RX.BACKTICK_ATTR, '="$1"')
  html = html
    .replace(RX.CLASSNAME_BRACE_DQ, (_m, inner) => `class="${inner}"`)
    .replace(RX.CLASSNAME_BRACE_SQ, (_m, inner) => `class="${inner}"`)
    .replace(RX.CLASSNAME_DQ, (_m, inner) => `class="${inner}"`)
    .replace(RX.CLASSNAME_SQ, (_m, inner) => `class="${inner}"`)
    .replace(RX.CLASS_BRACE_DQ, (_m, inner) => `class="${inner}"`)
    .replace(RX.CLASS_BRACE_SQ, (_m, inner) => `class="${inner}"`)
    .replace(RX.CLASSNAME_REST, '')
  html = html.replace(RX.SELF_CLOSING, '<$1$2></$1>')
  html = html.replace(RX.CLASS_CLEAN, (_m, v) => {
    const cleaned = v
      .split(/\s+/)
      .filter((c: string) => c !== '-' && c !== '_')
      .join(' ')
      .trim()
    return cleaned ? `class="${cleaned}"` : ''
  })
  html = html.replace(RX.TRIM_ATTR, (_m, value) => `="${value.trim()}"`)
  return html
}

function preserveDynamicClassAttributes(html: string): string {
  return html.replace(/\bclass\s*=\s*(["'])([\s\S]*?)\1/gi, (_match, _quote, value: string) => {
    if (!DYNAMIC_CLASS_VALUE_RE.test(value)) return _match
    const staticValue = value.replace(DYNAMIC_CLASS_TOKEN_RE, ' ').replace(/\s+/g, ' ').trim()
    return staticValue
      ? `class="${staticValue}" data-spiracss-dynamic-class="true"`
      : 'data-spiracss-dynamic-class="true"'
  })
}

type JsxSpreadRange = {
  start: number
  end: number
}

function readQuotedAttributeEnd(html: string, start: number): number | null {
  const quote = html[start]
  if (quote !== '"' && quote !== "'") return null

  let i = start + 1
  while (i < html.length) {
    if (html[i] === quote) return i + 1
    i += 1
  }
  return null
}

function isJsxSpreadExpression(html: string, start: number, end: number): boolean {
  return /^\s*\.\.\./.test(html.slice(start + 1, end - 1))
}

function removeRanges(input: string, ranges: JsxSpreadRange[]): string {
  const parts: string[] = []
  let cursor = 0
  for (const range of ranges) {
    parts.push(input.slice(cursor, range.start))
    cursor = range.end
  }
  parts.push(input.slice(cursor))
  return parts.join('')
}

/**
 * Remove JSX spread attributes from opening tags while preserving dynamic-class markers.
 * This is intentionally a linear scanner: a regex cannot safely parse nested JSX expressions.
 */
function preserveDynamicClassBindings(html: string): string {
  const output: string[] = []
  let outputCursor = 0
  let cursor = 0

  while (cursor < html.length) {
    const tagStart = html.indexOf('<', cursor)
    if (tagStart < 0) break
    if (!/[A-Za-z]/.test(html[tagStart + 1] ?? '')) {
      cursor = tagStart + 1
      continue
    }

    let i = tagStart + 1
    while (i < html.length && /[A-Za-z0-9_.:-]/.test(html[i])) i += 1

    const spreads: JsxSpreadRange[] = []
    let tagEnd: number | null = null
    let validTag = true
    while (i < html.length) {
      const ch = html[i]
      if (ch === '"' || ch === "'") {
        const end = readQuotedAttributeEnd(html, i)
        if (end === null) {
          validTag = false
          break
        }
        i = end
        continue
      }
      if (ch === '{') {
        const end = readJsxBracedExpressionEnd(html, i)
        if (end === null) {
          validTag = false
          break
        }
        if (isJsxSpreadExpression(html, i, end)) spreads.push({ start: i, end })
        i = end
        continue
      }
      if (ch === '>') {
        tagEnd = i
        break
      }
      if (ch === '<') {
        validTag = false
        break
      }
      i += 1
    }

    if (validTag && tagEnd !== null && spreads.length > 0) {
      const lastSpread = spreads[spreads.length - 1]
      const trailing = html.slice(lastSpread.end, tagEnd + 1)
      const hasStaticClassAfterSpread = /\b(?:class|className)\s*=\s*(?:"[^"]*"|'[^']*'|\{`[^`]*`\})/i.test(trailing)
      const withoutSpread = removeRanges(
        html.slice(tagStart, tagEnd + 1),
        spreads.map((range) => ({
          start: range.start - tagStart,
          end: range.end - tagStart
        }))
      )
      const marker = hasStaticClassAfterSpread ? '' : ' data-spiracss-dynamic-class="true"'
      const value = marker ? withoutSpread.replace(/\s*(\/?>)$/, `${marker}$1`) : withoutSpread
      output.push(html.slice(outputCursor, tagStart), value)
      outputCursor = tagEnd + 1
    }

    cursor = tagEnd === null ? tagStart + 1 : tagEnd + 1
  }

  if (output.length === 0) return html.replace(DYNAMIC_UNQUOTED_CLASS_RE, 'data-spiracss-dynamic-class="true"')
  output.push(html.slice(outputCursor))
  return output.join('').replace(DYNAMIC_UNQUOTED_CLASS_RE, 'data-spiracss-dynamic-class="true"')
}

function preserveVueClassBindings(html: string): string {
  return html.replace(VUE_CLASS_BINDING_RE, (_match, quotedValue: string) => {
    const value = quotedValue.slice(1, -1).trim()
    const literal = value.match(/^(?:"([^"]*)"|'([^']*)')$/)
    if (literal) {
      const staticClass = (literal[1] ?? literal[2] ?? '').trim()
      return staticClass ? ` class="${staticClass}"` : ''
    }
    return ' data-spiracss-dynamic-class="true"'
  })
}

function mergeClassAttributes(html: string): string {
  return html.replace(/<[A-Za-z][^<>]*>/g, (tag) => {
    const matches = [...tag.matchAll(/\s+class\s*=\s*("[^"]*"|'[^']*')/gi)]
    if (matches.length < 2) return tag

    const classes = matches
      .map((match) => match[1].slice(1, -1).trim())
      .filter(Boolean)
      .join(' ')
    const first = matches[0]
    const firstStart = first.index ?? 0
    const firstEnd = firstStart + first[0].length
    let result = `${tag.slice(0, firstStart)} class="${classes}"`
    let cursor = firstEnd
    for (const match of matches.slice(1)) {
      const start = match.index ?? cursor
      result += tag.slice(cursor, start)
      cursor = start + match[0].length
    }
    return result + tag.slice(cursor)
  })
}

/* ---------- ComponentStructure & Tree Logic ---------- */
export type HtmlTargetPath = Array<{
  tagName: string
  siblingIndex: number
  className?: string
}>

export interface ComponentStructure {
  origins?: number[]
  baseClass: string
  isIndependent: boolean
  modifiers: string[]
  variantAttributes: AttributeSelector[]
  stateAttributes: AttributeSelector[]
  nestedChildren: ComponentStructure[]
  independentChildren: ComponentStructure[]
  orderedChildren: ComponentStructure[]
  elementTag: string
  isRoot?: boolean
  viaDeep?: boolean
  targetPath?: HtmlTargetPath
}

export type HtmlLintMode = 'root' | 'selection'

export type HtmlLintOptions = {
  classlessTagCheck?: boolean
  classlessTagAllowlist?: string[]
}

export type HtmlLintIssueCode =
  | 'INVALID_BASE_CLASS'
  | 'UNBALANCED_HTML'
  | 'MULTIPLE_ROOT_ELEMENTS'
  | 'MODIFIER_WITHOUT_BASE'
  | 'DISALLOWED_MODIFIER'
  | 'UTILITY_WITHOUT_BASE'
  | 'MULTIPLE_BASE_CLASSES'
  | 'ROOT_NOT_BLOCK'
  | 'ELEMENT_WITHOUT_BLOCK_ANCESTOR'
  | 'ELEMENT_PARENT_OF_BLOCK'
  | 'DISALLOWED_VARIANT_ATTRIBUTE'
  | 'DISALLOWED_STATE_ATTRIBUTE'
  | 'INVALID_VARIANT_VALUE'
  | 'INVALID_STATE_VALUE'
  | 'DYNAMIC_CLASS_UNRESOLVED'
  | 'CLASSLESS_TAG_NOT_ALLOWED'
  | 'MAX_DEPTH_EXCEEDED'
  | 'UNCLASSIFIED_CLASS_TOKEN'
  | 'PARSE_ERROR'
  | 'PARSER_RUNTIME_ERROR'
  | 'CONFIG_INVALID'
  | 'PARSER_UNAVAILABLE'
  | 'FORMAT_UNSUPPORTED'
  | 'SOURCE_RELATION_UNRESOLVED'

export type HtmlLintIssue = {
  code: HtmlLintIssueCode
  message: string
  baseClass: string
  path: string[]
  kind?: 'violation' | 'unresolved' | 'syntax' | 'unsupported'
  range?: [number, number]
  reason?: string
  repair?: { conditions: string[]; effective: Record<string, unknown>; missingInformation?: string[] }
  docs?: string
  condition?: string
  attributeName?: string
  target?: {
    tagName: string
    siblingIndex: number
  }
  targetPath?: HtmlTargetPath
  position?: {
    offset: number
    line: number
    column: number
    endOffset: number
    endLine: number
    endColumn: number
  }
}

type UnbalancedTags = {
  missing: string[]
  unexpected: string[]
}

type NormalizedHtmlLintOptions = {
  classlessTagCheck: boolean
  classlessTagAllowlist: Set<string>
}

export const DEFAULT_CLASSLESS_TAG_ALLOWLIST = [
  'picture',
  'source',
  'img',
  'track',
  'map',
  'area',
  'br',
  'wbr'
] as const

const DOCUMENT_SHELL_TAGS = new Set(['html', 'head', 'body'])
const DOCUMENT_METADATA_TAGS = new Set(['title', 'base', 'link', 'meta', 'style', 'script', 'xmp', 'listing'])
const CONDITIONAL_CONTAINER_TAGS = new Set(['template', 'slot', 'noscript'])
const NATIVE_CONTROL_INTERNAL_TAGS = new Set(['datalist', 'optgroup', 'option', 'selectedcontent'])
const TABLE_STRUCTURE_TAGS = new Set(['tbody', 'thead', 'tfoot', 'colgroup'])

function normalizeHtmlLintOptions(raw?: HtmlLintOptions): NormalizedHtmlLintOptions {
  if (raw?.classlessTagCheck !== undefined && typeof raw.classlessTagCheck !== 'boolean') {
    throw new Error('htmlLint.classlessTagCheck must be a boolean.')
  }
  if (raw?.classlessTagAllowlist !== undefined) {
    if (
      !Array.isArray(raw.classlessTagAllowlist) ||
      raw.classlessTagAllowlist.some((tag) => typeof tag !== 'string' || tag.trim() === '')
    ) {
      throw new Error('htmlLint.classlessTagAllowlist must be an array of non-empty strings.')
    }
  }
  const configured = Array.isArray(raw?.classlessTagAllowlist)
    ? raw.classlessTagAllowlist
        .filter((tag): tag is string => typeof tag === 'string' && tag.trim() !== '')
        .map((tag) => tag.trim().toLowerCase())
    : []
  return {
    classlessTagCheck: raw?.classlessTagCheck !== false,
    classlessTagAllowlist: new Set([...DEFAULT_CLASSLESS_TAG_ALLOWLIST, ...configured])
  }
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  values.forEach((value) => {
    if (seen.has(value)) return
    seen.add(value)
    result.push(value)
  })
  return result
}

function findUnbalancedTags(html: string): UnbalancedTags | null {
  const cleaned = stripForRootScan(html)
  TAG_RE.lastIndex = 0
  const stack: string[] = []
  const missing: string[] = []
  const unexpected: string[] = []

  let match: RegExpExecArray | null
  while ((match = TAG_RE.exec(cleaned)) !== null) {
    const full = match[0]
    const tag = match[1].toLowerCase()
    const isClosing = full.startsWith('</')
    const isSelfClosing = full.endsWith('/>')

    if (!isClosing) {
      const implicitlyClosed = IMPLIED_END_TAGS_ON_START.get(tag)
      while (stack.length > 0 && implicitlyClosed?.has(stack[stack.length - 1])) {
        stack.pop()
      }
      if (isSelfClosing || VOID_TAGS.has(tag)) continue
      stack.push(tag)
      continue
    }

    if (stack.length === 0) {
      if (tag === 'html' || tag === 'body' || tag === 'head') continue
      unexpected.push(tag)
      continue
    }

    const implicitlyClosed = IMPLIED_END_TAGS_ON_END.get(tag)
    while (stack.length > 0 && implicitlyClosed?.has(stack[stack.length - 1])) {
      stack.pop()
    }

    const last = stack[stack.length - 1]
    if (last === tag) {
      stack.pop()
      continue
    }

    const idx = stack.lastIndexOf(tag)
    if (idx === -1) {
      unexpected.push(tag)
      continue
    }
    for (let i = stack.length - 1; i > idx; i -= 1) {
      missing.push(stack[i])
    }
    stack.length = idx
  }

  while (stack.length > 0 && OPTIONAL_END_TAGS.has(stack[stack.length - 1])) {
    stack.pop()
  }
  if (stack.length > 0) {
    missing.push(...stack.reverse())
  }

  const uniqMissing = uniqueStrings(missing)
  const uniqUnexpected = uniqueStrings(unexpected)
  if (uniqMissing.length === 0 && uniqUnexpected.length === 0) return null
  return { missing: uniqMissing, unexpected: uniqUnexpected }
}

function formatUnbalancedMessage(result: UnbalancedTags): string {
  const parts: string[] = []
  if (result.missing.length > 0) {
    parts.push(`Missing closing tags: ${result.missing.join(', ')}`)
  }
  if (result.unexpected.length > 0) {
    parts.push(`Unexpected closing tags: ${result.unexpected.join(', ')}`)
  }
  if (parts.length === 0) {
    return 'HTML tags are not balanced.'
  }
  return `HTML tags are not balanced. ${parts.join(' / ')}`
}

function isModifierClass(name: string, naming: NamingOptions): boolean {
  if (!name) return false
  const pattern = buildModifierPattern(naming)
  return pattern.test(name)
}

// SpiraCSS-based Block detection
export function isBlockClass(name: string, naming: NamingOptions): boolean {
  if (!name) return false
  // Do not treat names starting with utility/modifier/special prefixes as Blocks
  if (isModifierClass(name, naming)) return false
  if (name.startsWith('u-') || name.startsWith('-') || name.startsWith('_')) return false

  const custom = normalizeCustomPattern(naming.customPatterns?.block)
  if (custom) return custom.test(name)

  const blockCase: WordCase = naming.blockCase || 'kebab'
  const blockMaxWords = normalizeBlockMaxWords(naming.blockMaxWords)
  const blockSegments = Math.max(1, blockMaxWords - 1)
  const blockRange = `{1,${blockSegments}}`

  switch (blockCase) {
    case 'kebab':
      return new RegExp(`^[a-z][a-z0-9]*(?:-[a-z0-9]+)${blockRange}$`).test(name)
    case 'snake':
      return new RegExp(`^[a-z][a-z0-9]*(?:_[a-z0-9]+)${blockRange}$`).test(name)
    case 'camel':
      return new RegExp(`^[a-z][a-z0-9]*(?:[A-Z][a-zA-Z0-9]*)${blockRange}$`).test(name)
    case 'pascal':
      return new RegExp(`^[A-Z][a-z0-9]*(?:[A-Z][a-zA-Z0-9]*)${blockRange}$`).test(name)
    default:
      return new RegExp(`^[a-z][a-z0-9]*(?:-[a-z0-9]+)${blockRange}$`).test(name)
  }
}

function isElementBase(name: string, naming: NamingOptions): boolean {
  if (!name) return false
  // Do not treat names starting with utility/modifier/special prefixes as Elements
  if (isModifierClass(name, naming)) return false
  if (name.startsWith('u-') || name.startsWith('-') || name.startsWith('_')) return false

  const custom = normalizeCustomPattern(naming.customPatterns?.element)
  if (custom) return custom.test(name)

  const elementCase: WordCase = naming.elementCase || 'kebab'

  // Same rules as the stylelint plugin:
  // - Element is always one word
  // - kebab/snake/camel: lowercase only (title)
  // - pascal: one word starting with uppercase (Title)
  switch (elementCase) {
    case 'kebab':
    case 'snake':
      // SpiraCSS default: one lowercase word (no hyphen/underscore)
      return /^[a-z][a-z0-9]*$/.test(name)
    case 'camel':
      // camelCase: one lowercase word only (bodyText is invalid)
      return /^[a-z][a-z0-9]*$/.test(name)
    case 'pascal':
      // PascalCase: one word starting with uppercase only (BodyText is invalid)
      return /^[A-Z][a-z0-9]*$/.test(name)
    default:
      return /^[a-z][a-z0-9]*$/.test(name)
  }
}

export function classifyBaseClass(name: string, naming: NamingOptions): 'block' | 'element' | 'invalid' {
  if (isBlockClass(name, naming)) return 'block'
  if (name.startsWith('-') || name.startsWith('u-')) return 'invalid'
  if (isElementBase(name, naming)) return 'element'
  return 'invalid'
}

type BaseKind = 'block' | 'element' | 'invalid' | 'external'

const normalizeExternalOptions = (raw?: ExternalOptions): NormalizedExternalOptions => {
  const classes = Array.isArray(raw?.classes)
    ? raw.classes.filter((item) => typeof item === 'string' && item.trim() !== '')
    : []
  const prefixes = Array.isArray(raw?.prefixes)
    ? raw.prefixes.filter((item) => typeof item === 'string' && item.trim() !== '')
    : []
  return { classes, prefixes }
}

const isExternalClass = (name: string, external: NormalizedExternalOptions): boolean =>
  external.classes.includes(name) || external.prefixes.some((prefix) => name.startsWith(prefix))

const classifyBaseClassWithExternal = (
  name: string,
  naming: NamingOptions,
  external: NormalizedExternalOptions
): BaseKind => {
  if (isExternalClass(name, external)) return 'external'
  return classifyBaseClass(name, naming)
}

const findFirstNonExternalBaseKind = (
  modifiers: string[],
  naming: NamingOptions,
  external: NormalizedExternalOptions
): 'block' | 'element' | null => {
  let elementCandidate = false
  for (const modifier of modifiers) {
    if (isExternalClass(modifier, external)) continue
    if (isBlockClass(modifier, naming)) return 'block'
    if (isElementBase(modifier, naming)) elementCandidate = true
  }
  return elementCandidate ? 'element' : null
}

function buildModifierPattern(naming: NamingOptions): RegExp {
  const customModifier = normalizeCustomPattern(naming.customPatterns?.modifier)
  if (customModifier) return customModifier

  const modifierCase: WordCase = naming.modifierCase || 'kebab'
  const modifierPrefix = naming.modifierPrefix ?? '-'
  const prefixEscaped = modifierPrefix.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')
  const base = (() => {
    switch (modifierCase) {
      case 'kebab': {
        const one = '[a-z0-9]+'
        const two = '[a-z0-9]+-[a-z0-9]+'
        return `(?:${one}|${two})`
      }
      case 'snake': {
        const one = '[a-z0-9]+'
        const two = '[a-z0-9]+_[a-z0-9]+'
        return `(?:${one}|${two})`
      }
      case 'camel': {
        const one = '[a-z][a-zA-Z0-9]*'
        const two = '[a-z][a-z0-9]*[A-Z][a-zA-Z0-9]*'
        return `(?:${one}|${two})`
      }
      case 'pascal': {
        const one = '[A-Z][a-zA-Z0-9]*'
        const two = '[A-Z][a-z0-9]*[A-Z][a-zA-Z0-9]*'
        return `(?:${one}|${two})`
      }
      default: {
        const one = '[a-z0-9]+'
        const two = '[a-z0-9]+-[a-z0-9]+'
        return `(?:${one}|${two})`
      }
    }
  })()
  return new RegExp(`^${prefixEscaped}${base}$`)
}

function buildValuePattern(naming: ValueNaming): RegExp {
  const maxWords = naming.maxWords
  switch (naming.case) {
    case 'kebab': {
      const word = '[a-z0-9]+'
      const rest = maxWords > 1 ? `(?:-${word}){0,${maxWords - 1}}` : ''
      return new RegExp(`^${word}${rest}$`)
    }
    case 'snake': {
      const word = '[a-z0-9]+'
      const rest = maxWords > 1 ? `(?:_${word}){0,${maxWords - 1}}` : ''
      return new RegExp(`^${word}${rest}$`)
    }
    case 'camel': {
      const head = '[a-z][a-zA-Z0-9]*'
      const rest = maxWords > 1 ? `(?:[A-Z][a-zA-Z0-9]*){0,${maxWords - 1}}` : ''
      return new RegExp(`^${head}${rest}$`)
    }
    case 'pascal': {
      const head = '[A-Z][a-zA-Z0-9]*'
      const rest = maxWords > 1 ? `(?:[A-Z][a-zA-Z0-9]*){0,${maxWords - 1}}` : ''
      return new RegExp(`^${head}${rest}$`)
    }
    default: {
      const word = '[a-z0-9]+'
      const rest = maxWords > 1 ? `(?:-${word}){0,${maxWords - 1}}` : ''
      return new RegExp(`^${word}${rest}$`)
    }
  }
}

const filterModifierTokens = (
  modifiers: string[],
  naming: NamingOptions,
  external?: NormalizedExternalOptions
): string[] => {
  if (modifiers.length === 0) return []
  const pattern = buildModifierPattern(naming)
  return modifiers.filter((modifier) => pattern.test(modifier) && !(external && isExternalClass(modifier, external)))
}

function dedupAttributeSelectors(list: AttributeSelector[]): AttributeSelector[] {
  const map = new Map<string, AttributeSelector>()
  for (const item of list) {
    const key = `${item.key}=${item.value}`
    map.set(key, item)
  }
  return Array.from(map.values())
}

function collectAttributeSelectors(
  attribs: Record<string, string> | undefined,
  policy: NormalizedSelectorPolicy
): { variantAttributes: AttributeSelector[]; stateAttributes: AttributeSelector[] } {
  const variantAttributes: AttributeSelector[] = []
  const stateAttributes: AttributeSelector[] = []
  if (!attribs) return { variantAttributes, stateAttributes }

  Object.entries(attribs).forEach(([key, value]) => {
    if (key === 'class' || key === 'data-spiracss-classname') return
    // Boolean attributes (e.g., data-state only) become empty strings in cheerio, so treat them as empty selectors.
    // HTML lint/generation only targets selectorPolicy reserved keys (dataKeys/dataKey/ariaKeys); non-reserved keys are ignored.
    const normalizedValue = typeof value === 'string' ? value.trim() : ''
    if (policy.variant.dataKeys.includes(key)) {
      variantAttributes.push({ key, value: normalizedValue })
    }
    if (key === policy.state.dataKey || policy.state.ariaKeys.includes(key)) {
      stateAttributes.push({ key, value: normalizedValue })
    }
  })

  return {
    variantAttributes: dedupAttributeSelectors(variantAttributes),
    stateAttributes: dedupAttributeSelectors(stateAttributes)
  }
}

function formatAttributeSelector(attr: AttributeSelector): string {
  return attr.value ? `[${attr.key}="${attr.value}"]` : `[${attr.key}]`
}

function splitClassModifiers(
  modifiers: string[],
  policy: NormalizedSelectorPolicy,
  naming?: NamingOptions,
  external?: NormalizedExternalOptions
): { variantClassModifiers: string[]; stateClassModifiers: string[] } {
  const modifierTokens = filterModifierTokens(modifiers, naming ?? {}, external)
  const variantClassModifiers: string[] = []
  const stateClassModifiers: string[] = []
  if (modifierTokens.length === 0) {
    return { variantClassModifiers, stateClassModifiers }
  }

  if (policy.state.mode === 'data') {
    if (policy.variant.mode === 'class') {
      variantClassModifiers.push(...modifierTokens)
    }
    return { variantClassModifiers, stateClassModifiers }
  }

  if (policy.variant.mode === 'data') {
    stateClassModifiers.push(...modifierTokens)
    return { variantClassModifiers, stateClassModifiers }
  }

  // class+class is ambiguous, so treat modifiers as variants
  variantClassModifiers.push(...modifierTokens)
  return { variantClassModifiers, stateClassModifiers }
}

type ElementStateEntry = {
  path: string[]
  selectors: string[]
}

function buildStateSelectors(
  node: ComponentStructure,
  policy: NormalizedSelectorPolicy,
  naming: NamingOptions,
  external: NormalizedExternalOptions
): string[] {
  const selectors = new Set<string>()
  const { stateClassModifiers } = splitClassModifiers(node.modifiers, policy, naming, external)

  if (policy.state.mode === 'data') {
    node.stateAttributes.forEach((attr) => {
      selectors.add(`&${formatAttributeSelector(attr)}`)
    })
  }

  stateClassModifiers.forEach((m) => {
    selectors.add(`&.${m}`)
  })

  return [...selectors]
}

function collectElementStateEntries(
  node: ComponentStructure,
  policy: NormalizedSelectorPolicy,
  naming: NamingOptions,
  external: NormalizedExternalOptions,
  path: string[] = []
): ElementStateEntry[] {
  const entries: ElementStateEntry[] = []
  node.orderedChildren.forEach((child) => {
    if (child.isIndependent) return
    const nextPath = [...path, child.baseClass]
    const selectors = buildStateSelectors(child, policy, naming, external)
    if (selectors.length > 0) {
      entries.push({ path: nextPath, selectors })
    }
    entries.push(...collectElementStateEntries(child, policy, naming, external, nextPath))
  })
  return entries
}

function formatElementPath(path: string[]): string {
  return path.map((name) => `> .${name}`).join(' ')
}

const MAX_DEPTH = 256
const MAX_DIAGNOSTIC_PATH_DEPTH = 32

const diagnosticTargetPath = (targetPath?: HtmlTargetPath): HtmlTargetPath | undefined =>
  targetPath && targetPath.length <= MAX_DIAGNOSTIC_PATH_DEPTH ? targetPath : undefined

type ElementQuery = (element: Element) => { children(): { get(): Element[] } }

function logicalChildElements($: ElementQuery, elem: Element): Element[] {
  if (elem.tagName.toLowerCase() !== 'template') {
    return $(elem).children().get().filter(isTagElement)
  }

  const result: Element[] = []
  const visit = (node: AnyNode): void => {
    if (isTagElement(node)) {
      result.push(node)
      return
    }
    if (node.type === 'root') {
      node.children.forEach(visit)
    }
  }
  elem.children.forEach(visit)
  return result
}

type DepthExceeded = {
  depth: number
  targetPath: HtmlTargetPath
}

function findDepthExceeded($: ElementQuery, roots: Element[]): DepthExceeded | undefined {
  const stack = roots.map((root, index) => ({
    node: root,
    depth: 0,
    targetPath: [targetPathSegment(root, index + 1)]
  }))
  while (stack.length > 0) {
    const current = stack.pop()!
    if (current.depth > MAX_DEPTH) return { depth: current.depth, targetPath: current.targetPath }
    logicalChildElements($, current.node).forEach((child, index) => {
      stack.push({
        node: child,
        depth: current.depth + 1,
        targetPath: [...current.targetPath, targetPathSegment(child, index + 1)]
      })
    })
  }
  return undefined
}

function targetPathSegment(elem: Element, siblingIndex: number): HtmlTargetPath[number] {
  const className = firstClassToken(elem)
  return {
    tagName: elem.tagName,
    siblingIndex,
    ...(className ? { className } : {})
  }
}

type ClassedRoot = {
  element: Element
  targetPath: HtmlTargetPath
}

function collectClassedDescendantRoots($: ElementQuery, roots: Element[]): ClassedRoot[] {
  const result: ClassedRoot[] = []
  const stack = roots
    .map((root, index) => ({
      element: root,
      depth: 0,
      targetPath: [targetPathSegment(root, index + 1)]
    }))
    .reverse()

  while (stack.length > 0) {
    const current = stack.pop()!
    if (current.depth > MAX_DEPTH) continue
    if (isElement(current.element)) {
      result.push({ element: current.element, targetPath: current.targetPath })
      continue
    }
    const children = logicalChildElements($, current.element)
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index]
      stack.push({
        element: child,
        depth: current.depth + 1,
        targetPath: [...current.targetPath, targetPathSegment(child, index + 1)]
      })
    }
  }
  return result
}

function collectDeep(
  $: ElementQuery,
  node: Element,
  naming: NamingOptions,
  policy: NormalizedSelectorPolicy,
  external: NormalizedExternalOptions,
  depth = 0,
  targetPath: HtmlTargetPath = [],
  aggregate = true
): ComponentStructure[] {
  if (depth > MAX_DEPTH) return []
  const list: ComponentStructure[] = []
  logicalChildElements($, node).forEach((ch, index) => {
    const childTargetPath = [...targetPath, targetPathSegment(ch, index + 1)]
    const comp = isElement(ch)
      ? buildTreeInternal($, ch, naming, policy, external, depth + 1, childTargetPath, aggregate)
      : null
    if (comp) {
      comp.viaDeep = true
      list.push(comp)
    } else {
      list.push(...collectDeep($, ch, naming, policy, external, depth + 1, childTargetPath, aggregate))
    }
  })
  return list
}

function buildTreeInternal(
  $: ElementQuery,
  elem: Element,
  naming: NamingOptions,
  policy: NormalizedSelectorPolicy,
  external: NormalizedExternalOptions,
  depth = 0,
  targetPath: HtmlTargetPath = [],
  aggregate = true
): ComponentStructure | null {
  if (depth > MAX_DEPTH) return null
  const [base, ...mods] = elem.attribs.class?.split(/\s+/) ?? []
  if (!base) return null
  const { variantAttributes, stateAttributes } = collectAttributeSelectors(elem.attribs, policy)
  let resolvedBase = base
  let resolvedMods = mods
  const isExternalBase = isExternalClass(resolvedBase, external)
  const node: ComponentStructure = {
    baseClass: resolvedBase,
    isIndependent: !isExternalBase && isBlockClass(resolvedBase, naming),
    modifiers: resolvedMods,
    variantAttributes,
    stateAttributes,
    nestedChildren: [],
    independentChildren: [],
    orderedChildren: [],
    elementTag: elem.tagName,
    targetPath
  }

  logicalChildElements($, elem).forEach((ch, index) => {
    const childTargetPath = [...targetPath, targetPathSegment(ch, index + 1)]
    const direct = isElement(ch)
      ? buildTreeInternal($, ch, naming, policy, external, depth + 1, childTargetPath, aggregate)
      : null
    const comps = direct
      ? [direct]
      : collectDeep($, ch, naming, policy, external, depth + 1, childTargetPath, aggregate)
    comps.forEach((c) => {
      const tgt = c.isIndependent ? node.independentChildren : node.nestedChildren
      if (!aggregate) {
        tgt.push(c)
        node.orderedChildren.push(c)
        return
      }
      const oth = c.isIndependent ? node.nestedChildren : node.independentChildren
      const dup = tgt.find((x) => x.baseClass === c.baseClass)
      const swp = oth.find((x) => x.baseClass === c.baseClass)
      if (swp) {
        oth.splice(oth.indexOf(swp), 1)
        tgt.push(swp)
      }
      if (dup) {
        dup.modifiers.push(...c.modifiers.filter((m) => !dup.modifiers.includes(m)))
        dup.variantAttributes = dedupAttributeSelectors([...dup.variantAttributes, ...c.variantAttributes])
        dup.stateAttributes = dedupAttributeSelectors([...dup.stateAttributes, ...c.stateAttributes])
        dup.nestedChildren.push(...c.nestedChildren)
        dup.independentChildren.push(...c.independentChildren)
        c.orderedChildren.forEach((child) => {
          if (!dup.orderedChildren.some((x) => x.baseClass === child.baseClass)) {
            dup.orderedChildren.push(child)
          }
        })
        dup.viaDeep = dup.viaDeep && c.viaDeep!
      } else {
        tgt.push(c)
      }
      if (!node.orderedChildren.some((x) => x.baseClass === c.baseClass)) {
        node.orderedChildren.push(c)
      }
    })
  })

  if (!aggregate) return node
  node.nestedChildren = dedup(node.nestedChildren)
  node.independentChildren = dedup(node.independentChildren)
  node.orderedChildren = node.orderedChildren.map(
    (c) =>
      node.nestedChildren.find((n) => n.baseClass === c.baseClass) ??
      node.independentChildren.find((i) => i.baseClass === c.baseClass) ??
      c
  )
  return node
}

export function buildTree(
  $: ElementQuery,
  elem: Element,
  naming: NamingOptions,
  depth?: number
): ComponentStructure | null
export function buildTree(
  $: ElementQuery,
  elem: Element,
  naming: NamingOptions,
  selectorPolicy?: SelectorPolicy,
  depth?: number
): ComponentStructure | null
export function buildTree(
  $: ElementQuery,
  elem: Element,
  naming: NamingOptions,
  selectorPolicy?: SelectorPolicy,
  externalOptions?: ExternalOptions,
  depth?: number
): ComponentStructure | null
export function buildTree(
  $: ElementQuery,
  elem: Element,
  naming: NamingOptions,
  selectorPolicyOrDepth?: SelectorPolicy | number,
  externalOptionsOrDepth?: ExternalOptions | number,
  depth = 0
): ComponentStructure | null {
  let selectorPolicy: SelectorPolicy | undefined
  let externalOptions: ExternalOptions | undefined
  let resolvedDepth = depth
  if (typeof selectorPolicyOrDepth === 'number') {
    resolvedDepth = selectorPolicyOrDepth
  } else {
    selectorPolicy = selectorPolicyOrDepth
  }
  if (typeof externalOptionsOrDepth === 'number') {
    resolvedDepth = externalOptionsOrDepth
  } else {
    externalOptions = externalOptionsOrDepth
  }
  const policy = normalizeSelectorPolicy(selectorPolicy)
  const external = normalizeExternalOptions(externalOptions)
  return buildTreeInternal($, elem, naming, policy, external, resolvedDepth)
}

/* ---------- HTML Structure Lint ---------- */

function lintNodeStructure(
  node: ComponentStructure,
  parent: ComponentStructure | null,
  ancestorBlock: ComponentStructure | null,
  naming: NamingOptions,
  policy: NormalizedSelectorPolicy,
  external: NormalizedExternalOptions,
  pathStack: string[],
  isRootNode: boolean,
  isRootMode: boolean,
  issues: HtmlLintIssue[]
): void {
  const issueStart = issues.length
  const base = node.baseClass
  const fullClasses = [base, ...node.modifiers]
  const modifierPattern = buildModifierPattern(naming)
  const modifierTokens = filterModifierTokens(node.modifiers, naming, external)
  const baseIsModifier = modifierPattern.test(base) && !isExternalClass(base, external)

  const baseKind = classifyBaseClassWithExternal(base, naming, external)
  const inferredBaseKind =
    baseKind === 'external' ? findFirstNonExternalBaseKind(node.modifiers, naming, external) : null
  const hasNonExternalClass =
    baseKind === 'external' ? node.modifiers.some((modifier) => !isExternalClass(modifier, external)) : false
  const hasBlockAncestor = ancestorBlock != null

  const path = [...pathStack, base]

  const isExternalBase = baseKind === 'external'
  const hasBase = baseKind === 'block' || baseKind === 'element'
  const effectiveBaseKind = baseKind === 'external' && inferredBaseKind ? inferredBaseKind : baseKind

  if (isExternalBase && hasNonExternalClass) {
    const message = inferredBaseKind
      ? `External class "${base}" cannot be used as the base class. Place Block/Element first.`
      : `External class "${base}" cannot be used as the base class. No Block/Element class found.`
    issues.push({
      code: 'INVALID_BASE_CLASS',
      message,
      baseClass: base,
      path
    })
  }

  if (!isExternalBase && baseKind === 'invalid') {
    issues.push({
      code: 'INVALID_BASE_CLASS',
      message: `Invalid base class "${base}" (must be Block or Element).`,
      baseClass: base,
      path
    })
  }

  if (!isExternalBase && hasBase) {
    if (policy.variant.mode === 'class' && node.variantAttributes.length > 0) {
      node.variantAttributes.forEach((attr) => {
        issues.push({
          code: 'DISALLOWED_VARIANT_ATTRIBUTE',
          attributeName: attr.key,
          message: `Variant attribute "${attr.key}" is not allowed when selectorPolicy.variant.mode is "class".`,
          baseClass: base,
          path
        })
      })
    }

    if (policy.state.mode === 'class' && node.stateAttributes.length > 0) {
      node.stateAttributes.forEach((attr) => {
        issues.push({
          code: 'DISALLOWED_STATE_ATTRIBUTE',
          attributeName: attr.key,
          message: `State attribute "${attr.key}" is not allowed when selectorPolicy.state.mode is "class".`,
          baseClass: base,
          path
        })
      })
    }
  }

  if (!isExternalBase && hasBase) {
    const variantValuePattern = buildValuePattern(policy.variant.valueNaming)
    const stateValuePattern = buildValuePattern(policy.state.valueNaming)

    if (policy.variant.mode === 'data') {
      node.variantAttributes.forEach((attr) => {
        if (!attr.value) return
        if (!variantValuePattern.test(attr.value)) {
          issues.push({
            code: 'INVALID_VARIANT_VALUE',
            attributeName: attr.key,
            message: `Attribute "${attr.key}" value "${attr.value}" does not match selectorPolicy valueNaming.`,
            baseClass: base,
            path
          })
        }
      })
    }

    if (policy.state.mode === 'data') {
      node.stateAttributes.forEach((attr) => {
        if (!attr.key.startsWith('data-')) return
        if (!attr.value) return
        if (!stateValuePattern.test(attr.value)) {
          issues.push({
            code: 'INVALID_STATE_VALUE',
            attributeName: attr.key,
            message: `Attribute "${attr.key}" value "${attr.value}" does not match selectorPolicy valueNaming.`,
            baseClass: base,
            path
          })
        }
      })
    }
  }

  const modifiersAllowed = !(policy.variant.mode === 'data' && policy.state.mode === 'data')
  if (!isExternalBase && !modifiersAllowed && hasBase) {
    modifierTokens.forEach((modifier) => {
      issues.push({
        code: 'DISALLOWED_MODIFIER',
        message: `Modifier "${modifier}" is not allowed when selectorPolicy variant/state are both "data".`,
        baseClass: base,
        path
      })
    })
  }

  const hasModifier = modifierTokens.length > 0 || baseIsModifier
  const hasUtility = fullClasses.some((c) => c.startsWith('u-'))

  if (!isExternalBase && !hasBase && hasModifier) {
    issues.push({
      code: 'MODIFIER_WITHOUT_BASE',
      message: `Modifier class used without Block/Element base (classes: "${fullClasses.join(' ')}").`,
      baseClass: base,
      path
    })
  }

  if (!isExternalBase && !hasBase && hasUtility) {
    issues.push({
      code: 'UTILITY_WITHOUT_BASE',
      message: `Utility class used without Block/Element base (classes: "${fullClasses.join(' ')}").`,
      baseClass: base,
      path
    })
  }

  if (!isExternalBase && hasBase) {
    for (const other of node.modifiers) {
      if (isExternalClass(other, external)) continue
      if (isBlockClass(other, naming) || isElementBase(other, naming)) {
        issues.push({
          code: 'MULTIPLE_BASE_CLASSES',
          message: `Multiple Block/Element-like classes on the same element ("${base}", "${other}").`,
          baseClass: base,
          path
        })
        break
      }
    }
  }

  for (const token of node.modifiers) {
    if (isExternalClass(token, external) || token.startsWith('u-') || modifierPattern.test(token)) continue
    if (classifyBaseClass(token, naming) !== 'invalid') continue
    issues.push({
      code: 'UNCLASSIFIED_CLASS_TOKEN',
      message: `Class token "${token}" is neither a Block/Element, a configured Modifier, a utility nor an external class.`,
      baseClass: base,
      path,
      reason: `Unclassified token: ${token}`
    })
  }

  if (!isExternalBase && isRootMode && isRootNode && baseKind !== 'block') {
    issues.push({
      code: 'ROOT_NOT_BLOCK',
      message: `Root element base class "${base}" must be a Block.`,
      baseClass: base,
      path
    })
  }

  if (!isExternalBase && baseKind === 'element' && !hasBlockAncestor) {
    issues.push({
      code: 'ELEMENT_WITHOUT_BLOCK_ANCESTOR',
      message: `Element "${base}" does not have any Block ancestor.`,
      baseClass: base,
      path
    })
  }

  if (!isExternalBase && baseKind === 'block' && parent) {
    const parentKind = classifyBaseClassWithExternal(parent.baseClass, naming, external)
    if (parentKind === 'element') {
      issues.push({
        code: 'ELEMENT_PARENT_OF_BLOCK',
        message: `Block "${base}" cannot be nested directly under Element "${parent.baseClass}".`,
        baseClass: base,
        path
      })
    }
  }

  const nextAncestorBlock = effectiveBaseKind === 'block' ? node : ancestorBlock

  const children = [...node.nestedChildren, ...node.independentChildren]
  for (const child of children) {
    lintNodeStructure(child, node, nextAncestorBlock, naming, policy, external, path, false, isRootMode, issues)
  }

  for (let index = issueStart; index < issues.length; index += 1) {
    issues[index].targetPath ??= diagnosticTargetPath(node.targetPath)
  }
}

type HtmlTraversalMode = 'html' | 'svg' | 'math'

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml'
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'
const MATHML_NAMESPACE = 'http://www.w3.org/1998/Math/MathML'
const HTML_ANNOTATION_ENCODINGS = new Set(['text/html', 'application/xhtml+xml'])

function traversalModeForElement(elem: Element, fallback: HtmlTraversalMode): HtmlTraversalMode {
  switch (elem.namespace) {
    case HTML_NAMESPACE:
      return 'html'
    case SVG_NAMESPACE:
      return 'svg'
    case MATHML_NAMESPACE:
      return 'math'
    default:
      return fallback
  }
}

function firstClassToken(elem: Element): string | undefined {
  const classAttribute = elem.attribs?.class ?? elem.attribs?.className ?? elem.attribs?.classname
  return classAttribute?.split(/\s+/).find((token) => token.length > 0)
}

function classlessTagIssue(
  tag: string,
  path: string[],
  siblingIndex: number,
  targetPath: HtmlLintIssue['targetPath']
): HtmlLintIssue {
  return {
    code: 'CLASSLESS_TAG_NOT_ALLOWED',
    message: `HTML tag "<${tag}>" has no class attribute. Add a meaningful SpiraCSS Block/Element class so this element can own styles. Choose a Block for an independent component or an Element under its nearest Block, following the configured naming rules. Under the default naming rules, an Element base is one word; customPatterns may override this. Do not add a tag selector in SCSS to bypass this check. Add "${tag}" to htmlLint.classlessTagAllowlist only if the tag is intentionally structural and should not own styles.`,
    baseClass: tag,
    path,
    target: { tagName: tag, siblingIndex },
    targetPath: diagnosticTargetPath(targetPath)
  }
}

function dynamicClassIssue(
  tag: string,
  path: string[],
  siblingIndex: number,
  targetPath: HtmlLintIssue['targetPath'],
  className?: string
): HtmlLintIssue {
  return {
    code: 'DYNAMIC_CLASS_UNRESOLVED',
    message: `HTML tag "<${tag}>" has a dynamic class value that cannot be verified statically. Keep a resolvable SpiraCSS Block/Element class in the source, or stop and resolve the template expression before applying a classless-tag fix.`,
    baseClass: className ?? tag,
    path,
    target: { tagName: tag, siblingIndex },
    targetPath: diagnosticTargetPath(targetPath)
  }
}

function lintClasslessTags(
  $: CheerioAPI,
  roots: Element[],
  options: NormalizedHtmlLintOptions,
  issues: HtmlLintIssue[]
): void {
  const walk = (
    elem: Element,
    path: string[],
    mode: HtmlTraversalMode,
    depth: number,
    siblingIndex: number,
    targetPath: HtmlLintIssue['targetPath'] = []
  ): void => {
    if (depth > MAX_DEPTH) return

    const tag = elem.tagName.toLowerCase()
    const currentMode = traversalModeForElement(elem, mode)
    const className = firstClassToken(elem)
    const nextPath = className ? [...path, className] : path
    const nextTargetPath = [...targetPath, { tagName: tag, siblingIndex, ...(className ? { className } : {}) }]
    const hasDynamicClass = elem.attribs?.['data-spiracss-dynamic-class'] === 'true'

    if (currentMode === 'svg') {
      if (tag === 'foreignobject') {
        logicalChildElements($, elem).forEach((child, index) =>
          walk(child, nextPath, 'html', depth + 1, index + 1, nextTargetPath)
        )
        return
      }
      if (tag === 'svg' && hasDynamicClass) {
        issues.push(dynamicClassIssue(tag, [...path, `<${tag}>`], siblingIndex, nextTargetPath, className))
      } else if (options.classlessTagCheck && tag === 'svg' && !className && !options.classlessTagAllowlist.has(tag)) {
        issues.push(classlessTagIssue(tag, [...path, `<${tag}>`], siblingIndex, nextTargetPath))
      }
      logicalChildElements($, elem).forEach((child, index) =>
        walk(child, nextPath, 'svg', depth + 1, index + 1, nextTargetPath)
      )
      return
    }

    if (currentMode === 'math') {
      if (tag === 'annotation-xml') {
        const encoding = elem.attribs?.encoding?.trim().toLowerCase()
        const annotationMode = encoding && HTML_ANNOTATION_ENCODINGS.has(encoding) ? 'html' : 'math'
        logicalChildElements($, elem).forEach((child, index) =>
          walk(child, nextPath, annotationMode, depth + 1, index + 1, nextTargetPath)
        )
        return
      }
      if (tag === 'math' && hasDynamicClass) {
        issues.push(dynamicClassIssue(tag, [...path, `<${tag}>`], siblingIndex, nextTargetPath, className))
      } else if (options.classlessTagCheck && tag === 'math' && !className && !options.classlessTagAllowlist.has(tag)) {
        issues.push(classlessTagIssue(tag, [...path, `<${tag}>`], siblingIndex, nextTargetPath))
      }
      logicalChildElements($, elem).forEach((child, index) =>
        walk(child, nextPath, 'math', depth + 1, index + 1, nextTargetPath)
      )
      return
    }

    if (tag === 'svg') {
      if (hasDynamicClass) {
        issues.push(dynamicClassIssue(tag, [...path, `<${tag}>`], siblingIndex, nextTargetPath, className))
      } else if (options.classlessTagCheck && !className && !options.classlessTagAllowlist.has(tag)) {
        issues.push(classlessTagIssue(tag, [...path, `<${tag}>`], siblingIndex, nextTargetPath))
      }
      logicalChildElements($, elem).forEach((child, index) =>
        walk(child, nextPath, 'svg', depth + 1, index + 1, nextTargetPath)
      )
      return
    }

    if (tag === 'math') {
      if (hasDynamicClass) {
        issues.push(dynamicClassIssue(tag, [...path, `<${tag}>`], siblingIndex, nextTargetPath, className))
      } else if (options.classlessTagCheck && !className && !options.classlessTagAllowlist.has(tag)) {
        issues.push(classlessTagIssue(tag, [...path, `<${tag}>`], siblingIndex, nextTargetPath))
      }
      logicalChildElements($, elem).forEach((child, index) =>
        walk(child, nextPath, 'math', depth + 1, index + 1, nextTargetPath)
      )
      return
    }

    if (DOCUMENT_METADATA_TAGS.has(tag)) return

    if (DOCUMENT_SHELL_TAGS.has(tag) || CONDITIONAL_CONTAINER_TAGS.has(tag) || TABLE_STRUCTURE_TAGS.has(tag)) {
      logicalChildElements($, elem).forEach((child, index) =>
        walk(child, nextPath, 'html', depth + 1, index + 1, nextTargetPath)
      )
      return
    }

    if (NATIVE_CONTROL_INTERNAL_TAGS.has(tag) || (tag === 'input' && elem.attribs?.type?.toLowerCase() === 'hidden')) {
      return
    }

    if (hasDynamicClass) {
      issues.push(dynamicClassIssue(tag, [...path, `<${tag}>`], siblingIndex, nextTargetPath, className))
    } else if (options.classlessTagCheck && !className && !options.classlessTagAllowlist.has(tag)) {
      issues.push(classlessTagIssue(tag, [...path, `<${tag}>`], siblingIndex, nextTargetPath))
    }

    logicalChildElements($, elem).forEach((child, index) =>
      walk(child, nextPath, 'html', depth + 1, index + 1, nextTargetPath)
    )
  }

  roots.forEach((root, index) => walk(root, [], 'html', 0, index + 1))
}

type SourceIndexedElement = Element & {
  startIndex?: number
  endIndex?: number
  sourceCodeLocation?: {
    startTag?: { endOffset?: number }
  }
}

type SourceLookup = {
  $: CheerioAPI
  elementsByPath: Map<string, SourceIndexedElement>
  wrapperLength: number
  lineStarts: number[]
}

function targetPathKey(targetPath: NonNullable<HtmlLintIssue['targetPath']>): string {
  return targetPath
    .map(({ tagName, siblingIndex, className }) =>
      JSON.stringify([tagName.toLowerCase(), siblingIndex, className ?? ''])
    )
    .join('\u0000')
}

function buildSourceElementIndex($: CheerioAPI, roots: Element[]): Map<string, SourceIndexedElement> {
  const elementsByPath = new Map<string, SourceIndexedElement>()
  const stack = roots.map((root, index) => ({
    element: root,
    depth: 1,
    pathKey: targetPathKey([targetPathSegment(root, index + 1)])
  }))
  while (stack.length > 0) {
    const current = stack.pop()!
    elementsByPath.set(current.pathKey, current.element as SourceIndexedElement)
    if (current.depth >= MAX_DIAGNOSTIC_PATH_DEPTH) continue
    const children = logicalChildElements($, current.element)
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index]
      stack.push({
        element: child,
        depth: current.depth + 1,
        pathKey: `${current.pathKey}\u0000${targetPathKey([targetPathSegment(child, index + 1)])}`
      })
    }
  }
  return elementsByPath
}

function buildLineStarts(sourceHtml: string): number[] {
  const lineStarts = [0]
  for (let index = 0; index < sourceHtml.length; index += 1) {
    if (sourceHtml[index] === '\n') lineStarts.push(index + 1)
  }
  return lineStarts
}

function createSourceLookup(sourceHtml: string, isRootMode: boolean): SourceLookup {
  const source = isRootMode ? sourceHtml : `<wrapper>${sourceHtml}</wrapper>`
  const explicitRoot = detectExplicitRoot(source)
  const loadWithSourceIndices = load as unknown as (
    content: string,
    options: Record<string, unknown>,
    isDocument?: boolean
  ) => CheerioAPI
  const $: CheerioAPI = explicitRoot
    ? loadWithSourceIndices(source, { scriptingEnabled: false, sourceCodeLocationInfo: true })
    : loadWithSourceIndices(source, { scriptingEnabled: false, sourceCodeLocationInfo: true }, false)
  const roots = isRootMode
    ? [findExplicitRoot($, explicitRoot) ?? findFirstElement($)].filter((root): root is Element => Boolean(root))
    : $('wrapper').children().get().filter(isTagElement)
  return {
    $,
    elementsByPath: buildSourceElementIndex($, roots),
    wrapperLength: isRootMode ? 0 : '<wrapper>'.length,
    lineStarts: buildLineStarts(sourceHtml)
  }
}

function sourcePositionForRange(
  lineStarts: number[],
  sourceLength: number,
  offset: number,
  endOffset: number
): NonNullable<HtmlLintIssue['position']> {
  const boundedOffset = Math.max(0, Math.min(offset, sourceLength))
  const boundedEndOffset = Math.max(boundedOffset, Math.min(endOffset, sourceLength))
  const findLine = (position: number): number => {
    let low = 0
    let high = lineStarts.length
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      if (lineStarts[middle] <= position) low = middle + 1
      else high = middle
    }
    return Math.max(0, low - 1)
  }
  const lineIndex = findLine(boundedOffset)
  const endLineIndex = findLine(boundedEndOffset)
  return {
    offset: boundedOffset,
    line: lineIndex + 1,
    column: boundedOffset - lineStarts[lineIndex] + 1,
    endOffset: boundedEndOffset,
    endLine: endLineIndex + 1,
    endColumn: boundedEndOffset - lineStarts[endLineIndex] + 1
  }
}

function attachSourcePositions(issues: HtmlLintIssue[], sourceHtml: string, isRootMode: boolean): void {
  const sourceLookup = issues.some((issue) => issue.targetPath && issue.targetPath.length > 0)
    ? createSourceLookup(sourceHtml, isRootMode)
    : undefined

  issues.forEach((issue) => {
    if (!sourceLookup || !issue.targetPath || issue.targetPath.length === 0) return
    const sourceElement = sourceLookup.elementsByPath.get(targetPathKey(issue.targetPath))
    const startIndex = sourceElement?.startIndex
    if (typeof startIndex !== 'number') return
    const endIndex = sourceElement?.sourceCodeLocation?.startTag?.endOffset ?? sourceElement?.endIndex ?? startIndex + 1
    issue.position = sourcePositionForRange(
      sourceLookup.lineStarts,
      sourceHtml.length,
      startIndex - sourceLookup.wrapperLength,
      endIndex - sourceLookup.wrapperLength
    )
    if (issue.code === 'UNCLASSIFIED_CLASS_TOKEN') {
      const offset = startIndex - sourceLookup.wrapperLength
      const rawTag = sourceHtml.slice(offset, endIndex - sourceLookup.wrapperLength)
      const attribute = /\bclass(?:Name)?\s*=\s*(["'])([\s\S]*?)\1/.exec(rawTag)
      if (attribute && typeof attribute.index === 'number') {
        const valueOffset = offset + attribute.index + attribute[0].indexOf(attribute[1]) + 1
        const token = htmlClassTokens(attribute[2], valueOffset).find(
          (candidate) => issue.reason === `Unclassified token: ${candidate.value}`
        )
        if (token) issue.range = token.range
      }
    }
  })
}

function depthExceededIssue(depth: number, targetPath?: HtmlTargetPath): HtmlLintIssue {
  return {
    code: 'MAX_DEPTH_EXCEEDED',
    message: `HTML traversal exceeded the safety limit of ${MAX_DEPTH} nested elements (observed depth: ${depth}). Simplify the generated DOM or split the input before linting or generating SCSS.`,
    baseClass: '',
    path: [],
    targetPath: diagnosticTargetPath(targetPath)
  }
}

export function lintHtmlStructure(
  rawHtml: string,
  isRootMode: boolean,
  naming: NamingOptions,
  selectorPolicy?: SelectorPolicy,
  externalOptions?: ExternalOptions,
  jsxClassBindings?: JsxClassBindingsConfig,
  htmlLintOptions?: HtmlLintOptions
): HtmlLintIssue[] {
  const raw = isRootMode ? rawHtml : `<wrapper>${rawHtml}</wrapper>`
  const sanitized = sanitizeHtml(raw, jsxClassBindings)
  const explicitRoot = detectExplicitRoot(sanitized)
  const $: CheerioAPI = explicitRoot
    ? load(sanitized, { scriptingEnabled: false })
    : load(sanitized, { scriptingEnabled: false }, false)
  const policy = normalizeSelectorPolicy(selectorPolicy)
  const external = normalizeExternalOptions(externalOptions)
  const htmlLint = normalizeHtmlLintOptions(htmlLintOptions)

  const issues: HtmlLintIssue[] = []
  const sourceIndex = new SourceIndex(rawHtml)
  const finish = () =>
    issues.map((issue) =>
      completeDiagnostic(
        issue,
        { naming, selectorPolicy, external: externalOptions, htmlLint: htmlLintOptions },
        sourceIndex
      )
    )
  const unbalanced = findUnbalancedTags(sanitized)
  if (unbalanced) {
    issues.push({
      code: 'UNBALANCED_HTML',
      message: formatUnbalancedMessage(unbalanced),
      baseClass: '',
      path: []
    })
  }
  let roots: ClassedRoot[]
  let classlessRoots: Element[]
  if (isRootMode) {
    if (!explicitRoot) {
      const rootElements = $.root().children().get().filter(isRootCandidate)
      if (rootElements.length > 1) {
        issues.push({
          code: 'MULTIPLE_ROOT_ELEMENTS',
          message: 'Multiple root elements found. Root mode expects a single root element.',
          baseClass: '',
          path: [],
          targetPath: [targetPathSegment(rootElements[0], 1)]
        })
      }
    }
    const explicitNode = findExplicitRoot($, explicitRoot)
    const node = explicitNode ?? findFirstElement($)
    if (!node) {
      issues.push({
        code: 'INVALID_BASE_CLASS',
        message: 'No element found.',
        baseClass: '',
        path: []
      })
      attachSourcePositions(issues, rawHtml, isRootMode)
      return finish()
    }
    classlessRoots = [node]
    const nodeTargetPath = [targetPathSegment(node, 1)]
    const exceededDepth = findDepthExceeded($, [node])
    if (exceededDepth !== undefined) issues.push(depthExceededIssue(exceededDepth.depth, exceededDepth.targetPath))
    if (!hasClassAttribute(node)) {
      issues.push({
        code: 'INVALID_BASE_CLASS',
        message: 'Root element does not have a class attribute.',
        baseClass: '',
        path: [],
        targetPath: nodeTargetPath
      })
      const descendantRoots = collectClassedDescendantRoots($, [node])
      for (const rootEl of descendantRoots) {
        const tree = buildTreeInternal($, rootEl.element, naming, policy, external, 0, rootEl.targetPath, false)
        if (!tree) continue
        lintNodeStructure(tree, null, null, naming, policy, external, [], false, false, issues)
      }
      lintClasslessTags($, classlessRoots, htmlLint, issues)
      attachSourcePositions(issues, rawHtml, isRootMode)
      return finish()
    }
    roots = [{ element: node, targetPath: nodeTargetPath }]
  } else {
    classlessRoots = $('wrapper').children().get().filter(isTagElement)
    const exceededDepth = findDepthExceeded($, classlessRoots)
    if (exceededDepth !== undefined) issues.push(depthExceededIssue(exceededDepth.depth, exceededDepth.targetPath))
    roots = collectClassedDescendantRoots($, classlessRoots)
  }
  if (roots.length === 0) {
    if (!isRootMode) {
      lintClasslessTags($, classlessRoots, htmlLint, issues)
    }
    issues.push({
      code: 'INVALID_BASE_CLASS',
      message: 'No element with class attribute found.',
      baseClass: '',
      path: []
    })
    attachSourcePositions(issues, rawHtml, isRootMode)
    return finish()
  }

  for (const rootEl of roots) {
    const tree = buildTreeInternal($, rootEl.element, naming, policy, external, 0, rootEl.targetPath, false)
    if (!tree) continue
    lintNodeStructure(tree, null, null, naming, policy, external, [], true, isRootMode, issues)
  }

  lintClasslessTags($, classlessRoots, htmlLint, issues)
  attachSourcePositions(issues, rawHtml, isRootMode)

  return finish()
}

/** Shared pure rule operations used by source adapters; configuration is invocation-local. */
export function createMarkupRuleContext(config: {
  jsx?: JsxConfig
  naming?: NamingOptions
  selectorPolicy?: SelectorPolicy
  external?: ExternalOptions
  htmlLint?: HtmlLintOptions
}) {
  assertJsx(config.jsx)
  const rawNaming = config.naming ?? {}
  const naming = {
    ...rawNaming,
    blockCase: rawNaming.blockCase || 'kebab',
    blockMaxWords: normalizeBlockMaxWords(rawNaming.blockMaxWords),
    elementCase: rawNaming.elementCase || 'kebab',
    modifierCase: rawNaming.modifierCase || 'kebab',
    modifierPrefix: rawNaming.modifierPrefix ?? '-',
    customPatterns: Object.fromEntries(
      Object.entries(rawNaming.customPatterns ?? {}).flatMap(([key, value]) => {
        const pattern = normalizeCustomPattern(value)
        return pattern ? [[key, pattern]] : []
      })
    )
  }
  const policy = normalizeSelectorPolicy(config.selectorPolicy)
  const external = normalizeExternalOptions(config.external)
  const htmlLint = normalizeHtmlLintOptions(config.htmlLint)
  return {
    naming,
    policy,
    external,
    htmlLint,
    htmlClosesParagraph: (tag: string) => IMPLIED_END_TAGS_ON_START.get(tag)?.has('p') ?? false,
    classify: (value: string) => classifyBaseClassWithExternal(value, naming, external),
    inertClassExtra: (value: string) =>
      isExternalClass(value, external) ||
      (value.startsWith('u-') &&
        !buildModifierPattern(naming).test(value) &&
        classifyBaseClass(value, naming) === 'invalid'),
    attributes: (values: Record<string, string>) => collectAttributeSelectors(values, policy),
    validate: (
      node: ComponentStructure,
      parent: ComponentStructure | null,
      ancestor: ComponentStructure | null,
      root: boolean
    ) => {
      const issues: HtmlLintIssue[] = []
      lintNodeStructure(node, parent, ancestor, naming, policy, external, [], true, root, issues)
      return issues
    }
  }
}

/* ---------- SCSS Writer ---------- */
function block(
  c: ComponentStructure,
  lv: number,
  layoutMixins: string[],
  childScssDir: string,
  childFileCase: FileNameCase,
  policy: NormalizedSelectorPolicy,
  naming: NamingOptions,
  external: NormalizedExternalOptions,
  isRoot: boolean = false,
  directScope: boolean = false
): string {
  const ind = indent(lv)
  const buf: string[] = []
  const hasIndependentChildren = c.orderedChildren.some((ch) => ch.isIndependent)

  // If the root Block has independent child Blocks, prepend meta.load-css().
  if (isRoot && hasIndependentChildren) {
    buf.push(`${ind}@include meta.load-css('${childScssDir}');`, '')
  }

  if (layoutMixins.length === 0) {
    buf.push(`${ind}// ${c.isIndependent ? 'block' : 'element'} base styles`, '')
  } else {
    layoutMixins.forEach((mixin) => {
      buf.push(`${ind}${mixin} {`, `${indent(lv + 1)}// layout mixin`, `${ind}}`, '')
    })
  }

  const variantSelectors = new Set<string>()
  const stateSelectors = new Set<string>()
  const { variantClassModifiers, stateClassModifiers } = splitClassModifiers(c.modifiers, policy, naming, external)

  variantClassModifiers.forEach((m) => {
    variantSelectors.add(`&.${m}`)
  })

  if (policy.variant.mode !== 'class') {
    c.variantAttributes.forEach((attr) => {
      variantSelectors.add(`&${formatAttributeSelector(attr)}`)
    })
  }

  if (policy.state.mode === 'data') {
    c.stateAttributes.forEach((attr) => {
      stateSelectors.add(`&${formatAttributeSelector(attr)}`)
    })
  }
  stateClassModifiers.forEach((m) => {
    stateSelectors.add(`&.${m}`)
  })

  const elementStateEntries = c.isIndependent ? collectElementStateEntries(c, policy, naming, external) : []

  variantSelectors.forEach((variantSelector) => {
    const sel = directScope ? variantSelector.replace(/^&/, ':scope') : variantSelector
    if (layoutMixins.length === 0) {
      buf.push(`${ind}${sel} {`, `${indent(lv + 1)}// variant styles`, `${ind}}`, '')
    } else {
      layoutMixins.forEach((mixin) => {
        buf.push(
          `${ind}${sel} {`,
          `${indent(lv + 1)}${mixin} {`,
          `${indent(lv + 2)}// variant styles`,
          `${indent(lv + 1)}}`,
          `${ind}}`,
          ''
        )
      })
    }
  })

  c.orderedChildren.forEach((ch) => {
    if (ch.isIndependent) {
      // In SpiraCSS, Block > Block is always a direct child, so always use >.
      const sel = `> .${ch.baseClass}`
      const childFileBase = formatFileBase(ch.baseClass, childFileCase)
      const childRelBase = c.isRoot ? `${childScssDir}/${childFileBase}` : childFileBase
      if (layoutMixins.length === 0) {
        buf.push(
          `${ind}${sel} {`,
          `${indent(lv + 1)}// @rel/${childRelBase}.scss`,
          `${indent(lv + 1)}// child component layout`,
          `${ind}}`,
          ''
        )
      } else {
        layoutMixins.forEach((mixin) => {
          buf.push(
            `${ind}${sel} {`,
            `${indent(lv + 1)}// @rel/${childRelBase}.scss`,
            `${indent(lv + 1)}${mixin} {`,
            `${indent(lv + 2)}// child component layout`,
            `${indent(lv + 1)}}`,
            `${ind}}`,
            ''
          )
        })
      }
    } else {
      buf.push(
        `${ind}> .${ch.baseClass} {`,
        block(ch, lv + 1, layoutMixins, childScssDir, childFileCase, policy, naming, external),
        `${ind}}`,
        ''
      )
    }
  })

  // SpiraCSS section layout: shared / interaction (added to every Block)
  if (c.isIndependent) {
    if (buf.length > 0 && buf[buf.length - 1] !== '') {
      buf.push('')
    }
    buf.push(
      `${ind}// --shared ----------------------------------------`,
      '',
      `${ind}// --interaction -----------------------------------`
    )

    if (stateSelectors.size > 0 || elementStateEntries.length > 0) {
      buf.push(`${ind}@at-root ${directScope ? ':scope' : '&'} {`)
      stateSelectors.forEach((sel) => {
        buf.push(`${indent(lv + 1)}${sel} {`, `${indent(lv + 2)}// state styles`, `${indent(lv + 1)}}`, '')
      })
      elementStateEntries.forEach((entry) => {
        const pathSelector = formatElementPath(entry.path)
        buf.push(`${indent(lv + 1)}${pathSelector} {`)
        entry.selectors.forEach((sel) => {
          buf.push(`${indent(lv + 2)}${sel} {`, `${indent(lv + 3)}// state styles`, `${indent(lv + 2)}}`, '')
        })
        buf.push(`${indent(lv + 1)}}`, '')
      })
      buf.push(`${ind}}`, '')
    } else {
      buf.push(`${ind}// @at-root ${directScope ? ':scope' : '&'} {`, `${ind}// }`, '')
    }
  }

  return buf.join('\n').trimEnd()
}

function parentRelComment(
  parent: ComponentStructure,
  childFileCase: FileNameCase,
  parentRootFileBase?: string
): string {
  const target = parentRootFileBase
    ? `../${parentRootFileBase}`
    : parent.isRoot
      ? `../${camelize(parent.baseClass)}`
      : formatFileBase(parent.baseClass, childFileCase)
  return `// @rel/${target}.scss`
}

function scssContent(
  c: ComponentStructure,
  hint: string,
  opts: GeneratorOptions,
  policy: NormalizedSelectorPolicy,
  external: NormalizedExternalOptions,
  childFileCase: FileNameCase,
  parentRels: Set<string>
): string {
  const { globalScssModule, pageEntryPrefix, layoutMixins, childScssDir } = opts

  const relHeader = parentRels.size ? [...parentRels].join('\n') : '// @rel/(parent-block).scss'
  const header = c.isRoot
    ? `@use '${globalScssModule}' as *;\n@use 'sass:meta';\n\n// ${pageEntryPrefix}/${hint}\n\n`
    : `@use '${globalScssModule}' as *;\n\n${relHeader}\n\n`

  const configuredRootStyle = opts.scssRootStyle ?? 'scope-explicit'
  if (!['class', 'scope', 'scope-explicit'].includes(configuredRootStyle)) {
    throw new Error('generator.scssRootStyle must be "class", "scope", or "scope-explicit".')
  }
  // Only the component root owns a scope; meta-loaded Blocks retain class selectors.
  const rootStyle = c.isRoot ? configuredRootStyle : 'class'
  const explicitScope = rootStyle === 'scope-explicit'
  const body = block(
    c,
    explicitScope ? 2 : 1,
    layoutMixins,
    childScssDir,
    childFileCase,
    policy,
    opts.naming,
    external,
    c.isRoot ?? false,
    rootStyle === 'scope'
  )
  if (rootStyle === 'class') return `${header}.${c.baseClass} {\n${body}\n}\n`
  if (explicitScope) return `${header}@scope (.${c.baseClass}) {\n  :scope {\n${body}\n  }\n}\n`
  return `${header}@scope (.${c.baseClass}) {\n${body}\n}\n`
}

/* ---------- public: HTML -> GeneratedFile[] ---------- */

export function generateFromHtml(
  rawHtml: string,
  docDir: string,
  isRootMode: boolean,
  opts: GeneratorOptions
): GeneratedFile[] {
  const raw = isRootMode ? rawHtml : `<wrapper>${rawHtml}</wrapper>`
  const sanitized = sanitizeHtml(raw, opts.jsxClassBindings)
  const explicitRoot = detectExplicitRoot(sanitized)
  const $: CheerioAPI = explicitRoot
    ? load(sanitized, { scriptingEnabled: false })
    : load(sanitized, { scriptingEnabled: false }, false)
  const policy = normalizeSelectorPolicy(opts.selectorPolicy)
  const external = normalizeExternalOptions(opts.external)

  let roots: Element[]
  if (isRootMode) {
    if (!explicitRoot) {
      const rootElements = $.root().children().get().filter(isRootCandidate)
      if (rootElements.length > 1) {
        throw new Error('Multiple root elements found. Root mode expects a single root element.')
      }
    }
    const explicitNode = findExplicitRoot($, explicitRoot)
    const node = explicitNode ?? findFirstElement($)
    if (!node) {
      throw new Error('No root element found.')
    }
    if (!hasClassAttribute(node)) {
      throw new Error('Root element does not have a class attribute.')
    }
    roots = [node]
  } else {
    roots = $('wrapper').children().get().filter(isElement)
    if (roots.length === 0) {
      throw new Error('No elements with a class attribute found.')
    }
  }

  const exceededDepth = findDepthExceeded($, roots)
  if (exceededDepth !== undefined) {
    throw new Error(depthExceededIssue(exceededDepth.depth, exceededDepth.targetPath).message)
  }

  const rootTrees: ComponentStructure[] = []
  for (const rootEl of roots) {
    const tree = buildTree($, rootEl, opts.naming, policy, external)
    if (!tree || !tree.isIndependent) continue
    tree.isRoot = isRootMode
    rootTrees.push(tree)
  }
  return renderGeneratedTrees(rootTrees, docDir, isRootMode, opts)
}

/** Render already prepared generation trees; no source parsing belongs here. */
function renderGeneratedTrees(
  rootTrees: ComponentStructure[],
  docDir: string,
  isRootMode: boolean,
  opts: GeneratorOptions
): GeneratedFile[] {
  const policy = normalizeSelectorPolicy(opts.selectorPolicy)
  const external = normalizeExternalOptions(opts.external)
  const results: GeneratedFile[] = []
  const uses = new Set<string>()
  const childDir = opts.childScssDir
  const rootFileCase = normalizeFileNameCase(opts.rootFileCase)
  const childFileCase = normalizeFileNameCase(opts.childFileCase)

  const gatherIndependent = (root: ComponentStructure): string[] => {
    const out: string[] = []
    const stack = [...root.independentChildren]
    while (stack.length) {
      const n = stack.pop()!
      out.push(`${formatFileBase(n.baseClass, childFileCase)}.scss`)
      stack.push(...n.independentChildren)
    }
    return out
  }

  // Group before rendering: each use may expose different guarded children.
  // Keep unrelated declarations separate for the existing path collision check.
  type Entry = { path: string; comp: ComponentStructure; hint: string; parentRels: Set<string> }
  const entries: Entry[] = []
  const byDeclaration = new Map<string, Entry>()
  const emitOrMerge = (
    path: string,
    comp: ComponentStructure,
    parent: ComponentStructure | undefined,
    hint: string,
    parentRootFileBase?: string
  ) => {
    const key = comp.origins?.length
      ? JSON.stringify([path, Boolean(comp.isRoot), comp.baseClass, comp.origins])
      : undefined
    let entry = key && byDeclaration.get(key)
    if (entry) {
      entry.comp = dedup([entry.comp, comp])[0]
    } else {
      entry = { path, comp, hint, parentRels: new Set() }
      entries.push(entry)
      if (key) byDeclaration.set(key, entry)
    }
    if (parent && !comp.isRoot) entry.parentRels.add(parentRelComment(parent, childFileCase, parentRootFileBase))
  }

  const emitComponents = (
    comp: ComponentStructure,
    parent: ComponentStructure | undefined,
    rootFileBase?: string
  ): void => {
    if (parent && comp.isIndependent && parent !== comp) {
      const childFileBase = formatFileBase(comp.baseClass, childFileCase)
      const relPath = `${childDir}/${childFileBase}.scss`
      const parentRootFileBase = parent.isRoot ? rootFileBase : undefined
      // parent always exists, so hint is unused (pass empty string just in case)
      emitOrMerge(relPath, comp, parent, '', parentRootFileBase)
    }
    for (const ch of comp.independentChildren) {
      emitComponents(ch, comp, rootFileBase)
    }
  }

  const mergedRoots = isRootMode ? rootTrees : dedup(rootTrees)

  for (const tree of mergedRoots) {
    const rootFileBase = formatFileBase(tree.baseClass, rootFileCase)
    const rootFile = isRootMode ? `${rootFileBase}.scss` : `${childDir}/${rootFileBase}.scss`
    // When isRootMode, the parent file is typically a page entry like index.scss.
    const pageEntryHint = isRootMode ? 'index.scss' : 'page-entry.scss'
    emitOrMerge(rootFile, tree, undefined, pageEntryHint)

    if (!isRootMode) {
      uses.add(`@use '${rootFileBase}';`)
    }
    gatherIndependent(tree).forEach((f) => uses.add(`@use '${f.replace(/\.scss$/, '')}';`))

    emitComponents(tree, tree, rootFileBase)
  }

  for (const { path, comp, hint, parentRels } of entries) {
    results.push({ path, content: scssContent(comp, hint, opts, policy, external, childFileCase, parentRels) })
  }

  if (uses.size > 0) {
    results.push({
      path: `${childDir}/index.scss`,
      content: Array.from(uses).join('\n') + '\n'
    })
  }

  // Result paths are relative to docDir (caller joins).
  assertGeneratedFilesWithinDirectory(results, docDir, opts.childScssDir)
  return results
}

/** Host bridge: generate from the very document that was source-linted. */
function markupRootTrees(document: MarkupDocument, opts: GeneratorOptions): ComponentStructure[] {
  const rules = createMarkupRuleContext(opts)
  const trail = new GuardTrail(document.index)
  const memo = new ContextMemo<ComponentStructure[]>(trail)
  const sideRoots: ComponentStructure[] = []
  function collect(element: MarkupElement, depth: number, viaDeep = false): ComponentStructure[] {
    if (element.validationOnly || element.issue || DOCUMENT_METADATA_TAGS.has(element.tag)) return []
    if (depth > MAX_DEPTH) throw new Error(depthExceededIssue(depth).message)
    const mark = trail.chain
    if (!trail.push(element.guard)) return []
    const result = element.placement
      ? expand(element, depth, viaDeep)
      : memo.get(element, (viaDeep ? 'd' : '') + (depth ? 'n' : 'r'), () => build(element, depth, viaDeep))
    trail.rewind(mark)
    return result
  }
  function expand(element: MarkupElement, depth: number, viaDeep: boolean) {
    document.index.metrics.generationVisits++
    const independent = element.detached || element.portal
    const values: ComponentStructure[] = []
    trail.arms(element, (children) => {
      for (const child of children) values.push(...collect(child, depth, independent ? false : viaDeep))
    })
    if (independent && depth) {
      sideRoots.push(...values)
      return []
    }
    return values
  }
  function build(element: MarkupElement, depth: number, viaDeep: boolean) {
    document.index.metrics.generationVisits++
    const result: ComponentStructure[] = []
    const reachable = element.classes
      .filter((a) => trail.allows(a.guard))
      .map((alternative) => ({ alternative, guard: alternative.guard }))
    const first = reachable[0]?.alternative
    const invariant =
      first &&
      reachable.every(
        ({ alternative }) =>
          alternative.tokens[0]?.value === first.tokens[0]?.value &&
          String(alternative.unresolved) === String(first.unresolved)
      )
    const groups = invariant ? [reachable] : reachable.map((alternative) => [alternative])
    for (const group of groups) {
      const { alternative } = group[0]
      const mark = trail.chain
      if (!invariant) trail.push(group[0].guard)
      const [base] = alternative.tokens
      const modifiers =
        group.length === 1
          ? alternative.tokens.slice(1).map((token) => token.value)
          : [...new Set(group.flatMap(({ alternative }) => alternative.tokens.slice(1).map((token) => token.value)))]
      if (!base) {
        for (const child of element.children) result.push(...collect(child, depth + (element.implicit ? 0 : 1), true))
        trail.rewind(mark)
        continue
      }
      const selectors = { variantAttributes: [] as AttributeSelector[], stateAttributes: [] as AttributeSelector[] }
      const effective = new Map(element.attributes.map((attribute) => [attribute.name, attribute]))
      for (const attribute of effective.values()) {
        const values = attribute.alternatives ?? [{ value: attribute.value, guard: {}, range: attribute.valueRange }]
        for (const value of values) {
          if (
            !trail.allows(value.guard) ||
            !group.some((entry) => compatibleGuards(value.guard, entry.guard, document.index))
          )
            continue
          for (const literal of value.value !== undefined ? [value.value] : (value.generationValues ?? [])) {
            const selected = rules.attributes({ [attribute.name]: literal })
            selectors.variantAttributes.push(...selected.variantAttributes)
            selectors.stateAttributes.push(...selected.stateAttributes)
          }
        }
      }
      const children = element.children.flatMap((child) => collect(child, depth + 1))
      trail.rewind(mark)
      result.push({
        origins: [element.openRange[0]],
        baseClass: base.value,
        isIndependent: rules.classify(base.value) === 'block',
        modifiers,
        variantAttributes: dedupAttributeSelectors(selectors.variantAttributes),
        stateAttributes: dedupAttributeSelectors(selectors.stateAttributes),
        nestedChildren: children.filter((child) => !child.isIndependent),
        independentChildren: children.filter((child) => child.isIndependent),
        orderedChildren: children,
        elementTag: element.tag,
        viaDeep,
        targetPath: element.targetPath
      })
    }
    return result
  }
  const roots = document.roots.flatMap((element) => collect(element, 0))
  return [...roots, ...sideRoots].filter((tree) => tree.isIndependent)
}

export function summarizeMarkupRootBlocks(document: MarkupDocument, opts: GeneratorOptions): RootBlockSummary[] {
  const counts = new Map<string, number>()
  for (const tree of markupRootTrees(document, opts)) counts.set(tree.baseClass, (counts.get(tree.baseClass) ?? 0) + 1)
  return [...counts].map(([baseClass, count]) => ({ baseClass, count }))
}

export function generateFromMarkupDocument(
  document: MarkupDocument,
  docDir: string,
  isRootMode: boolean,
  opts: GeneratorOptions
): GeneratedFile[] {
  if (document.issues.some((issue) => issue.code === 'MAX_DEPTH_EXCEEDED'))
    throw new Error(depthExceededIssue(MAX_DEPTH + 1).message)
  if (document.generationBudgetExceeded)
    throw new Error('Conditional generation reached its implementation safety budget.')
  if (document.generationUnresolved)
    throw new Error('Resolve the unverified original source boundaries before generation.')
  const roots = dedup(markupRootTrees(document, opts))
  if (!roots.length) throw new Error('No source Block is available for SCSS generation.')
  for (const tree of roots) tree.isRoot = isRootMode
  return renderGeneratedTrees(roots, docDir, isRootMode, opts)
}

export function summarizeRootBlocks(rawHtml: string, isRootMode: boolean, opts: GeneratorOptions): RootBlockSummary[] {
  const raw = isRootMode ? rawHtml : `<wrapper>${rawHtml}</wrapper>`
  const sanitized = sanitizeHtml(raw, opts.jsxClassBindings)
  const explicitRoot = detectExplicitRoot(sanitized)
  const $: CheerioAPI = explicitRoot
    ? load(sanitized, { scriptingEnabled: false })
    : load(sanitized, { scriptingEnabled: false }, false)
  const policy = normalizeSelectorPolicy(opts.selectorPolicy)
  const external = normalizeExternalOptions(opts.external)

  let roots: Element[]
  if (isRootMode) {
    const explicitNode = findExplicitRoot($, explicitRoot)
    const node = explicitNode ?? findFirstElement($)
    if (!node || !hasClassAttribute(node)) return []
    roots = [node]
  } else {
    roots = $('wrapper').children().get().filter(isElement)
  }

  const counts = new Map<string, number>()
  for (const rootEl of roots) {
    const tree = buildTree($, rootEl, opts.naming, policy, external)
    if (!tree || !tree.isIndependent) continue
    const current = counts.get(tree.baseClass) ?? 0
    counts.set(tree.baseClass, current + 1)
  }

  return Array.from(counts, ([baseClass, count]) => ({ baseClass, count }))
}
