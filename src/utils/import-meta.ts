import { readFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Loader, Plugin } from 'esbuild'

export const withImportMeta = (code: string, file = join(process.cwd(), '__stdin__.tsx')) => {
  const end = code.startsWith('#!') ? code.indexOf('\n') + 1 : 0
  const vars = `var __hono_dirname = ${JSON.stringify(dirname(file))}, __hono_filename = ${JSON.stringify(file)}, __hono_url = ${JSON.stringify(pathToFileURL(file).href)};\n`
  return code.slice(0, end) + vars + code.slice(end)
}

const loaders: Record<string, Loader> = {
  '.ts': 'ts',
  '.mts': 'ts',
  '.cts': 'ts',
  '.tsx': 'tsx',
  '.jsx': 'jsx',
}

export const importMeta: Plugin = {
  name: 'import-meta',
  setup(build) {
    build.initialOptions.define = {
      ...build.initialOptions.define,
      'import.meta.dirname': '__hono_dirname',
      'import.meta.filename': '__hono_filename',
      'import.meta.url': '__hono_url',
    }
    build.onLoad({ filter: /\.[cm]?[jt]sx?$/, namespace: 'file' }, async ({ path }) => {
      const code = await readFile(path, 'utf8')
      return {
        contents: code.includes('import.meta') ? withImportMeta(code, path) : code,
        loader: loaders[extname(path)] ?? 'js',
      }
    })
  },
}
