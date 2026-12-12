import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { platform, tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildAndImportApp } from './build.js'

describe('buildAndImportApp with CommonJS dependencies', () => {
  const cwd = process.cwd()
  const tempDirs: string[] = []

  afterEach(() => {
    process.chdir(cwd)
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      rmSync(dir, { recursive: true, force: true })
    }
  })

  const createProject = (prefix = 'hono-cli-cjs-') => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  const writeCjsPackage = (dir: string, name: string, code: string) => {
    const pkg = join(dir, 'node_modules', name)
    mkdirSync(pkg, { recursive: true })
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name, main: 'index.js' }))
    writeFileSync(join(pkg, 'index.js'), code)
  }

  it('should support a CommonJS dependency calling require("node:os")', async () => {
    const dir = createProject()
    writeCjsPackage(
      dir,
      'cjs-node-os',
      `const os = require('node:os')\nmodule.exports = { getPlatform: () => os.platform() }\n`
    )
    const entry = join(dir, 'app.ts')
    writeFileSync(
      entry,
      `import cjs from 'cjs-node-os'\nexport default { platform: cjs.getPlatform(), request: () => 'ok' }\n`
    )
    process.chdir(dir)

    const { value: app } = await buildAndImportApp(entry).next()
    expect(app).toHaveProperty('platform', platform())
  })

  it('should support a CommonJS dependency calling require("os") without node: prefix', async () => {
    const dir = createProject()
    writeCjsPackage(
      dir,
      'cjs-bare-os',
      `const os = require('os')\nmodule.exports = { getPlatform: () => os.platform() }\n`
    )
    const entry = join(dir, 'app.ts')
    writeFileSync(
      entry,
      `import cjs from 'cjs-bare-os'\nexport default { platform: cjs.getPlatform(), request: () => 'ok' }\n`
    )
    process.chdir(dir)

    const { value: app } = await buildAndImportApp(entry).next()
    expect(app).toHaveProperty('platform', platform())
  })

  it('should support a CommonJS dependency with a dynamic require()', async () => {
    const dir = createProject()
    writeCjsPackage(
      dir,
      'cjs-dynamic',
      `const mod = 'node:' + 'path'\nconst p = require(mod)\nmodule.exports = { sep: p.sep }\n`
    )
    const entry = join(dir, 'app.ts')
    writeFileSync(
      entry,
      `import cjs from 'cjs-dynamic'\nexport default { sep: cjs.sep, request: () => 'ok' }\n`
    )
    process.chdir(dir)

    const { value: app } = await buildAndImportApp(entry).next()
    expect(app).toHaveProperty('sep', sep)
  })

  it('should support a CommonJS dependency requiring an externalized package', async () => {
    const dir = createProject()
    writeCjsPackage(dir, 'ext-cjs-pkg', `module.exports = { value: 'from-external-cjs' }\n`)
    writeCjsPackage(
      dir,
      'cjs-consumer',
      `const ext = require('ext-cjs-pkg')\nmodule.exports = { value: ext.value }\n`
    )
    const entry = join(dir, 'app.ts')
    writeFileSync(
      entry,
      `import cjs from 'cjs-consumer'\nexport default { value: cjs.value, request: () => 'ok' }\n`
    )
    process.chdir(dir)

    const { value: app } = await buildAndImportApp(entry, { external: ['ext-cjs-pkg'] }).next()
    expect(app).toHaveProperty('value', 'from-external-cjs')
  })

  it('should support a local .cjs file calling require("node:os")', async () => {
    const dir = createProject()
    writeFileSync(
      join(dir, 'helper.cjs'),
      `const os = require('node:os')\nmodule.exports = { platform: os.platform() }\n`
    )
    const entry = join(dir, 'app.ts')
    writeFileSync(
      entry,
      `import helper from './helper.cjs'\nexport default { platform: helper.platform, request: () => 'ok' }\n`
    )
    process.chdir(dir)

    const { value: app } = await buildAndImportApp(entry).next()
    expect(app).toHaveProperty('platform', platform())
  })

  it('should not collide when user code declares its own top-level require', async () => {
    const dir = createProject()
    writeCjsPackage(
      dir,
      'cjs-node-os',
      `const os = require('node:os')\nmodule.exports = { getPlatform: () => os.platform() }\n`
    )
    const entry = join(dir, 'app.ts')
    writeFileSync(
      entry,
      `import cjs from 'cjs-node-os'\nconst require = (x: string) => 'custom:' + x\nexport default { platform: cjs.getPlatform(), custom: require('ok'), request: () => 'ok' }\n`
    )
    process.chdir(dir)

    const { value: app } = await buildAndImportApp(entry).next()
    expect(app).toHaveProperty('platform', platform())
    expect(app).toHaveProperty('custom', 'custom:ok')
  })

  it('should resolve external CJS packages when cwd contains URL-special characters', async () => {
    const base = createProject()
    const dir = join(base, 'dir #1?test')
    mkdirSync(dir, { recursive: true })
    writeCjsPackage(dir, 'ext-cjs-pkg', `module.exports = { value: 'special-dir-ok' }\n`)
    writeCjsPackage(
      dir,
      'cjs-consumer',
      `const ext = require('ext-cjs-pkg')\nmodule.exports = { value: ext.value }\n`
    )
    const entry = join(dir, 'app.ts')
    writeFileSync(
      entry,
      `import cjs from 'cjs-consumer'\nexport default { value: cjs.value, request: () => 'ok' }\n`
    )
    process.chdir(dir)

    const { value: app } = await buildAndImportApp(entry, { external: ['ext-cjs-pkg'] }).next()
    expect(app).toHaveProperty('value', 'special-dir-ok')
  })
})
