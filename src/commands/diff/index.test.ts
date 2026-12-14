import { describe, expect, it } from 'vitest'
import { snapshotArgs } from './index.js'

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
