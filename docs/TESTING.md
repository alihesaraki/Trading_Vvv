# Testing guide

Use the Node version in `.nvmrc` and install dev dependencies with `npm ci`. Unit and integration tests use `node:test`; browser smoke and rendering tests are separate and need Playwright and Chromium.

## Test categories

| Category | Where | What it proves | Speed |
| --- | --- | --- | --- |
| Unit | `src/**/<module>.test.mjs`, next to the source file | One module's behaviour in isolation (pure maths, validation, storage, indicator calculation, drawing store) | milliseconds |
| Integration | `tests/integration/*.test.mjs` | Cross-cutting contracts: manifest completeness, `dist/` equals the build, load order, module boundaries, storage keys, registry consistency, selector behaviour | about 1-4 s |
| End-to-end | `tests/e2e/smoke.e2e.cjs` (Playwright + Chrome, Binance mocked) | Real-browser boot of all bundles, live tick, alert firing, drawings-to-alerts API, multi-chart pane wiring | slow, manual / pre-release |

Supporting files: `tests/helpers/` (shared tooling), `tests/test-registry.json` (module -> sources, tests, dependencies; **source of truth**), [TEST_REGISTRY.md](TEST_REGISTRY.md) (generated human-readable view), `scripts/test-select.mjs` (selector).

**Sandbox versus production:** `tests/helpers/load-fragments.mjs` uses `legacy-test-layout.mjs` and VM stubs to exercise selected modules. This layout belongs to tests only. Production follows ES-module imports from `src/application.js`; a passing sandbox check does not establish that the browser boots.

## Running tests

```bash
npm run test:changed                       # tests affected by uncommitted changes (git). DEFAULT after editing code
npm run test:plan                          # same, but only print the plan
npm run test:changed -- --base origin/main # everything changed since a ref
npm run test:changed -- --files src/alerts/alert-storage.js   # explicit files, no git needed
npm run test:module -- app-alert-storage   # a module + the modules that depend on it (ids: TEST_REGISTRY.md)
npm run test:file -- src/drawings/core/math.test.mjs            # exactly one test file
npm run test:file -- --test-name-pattern="fmtPrice" src/drawings/core/math.test.mjs   # one test by name
npm run test:unit                          # all unit tests
npm run test:integration                   # all integration tests
npm run test:e2e                           # browser smoke test (needs a built site, Playwright and Chromium)
npm run test:e2e:rendering                # browser rendering (canvas pixel) tests
npm test                                   # full suite: unit + integration
npm run test:watch                         # re-select and re-run affected tests when src/ or tests/ change
npm run test:registry                      # check that TEST_REGISTRY.md is up to date
npm run test:registry:write                # regenerate TEST_REGISTRY.md from the JSON
```

Add `--integration` to `test:changed` to also run `tests/integration`; add `--json` for machine-readable output. Exit code: `0` ok, `1` a test failed, `2` a changed file is not in the registry (or git is unavailable: pass `--files`).

## How selection works

1. Changed files come from git (working tree vs `HEAD`, plus untracked), `--base`, `--files` or `--module`.
2. A changed `*.test.mjs` runs itself.
3. Files outside `src/` follow `changeRules` in the registry; the first matching rule wins. Build, CI or test-helper changes run the full suite; `dist/` runs the build test; docs run nothing; `index.html` asks for a manual check.
4. A `src/` file maps to its **module**. Selected tests are that module's tests plus the tests of every module that (transitively) **depends on** it, because those tests load its code.
5. Impacted modules with **no automated tests** are listed as "NO AUTOMATED COVERAGE": verify them in a browser or with e2e. If nothing unit-testable is affected, the cheap build/manifest safety net runs instead.
6. A `src/` file missing from the registry is reported as `UNMAPPED` (exit 2), never ignored.

`tests/integration/test-load-map.test.mjs` verifies the registry against reality: it records which source files each unit test actually loads and fails if the registry's `dependsOn` would not select that test when one of those files changes.

## When the full suite (`npm test`) is required

- `scripts/manifest.mjs`, `scripts/build.mjs`, `package.json`, `.github/**` or `tests/helpers/**` changed (the selector says `FULL SUITE`).
- A shared global contract changed (`store`, `log`, `TFS`, `sym`, `tf`, `data`, … in `app/core/`) or script order changed.
- Several interconnected modules changed across bundles, or the impact is unclear after reading the registry.
- Before a release or merge. CI always runs the full suite.

Also run the e2e smoke test when UI behaviour changed (charts, alerts, drawings, multi-chart): unit tests do not prove rendering.

## Adding tests

1. Create `<name>.test.mjs` **next to the source file** (`src/data/foo.js` -> `foo.test.mjs`). Test files are never bundled.
2. Start with the documentation header used by existing tests: module under test, purpose, expected behaviour, dependencies, and *why* any mock is used.
3. Load the real fragments with `loadFragments({ bundle, files, globals, expose })`. `files` follow the helper's legacy layout; list only what the test needs. Use `expose` for top-level `const`/`let`/`class` names (functions and `var` are already on `context`). Wrap results in `toHostValue()` before `deepStrictEqual`, because objects from the sandbox have another realm's prototypes.
4. One behaviour per test; arrange / act / assert; no shared mutable state; no network, timers or real storage. Prefer the fixtures in `tests/helpers/candle-factory.mjs`.
5. **Register it** in `tests/test-registry.json` (the module's `tests`, and `dependsOn` for every other module whose files the test loads), then run `npm run test:registry:write`.
6. Run `npm run test:file -- <your file>`, then `npm run test:integration`.
7. Register the source under its owning module in `tests/test-registry.json`. Connect production JavaScript through imports, not the CSS manifest.
8. Before trusting a new test, break the code on purpose once and confirm the test fails.

Never delete or weaken a test to make it pass. Some tests assert on source text, so renaming a symbol can break one on purpose: update the test deliberately.

## Keeping this documentation current

New category, command or rule: edit this file and [AGENTS.md](AGENTS.md). Never hand-edit `TEST_REGISTRY.md`: edit `tests/test-registry.json` and run `npm run test:registry:write`. The integration suite fails if the generated file is stale.

## Known limits

- Some alert evaluation, replay and watchlist logic has unit coverage. Use browser checks for rendering, gestures, live network behaviour and interactions between panes; consult the registry for coverage by module.
- `dependsOn` of untested modules is curated by reading the code, not verified by a test (it becomes verified when tests are added).
- `node:test` has no result cache; speed comes from selection and from Node running test files concurrently.
- The integration tests inspect the esbuild module graph. The browser smoke test still expects legacy globals; review its assumptions separately.

## Running the browser tests
Playwright is not a project dependency. `tests/e2e/browser.cjs` auto-detects it (local `node_modules`, `E2E_PLAYWRIGHT_PATH`, `NODE_PATH`, global npm root) and a browser (`CHROME_PATH`, Playwright's own browser, `PLAYWRIGHT_BROWSERS_PATH` / `~/.cache/ms-playwright`, system Chrome/Chromium). To install: `npm i -g playwright-core && npx playwright-core install chromium`. Override with `CHROME_PATH=/path/to/chrome`.
