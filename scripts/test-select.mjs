/*
 * Runs only the tests affected by a change.
 *
 *   node scripts/test-select.mjs                    changes in the git working tree (vs HEAD, plus untracked)
 *   node scripts/test-select.mjs --base origin/main changes since a ref (plus the working tree)
 *   node scripts/test-select.mjs --files a.js b.js  explicit changed files (no git needed)
 *   node scripts/test-select.mjs --module alert-storage   a module and everything that depends on it
 *   flags: --integration (also run tests/integration), --print (show the plan, run nothing), --json
 *
 * Exit codes: 0 ok, 1 a selected test failed, 2 a changed file is not in the registry (or git is unavailable).
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { loadRegistry, selectTests } from './test-selection.mjs';

const root = new URL('../', import.meta.url);
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const valuesAfter = (name) => {
    const start = args.indexOf(name);
    if (start < 0) return [];
    const values = [];
    for (const value of args.slice(start + 1)) {
        if (value.startsWith('--')) break;
        values.push(value);
    }
    return values;
};

function git(gitArgs) {
    const result = spawnSync('git', gitArgs, { cwd: root, encoding: 'utf8' });
    return result.status === 0 ? result.stdout.split('\n').filter(Boolean) : null;
}

/* Include committed-range changes, current working-tree changes and untracked files so the plan reflects the whole checkout. */
function changedFilesFromGit() {
    if (git(['rev-parse', '--is-inside-work-tree']) === null) return null;
    const [base] = valuesAfter('--base');
    const tracked = git(['diff', '--name-only', base ? `${base}...HEAD` : 'HEAD']);
    const working = base ? git(['diff', '--name-only', 'HEAD']) : [];
    const untracked = git(['ls-files', '--others', '--exclude-standard']);
    if (!tracked || !untracked || !working) return null;
    return [...new Set([...tracked, ...working, ...untracked])];
}

const explicitFiles = valuesAfter('--files').map((file) => file.replace(/^\.\//, ''));
const moduleIds = valuesAfter('--module');
let changedFiles = explicitFiles;
if (!explicitFiles.length && !moduleIds.length) {
    changedFiles = changedFilesFromGit();
    if (changedFiles === null) {
        console.error('Cannot read changes from git here (not a repository, or no commit yet). Pass --files <paths...> or --module <id>.');
        process.exit(2);
    }
}

/* Resolve paths against the registry before launching Node's test runner; unmapped changes are a hard stop, not a silent skip. */
const registry = loadRegistry();
const plan = selectTests({
    registry,
    changedFiles,
    moduleIds,
    withIntegration: flag('--integration'),
    fileExists: (path) => existsSync(new URL(path, root)),
});

if (flag('--json')) console.log(JSON.stringify(plan, null, 2));
else {
    console.log(`Changed files: ${changedFiles.length ? changedFiles.join(', ') : '(none)'}`);
    plan.reasons.forEach((line) => console.log(`  - ${line}`));
    if (plan.fullSuite) console.log('FULL SUITE required (see reasons above).');
    else
        console.log(
            plan.tests.length
                ? `Tests to run (${plan.tests.length}):\n${plan.tests.map((t) => `  ${t}`).join('\n')}`
                : 'No automated tests selected.'
        );
    plan.manual.forEach((line) => console.log(`MANUAL CHECK: ${line}`));
    if (plan.untestedImpacted.length)
        console.log(`NO AUTOMATED COVERAGE for impacted modules: ${plan.untestedImpacted.join(', ')} (verify manually / e2e).`);
    plan.notes.forEach((line) => console.log(`NOTE: ${line}`));
    plan.unmapped.forEach((file) =>
        console.log(`UNMAPPED: ${file} is not owned by any registry module. Add it to tests/test-registry.json.`)
    );
}
if (plan.unmapped.length) process.exit(2);
if (flag('--print') || (!plan.fullSuite && !plan.tests.length)) process.exit(0);

const targets = plan.fullSuite ? ['src/**/*.test.mjs', 'tests/**/*.test.mjs'] : plan.tests;
const run = spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...targets], { cwd: root, stdio: 'inherit' });
process.exit(run.status ?? 1);
