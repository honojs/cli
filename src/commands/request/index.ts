import type { Command } from 'commander'
import { maybeLoadBindings } from '../../utils/bindings.js'
import type { PlatformProxy } from '../../utils/bindings.js'
import { getFilenameFromPath, saveFile } from '../../utils/file.js'
import { csrfHint, parseHeaders, withBodyType } from '../../utils/headers.js'
import { renderCommandHelp } from '../../utils/help.js'
import type { CommandHelp } from '../../utils/help.js'
import { getBuildIterator, resolveData, resolveEntry } from '../../utils/load-app.js'
import { CliError, handleErrors, printResult } from '../../utils/output.js'
import { assertNoViteFile, defaultRuntime } from '../../utils/runtime-option.js'
import type { RequestTarget } from '../../utils/target.js'
import { loadViteApp } from '../../utils/vite-app.js'
import { startVite, VITE_NOTE } from '../../utils/vite.js'
import type { ViteTarget } from '../../utils/vite.js'
import { isWorkersProject, runOnWorkerd } from '../../utils/workerd.js'
import { resolvePositionals } from './positionals.js'
import type { Runtime } from './runtime.js'
import { RUNTIMES, runInRuntime } from './runtime.js'
import { withTracer } from './trace.js'

const NULL_BODY_STATUSES = new Set([204, 205, 304])

const help: CommandHelp = {
  output:
    '{ "status": 200, "headers": { "content-type": "application/json" }, "body": { "message": "Hello" } }',
  examples: [
    'hono request /api/users',
    `hono request /api/users -X POST -d '{"name":"Alice"}'`,
    'cat payload.json | hono request /api/users -X POST -d @-',
    'hono request /api/users/123 --trace',
    'hono request / --runtime bun',
    'hono request /api --runtime workerd',
    'hono request /api/hello --runtime vite',
    `echo 'app.get("/hello", (c) => c.json({ ok: true }))' | hono request /hello -`,
  ],
  notes: [
    'No server needed. The request goes directly to app.request().',
    'Pass - as the file to read the app code from stdin. `app` is predefined and exported for you — write only routes. Code with its own `export default` is used as-is.',
    '-d @file reads the body from a file, -d @- reads it from stdin.',
    'In a project with a wrangler config, c.env carries the real local bindings (KV, D1, R2, vars) automatically, while the app runs on Node.js. Skip it with --no-bindings.',
    '--runtime runs the app on bun, deno, or workerd instead of Node.js. bun and deno must be installed. workerd runs the whole app inside workerd with the wrangler config — heavier than the automatic bindings, but the full runtime.',
    '--trace adds matchedRoutes to the output: which middleware and handler matched, and which one responded. Use it to debug an unexpected response. A 404 result includes a suggestion to run it. With --runtime vite, it loads the app file (src/index.ts, or the file argument) through Vite and runs the request on it in this process.',
    VITE_NOTE,
    'A JSON response body is embedded as an object. A binary body becomes null with "binary": true — save it with -o.',
    'For several requests, or a flow that keeps state, use hono batch. To capture the current behavior of the app, use hono snapshot.',
    '--compact prints one-line JSON without the headers — cheaper to read when you only need the status and body.',
  ],
}

interface RequestOptions {
  method?: string
  data?: string
  header?: string[]
  watch: boolean
  plain: boolean
  trace: boolean
  runtime?: string
  output?: string
  remoteName: boolean
  include: boolean
  head: boolean
  external?: string[]
  compact: boolean
  bindings: boolean
}

