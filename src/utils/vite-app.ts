import type { Hono } from 'hono'
import { stubCloudflareModules } from './cloudflare-stub.js'
import { getBuildIterator, hasDefaultEntry, resolveEntry } from './load-app.js'
import { CliError } from './output.js'
import type { ViteTarget } from './vite.js'
import { isVoidProject, loadVoidApp } from './vite.js'
import { isWorkersProject } from './workerd.js'

/**
 * The Hono app for `--runtime vite`, loaded the way the Vite dev server
 * loads it: Vite transforms the app code and Node.js runs the
 * dependencies as they are, so a CommonJS package that uses __dirname
 * works. A Void project has no entry file; its app comes from Void's
 * virtual module. A Workers project reads the bundled entry with
 * cloudflare:* stubbed, because those modules exist only in workerd.
 */
export const loadViteApp = async (
  target: ViteTarget,
  file: string | undefined,
  external: string[] = []
): Promise<Hono> => {
  if (file === undefined && !hasDefaultEntry() && isVoidProject()) {
    return loadVoidApp(target)
  }
  if (isWorkersProject()) {
    const { value } = await getBuildIterator(file, false, external, [stubCloudflareModules]).next()
    return value as Hono
  }
  const entry = await resolveEntry(file)
  if (typeof entry !== 'string') {
    throw new CliError('INVALID_OPTION', 'Cannot read the app from stdin with --runtime vite', {
      suggestions: ['Pass the app file instead of -'],
    })
  }
  const app = (await target.loadModule(entry)).default
  if (!(app && Array.isArray((app as Hono).routes))) {
    throw new CliError('INVALID_APP', `${file ?? entry} does not export a Hono app`, {
      suggestions: ['Export the Hono instance as the default export'],
      docs: 'https://hono.dev/docs/api/hono',
    })
  }
  return app as Hono
}
