import { isAbsolute, sep } from 'node:path'
import type { Plugin } from 'esbuild'

/**
 * Load packages from node_modules instead of bundling them, as `node app.js` does.
 * In the bundle, a CommonJS package can not `require()` a Node builtin, and
 * `__dirname` and native addons point at the bundle. A workspace package linked
 * into node_modules resolves to its source outside node_modules, so it is still bundled.
 */
export const externalPackages: Plugin = {
  name: 'external-packages',
  setup(build) {
    build.onResolve({ filter: /^[^./]/ }, async (args) => {
      if (isAbsolute(args.path) || args.pluginData === externalPackages) {
        return undefined
      }
      const resolved = await build.resolve(args.path, {
        kind: args.kind,
        importer: args.importer,
        resolveDir: args.resolveDir,
        pluginData: externalPackages,
      })
      if (resolved.errors.length > 0 || !resolved.path.split(sep).includes('node_modules')) {
        return undefined
      }
      return { path: args.path, external: true }
    })
  },
}