export function requestCommand(program: Command) {
  program
    .command('request')
    .addHelpText('after', renderCommandHelp(help))
    .description('Send request to Hono app using app.request()')
    .argument('[path]', 'Request path, like the URL in curl')
    .argument('[file]', 'Path to the Hono app file')
    .option('-X, --method <method>', 'HTTP method', 'GET')
    .option(
      '-d, --data <data>',
      'Request body (@file reads a file, @- reads stdin). Sent as JSON when it is a JSON object or array, as a form otherwise, unless -H sets Content-Type'
    )
    .option('-w, --watch', 'Watch for changes and resend request', false)
    .option(
      '-H, --header <header>',
      'Custom headers',
      (value: string, previous: string[]) => {
        return previous ? [...previous, value] : [value]
      },
      [] as string[]
    )
    .option('-o, --output <file>', 'Write response body to file instead of stdout')
    .option('-O, --remote-name', 'Write response body to file named as remote file', false)
    .option('--plain', 'human-readable output instead of JSON', false)
    .option('--trace', 'include matched routes in the output', false)
    .option(
      '--runtime <runtime>',
      'runtime to execute the app (node | bun | deno | workerd | vite)'
    )
    .option('--compact', 'One-line JSON without the headers', false)
    .option('--no-bindings', 'Skip loading the local Cloudflare bindings')
    .option('-i, --include', 'Include protocol and headers in the output (with --plain)', false)
    .option('-I, --head', 'Show only protocol and headers in the output (with --plain)', false)
    .option(
      '-e, --external <package>',
      'Mark package as external (can be used multiple times)',
      (value: string, previous: string[]) => {
        return previous ? [...previous, value] : [value]
      },
      [] as string[]
    )
    .action(
      handleErrors(
        async (
          pathArg: string | undefined,
          fileArg: string | undefined,
          options: RequestOptions
        ) => {
          const { path = '/', file } = resolvePositionals(pathArg, fileArg)

          const doSaveFile = options.output || options.remoteName
          const watch = options.watch
          const external = options.external || []
          if (options.runtime !== undefined && !RUNTIMES.includes(options.runtime as Runtime)) {
            throw new CliError('INVALID_OPTION', `Unknown runtime: ${options.runtime}`, {
              suggestions: ['Use one of: node, bun, deno, workerd, vite'],
            })
          }
          // --trace needs the app in this process: on Node.js, or loaded through Vite
          const runtime = (options.runtime ??
            (options.trace ? 'node' : defaultRuntime(file, options.bindings))) as Runtime
          options.runtime = runtime
          if (runtime !== 'node' && runtime !== 'vite' && options.trace) {
            throw new CliError('INVALID_OPTION', `Cannot use --trace with --runtime ${runtime}`, {
              suggestions: ['Drop --trace, or use --runtime node or vite'],
            })
          }
          // In Vite, a Workers app would run with cloudflare:* stubbed and no bindings
          if (runtime === 'vite' && options.trace && isWorkersProject()) {
            throw new CliError(
              'INVALID_OPTION',
              'Cannot use --trace with --runtime vite in a Cloudflare Workers project',
              { suggestions: ['Drop --trace, or use --runtime node'] }
            )
          }
          if (runtime !== 'node' && runtime !== 'vite' && options.watch) {
            throw new CliError('INVALID_OPTION', `Cannot use --watch with --runtime ${runtime}`, {
              suggestions: ['Drop --watch, or use --runtime node or vite'],
            })
          }

          if (runtime !== 'node' && !options.bindings) {
            throw new CliError('INVALID_OPTION', '--no-bindings applies to --runtime node only', {
              suggestions: [
                'Drop --no-bindings: another runtime never loads the bindings proxy, and workerd has the real bindings from the wrangler config',
                'Or drop --runtime to run on Node.js without the bindings',
              ],
            })
          }

          if (options.compact && options.plain) {
            throw new CliError('INVALID_OPTION', 'Cannot use --compact with --plain', {
              suggestions: ['Drop one of them'],
            })
          }
          if (options.trace && options.plain) {
            throw new CliError('INVALID_OPTION', 'Cannot use --trace with --plain', {
              suggestions: ['Drop --plain. The trace is part of the JSON output'],
            })
          }
          if (file === '-' && options.data === '@-') {
            throw new CliError(
              'INVALID_OPTION',
              'Cannot read both the app and the body from stdin',
              {
                suggestions: ['Pass the app as a file, or the body with -d @file'],
              }
            )
          }
          options.data = await resolveData(options.data)

          if (runtime === 'workerd') {
            if (file !== undefined) {
              throw new CliError(
                'INVALID_OPTION',
                'workerd runs the app from your wrangler config',
                {
                  suggestions: [
                    'Drop the file argument. The entry is `main` in the wrangler config',
                  ],
                }
              )
            }
            const result = await runOnWorkerd({
              path,
              method: options.method || 'GET',
              headers: withBodyType(parseHeaders(options.header), options.data),
              ...(options.data === undefined ? {} : { body: options.data }),
            })
            await printResponse(result, path, options, doSaveFile, { runtime })
            return
          }

          if (runtime === 'vite') {
            if (!options.trace) {
              assertNoViteFile(file)
            }
            const target = await startVite()
            try {
              const send = async () => {
                if (options.trace) {
                  // Load the app on every send, so a watch run traces the new code
                  const traced = withTracer(await loadViteApp(target, file, external))
                  const result = await executeRequest(traced.app, path, options)
                  await printResponse(result, path, options, doSaveFile, {
                    runtime,
                    matchedRoutes: traced.getTrace(),
                  })
                  return
                }
                const result = await executeRequest(target, path, options)
                await printResponse(result, path, options, doSaveFile, { runtime })
              }
              await send()
              if (watch) {
                await watchVite(target, send)
              }
            } finally {
              await target.dispose().catch(() => {})
            }
            return
          }

          if (runtime !== 'node') {
            const runnerResponse = await runInRuntime(runtime, await resolveEntry(file), external, {
              path,
              method: options.method || 'GET',
              headers: withBodyType(parseHeaders(options.header), options.data),
              ...(options.data === undefined ? {} : { body: options.data }),
            })
            const bytes = Buffer.from(runnerResponse.bodyBase64, 'base64')
            const result = {
              status: runnerResponse.status,
              headers: runnerResponse.headers,
              body: new TextDecoder().decode(bytes),
              response: new Response(NULL_BODY_STATUSES.has(runnerResponse.status) ? null : bytes, {
                status: runnerResponse.status,
                headers: runnerResponse.headers,
              }),
            }
            await printResponse(result, path, options, doSaveFile, { runtime })
            return
          }

          const proxy: PlatformProxy | undefined = options.bindings
            ? await maybeLoadBindings()
            : undefined
          try {
            const buildIterator = getBuildIterator(file, watch, external)
            for await (const app of buildIterator) {
              const traced = options.trace ? withTracer(app) : undefined
              const result = await executeRequest(traced?.app ?? app, path, options, proxy?.env)
              await printResponse(result, path, options, doSaveFile, {
                ...(traced ? { matchedRoutes: traced.getTrace() } : {}),
              })
            }
          } finally {
            await proxy?.dispose()
          }
        }
      )
    )
}

