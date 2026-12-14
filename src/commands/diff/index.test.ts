import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { diffCommand, snapshotArgs } from './index.js'

describe('snapshotArgs', () => {
  it('should run snapshot with no arguments by default', () => {
    expect(snapshotArgs(undefined, {})).toEqual(['snapshot'])
  })

  it('should pass the file and --runtime on to snapshot', () => {
    expect(snapshotArgs('src/app.ts', { runtime: 'vite' })).toEqual([
      'snapshot',
      '--runtime',
      'vite',
      'src/app.ts',
    ])
  })
})

describe('diffCommand', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    process.exitCode = undefined
  })

  it('should reject a bad --runtime before touching git', async () => {
    // Not a git repository: git would fail with another error first
    const dir = mkdtempSync(join(tmpdir(), 'hono-diff-options-'))
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const program = new Command()
    diffCommand(program)
    try {
      await program.parseAsync(['node', 'test', 'diff', 'src/app.ts', '--runtime', 'workerd'])
      await program.parseAsync(['node', 'test', 'diff', '--runtime', 'bun'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }

    expect(log.mock.calls.map((call) => JSON.parse(call[0] as string).error.code)).toEqual([
      'INVALID_OPTION',
      'INVALID_OPTION',
    ])
  })
})
