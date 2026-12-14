import { spawn } from 'node:child_process'
import type { Command } from 'commander'
import type { CommandHelp } from '../../utils/help.js'
import { renderCommandHelp } from '../../utils/help.js'
import { CliError, handleErrors, printResult } from '../../utils/output.js'
import { resolveRuntime } from '../../utils/runtime-option.js'
import { compareSnapshots, hideWorktree, parseLines } from './compare.js'
import { addWorktree, commitWorkingTree, resolveBase } from './worktree.js'

const help: CommandHelp = {
  output:
    '{ "base": "HEAD", "compared": 6, "changed": [{ "route": "GET /api/posts", "status": "200 -> 401" }], "added": ["POST /login"], "removed": [] }',
  examples: ['hono diff', 'hono diff --base main', 'hono diff src/app.ts --runtime vite'],
  notes: [
    'Shows what your uncommitted changes do to the app: it runs the app at the last commit and as it is now, and compares the answers. Nothing to capture first.',
    'The GET routes that hono snapshot runs (paramless ones, and param ones with a path found in a link or JSON field) and a 404 probe are run on both sides; "changed" lists each one that answers differently, with the status and body differences. Routes that appear or disappear are in "added" and "removed".',
    'Other param routes and non-GET routes are not run — check them with hono batch.',
    'Each side runs in a temporary git worktree with fresh local data, so data you wrote while testing does not count. node_modules is shared, and .dev.vars is copied.',
    'Empty "changed" after a refactor means the GET routes answer as before.',
    'The file argument and --runtime go to hono snapshot on each side, e.g. --runtime vite to load the app through Vite.',
  ],
}

interface DiffOptions {
  base: string
  runtime?: string
}

/** The `hono snapshot` arguments for each side */
export const snapshotArgs = (file: string | undefined, options: { runtime?: string }): string[] => [
  'snapshot',
  ...(options.runtime === undefined ? [] : ['--runtime', options.runtime]),
  ...(file === undefined ? [] : [file]),
]

/** Run `hono snapshot` in a directory with this same CLI */
const snapshot = (dir: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [process.argv[1], ...args], {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk: Buffer) => (out += chunk))
    child.stderr.on('data', (chunk: Buffer) => (err += chunk))
    child.on('error', reject)
    child.on('close', () => {
      // A failed snapshot prints the JSON error envelope instead of lines
      const failed = out.startsWith('{"ok":false') || out.startsWith('{\n  "ok": false')
      if (failed || out.trim() === '') {
        let message = err.trim().split('\n').slice(-3).join(' ')
        try {
          message = (JSON.parse(out) as { error: { message: string } }).error.message
        } catch {
          // keep stderr
        }
        reject(new Error(message || 'no output'))
      } else {
        resolve(out)
      }
    })
  })

export function diffCommand(program: Command) {
  program
    .command('diff')
    .addHelpText('after', renderCommandHelp(help))
    .description('Show how your uncommitted changes change what the app answers')
    .argument('[file]', 'Path to the Hono app file')
    .option('--base <ref>', 'commit to compare with', 'HEAD')
    .option('--runtime <runtime>', 'runtime to execute the app (node | workerd | vite)')
    .action(
      handleErrors(async (file: string | undefined, options: DiffOptions) => {
        // Reject bad options here, not in each snapshot after the worktrees exist
        resolveRuntime(options.runtime, file)
        const cwd = process.cwd()
        const base = resolveBase(cwd, options.base)
        const current = commitWorkingTree(cwd)
        const trees = [addWorktree(cwd, base), addWorktree(cwd, current)]
        try {
          // One after the other: both sides share node_modules, and two
          // Vite servers rebuilding its dependency cache at once can stall
          const outputs: string[] = []
          for (const [i, tree] of trees.entries()) {
            outputs.push(
              hideWorktree(
                await snapshot(tree.dir, snapshotArgs(file, options)).catch((error: Error) => {
                  throw new CliError(
                    'SNAPSHOT_FAILED',
                    `Could not run the app ${i === 0 ? `at ${options.base}` : 'as it is now'}: ${error.message}`,
                    { suggestions: ['Run hono snapshot to see the error'] }
                  )
                }),
                tree.roots
              )
            )
          }
          const [before, after] = outputs
          printResult({
            base: options.base,
            ...compareSnapshots(parseLines(before), parseLines(after)),
          })
        } finally {
          for (const tree of trees) {
            tree.remove()
          }
        }
      })
    )
}
