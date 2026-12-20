import type { context, PluginBuild } from 'esbuild'
import { Hono } from 'hono'
import type { Mock } from 'vitest'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Mock dependencies
vi.mock('esbuild', () => ({
  context: vi.fn(),
}))

vi.mock('node:url', () => ({
  pathToFileURL: vi.fn(),
}))

import { pathToFileURL } from 'node:url'
import { buildAndImportApp, CJS_REQUIRE_BANNER } from './build.js'

describe('buildAndImportApp', () => {
  const getMockEsbuild = async () => vi.mocked((await import('esbuild')).context)

  let mockEsbuildDispose: Mock<() => Promise<void>>
  let mockEsbuild: Awaited<ReturnType<typeof getMockEsbuild>>

  type OnEndCallback = Parameters<PluginBuild['onEnd']>[0]

  const setupBundledCode = (code: string) => {
    mockEsbuild.mockImplementation(async (param: Parameters<typeof context>[0]) => {
      let onEnd: OnEndCallback | undefined
      param.plugins?.[0].setup({
        onEnd: (cb: OnEndCallback) => {
          onEnd = cb
        },
      } as PluginBuild)
      await onEnd!({
        errors: [],
        warnings: [],
        outputFiles: [{ path: '', contents: new Uint8Array(), hash: '', text: code }],
        metafile: undefined,
        mangleCache: undefined,
      })

      return {
        rebuild: vi.fn(),
        watch: vi.fn(),
        serve: vi.fn(),
        cancel: vi.fn(),
        dispose: mockEsbuildDispose,
      }
    })
  }

  beforeEach(async () => {
    mockEsbuildDispose = vi.fn(async () => {})
    mockEsbuild = await getMockEsbuild()

    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('should build and import TypeScript file', async () => {
    const mockApp = new Hono()
    const filePath = '/path/to/app.ts'
    // A new comment each time, so Node does not reuse an imported module
    const bundledCode = `export default globalThis.__honoTestApp // ${crypto.randomUUID()}`

    setupBundledCode(bundledCode)
    // The bundle is imported for real; it exports this app
    Object.assign(globalThis, { __honoTestApp: mockApp })

    const buildIterator = buildAndImportApp(filePath)
    const result = (await buildIterator.next()).value

    expect(mockEsbuildDispose).toHaveBeenCalled() // watch: false
    expect(mockEsbuild).toHaveBeenCalledWith({
      entryPoints: [filePath],
      bundle: true,
      write: false,
      sourcemap: false,
      sourcesContent: false,
      sourceRoot: process.cwd(),
      format: 'esm',
      target: 'node20',
      jsx: 'automatic',
      jsxImportSource: 'hono/jsx',
      platform: 'node',
      banner: { js: CJS_REQUIRE_BANNER },
      external: [],
      plugins: [
        {
          name: 'watch',
          setup: expect.any(Function),
        },
        {
          name: 'no-listen',
          setup: expect.any(Function),
        },
        {
          name: 'import-meta',
          setup: expect.any(Function),
        },
        {
          name: 'json-import-attributes',
          setup: expect.any(Function),
        },
      ],
    })
    expect(result).toBe(mockApp)
  })

  it('should not dispose context when watch is true', async () => {
    const mockApp = new Hono()
    const filePath = '/path/to/app.ts'
    // A new comment each time, so Node does not reuse an imported module
    const bundledCode = `export default globalThis.__honoTestApp // ${crypto.randomUUID()}`

    setupBundledCode(bundledCode)
    // The bundle is imported for real; it exports this app
    Object.assign(globalThis, { __honoTestApp: mockApp })

    const buildIterator = buildAndImportApp(filePath, { watch: true })
    const result = (await buildIterator.next()).value

    expect(mockEsbuildDispose).not.toHaveBeenCalled() // watch: true
    expect(mockEsbuild).toHaveBeenCalledWith({
      entryPoints: [filePath],
      bundle: true,
      write: false,
      sourcemap: false,
      sourcesContent: false,
      sourceRoot: process.cwd(),
      format: 'esm',
      target: 'node20',
      jsx: 'automatic',
      jsxImportSource: 'hono/jsx',
      platform: 'node',
      banner: { js: CJS_REQUIRE_BANNER },
      external: [],
      plugins: [
        {
          name: 'watch',
          setup: expect.any(Function),
        },
        {
          name: 'no-listen',
          setup: expect.any(Function),
        },
        {
          name: 'import-meta',
          setup: expect.any(Function),
        },
        {
          name: 'json-import-attributes',
          setup: expect.any(Function),
        },
      ],
    })
    expect(result).toBe(mockApp)
  })

  it('should build and import JSX file with custom options', async () => {
    const mockApp = new Hono()
    const filePath = '/path/to/app.jsx'
    // A new comment each time, so Node does not reuse an imported module
    const bundledCode = `export default globalThis.__honoTestApp // ${crypto.randomUUID()}`
    const options = {
      external: ['@hono/node-server'],
    }

    setupBundledCode(bundledCode)
    // The bundle is imported for real; it exports this app
    Object.assign(globalThis, { __honoTestApp: mockApp })

    const buildIterator = buildAndImportApp(filePath, options)
    const result = (await buildIterator.next()).value

    expect(mockEsbuild).toHaveBeenCalledWith({
      entryPoints: [filePath],
      bundle: true,
      write: false,
      sourcemap: false,
      sourcesContent: false,
      sourceRoot: process.cwd(),
      format: 'esm',
      target: 'node20',
      jsx: 'automatic',
      jsxImportSource: 'hono/jsx',
      platform: 'node',
      banner: { js: CJS_REQUIRE_BANNER },
      external: ['@hono/node-server'],
      plugins: [
        {
          name: 'watch',
          setup: expect.any(Function),
        },
        {
          name: 'no-listen',
          setup: expect.any(Function),
        },
        {
          name: 'import-meta',
          setup: expect.any(Function),
        },
        {
          name: 'json-import-attributes',
          setup: expect.any(Function),
        },
      ],
    })
    expect(result).toBe(mockApp)
  })

  it('should build and import TSX file', async () => {
    const mockApp = new Hono()
    const filePath = '/path/to/app.tsx'
    // A new comment each time, so Node does not reuse an imported module
    const bundledCode = `export default globalThis.__honoTestApp // ${crypto.randomUUID()}`

    setupBundledCode(bundledCode)
    // The bundle is imported for real; it exports this app
    Object.assign(globalThis, { __honoTestApp: mockApp })

    const buildIterator = buildAndImportApp(filePath)
    const result = (await buildIterator.next()).value

    expect(mockEsbuild).toHaveBeenCalledWith(
      expect.objectContaining({
        entryPoints: [filePath],
        jsx: 'automatic',
        jsxImportSource: 'hono/jsx',
      })
    )
    expect(result).toBe(mockApp)
  })

  it('should build and import file with sourcemap', async () => {
    const mockApp = new Hono()
    const filePath = '/path/to/app.ts'
    // A new comment each time, so Node does not reuse an imported module
    const bundledCode = `export default globalThis.__honoTestApp // ${crypto.randomUUID()}`

    setupBundledCode(bundledCode)
    // The bundle is imported for real; it exports this app
    Object.assign(globalThis, { __honoTestApp: mockApp })

    const buildIterator = buildAndImportApp(filePath, { sourcemap: true })
    const result = (await buildIterator.next()).value

    expect(mockEsbuild).toHaveBeenCalledWith(
      expect.objectContaining({
        entryPoints: [filePath],
        jsx: 'automatic',
        jsxImportSource: 'hono/jsx',
        sourcemap: true,
        sourcesContent: false,
        sourceRoot: process.cwd(),
      })
    )
    expect(result).toBe(mockApp)
  })

  it('should handle esbuild errors', async () => {
    const filePath = '/path/to/app.ts'
    const buildError = new Error('Build failed')

    mockEsbuild.mockRejectedValue(buildError)
    const buildIterator = buildAndImportApp(filePath)

    await expect(buildIterator.next()).rejects.toThrow('Build failed')
  })

  const setupCapturedOnEnd = () => {
    let onEnd: OnEndCallback | undefined
    mockEsbuild.mockImplementation(async (param: Parameters<typeof context>[0]) => {
      param.plugins?.[0].setup({
        onEnd: (cb: OnEndCallback) => {
          onEnd = cb
        },
      } as PluginBuild)
      return {
        rebuild: vi.fn(),
        watch: vi.fn(),
        serve: vi.fn(),
        cancel: vi.fn(),
        dispose: mockEsbuildDispose,
      }
    })
    return () => onEnd
  }

  const failedResult = {
    errors: [
      {
        id: '',
        pluginName: '',
        text: 'Could not resolve "./missing.js"',
        location: null,
        notes: [],
        detail: undefined,
      },
    ],
    warnings: [],
    outputFiles: undefined,
    metafile: undefined,
    mangleCache: undefined,
  }

  it('should reject with BUILD_FAILED instead of hanging when the build fails', async () => {
    const getOnEnd = setupCapturedOnEnd()
    const iterator = buildAndImportApp('/path/to/broken.ts')
    const next = iterator.next()
    await vi.waitFor(() => expect(getOnEnd()).toBeDefined())
    await getOnEnd()!(failedResult)
    await expect(next).rejects.toMatchObject({ code: 'BUILD_FAILED' })
    expect(mockEsbuildDispose).toHaveBeenCalled()
  })

  it('should reject with INVALID_APP when the file exports no app', async () => {
    setupBundledCode('export default 42;')
    const iterator = buildAndImportApp('/path/to/app.ts')
    await expect(iterator.next()).rejects.toMatchObject({ code: 'INVALID_APP' })
  })

  it('should keep watching after a failed build', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const getOnEnd = setupCapturedOnEnd()
    const iterator = buildAndImportApp('/path/to/app.ts', { watch: true })
    const next = iterator.next()
    await vi.waitFor(() => expect(getOnEnd()).toBeDefined())
    await getOnEnd()!(failedResult)
    expect(consoleErrorSpy).toHaveBeenCalled()
    // The next successful build still resolves the iterator
    const mockApp = new Hono()
    vi.stubGlobal('__buildTestApp', mockApp)
    await getOnEnd()!({
      errors: [],
      warnings: [],
      outputFiles: [
        { path: '', contents: new Uint8Array(), hash: '', text: 'export default __buildTestApp;' },
      ],
      metafile: undefined,
      mangleCache: undefined,
    })
    await expect(next).resolves.toMatchObject({ done: false })
    vi.unstubAllGlobals()
    consoleErrorSpy.mockRestore()
  })

  it('should use default empty options when none provided', async () => {
    const mockApp = new Hono()
    const filePath = '/path/to/app.ts'
    // A new comment each time, so Node does not reuse an imported module
    const bundledCode = `export default globalThis.__honoTestApp // ${crypto.randomUUID()}`

    setupBundledCode(bundledCode)
    // The bundle is imported for real; it exports this app
    Object.assign(globalThis, { __honoTestApp: mockApp })

    const buildIterator = buildAndImportApp(filePath)
    await buildIterator.next()

    expect(mockEsbuild).toHaveBeenCalledWith({
      entryPoints: [filePath],
      bundle: true,
      write: false,
      sourcemap: false,
      sourcesContent: false,
      sourceRoot: process.cwd(),
      format: 'esm',
      target: 'node20',
      jsx: 'automatic',
      jsxImportSource: 'hono/jsx',
      platform: 'node',
      banner: { js: CJS_REQUIRE_BANNER },
      external: [],
      plugins: [
        {
          name: 'watch',
          setup: expect.any(Function),
        },
        {
          name: 'no-listen',
          setup: expect.any(Function),
        },
        {
          name: 'import-meta',
          setup: expect.any(Function),
        },
        {
          name: 'json-import-attributes',
          setup: expect.any(Function),
        },
      ],
    })
  })

  it('should build code from stdin', async () => {
    const mockApp = new Hono()
    // A new comment each time, so Node does not reuse an imported module
    const bundledCode = `export default globalThis.__honoTestApp // ${crypto.randomUUID()}`

    setupBundledCode(bundledCode)
    Object.assign(globalThis, { __honoTestApp: mockApp })
    vi.mocked(pathToFileURL).mockReturnValueOnce(new URL('file:///stdin'))

    const buildIterator = buildAndImportApp({ code: 'export default app' })
    const result = (await buildIterator.next()).value

    expect(mockEsbuild).toHaveBeenCalledWith(
      expect.objectContaining({
        stdin: {
          contents: expect.stringMatching(/^var __hono_dirname = .*; export default app$/),
          resolveDir: process.cwd(),
          loader: 'tsx',
          sourcefile: '__stdin__.tsx',
        },
      })
    )
    expect(mockEsbuild.mock.calls[0][0]).not.toHaveProperty('entryPoints')
    expect(result).toBe(mockApp)
  })
})
