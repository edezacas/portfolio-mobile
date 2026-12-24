# Portfolio móvil

## Overview

Installable web app (PWA) for the phone, a simplified companion of the Portfolio Performance 0.91 desktop app. It reads
the user's binary `.portfolio` files from Dropbox, shows holdings and performance, and appends purchases and sales.
Everything runs in the browser, except a small Cloudflare Worker that asks Yahoo for prices.

`README.md` (in Spanish) has the scope, the setup and the known limits. `docs/decisions/` has the reasons behind the
choices that the code cannot explain: read the ones on the subject before changing what the app does.

## Stack

TypeScript 7 (strict), React 19 and Vite 8, without router, state or UI library. Vitest 5 and Playwright for the tests,
pnpm, and Cloudflare Workers static assets for hosting.

## Commands

```sh
pnpm dev                                      # http://localhost:5173/, needs .env.local (see .env.example)
pnpm test                                     # all the unit tests
pnpm exec vitest run src/domain/rates.test.ts # one test file
pnpm typecheck
pnpm build
pnpm e2e                                      # once before: pnpm exec playwright install chromium
pnpm check                                    # all of the above but dev; the gate for a finished change
pnpm test:desktop                             # the desktop core reads back what the app writes
pnpm oracle fixtures                          # regenerates test/fixtures with the desktop core
pnpm oracle dump <file> <password>
```

`test:desktop` and `oracle` need Docker and the desktop's `plugins` folder (`PORTFOLIO_HOME`, by default
`~/portfolio/plugins`). They are not part of `check`: run `test:desktop` after changing how movements are built or
written.

## Structure

- `src/format/`: the `.portfolio` container (encryption, zip, protobuf)
- `src/domain/`: pure calculations
- `src/data/`: ECB rates, Yahoo prices and saving a movement
- `src/usePortfolioFiles.ts`: state of the open files: download, unlock, rates, drafts
- `worker/`: the proxy for Yahoo, which runs in Cloudflare and, through `vite.config.ts`, in `pnpm dev`
- `src/testing/`: Vitest setup and the fake Dropbox and ECB
- `oracle/`: Java program that runs the real desktop core, the reference for the tests

## Gotchas

- The desktop is the specification. Odd rounding, orderings and currency tables in `src/domain/` copy its behaviour on
  purpose, so do not simplify them without checking against the oracle.
- The files are the user's real data. Saving only appends to the original protobuf bytes, never re-encodes them, and
  uploads against the downloaded Dropbox revision so that a newer version is never overwritten.
- The `client` that the screens get carries prices from Yahoo that are not in the file. Never write it back.
- File passwords and the Dropbox access token stay in memory. Do not persist or log them. The only exception is
  `src/data/fingerprint.ts`, which stores the passwords encrypted when the user asks for it.
- Never commit a real portfolio, only the synthetic ones in `test/fixtures/`.
- `test/fixtures/` and `src/format/client_pb.ts` are generated. Do not edit them by hand; the command for the second is
  at the top of `client.proto`.
- `pnpm test` runs `*.speed.test.ts` apart, after the rest, because it measures CPU time. Arguments added to `pnpm test`
  only reach that second run, hence `vitest run` for a single file.
- The Content-Security-Policy in `vite.config.ts` exists only in the build. A request to a new host works in `pnpm dev`
  and fails once built unless it is added to `connect-src`.
- The app may be served from a subpath (`VITE_BASE`; the e2e test uses `/cartera/`), so build URLs from
  `import.meta.env.BASE_URL`.
- `public/licencias.txt` is updated by hand when a bundled library is added or changed.
- pnpm rejects packages published less than a day ago, and `pnpm add` may write an exception for them in a new
  `pnpm-workspace.yaml`. Use an older version instead of keeping the exception.
- `pnpm run deploy` publishes to production, and `pnpm deploy` without `run` is a different pnpm command.
