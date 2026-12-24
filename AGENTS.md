# Portfolio móvil

## Overview

Installable web app (PWA) for the phone, a simplified companion of the Portfolio Performance 0.91 desktop app. It reads
the user's binary `.portfolio` files from Dropbox, shows holdings and performance, and appends purchases and sales.
There is no server: everything runs in the browser.

`README.md` (in Spanish) has the setup, the scope, the reasons behind the main decisions and the known limits. Read it
before changing what the app does.

## Stack

- TypeScript 7 (strict), React 19, Vite 8 with `vite-plugin-pwa`; no router, state or UI library
- `@bufbuild/protobuf` and `fflate` for the file format, Web Crypto for its encryption
- Vitest 5 with Testing Library and jsdom, Playwright for the end-to-end test
- pnpm; Cloudflare Workers static assets for hosting

## Commands

```sh
pnpm dev                                      # http://localhost:5173/, needs .env.local (see .env.example)
pnpm test                                     # all the unit tests
pnpm exec vitest run src/domain/rates.test.ts # one test file
pnpm typecheck
pnpm build
pnpm e2e                                      # once before: pnpm exec playwright install chromium
pnpm check                                    # test, then typecheck, build and e2e; the gate for a finished change
pnpm test:desktop                             # the desktop core reads back what the app writes
pnpm oracle fixtures                          # regenerates test/fixtures with the desktop core
pnpm oracle dump <file> <password>
```

`test:desktop` and `oracle` need Docker and the desktop's `plugins` folder (`PORTFOLIO_HOME`, by default
`~/portfolio/plugins`). They are not part of `check`: run `test:desktop` after changing how movements are built or
written.

## Structure

- `src/format/`: the `.portfolio` container (encryption, zip, protobuf)
- `src/domain/`: pure calculations: holdings, performance, prices, exchange rates, trades
- `src/data/`: ECB rates and their storage, and saving a movement
- `src/dropbox/`: OAuth and file requests
- `src/usePortfolioFiles.ts`: state of the open files: download, unlock, rates, drafts
- `src/screens/`, `src/ui/`: screens and shared components
- `src/testing/`: Vitest setup and the fake Dropbox and ECB
- `oracle/`: Java program that runs the real desktop core, the reference for the tests

## Gotchas

- The desktop is the specification. Odd rounding, orderings and currency tables in `src/domain/` copy its behaviour on
  purpose, so do not simplify them without checking against the oracle.
- The files are the user's real data. Saving only appends to the original protobuf bytes, never re-encodes them, and
  uploads against the downloaded Dropbox revision so that a newer version is never overwritten.
- File passwords and the Dropbox access token stay in memory. Do not persist or log them.
- `test/fixtures/` and `src/format/client_pb.ts` are generated. Do not edit them by hand; the command for the second is
  at the top of `client.proto`.
- `pnpm test` runs `*.speed.test.ts` apart, after the rest, because it measures CPU time. Arguments added to `pnpm test`
  only reach that second run, hence `vitest run` for a single file.
- The Content-Security-Policy in `vite.config.ts` exists only in the build. A request to a new host works in `pnpm dev`
  and fails once built unless it is added to `connect-src`.
- The app may be served from a subpath (`VITE_BASE`; the e2e test uses `/cartera/`), so build URLs from
  `import.meta.env.BASE_URL`.
- `public/licencias.txt` is updated by hand when a bundled library is added or changed.
- Never commit a real portfolio. `.gitignore` lets through only the synthetic ones in `test/fixtures/`.
- `pnpm run deploy` publishes to production, and `pnpm deploy` without `run` is a different pnpm command. Do not change
  the worker's name in `wrangler.jsonc`: Dropbox redirects to its address and each phone's storage is tied to it.
