import { Command } from 'commander'
import { Hono } from 'hono'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('node:fs', () => ({
  existsSync: vi.fn(() => true),
  realpathSync: vi.fn((p: string) => p),
  readFileSync: vi.fn(),
}))

vi.mock('../../utils/build.js', () => ({
  buildAndImportApp: vi.fn(),
}))

vi.mock('../../utils/bindings.js', () => ({
  maybeLoadBindings: vi.fn(async () => undefined),
}))

vi.mock('../../utils/workerd.js', () => ({
  isWorkersProject: vi.fn(() => false),
  startWorkerd: vi.fn(),
  readWorkerdMain: vi.fn(),
  findWranglerConfig: vi.fn(),
  hasCloudflareConfig: vi.fn(() => false),
}))

vi.mock('../../utils/vite.js', () => ({
  startVite: vi.fn(),
  hasViteConfig: vi.fn(() => false),
  isVoidProject: vi.fn(() => false),
  loadVoidApp: vi.fn(),
}))

import { snapshotCommand } from './index.js'

describe('snapshotCommand', () => {
  let program: Command
  let consoleLogSpy: ReturnType<typeof vi.spyOn>

  async function* iteratorOf(app: Hono): AsyncGenerator<Hono> {
    yield app
  }

  beforeEach(async () => {
    program = new Command()
    snapshotCommand(program)
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const build = await import('../../utils/build.js')
    const app = new Hono()
    app.get('/data', (c) => c.json({ from: 'node' }))
    vi.mocked(build.buildAndImportApp).mockReturnValue(iteratorOf(app))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('should read the routes from main and send the requests to workerd', async () => {
    const workerd = await import('../../utils/workerd.js')
    const build = await import('../../utils/build.js')
    const target = {
      request: vi.fn(async () => Response.json({ from: 'workerd' })),
      fetch: vi.fn(),
      loadModule: vi.fn(),
      onChange: vi.fn(),
      dispose: vi.fn(async () => {}),
    }
    vi.mocked(workerd.readWorkerdMain).mockResolvedValue('/proj/src/index.ts')
    vi.mocked(workerd.startWorkerd).mockResolvedValue(target)

    await program.parseAsync(['node', 'test', 'snapshot', '--runtime', 'workerd'])

    expect(vi.mocked(build.buildAndImportApp).mock.calls[0][0]).toBe('/proj/src/index.ts')
    expect(target.request).toHaveBeenCalledTimes(2)
    expect(target.dispose).toHaveBeenCalledTimes(1)
    const lines = (consoleLogSpy.mock.calls[0][0] as string).split('\n').map((l) => JSON.parse(l))
    expect(lines[0]).toEqual({ path: '/data', expect: { status: 200, body: { from: 'workerd' } } })
  })

  it('should load the entry through Vite and send the requests to Vite', async () => {
    const vite = await import('../../utils/vite.js')
    const build = await import('../../utils/build.js')
    const app = new Hono()
    app.get('/data', (c) => c.json({ from: 'app' }))
    const target = {
      request: vi.fn(async () => Response.json({ from: 'vite' })),
      loadModule: vi.fn(async () => ({ default: app })),
      onChange: vi.fn(),
      dispose: vi.fn(async () => {}),
    }
    vi.mocked(vite.startVite).mockResolvedValue(target)

    await program.parseAsync(['node', 'test', 'snapshot', '--runtime', 'vite'])

    expect(target.loadModule).toHaveBeenCalledWith(expect.stringMatching(/src\/index\.ts$/))
    expect(build.buildAndImportApp).not.toHaveBeenCalled()
    expect(target.dispose).toHaveBeenCalledTimes(1)
    const lines = (consoleLogSpy.mock.calls[0][0] as string).split('\n').map((l) => JSON.parse(l))
    expect(lines[0]).toEqual({ path: '/data', expect: { status: 200, body: { from: 'vite' } } })
  })

  it('should load a file argument through Vite with --runtime vite', async () => {
    const vite = await import('../../utils/vite.js')
    const app = new Hono()
    app.get('/data', (c) => c.json({ from: 'app' }))
    const target = {
      request: vi.fn(async () => Response.json({ from: 'vite' })),
      loadModule: vi.fn(async () => ({ default: app })),
      onChange: vi.fn(),
      dispose: vi.fn(async () => {}),
    }
    vi.mocked(vite.startVite).mockResolvedValue(target)

    await program.parseAsync(['node', 'test', 'snapshot', 'src/app.ts', '--runtime', 'vite'])

    expect(target.loadModule).toHaveBeenCalledWith(expect.stringMatching(/src\/app\.ts$/))
    const lines = (consoleLogSpy.mock.calls[0][0] as string).split('\n').map((l) => JSON.parse(l))
    expect(lines[0]).toEqual({ path: '/data', expect: { status: 200, body: { from: 'vite' } } })
  })

  it('should read the routes of a Void app, which has no entry file, through Vite', async () => {
    const fs = await import('node:fs')
    const vite = await import('../../utils/vite.js')
    vi.mocked(fs.existsSync).mockImplementation(() => false)
    vi.mocked(vite.isVoidProject).mockReturnValue(true)
    const voidApp = new Hono()
    voidApp.get('/api/hello', (c) => c.json({}))
    vi.mocked(vite.loadVoidApp).mockResolvedValue(voidApp)
    const target = {
      request: vi.fn(async () => Response.json({ from: 'vite' })),
      loadModule: vi.fn(),
      onChange: vi.fn(),
      dispose: vi.fn(async () => {}),
    }
    vi.mocked(vite.startVite).mockResolvedValue(target)

    try {
      await program.parseAsync(['node', 'test', 'snapshot', '--runtime', 'vite'])
    } finally {
      vi.mocked(fs.existsSync).mockImplementation(() => true)
      vi.mocked(vite.isVoidProject).mockReturnValue(false)
    }

    expect(vite.loadVoidApp).toHaveBeenCalledWith(target)
    const lines = (consoleLogSpy.mock.calls[0][0] as string).split('\n').map((l) => JSON.parse(l))
    expect(lines[0]).toEqual({
      path: '/api/hello',
      expect: { status: 200, body: { from: 'vite' } },
    })
    expect(target.dispose).toHaveBeenCalledTimes(1)
  })

  it('should use vite without --runtime in a cf project', async () => {
    const workerd = await import('../../utils/workerd.js')
    const vite = await import('../../utils/vite.js')
    vi.mocked(workerd.hasCloudflareConfig).mockReturnValue(true)
    vi.mocked(vite.hasViteConfig).mockReturnValue(true)
    const target = {
      request: vi.fn(async () => Response.json({ from: 'vite' })),
      loadModule: vi.fn(),
      onChange: vi.fn(),
      dispose: vi.fn(async () => {}),
    }
    vi.mocked(vite.startVite).mockResolvedValue(target)

    await program.parseAsync(['node', 'test', 'snapshot'])

    expect(vite.startVite).toHaveBeenCalledTimes(1)
  })

  it('should reject a file argument with --runtime workerd', async () => {
    await program.parseAsync(['node', 'test', 'snapshot', 'src/app.ts', '--runtime', 'workerd'])
    const output = JSON.parse(consoleLogSpy.mock.calls[0][0] as string)
    expect(output.ok).toBe(false)
    expect(output.error.code).toBe('INVALID_OPTION')
  })
})