/**
 * Resend the request on every change until the process stops. Vite
 * reloads the changed modules, so the next request sees the new code.
 * Changes close together send one request. A failed request logs and
 * waits for the next change, like a failed build on Node.js.
 */
const watchVite = (target: ViteTarget, send: () => Promise<void>): Promise<never> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let queue = Promise.resolve()
  target.onChange(() => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      queue = queue.then(send).catch((error) => console.error('Error sending request', error))
    }, 100)
  })
  return new Promise(() => {})
}

const printResponse = async (
  result: { status: number; body: string; headers: Record<string, string>; response: Response },
  path: string,
  options: RequestOptions,
  doSaveFile: string | boolean | undefined,
  extra: Record<string, unknown>
): Promise<void> => {
  const contentType = result.headers['content-type']
  const buffer = await result.response.clone().arrayBuffer()
  const isBinaryData = isBinaryResponse(buffer)

  let savedTo: string | undefined
  if (doSaveFile) {
    savedTo = await handleSaveOutput(buffer, path, options, contentType)
  }

  if (options.plain) {
    printPlain(result, contentType, isBinaryData, savedTo, options)
    return
  }

  // Agents rarely discover --trace on their own. A 404 is the moment
  // it helps, so point at it right there.
  const suggestTrace = result.status === 404 && !options.trace && options.runtime === 'node'
  const csrf = csrfHint(
    result.status,
    options.method || 'GET',
    withBodyType(parseHeaders(options.header), options.data)
  )
  const suggestions = [
    ...(suggestTrace ? [`See which routes matched: hono request ${path} --trace`] : []),
    ...(csrf ? [csrf] : []),
  ]

  printResult(
    {
      status: result.status,
      ...(options.compact ? {} : { headers: result.headers }),
      body: isBinaryData ? null : parseBody(result.body, contentType),
      ...(isBinaryData ? { binary: true } : {}),
      ...(savedTo ? { savedTo } : {}),
      ...(suggestions.length > 0 ? { suggestions } : {}),
      ...extra,
    },
    options.compact
  )
}

