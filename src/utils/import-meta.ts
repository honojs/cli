import { readFile } from 'node:fs/promises'
import { dirname, extname } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Loader, Plugin } from 'esbuild'

const LOADERS: Record<string, Loader> = {
  '.js': 'js',
  '.mjs': 'js',
  '.cjs': 'js',
  '.jsx': 'jsx',
  '.ts': 'ts',
  '.mts': 'ts',
  '.cts': 'ts',
  '.tsx': 'tsx',
}

const REGEX_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'new',
  'yield',
  'await',
  'else',
  'do',
])

const isIdentStart = (ch: string) =>
  (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$'

const isIdentPart = (ch: string) => isIdentStart(ch) || (ch >= '0' && ch <= '9')

const canStartRegex = (prevToken: string) =>
  prevToken === '' ||
  REGEX_KEYWORDS.has(prevToken) ||
  (prevToken.length === 1 && '([{,;:!?=&|^~+-*/%<>}'.includes(prevToken)) ||
  prevToken === '=>'

const MATCH_RE = /^import\.meta\.(dirname|filename|url)(?![A-Za-z0-9_$])/

/**
 * Rewrite `import.meta.dirname`, `import.meta.filename`, and `import.meta.url`
 * in a module to literals for `filePath`, skipping strings, comments, regexes,
 * property accesses, and identifier prefixes.
 */
export const replaceImportMeta = (code: string, filePath: string): string | undefined => {
  if (!code.includes('import.meta.')) {
    return undefined
  }

  const values: Record<string, string> = {
    dirname: JSON.stringify(dirname(filePath)),
    filename: JSON.stringify(filePath),
    url: JSON.stringify(pathToFileURL(filePath).href),
  }

  let out = ''
  let lastIndex = 0
  let changed = false
  let i = 0
  const len = code.length
  let prevToken = ''
  const templateDepths: number[] = []

  const scanTemplate = () => {
    while (i < len) {
      const ch = code[i]
      if (ch === '\\') {
        i += 2
      } else if (ch === '`') {
        i++
        prevToken = 'string'
        return
      } else if (ch === '$' && code[i + 1] === '{') {
        i += 2
        templateDepths.push(0)
        prevToken = '{'
        return
      } else {
        i++
      }
    }
  }

  while (i < len) {
    const ch = code[i]

    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v') {
      i++
      continue
    }

    if (ch === '/') {
      const next = code[i + 1]
      if (next === '/') {
        i += 2
        while (i < len && code[i] !== '\n') {
          i++
        }
        continue
      }
      if (next === '*') {
        i += 2
        while (i < len && !(code[i] === '*' && code[i + 1] === '/')) {
          i++
        }
        i += 2
        continue
      }
      if (canStartRegex(prevToken)) {
        i++
        let inClass = false
        while (i < len) {
          const rc = code[i]
          if (rc === '\\') {
            i += 2
          } else if (rc === '[') {
            inClass = true
            i++
          } else if (rc === ']') {
            inClass = false
            i++
          } else if (rc === '/' && !inClass) {
            i++
            while (i < len && isIdentStart(code[i])) {
              i++
            }
            break
          } else if (rc === '\n') {
            break
          } else {
            i++
          }
        }
        prevToken = 'regex'
        continue
      }
      prevToken = '/'
      i++
      continue
    }

    if (ch === "'" || ch === '"') {
      const quote = ch
      i++
      while (i < len) {
        if (code[i] === '\\') {
          i += 2
        } else if (code[i] === quote) {
          i++
          break
        } else {
          i++
        }
      }
      prevToken = 'string'
      continue
    }

    if (ch === '`') {
      i++
      scanTemplate()
      continue
    }

    if (ch === '{') {
      if (templateDepths.length > 0) {
        templateDepths[templateDepths.length - 1]++
      }
      prevToken = '{'
      i++
      continue
    }

    if (ch === '}') {
      if (templateDepths.length > 0) {
        if (templateDepths[templateDepths.length - 1] === 0) {
          templateDepths.pop()
          i++
          scanTemplate()
          continue
        }
        templateDepths[templateDepths.length - 1]--
      }
      prevToken = '}'
      i++
      continue
    }

    if (isIdentStart(ch)) {
      if (ch === 'i' && prevToken !== '.' && code.startsWith('import.meta.', i)) {
        const match = MATCH_RE.exec(code.slice(i, i + 22))
        if (match) {
          out += code.slice(lastIndex, i) + values[match[1]]
          i += match[0].length
          lastIndex = i
          changed = true
          prevToken = 'string'
          continue
        }
      }
      const start = i
      i++
      while (i < len && isIdentPart(code[i])) {
        i++
      }
      prevToken = code.slice(start, i)
      continue
    }

    if (
      (ch === '=' && code[i + 1] === '>') ||
      (ch === '+' && code[i + 1] === '+') ||
      (ch === '-' && code[i + 1] === '-')
    ) {
      prevToken = code.slice(i, i + 2)
      i += 2
      continue
    }

    if (ch >= '0' && ch <= '9') {
      while (i < len && (isIdentPart(code[i]) || code[i] === '.')) {
        i++
      }
      prevToken = 'number'
      continue
    }

    prevToken = ch
    i++
  }

  return changed ? out + code.slice(lastIndex) : undefined
}

/**
 * Rewrite `import.meta.dirname`, `import.meta.filename`, and `import.meta.url`
 * per module so bundled code resolves paths relative to each source file
 * instead of the in-memory bundle.
 */
export const importMeta: Plugin = {
  name: 'import-meta',
  setup(build) {
    build.onLoad({ filter: /\.(?:[cm]?[jt]s|[jt]sx)$/, namespace: 'file' }, async (args) => {
      const loader = LOADERS[extname(args.path)]
      if (!loader) {
        return undefined
      }
      const source = await readFile(args.path, 'utf8')
      const contents = replaceImportMeta(source, args.path)
      if (contents === undefined) {
        return undefined
      }
      return {
        contents,
        loader,
        resolveDir: dirname(args.path),
      }
    })
  },
}
