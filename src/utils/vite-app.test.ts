import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getBuildIterator } from './load-app'
import { startVite } from './vite'
import { loadViteApp } from './vite-app'

const REPO_MODULES = join(import.meta.dirname, '../../node_modules')

// A Vite project whose app depends on a CommonJS package that finds its
// own files with __dirname at the top level, as google-gax does
const createProject = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hono-cli-vite-app-')))
  const modules = join(dir, 'node_modules')
  mkdirSync(join(modules, 'legacy-dep'), { recursive: true })
  writeFileSync(
    join(modules, 'legacy-dep', 'package.json'),
    JSON.stringify({ name: 'legacy-dep', main: 'index.js' })
  )
  writeFileSync(join(modules, 'legacy-dep', 'index.js'), 'module.exports = { dir: __dirname }\n')
  for (const name of ['vite', 'hono']) {
    symlinkSync(join(REPO_MODULES, name), join(modules, name))
  }
  writeFileSync(join(dir, 'vite.config.mjs'), 'export default {}\n')
  writeFileSync(
    join(dir, 'app.ts'),
    [
      "import { Hono } from 'hono'",
      "import legacy from 'legacy-dep'",
      'const app = new Hono()',
      "app.get('/dir', (c) => c.json({ dir: legacy.dir }))",
      'export default app',
      '',
    ].join('\n')
  )
  return dir
}

describe('loadViteApp', () => {
  const dirs: string[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('should load the entry through Vite, with a CommonJS dependency that uses __dirname', async () => {
    const dir = createProject()
    dirs.push(dir)
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    vi.spyOn(console, 'error').mockImplementation(() => {})

    // Bundled, the dependency's __dirname is not defined
    await expect(getBuildIterator('app.ts', false).next()).rejects.toThrowError(/__dirname/)

    const target = await startVite()
    try {
      const app = await loadViteApp(target, 'app.ts')
      expect(app.routes.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /dir'])
      const res = await app.request('/dir')
      expect(await res.json()).toEqual({ dir: join(dir, 'node_modules', 'legacy-dep') })
    } finally {
      await target.dispose()
    }
  })

  it('should keep bundling with cloudflare:* stubbed in a project with a wrangler config', async () => {
    const dir = createProject()
    dirs.push(dir)
    writeFileSync(join(dir, 'wrangler.jsonc'), '{ "main": "app.ts" }\n')
    writeFileSync(
      join(dir, 'app.ts'),
      [
        "import { Hono } from 'hono'",
        "import { env } from 'cloudflare:workers'",
        'const app = new Hono()',
        "app.get('/env', (c) => c.json({ hasEnv: env !== undefined }))",
        'export default app',
        '',
      ].join('\n')
    )
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const target = await startVite()
    try {
      const app = await loadViteApp(target, 'app.ts')
      expect(app.routes.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /env'])
    } finally {
      await target.dispose()
    }
  })

  it('should reject a file that does not export a Hono app', async () => {
    const dir = createProject()
    dirs.push(dir)
    writeFileSync(join(dir, 'not-app.ts'), 'export default { hello: 1 }\n')
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const target = await startVite()
    try {
      await expect(loadViteApp(target, 'not-app.ts')).rejects.toMatchObject({
        code: 'INVALID_APP',
      })
    } finally {
      await target.dispose()
    }
  })
})
