import { existsSync, readFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Hono } from 'hono'
import { logsToStderr } from './app-logs.js'
import { CliError } from './output.js'
import type { RequestTarget } from './target.js'

interface ViteLogger {
  info(msg: string): void
  warn(msg: string): void
  warnOnce(msg: string): void
  error(msg: string): void
}

interface ViteDevServer {
  middlewares: (req: IncomingMessage, res: ServerResponse) => void
  ssrLoadModule(id: string): Promise<Record<string, unknown>>
  watcher: { on(event: 'change' | 'add' | 'unlink', listener: () => void): void }
  close(): Promise<void>
}

interface ViteModule {
  createLogger(level: 'info'): ViteLogger
  createServer(config: {
    server: { middlewareMode: true; hmr: false; ws: false }
    appType: 'custom'
    customLogger: ViteLogger
  }): Promise<ViteDevServer>
}

/**
 * A Vite dev server of the project. `request` sends one request and
 * keeps the server up, so many steps share one start. Callers must
 * `dispose`.
 */
export interface ViteTarget extends RequestTarget {
  request(input: Request): Promise<Response>
  /** Load a module, virtual ones too, through the project's Vite plugins */
  loadModule(id: string): Promise<Record<string, unknown>>
  /** Call `listener` when a file of the project changes */
  onChange(listener: () => void): void
  dispose(): Promise<void>
}

export const VITE_NOTE =
  '--runtime vite sends the requests through the Vite dev server of the project — for an app that a Vite plugin builds. The app comes from the Vite config, so pass no file argument (the default entry, src/index.ts, is accepted). request --trace is the exception: it loads the file (or src/index.ts) through Vite and runs the request in this process. It is the default in a project with cloudflare.config.ts and a Vite config, where c.env gets the bindings, and in a Vite project with no src/index.ts.'

const VITE_CONFIGS = ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map((ext) => `vite.config.${ext}`)

export const hasViteConfig = (): boolean =>
  VITE_CONFIGS.some((file) => existsSync(join(process.cwd(), file)))

/**
 * Void (https://void.cloud) builds the Hono app from file-based routes in
 * its Vite plugin, so there is no entry file. The app is the default
 * export of this virtual module.
 */
export const VOID_APP_MODULE = 'virtual:void-routes'

/** The project depends on `void` */
export const isVoidProject = (): boolean => {
  try {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf-8')) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    return Boolean(pkg.dependencies?.void ?? pkg.devDependencies?.void)
  } catch {
    return false
  }
}

/**
 * vite is not a dependency of Hono CLI. It resolves from the user's
 * project, like wrangler.
 */
const loadVite = async (): Promise<ViteModule> => {
  const require = createRequire(join(process.cwd(), 'package.json'))
  let resolved: string
  try {
    resolved = require.resolve('vite')
  } catch {
    throw new CliError('VITE_NOT_FOUND', 'vite is not installed in this project', {
      suggestions: ['Install it: npm install -D vite', 'Or drop --runtime vite'],
      docs: 'https://vite.dev/guide/',
    })
  }
  return import(pathToFileURL(resolved).href)
}

/**
 * Start the Vite dev server from the project's Vite config, so an app
 * that a Vite plugin builds (with virtual modules) can take requests.
 * The server listens on a random port on 127.0.0.1 only.
 */
const VITE_NOISE = [
  /^Sourcemap for .* points to (a source file outside its package|missing source files)/,
  /^Re-optimizing dependencies because/,
  /^Default inspector port \d+ not available/,
]

/** Vite's own notes that say nothing about the app */
export const isViteNoise = (msg: string): boolean => VITE_NOISE.some((noise) => noise.test(msg))

export const startVite = async (): Promise<ViteTarget> => {
  const { createLogger, createServer: createViteServer } = await loadVite()
  // Keep the app logs off stdout, which is for the JSON output. An app
  // in workerd logs through this logger; an app in this process (e.g.
  // @hono/vite-dev-server) calls console.log, so `request` wraps it.
  const toStderr = (msg: string) => {
    if (!isViteNoise(msg)) {
      console.error(msg)
    }
  }
  // Plugins may log with console.log while the server starts (Void does)
  const vite = await logsToStderr(() =>
    createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'custom',
      customLogger: {
        ...createLogger('info'),
        info: toStderr,
        warn: toStderr,
        warnOnce: toStderr,
        error: toStderr,
      },
    })
  )
  const server = createServer(vite.middlewares)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo

  return {
    async request(input: Request) {
      const url = new URL(input.url)
      const hasBody = input.method !== 'GET' && input.method !== 'HEAD'
      const body = hasBody ? Buffer.from(await input.arrayBuffer()) : undefined
      const headers: Record<string, string> = {}
      input.headers.forEach((value, key) => (headers[key] = value))
      // Keep the Host of the request (http://localhost, like app.request()),
      // not the random port, so the app sees the same URL in every run.
      // fetch() cannot set Host, so this uses node:http.
      headers.host = url.host
      if (body) {
        headers['content-length'] = String(body.length)
      }
      const res = await logsToStderr(
        () =>
          new Promise<IncomingMessage>((resolve, reject) => {
            const req = httpRequest(
              {
                host: '127.0.0.1',
                port,
                path: url.pathname + url.search,
                method: input.method,
                headers,
              },
              resolve
            )
            req.on('error', reject)
            req.end(body)
          })
      )
      const chunks: Buffer[] = []
      for await (const chunk of res) {
        chunks.push(chunk as Buffer)
      }
      // Connection headers come from the local HTTP hop, not from the app
      const responseHeaders = new Headers()
      for (const [key, value] of Object.entries(res.headers)) {
        if (
          value === undefined ||
          key === 'connection' ||
          key === 'keep-alive' ||
          key === 'transfer-encoding'
        ) {
          continue
        }
        for (const v of Array.isArray(value) ? value : [value]) {
          responseHeaders.append(key, v)
        }
      }
      const status = res.statusCode ?? 500
      const noBody = status === 204 || status === 304 || input.method === 'HEAD'
      return new Response(noBody ? null : Buffer.concat(chunks), {
        status,
        statusText: res.statusMessage,
        headers: responseHeaders,
      })
    },
    loadModule(id: string) {
      return logsToStderr(() => vite.ssrLoadModule(id))
    },
    onChange(listener: () => void) {
      for (const event of ['change', 'add', 'unlink'] as const) {
        vite.watcher.on(event, listener)
      }
    },
    async dispose() {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
      await vite.close()
    },
  }
}

/** The Hono app of a Void project, loaded through Vite */
export const loadVoidApp = async (target: ViteTarget): Promise<Hono> => {
  const app = (await target.loadModule(VOID_APP_MODULE)).default
  if (!(app && Array.isArray((app as Hono).routes))) {
    throw new CliError('INVALID_APP', `${VOID_APP_MODULE} does not export a Hono app`, {
      suggestions: ['Check that voidPlugin() is in the Vite config'],
    })
  }
  return app as Hono
}
