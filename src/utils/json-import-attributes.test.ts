import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildBenchBundle } from '../commands/benchmark/engine.js'
import { buildAndImportApp } from './build.js'

describe('named JSON imports with import attributes', () => {
  const cwd = process.cwd()
  const tempDirs: string[] = []

  afterEach(() => {
    process.chdir(cwd)
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      rmSync(dir, { recursive: true, force: true })
    }
  })

  const createProject = (prefix = 'hono-cli-json-attr-') => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  it('should support named imports from JSON with import attributes', async () => {
    const dir = createProject()
    writeFileSync(join(dir, 'data.json'), JSON.stringify({ fields: [1, 2], other: 1 }))
    const entry = join(dir, 'app.ts')
    writeFileSync(
      entry,
      `import { fields, other } from './data.json' with { type: 'json' }\nexport default { fields, other, request: () => new Response(JSON.stringify({ fields, other })) }\n`
    )
    process.chdir(dir)

    const { value: app } = await buildAndImportApp(entry).next()
    const res = await app.request('/')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ fields: [1, 2], other: 1 })
  })

  it('should support default, namespace, and non-identifier named JSON imports with import attributes', async () => {
    const dir = createProject()
    writeFileSync(join(dir, 'data.json'), JSON.stringify({ fields: [1, 2], 'foo-bar': 99 }))
    writeFileSync(join(dir, 'arr.json'), JSON.stringify([10, 20]))
    const entry = join(dir, 'app.ts')
    writeFileSync(
      entry,
      [
        `import dataDefault, { fields, 'foo-bar' as fooBar } from './data.json' with { type: 'json' }`,
        `import * as ns from './data.json' with { type: 'json' }`,
        `import arr from './arr.json' with { type: 'json' }`,
        `export default { dataDefault, fields, fooBar, nsFields: ns.fields, arr, request: () => 'ok' }`,
      ].join('\n')
    )
    process.chdir(dir)

    const { value: app } = await buildAndImportApp(entry).next()
    expect(app).toMatchObject({
      dataDefault: { fields: [1, 2], 'foo-bar': 99 },
      fields: [1, 2],
      fooBar: 99,
      nsFields: [1, 2],
      arr: [10, 20],
    })
  })

  it('should still reject missing named exports from JSON with import attributes', async () => {
    const dir = createProject()
    writeFileSync(join(dir, 'data.json'), JSON.stringify({ fields: [1, 2] }))
    const entry = join(dir, 'app.ts')
    writeFileSync(
      entry,
      `import { missing } from './data.json' with { type: 'json' }\nexport default { missing, request: () => 'ok' }\n`
    )
    process.chdir(dir)

    await expect(buildAndImportApp(entry).next()).rejects.toMatchObject({ code: 'BUILD_FAILED' })
  })

  it('should support named JSON imports with import attributes in benchmark bundles', async () => {
    const dir = createProject()
    writeFileSync(join(dir, 'data.json'), JSON.stringify({ fields: [1, 2] }))
    const entry = join(dir, 'app.ts')
    writeFileSync(
      entry,
      `import { fields } from './data.json' with { type: 'json' }\nexport default { fetch: () => new Response(JSON.stringify(fields)) }\n`
    )
    process.chdir(dir)

    const code = await buildBenchBundle(
      entry,
      [],
      { label: 'local', resolveDir: undefined },
      'console.log(app)'
    )
    expect(code).toContain('[1, 2]')
  })
})
