import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it, expect } from 'vitest'
import { parseRunnerOutput } from '../request/runtime'
import { buildBenchBody, runBench } from './engine'
import type { RouteResult } from './engine'

const MARKER = '__TEST_BENCH__'

const execNode = (code: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = execFile(process.execPath, ['--input-type=module'], (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr))
        return
      }
      resolve(stdout)
    })
    child.stdin?.end(code)
  })

describe('buildBenchBody', () => {
  it('should measure the targets and report the stats', { timeout: 30000 }, async () => {
    const app = `const app = { fetch: () => new Response('ok') }`
    const body = buildBenchBody(
      [
        { method: 'GET', path: '/' },
        { method: 'GET', path: '/users/1' },
      ],
      { duration: 100, warmup: 5 },
      MARKER
    )
    const stdout = await execNode(`${app}\n${body}`)
    const { routes } = parseRunnerOutput<{ routes: RouteResult[] }>(stdout, MARKER, 'node')

    expect(routes).toHaveLength(2)
    for (const route of routes) {
      expect(route.requests).toBeGreaterThan(0)
      expect(route.rps).toBeGreaterThan(0)
      expect(route.latency.p50).toBeGreaterThan(0)
      expect(route.latency.p50).toBeLessThanOrEqual(route.latency.p99)
    }
    expect(routes[0].path).toBe('/')
    expect(routes[1].path).toBe('/users/1')
  })
})

describe('runBench with CommonJS dependencies', () => {
  const cwd = process.cwd()
  const tempDirs: string[] = []

  afterEach(() => {
    process.chdir(cwd)
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it(
    'should run benchmark for an app whose CJS dependency calls require("node:os")',
    { timeout: 30000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'hono-cli-bench-cjs-'))
      tempDirs.push(dir)
      const pkg = join(dir, 'node_modules', 'cjs-node-os')
      mkdirSync(pkg, { recursive: true })
      writeFileSync(join(pkg, 'package.json'), '{"name":"cjs-node-os","main":"index.js"}')
      writeFileSync(
        join(pkg, 'index.js'),
        `const os = require('node:os')\nmodule.exports = { platform: () => os.platform() }\n`
      )
      const entry = join(dir, 'app.ts')
      writeFileSync(
        entry,
        `import cjs from 'cjs-node-os'\nexport default { fetch: () => new Response(cjs.platform()) }\n`
      )
      process.chdir(dir)

      const routes = await runBench(
        entry,
        [],
        { label: 'local', resolveDir: undefined },
        [{ method: 'GET', path: '/' }],
        { duration: 50, warmup: 2 }
      )

      expect(routes).toHaveLength(1)
      expect(routes[0].path).toBe('/')
      expect(routes[0].requests).toBeGreaterThan(0)
    }
  )
})
