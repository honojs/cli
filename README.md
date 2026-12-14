# Hono CLI

Hono CLI (`hono`) is a command-line tool for [Hono](https://hono.dev), made for AI coding agents.

It's not a `create-*` command and not a Vite wrapper. It loads your Hono app directly, so an agent can inspect, test, and build the app without starting a server. All commands print JSON by default. Add `--plain` when a human reads the output.

It also works with a framework built on Hono, such as [Void](#using-hono-cli-with-void).

## Quick Start

Run this in your Hono project:

```bash
npx @hono/cli agent-init
```

It adds `@hono/cli` to the project, and writes how to use it into `AGENTS.md`. From then on, your coding agent checks its work with Hono CLI, without starting a server.

Try it yourself:

```bash
npx hono request /
```

## Installation

If you only want the command, install it in your project:

```bash
npm install -D @hono/cli
```

Or globally:

```bash
npm install -g @hono/cli
```

To start a Hono app in the current directory, run `hono init` next. See [`init`](#init).

## Usage

```bash
# Add a Hono app to the current directory
hono init

# Tell coding agents in this project to use Hono CLI
hono agent-init

# Show routes of your Hono app
hono routes

# Send a request to your app
hono request /

# Run multiple requests from JSONL
hono batch -

# Show how your uncommitted changes change what the app answers
hono diff
```

Every command has its options, notes and examples in `--help`:

```bash
hono --help
hono request --help
```

## Commands

- `init` - Add a Hono app to the current directory
- `agent-init` - Tell coding agents in this project to use Hono CLI
- `routes [file]` - Show routes of your Hono app
- `request <path> [file]` - Send a request to your app using `app.request()`
- `batch <source> [file]` - Run multiple requests from JSONL using `app.request()`
- `browse <path> [file]` - Load a page in happy-dom, run its JavaScript, fill and click
- `snapshot [file]` - Print the current behavior as batch JSONL lines
- `diff` - Show how your uncommitted changes change what the app answers
- `benchmark [file]` - Measure the performance of your Hono app
- `ssg [file]` - Generate static files from your Hono app

`file` is the path to the Hono app. Without it, the app is found in `src/index.ts` or `src/index.tsx`.

### `routes`

Show all routes of your Hono app, like [`showRoutes()`](https://hono.dev/docs/helpers/dev#showroutes). It never sends a request.

```bash
hono routes
hono routes --verbose # include middleware
hono routes --exclude /__void # hide routes under a prefix
hono routes src/app.ts --runtime vite # load the app through Vite
```

### `request`

Send a request to your app with `app.request()`. The options are like curl.

```bash
hono request /users/123
hono request /api/users -X POST -d '{"name":"Alice"}'
hono request /api/protected -H 'Authorization: Bearer token'

# Which middleware and handler matched?
hono request /api/users/123 --trace

# Run the app on another runtime
hono request / --runtime bun
hono request /api --runtime workerd
```

The output is JSON. A JSON response body is an object, not an escaped string:

```json
{
  "ok": true,
  "data": {
    "status": 200,
    "headers": { "content-type": "application/json" },
    "body": { "message": "Hello World" }
  }
}
```

- `--plain` prints the raw body like curl. `--compact` prints one-line JSON without the headers.
- `--watch` sends the request again when a file changes.
- `--runtime` is `node` (default), `bun`, `deno`, `workerd`, or `vite`.

### `batch`

Run multiple requests from JSONL in one call, in order, against one app instance. State in memory and cookies carry between steps.

```bash
hono batch - <<'EOF'
{"path":"/users","expect":{"status":200}}
{"method":"POST","path":"/users","body":{"name":"Momo"},"expect":{"status":201,"body":{"name":"Momo"}},"save":{"id":".id"}}
{"path":"/users/{{id}}","expect":{"status":200}}
{"method":"DELETE","path":"/users/{{id}}","expect":{"status":204}}
EOF
```

- `expect` declares what the step should answer. `status` matches exactly, and `body` is a deep partial match.
- `save` stores a value from the response, and later steps use it as `{{id}}`.
- The output has `pass` for each step and a `summary`. Rerun until `failed` is 0.
- `--compact` prints only the failed steps and the summary.

### `browse`

Load a page in [happy-dom](https://github.com/capricorn86/happy-dom), run its JavaScript, and fill and click like a user. Use it for what an HTTP request cannot show: hydration, a form that JavaScript handles, client-side navigation. No server and no Chrome are needed.

```bash
npm install -D happy-dom
hono browse / --fill Title=milk --click 'button[type=submit]'
```

The output has the final `url`, the visible `text`, the `forms` and the `console` messages. happy-dom has no layout or CSS, so check visual details in a real browser.

### `snapshot`

Print the current behavior of the app as batch JSONL lines. GET routes are executed, and their responses become the `expect`.

```bash
# Capture before a refactor
hono snapshot > before.jsonl

# Then rerun the lines until `failed` is 0
hono batch before.jsonl
```

`--status-only` captures only the status codes. It is much smaller on a large app.

### `diff`

Show what your uncommitted changes do to the app. It runs the app at the last commit and as it is now, and compares the answers. There is nothing to capture first.

```bash
hono diff
hono diff --base main
```

```json
{
  "base": "HEAD",
  "changed": [{ "route": "GET /admin", "status": "200 -> 303", "body": ["..."] }],
  "added": ["GET /login", "POST /login"],
  "removed": [],
  "compared": 6
}
```

Empty `changed` after a refactor means the GET routes answer as before.

### `benchmark`

Measure the performance of your Hono app. It is a micro benchmark of routing and handlers: `app.request()` is called directly, with no HTTP stack and no network.

```bash
hono benchmark
hono benchmark -P /users

# Compare two Hono versions with the same app
hono benchmark --hono 4.13.0 --hono 5.0.0
```

### `ssg`

Generate static files from your Hono app with the [SSG Helper](https://hono.dev/docs/helpers/ssg).

```bash
hono ssg
hono ssg --outdir dist --exclude '/api/*'
```

A page that does not answer 200 is not written. It is listed in `skipped` with its status.

### `init`

Add a Hono app from a [create-hono](https://github.com/honojs/create-hono) template to the current directory.

```bash
npm install -D @hono/cli
npx hono init --template cloudflare-workers --install
npx hono request /
```

- Without `--template`, the template comes from the files in the directory, such as `wrangler.jsonc`, `deno.json` or `bun.lock`.
- A file that already exists is never overwritten. `package.json` is merged, and the existing values win.

### `agent-init`

Tell coding agents in the current project to check their changes with Hono CLI.

```bash
npx @hono/cli agent-init
```

It writes a "Hono CLI" block to `AGENTS.md`, or to `CLAUDE.md` when only that exists, and adds `@hono/cli` to `devDependencies`. Running it again replaces the block in place.

## Cloudflare bindings

In a Cloudflare Workers project, `c.env` has the real local bindings (KV, D1, R2, vars) with no flag.

- With a wrangler config, the app runs on Node.js and wrangler gives the bindings. wrangler must be installed in the project.
- With `cloudflare.config.ts` and a Vite config (a `cf` project), the request goes through the Vite dev server: `--runtime vite` is the default.
- `--runtime workerd` runs the whole app inside workerd. It is heavier, but it is the full runtime.
- `--no-bindings` skips loading the bindings.

## Tips

### Using Hono CLI with AI Code Agents

Use the [Hono skill](https://github.com/honojs/skills). It teaches the agent when and how to use Hono CLI, together with Hono best practices.

Without the skill, run `hono agent-init` (see [`agent-init`](#agent-init)), or add one line to your project's `AGENTS.md` or `CLAUDE.md`:

```markdown
Working on this Hono app? Run `hono --help` first and follow it.
```

`hono --help` starts with a short guide for agents: which command to use when, and a cheat sheet of `request`, `batch`, and `diff` lines that covers most work without reading each command's help.

### Using Hono CLI with a Vite app

By default, Hono CLI bundles your app with esbuild before it loads it. Bundling can break a dependency. One example is a CommonJS package that finds its own files with `__dirname`, as `google-gax` does for its `.proto` files. If your app runs in the Vite dev server (for example with `@hono/vite-dev-server`), add `--runtime vite`. Vite then loads the app the way the dev server does, and Node.js runs the dependencies without bundling them:

```bash
hono routes src/app.ts --runtime vite
hono snapshot src/app.ts --runtime vite
hono diff src/app.ts --runtime vite
hono request /api/users src/app.ts --runtime vite --trace
```

- The file argument is the app file that Vite loads. Without it, Hono CLI uses `src/index.ts`.
- `routes` reads the routes from the app that Vite loads. `--trace` runs the request on that app in this process. `snapshot` and `diff` read the routes from that app and send the requests through the Vite dev server.
- `request` and `batch` without `--trace` send every request through the Vite dev server, so they take no file argument.
- Pass the same file that your Vite dev server serves. Otherwise `snapshot` and `diff` list the routes of one app and send the requests to another.
- `--trace` does not go through the dev server, so values that a Vite plugin adds to each request, such as `c.env` from `@hono/vite-dev-server`, are not set.
- `-e` has no effect here. Vite decides which dependencies it loads without bundling.
- In a Cloudflare Workers project (a wrangler config or `cloudflare.config.ts`), the routes still come from the bundled app with `cloudflare:*` stubbed, and `--trace` with `--runtime vite` is rejected.

### Using Hono CLI with Void

[Void](https://void.cloud) is a framework built on Hono. A Void project has no entry file, and its code does not import `hono`, but Hono CLI works there as it is. It reads the app through Vite, with no flag and no file argument:

```bash
npx @hono/cli agent-init
npx hono routes --exclude /__void # hide the internal routes of Void
npx hono request /
```

- `agent-init` adds `@hono/cli` to the project. It finds Void in `package.json` and writes how to check a Void app into `AGENTS.md`.
- `request`, `batch`, `snapshot`, `diff` and `browse` work in the same way.
- A page returns HTML. Send the header `x-voidpages: true` to get the page data as JSON.
- The `hono-void` skill in [honojs/skills](https://github.com/honojs/skills) teaches an agent how to check a Void app.

## Authors

- Yusuke Wada https://github.com/yusukebe
- Taku Amano https://github.com/usualoma

## License

MIT