const printPlain = (
  result: { status: number; body: string; headers: Record<string, string> },
  contentType: string | undefined,
  isBinaryData: boolean,
  savedTo: string | undefined,
  options: RequestOptions
): void => {
  if (isBinaryData) {
    if (!savedTo) {
      console.warn('Binary output can mess up your terminal.')
    }
    return
  }

  const headerLines: string[] = []
  headerLines.push(`${result.status}`)
  for (const key in result.headers) {
    headerLines.push(`\x1b[1m${key}\x1b[0m: ${result.headers[key]}`)
  }
  const headerOutput = headerLines.join('\n')

  const body = parseBody(result.body, contentType)
  const outputBody = typeof body === 'string' ? body : JSON.stringify(body, null, 2)

  if (options.head) {
    console.log(headerOutput + '\n')
  } else if (options.include) {
    console.log(headerOutput + '\n\n' + outputBody)
  } else {
    console.log(outputBody)
  }
}

const handleSaveOutput = async (
  buffer: ArrayBuffer,
  requestPath: string,
  options: RequestOptions,
  contentType?: string
): Promise<string | undefined> => {
  const filepath = options.output ?? getFilenameFromPath(requestPath, contentType)
  try {
    await saveFile(buffer, filepath)
    console.error(`Saved response to ${filepath}`)
    return filepath
  } catch (error) {
    console.error(`Error saving file: ${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
}

export async function executeRequest(
  app: RequestTarget,
  requestPath: string,
  options: RequestOptions,
  env?: Record<string, unknown>
): Promise<{ status: number; body: string; headers: Record<string, string>; response: Response }> {
  // Build request
  const url = new URL(requestPath, 'http://localhost')
  const requestInit: RequestInit = {
    method: options.method || 'GET',
  }

  // Add request body if provided
  if (options.data) {
    requestInit.body = options.data
  }

  requestInit.headers = withBodyType(parseHeaders(options.header), options.data)

  // Execute request
  const request = new Request(url.href, requestInit)
  const response = await app.request(request, undefined, env)

  // Convert response to our format
  const responseHeaders: Record<string, string> = {}
  response.headers.forEach((value, key) => {
    responseHeaders[key] = value
  })

  const body = await response.clone().text()

  return {
    status: response.status,
    body,
    headers: responseHeaders,
    response: response,
  }
}

/**
 * Parse a JSON body into an object so it is not double-escaped in the
 * JSON output. Returns the body as-is for other content types.
 */
const parseBody = (responseBody: string, contentType: string | undefined): string | object => {
  if (contentType && /^application\/(json|[^;\s]+\+json)($|;)/i.test(contentType)) {
    try {
      return JSON.parse(responseBody)
    } catch {
      console.error('Response indicated JSON content type but failed to parse JSON.')
      return responseBody
    }
  }
  return responseBody
}

const isBinaryResponse = (buffer: ArrayBuffer): boolean => {
  const view = new Uint8Array(buffer)
  const len = Math.min(view.length, 2000)
  for (let i = 0; i < len; i++) {
    if (view[i] === 0) {
      return true
    }
  }
  return false
}
