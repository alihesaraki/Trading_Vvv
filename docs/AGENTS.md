# Instructions for AI agents

Background and rules: [DOCS_HUB.md](DOCS_HUB.md), [ARCHITECTURE.md](ARCHITECTURE.md), [DEVELOPMENT.md](DEVELOPMENT.md). Testing details: [TESTING.md](TESTING.md). Nothing here overrides those rules: edit `src/`, never `dist/`; keep manifest order; never claim tests passed unless you ran them.

## Before editing

1. Read [TESTING.md](TESTING.md) and [TEST_REGISTRY.md](TEST_REGISTRY.md).
2. Inspect the files you will change and grep their callers (shared global scope: a name may be used anywhere).
3. Find the module in the registry: its tests, dependencies and "run additional checks when" notes.
4. Read the module's existing tests so you keep their conventions.

## After editing

1. `npm run build` if anything under `src/` (JS or CSS) changed, then `npm run check:syntax`.
2. `npm run test:changed` (or `npm run test:plan` first). It lists the tests to run, impacted modules without coverage, manual checks and unmapped files.
3. Widen scope only when the output or your dependency analysis demands it (`--integration`, `--module <id>`, the e2e smoke test for UI behaviour).
4. Add or update tests for every changed behaviour. Put new tests next to the source.
5. Update `tests/test-registry.json` for added, removed or moved modules or tests, then `npm run test:registry:write`.
6. Update the affected documents in `docs/`.
7. Report exactly which commands ran and their results, and which impacted areas have no automated coverage.

## Hard rules

- Do not run the whole suite by default; run it only in the cases listed in [TESTING.md](TESTING.md).
- Do not skip a selected test, delete tests to make them pass, or weaken assertions.
- Uncertain impact? Read `dependsOn` in the registry and grep usages; choose the smallest reliable scope. If unsure, widen with `--module` or `--integration`; never narrow by skipping.
- Register an `UNMAPPED` source in `tests/test-registry.json`. Connect new JavaScript via imports; list new CSS partials in `scripts/manifest.mjs` in cascade order.
