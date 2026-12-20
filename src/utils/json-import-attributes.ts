import { readFile } from 'node:fs/promises'
import type { Plugin } from 'esbuild'

/**
 * Load JSON modules imported with `with { type: 'json' }` through esbuild's
 * `json` loader so named imports work alongside the default export.
 * Without a plugin, esbuild restricts `with { type: 'json' }` imports to a
 * default export only, which fails on apps using Bun-style named JSON imports.
 */
export const jsonImportAttributes: Plugin = {
  name: 'json-import-attributes',
  setup(build) {
    build.onLoad({ filter: /.*/, namespace: 'file' }, async (args) => {
      if (args.with.type !== 'json') {
        return
      }
      return {
        contents: await readFile(args.path),
        loader: 'json',
      }
    })
  },
}
