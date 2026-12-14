import { Command } from 'commander'
import { Hono } from 'hono'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Mock dependencies
vi.mock('node:fs', () => ({
  existsSync: vi.fn(),
  realpathSync: vi.fn(),
}))

vi.mock('node:path', () => ({
  resolve: vi.fn(),
}))

vi.mock('../../utils/build.js', () => ({
  buildAndImportApp: vi.fn(),
}))

vi.mock('../../utils/vite.js', () => ({
  isVoidProject: vi.fn(() => false),
  loadVoidApp: vi.fn(),
  startVite: vi.fn(),
}))

vi.mock('../../utils/vite-app.js', () => ({
  loadViteApp: vi.fn(),
}))

import { routesCommand } from './index.js'

describe('routesCommand', () => {
  let program: Command
  const spyOnConsole = (method: 'log' | 'warn' | 'error') =>
    vi.spyOn(console, method).mockImplementation(() => {})
  let consoleLogSpy: ReturnType<typeof spyOnConsole>

  const getMockModules = async () => ({
    existsSync: vi.mocked((await import('node:fs')).existsSync),
    realpathSync: vi.mocked((await import('node:fs')).realpathSync),
    resolve: vi.mocked((await import('node:path')).resolve),
  })
  const getMockBuildAndImportApp = async () =>
    vi.mocked((await import('../../utils/build.js')).buildAndImportApp)

  let mockModules: Awaited<ReturnType<typeof getMockModules>>
  let mockBuildAndImportApp: Awaited<ReturnType<typeof getMockBuildAndImportApp>>

  async function* createBuildIterator(app: Hono): AsyncGenerator<Hono> {
    yield app
  }

  const setupBasicMocks = (mockApp: Hono) => {
    mockModules.existsSync.mockReturnValue(true)
    mockModules.realpathSync.mockReturnValue('test-app.js')
    mockModules.resolve.mockImplementation((cwd: string, path: string) => {
      return `${cwd}/${path}`
    })
    mockBuildAndImportApp.mockReturnValue(createBuildIterator(mockApp))
  }

  beforeEach(async () => {
    program = new Command()
    routesCommand(program)
    consoleLogSpy = spyOnConsole('log')

    mockModules = await getMockModules()
    mockBuildAndImportApp = await getMockBuildAndImportApp()

    vi.clearAllMocks()
  })

  afterEach(() => {
    consoleLogSpy.mockRestore()
    vi.restoreAllMocks()
  })

  it('should stub cloudflare:* modules when reading the routes', async () => {
    setupBasicMocks(new Hono())

    await program.parseAsync(['node', 'test', 'routes', 'test-app.js'])

    const { stubCloudflareModules } = await import('../../utils/cloudflare-stub.js')
    expect(mockBuildAndImportApp.mock.calls[0][1]?.plugins).toContain(stubCloudflareModules)
  })

  it('should read the routes of a Void app, which has no entry file, through Vite', async () => {
    const vite = await import('../../utils/vite.js')
    mockModules.existsSync.mockReturnValue(false)
    mockModules.resolve.mockImplementation((cwd: string, path: string) => `${cwd}/${path}`)
    vi.mocked(vite.isVoidProject).mockReturnValue(true)
    const voidApp = new Hono()
    voidApp.get('/api/hello', (c) => c.json({}))
    vi.mocked(vite.loadVoidApp).mockResolvedValue(voidApp)
    const target = {
      request: vi.fn(),
      loadModule: vi.fn(),
      onChange: vi.fn(),
      dispose: vi.fn(async () => {}),
    }
    vi.mocked(vite.startVite).mockResolvedValue(target)

    try {
      await program.parseAsync(['node', 'test', 'routes'])
    } finally {
      vi.mocked(vite.isVoidProject).mockReturnValue(false)
    }

    const output = JSON.parse(consoleLogSpy.mock.calls[0][0] as string)
    expect(output.data.routes.map((r: { path: string }) => r.path)).toEqual(['/api/hello'])
    expect(target.dispose).toHaveBeenCalledTimes(1)
    expect(mockBuildAndImportApp).not.toHaveBeenCalled()
  })

  it('should read the routes from the app that Vite loads with --runtime vite', async () => {
    const vite = await import('../../utils/vite.js')
    const { loadViteApp } = await import('../../utils/vite-app.js')
    const mockBuildAndImportApp = await getMockBuildAndImportApp()
    const app = new Hono()
    app.get('/dir', (c) => c.json({}))
    vi.mocked(loadViteApp).mockResolvedValue(app)
    const target = {
      request: vi.fn(),
      loadModule: vi.fn(),
      onChange: vi.fn(),
      dispose: vi.fn(async () => {}),
    }
    vi.mocked(vite.startVite).mockResolvedValue(target)

    await program.parseAsync(['node', 'test', 'routes', 'src/app.ts', '--runtime', 'vite'])

    expect(loadViteApp).toHaveBeenCalledWith(target, 'src/app.ts', [])
    const output = JSON.parse(consoleLogSpy.mock.calls[0][0] as string)
    expect(output.data.routes.map((r: { path: string }) => r.path)).toEqual(['/dir'])
    expect(target.dispose).toHaveBeenCalledTimes(1)
    expect(mockBuildAndImportApp).not.toHaveBeenCalled()
  })

  it('should reject a runtime other than node and vite', async () => {
    await program.parseAsync(['node', 'test', 'routes', '--runtime', 'workerd'])
    const output = JSON.parse(consoleLogSpy.mock.calls[0][0] as string)
    expect(output.error.code).toBe('INVALID_OPTION')
    expect(output.error.message).toBe('Unknown runtime: workerd')
  })

  it('should list routes as the JSON envelope', async () => {
    const app = new Hono()
    app.get('/', (c) => c.text('Hello'))
    app.post('/posts', (c) => c.json({ ok: true }))
    setupBasicMocks(app)

    await program.parseAsync(['node', 'test', 'routes', 'test-app.js'])

    const parsed = JSON.parse(consoleLogSpy.mock.calls[0][0])
    expect(parsed.ok).toBe(true)
    expect(typeof parsed.data.router).toBe('string')
    expect(parsed.data.routes).toEqual([
      { method: 'GET', path: '/', name: '[handler]', isMiddleware: false },
      { method: 'POST', path: '/posts', name: '[handler]', isMiddleware: false },
    ])
  })

  it('should exclude middleware by default', async () => {
    const app = new Hono()
    app.use(async (_c, next) => {
      await next()
    })
    app.get('/', (c) => c.text('Hello'))
    setupBasicMocks(app)

    await program.parseAsync(['node', 'test', 'routes', 'test-app.js'])

    const parsed = JSON.parse(consoleLogSpy.mock.calls[0][0])
    expect(parsed.data.routes).toEqual([
      { method: 'GET', path: '/', name: '[handler]', isMiddleware: false },
    ])
  })

  it('should include middleware with --verbose', async () => {
    const app = new Hono()
    app.use(async (_c, next) => {
      await next()
    })
    app.get('/', (c) => c.text('Hello'))
    setupBasicMocks(app)

    await program.parseAsync(['node', 'test', 'routes', '--verbose', 'test-app.js'])

    const parsed = JSON.parse(consoleLogSpy.mock.calls[0][0])
    expect(parsed.data.routes).toEqual([
      { method: 'ALL', path: '/*', name: '[middleware]', isMiddleware: true },
      { method: 'GET', path: '/', name: '[handler]', isMiddleware: false },
    ])
  })

  it('should hide routes that start with an --exclude prefix', async () => {
    const app = new Hono()
    app.get('/', (c) => c.text('Hello'))
    app.get('/__void/a', (c) => c.text('a'))
    app.get('/__internal/b', (c) => c.text('b'))
    setupBasicMocks(app)

    await program.parseAsync([
      'node',
      'test',
      'routes',
      '--exclude',
      '/__void',
      '--exclude',
      '/__internal',
      'test-app.js',
    ])

    const parsed = JSON.parse(consoleLogSpy.mock.calls[0][0])
    expect(parsed.data.routes).toEqual([
      { method: 'GET', path: '/', name: '[handler]', isMiddleware: false },
    ])
  })

  it('should print routes as text with --plain', async () => {
    const app = new Hono()
    app.get('/', (c) => c.text('Hello'))
    app.delete('/posts/:id', (c) => c.json({ ok: true }))
    setupBasicMocks(app)

    await program.parseAsync(['node', 'test', 'routes', '--plain', 'test-app.js'])

    expect(consoleLogSpy).toHaveBeenNthCalledWith(1, 'GET    /')
    expect(consoleLogSpy).toHaveBeenNthCalledWith(2, 'DELETE /posts/:id')
  })

  it('should print a JSON error when the entry file is not found', async () => {
    mockModules.existsSync.mockReturnValue(false)
    mockModules.resolve.mockImplementation((cwd: string, path: string) => `${cwd}/${path}`)

    await program.parseAsync(['node', 'test', 'routes', 'missing.ts'])

    const parsed = JSON.parse(consoleLogSpy.mock.calls[0][0])
    expect(parsed.ok).toBe(false)
    expect(parsed.error.code).toBe('ENTRY_NOT_FOUND')
    expect(process.exitCode).toBe(1)
    process.exitCode = undefined
  })

  it('should print a JSON error when the app does not expose routes', async () => {
    const app = new Hono()
    Reflect.set(app, 'routes', undefined)
    setupBasicMocks(app)

    await program.parseAsync(['node', 'test', 'routes', 'test-app.js'])

    const parsed = JSON.parse(consoleLogSpy.mock.calls[0][0])
    expect(parsed.ok).toBe(false)
    expect(parsed.error.code).toBe('INVALID_APP')
    expect(process.exitCode).toBe(1)
    process.exitCode = undefined
  })
})
