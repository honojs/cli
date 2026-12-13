import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runBench } from '../commands/benchmark/engine.js'
import { runInRuntime } from '../commands/request/runtime.js'
import { buildAndImportApp } from './build.js'

describe('import.meta rewriting in bundled modules', () => {
  const cwd = process.cwd()
  const tempDirs: string[] = []

  const makeTempDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-196-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    process.chdir(cwd)
    vi.unstubAllEnvs()
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('resolves import.meta.dirname, filename, and url for entry and nested modules', async () => {
    const dir = makeTempDir()
    const subDir = join(dir, 'sub')
    const deepDir = join(subDir, 'deep')
    mkdirSync(deepDir, { recursive: true })

    writeFileSync(join(dir, 'data.txt'), 'root-content')
    writeFileSync(join(subDir, 'nested.txt'), 'nested-content')
    writeFileSync(join(deepDir, 'leaf.txt'), 'leaf-content')

    const leafPath = join(deepDir, 'leaf.js')
    writeFileSync(
      leafPath,
      `import { readFileSync } from 'node:fs'
import { join } from 'node:path'
export const leafMeta = {
  dirname: import.meta.dirname,
  filename: import.meta.filename,
  url: import.meta.url,
  fromDirname: readFileSync(join(import.meta.dirname, 'leaf.txt'), 'utf8'),
  fromUrl: readFileSync(new URL('./leaf.txt', import.meta.url), 'utf8'),
}
`
    )

    const helperPath = join(subDir, 'helper.ts')
    writeFileSync(
      helperPath,
      `import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { leafMeta } from './deep/leaf.js'
export const helperMeta = {
  dirname: import.meta.dirname,
  filename: import.meta.filename,
  url: import.meta.url,
  fromDirname: readFileSync(join(import.meta.dirname, 'nested.txt'), 'utf8'),
  fromUrl: readFileSync(new URL('./nested.txt', import.meta.url), 'utf8'),
  leafMeta,
}
`
    )

    const entryPath = join(dir, 'app.ts')
    writeFileSync(
      entryPath,
      `import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { helperMeta } from './sub/helper.js'
export default {
  entryMeta: {
    dirname: import.meta.dirname,
    filename: import.meta.filename,
    url: import.meta.url,
    fromDirname: readFileSync(join(import.meta.dirname, 'data.txt'), 'utf8'),
    fromUrl: readFileSync(new URL('./data.txt', import.meta.url), 'utf8'),
  },
  helperMeta,
  request: () => 'ok',
}
`
    )

    const { value: app } = await buildAndImportApp(entryPath).next()
    const result = app as unknown as {
      entryMeta: Record<string, string>
      helperMeta: Record<string, unknown> & { leafMeta: Record<string, string> }
    }

    expect(result.entryMeta).toEqual({
      dirname: dir,
      filename: entryPath,
      url: pathToFileURL(entryPath).href,
      fromDirname: 'root-content',
      fromUrl: 'root-content',
    })
    expect(result.helperMeta).toMatchObject({
      dirname: subDir,
      filename: helperPath,
      url: pathToFileURL(helperPath).href,
      fromDirname: 'nested-content',
      fromUrl: 'nested-content',
    })
    expect(result.helperMeta.leafMeta).toEqual({
      dirname: deepDir,
      filename: leafPath,
      url: pathToFileURL(leafPath).href,
      fromDirname: 'leaf-content',
      fromUrl: 'leaf-content',
    })
  })

  it('preserves string literals, comments, regexes, property access, and identifier prefixes while rewriting template expressions', async () => {
    const dir = makeTempDir()
    const entryPath = join(dir, 'boundaries.ts')

    writeFileSync(
      entryPath,
      `// import.meta.dirname
/* import.meta.filename import.meta.url */
const singleQuote = 'import.meta.dirname'
const doubleQuote = "import.meta.filename"
const plainTemplate = \`import.meta.url\`
const interpolated = \`\${import.meta.dirname}/data.txt\`
const nestedTemplate = \`outer:\${\`inner:\${import.meta.filename}\`}\`
const withObjectInTemplate = \`\${{ u: import.meta.url }.u}\`
const regexLiteral = /import\\.meta\\.dirname/.source
const regexWithQuote = /'/
const afterRegex = import.meta.url
const obj = { import: { meta: { url: 'from-obj' } } }
const fromObj = obj.import.meta.url
const urlSuffixValue = (import.meta as Record<string, unknown>).urlSuffix ?? 'untouched'

export default {
  singleQuote,
  doubleQuote,
  plainTemplate,
  interpolated,
  nestedTemplate,
  withObjectInTemplate,
  regexLiteral,
  regexHasQuote: regexWithQuote.test("'"),
  afterRegex,
  fromObj,
  urlSuffixValue,
  request: () => 'ok',
}
`
    )

    const { value: app } = await buildAndImportApp(entryPath).next()
    const result = app as unknown as Record<string, unknown>

    expect(result.singleQuote).toBe('import.meta.dirname')
    expect(result.doubleQuote).toBe('import.meta.filename')
    expect(result.plainTemplate).toBe('import.meta.url')
    expect(result.interpolated).toBe(`${dir}/data.txt`)
    expect(result.nestedTemplate).toBe(`outer:inner:${entryPath}`)
    expect(result.withObjectInTemplate).toBe(pathToFileURL(entryPath).href)
    expect(result.regexLiteral).toBe('import\\.meta\\.dirname')
    expect(result.regexHasQuote).toBe(true)
    expect(result.afterRegex).toBe(pathToFileURL(entryPath).href)
    expect(result.fromObj).toBe('from-obj')
    expect(result.urlSuffixValue).toBe('untouched')
  })

  it('keeps a #! line first and uses the cwd for code from stdin', async () => {
    const dir = makeTempDir()
    const entryPath = join(dir, 'cli.ts')
    writeFileSync(
      entryPath,
      `#!/usr/bin/env node
export default { filename: import.meta.filename, request: () => 'ok' }
`
    )
    process.chdir(dir)
    const stdinPath = join(process.cwd(), '__stdin__.tsx')

    const { value: fromFile } = await buildAndImportApp(entryPath).next()
    const { value: fromStdin } = await buildAndImportApp({
      code: `export default { filename: import.meta.filename, url: import.meta.url, request: () => 'ok' }`,
    }).next()

    expect(fromFile).toHaveProperty('filename', entryPath)
    expect(fromStdin).toHaveProperty('filename', stdinPath)
    expect(fromStdin).toHaveProperty('url', pathToFileURL(stdinPath).href)
  })

  it('supports .tsx, .mts, .mjs, and bundled node_modules files', async () => {
    const dir = makeTempDir()
    const pkgDir = join(dir, 'node_modules', 'meta-pkg')
    const honoJsxDir = join(dir, 'node_modules', 'hono', 'jsx')
    mkdirSync(pkgDir, { recursive: true })
    mkdirSync(honoJsxDir, { recursive: true })

    writeFileSync(
      join(pkgDir, 'package.json'),
      '{"name":"meta-pkg","type":"module","main":"index.mjs"}'
    )
    const pkgEntry = join(pkgDir, 'index.mjs')
    writeFileSync(pkgEntry, `export const pkgDirname = import.meta.dirname\n`)

    writeFileSync(
      join(honoJsxDir, 'jsx-runtime.js'),
      `export const jsx = (tag, props) => ({ tag, props })\nexport const jsxs = jsx\n`
    )

    const mtsPath = join(dir, 'util.mts')
    writeFileSync(mtsPath, `export const mtsFilename: string = import.meta.filename\n`)

    const entryPath = join(dir, 'app.tsx')
    writeFileSync(
      entryPath,
      `import { pkgDirname } from 'meta-pkg'
import { mtsFilename } from './util.mts'
const el = <div>{import.meta.dirname}</div>
export default {
  tag: el.tag,
  child: el.props.children,
  entryUrl: import.meta.url,
  mtsFilename,
  pkgDirname,
  request: () => 'ok',
}
`
    )

    const { value: app } = await buildAndImportApp(entryPath).next()
    const result = app as unknown as Record<string, unknown>

    expect(result.tag).toBe('div')
    expect(result.child).toBe(dir)
    expect(result.entryUrl).toBe(pathToFileURL(entryPath).href)
    expect(result.mtsFilename).toBe(mtsPath)
    expect(result.pkgDirname).toBe(pkgDir)
  })

  it('rewrites import.meta in runInRuntime and runBench bundles', { timeout: 30000 }, async () => {
    const dir = makeTempDir()
    const entryPath = join(dir, 'app.ts')
    writeFileSync(
      entryPath,
      `const meta = {
  dirname: import.meta.dirname,
  filename: import.meta.filename,
  url: import.meta.url,
}
const fetch = () => {
  if (meta.dirname !== ${JSON.stringify(dir)} || meta.filename !== ${JSON.stringify(entryPath)}) {
    throw new Error('unexpected meta: ' + JSON.stringify(meta))
  }
  return new Response(JSON.stringify(meta))
}
export default { fetch, request: fetch }
`
    )

    const bin = join(dir, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'bun'), `#!/bin/sh\nexec "${process.execPath}" --input-type=module\n`)
    chmodSync(join(bin, 'bun'), 0o755)
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH}`)
    process.chdir(dir)

    const response = await runInRuntime('bun', entryPath, [], {
      path: '/',
      method: 'GET',
      headers: {},
    })
    expect(response.status).toBe(200)
    expect(JSON.parse(Buffer.from(response.bodyBase64, 'base64').toString())).toEqual({
      dirname: dir,
      filename: entryPath,
      url: pathToFileURL(entryPath).href,
    })

    const routes = await runBench(
      entryPath,
      [],
      { label: 'test' },
      [{ method: 'GET', path: '/' }],
      { duration: 30, warmup: 1 }
    )
    expect(routes[0].requests).toBeGreaterThan(0)

    const virtual = await runInRuntime(
      'bun',
      { code: `export default { fetch: () => new Response(import.meta.dirname) }` },
      [],
      { path: '/', method: 'GET', headers: {} }
    )
    expect(Buffer.from(virtual.bodyBase64, 'base64').toString()).toBe(process.cwd())
  })
})
