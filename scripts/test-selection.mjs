/*
 * Changed-file -> tests selection. Pure functions: the registry and the file-existence check are injected,
 * so behaviour is unit-testable without touching the disk or git. The CLI is scripts/test-select.mjs.
 *
 * Deliberately small: node:test already runs files in parallel; the only thing it cannot do is decide WHICH
 * files to run. That decision comes from tests/test-registry.json (module -> sources, tests, dependsOn).
 */
import { readFileSync } from 'node:fs';

const REGISTRY_URL = new URL('../tests/test-registry.json', import.meta.url);
export const loadRegistry = () => JSON.parse(readFileSync(REGISTRY_URL, 'utf8'));

const escapeRegExp = (text) => text.replace(/[.+^${}()|[\]\\]/g, '\\$&');
/** `**` matches across directories, `*` within one segment. A leading `**` + `/` also matches the root. */
export function globToRegExp(pattern) {
    const source = escapeRegExp(pattern)
        .replace(/\*\*\//g, '\u0001')
        .replace(/\*\*/g, '\u0002')
        .replace(/\*/g, '[^/]*')
        .replace(/\u0001/g, '(?:.*/)?')
        .replace(/\u0002/g, '.*');
    return new RegExp(`^${source}$`);
}
const matchesAny = (patterns, file) => patterns.some((pattern) => globToRegExp(pattern).test(file));

/** Transitive set of modules that depend on `moduleId` (their tests load its code). */
export function dependentsOf(registry, moduleId) {
    const found = new Set();
    const queue = [moduleId];
    while (queue.length) {
        const current = queue.shift();
        for (const candidate of registry.modules) {
            if (candidate.dependsOn.includes(current) && !found.has(candidate.id)) {
                found.add(candidate.id);
                queue.push(candidate.id);
            }
        }
    }
    return found;
}

/**
 * @param {object}   input
 * @param {object}   input.registry
 * @param {string[]} [input.changedFiles]  repo-relative POSIX paths
 * @param {string[]} [input.moduleIds]     explicit modules (same expansion as a changed source file)
 * @param {boolean}  [input.withIntegration] also run every integration test
 * @param {(path: string) => boolean} [input.fileExists]
 * @returns {{ tests: string[], fullSuite: boolean, reasons: string[], manual: string[], untestedImpacted: string[], unmapped: string[], notes: string[] }}
 */
export function selectTests({ registry, changedFiles = [], moduleIds = [], withIntegration = false, fileExists = () => true }) {
    const tests = new Set();
    const reasons = [],
        manual = [],
        unmapped = [],
        notes = [];
    const impactedModules = new Set();
    let fullSuite = false;

    const sourceOwner = new Map();
    for (const module of registry.modules) for (const source of module.sources) sourceOwner.set(source, module.id);
    const byId = new Map(registry.modules.map((module) => [module.id, module]));

    /* A source change also selects dependents because their test imports exercise the changed module transitively. */
    const addModule = (moduleId, why) => {
        impactedModules.add(moduleId);
        for (const dependent of dependentsOf(registry, moduleId)) impactedModules.add(dependent);
        reasons.push(`${why} -> module ${moduleId}`);
    };

    for (const id of moduleIds) {
        if (!byId.has(id)) unmapped.push(`unknown module "${id}"`);
        else addModule(id, `--module ${id}`);
    }

    for (const file of changedFiles) {
        if (file.endsWith('.test.mjs')) {
            if (fileExists(file)) {
                tests.add(file);
                reasons.push(`${file} changed -> runs itself`);
            } else notes.push(`${file} no longer exists (deleted test): nothing to run; update the registry.`);
            continue;
        }
        const rule = registry.changeRules.find((candidate) => matchesAny(candidate.match, file));
        if (rule) {
            if (rule.action === 'full') {
                fullSuite = true;
                reasons.push(`${file}: ${rule.reason}`);
            } else if (rule.action === 'tests') {
                rule.tests.forEach((test) => tests.add(test));
                reasons.push(`${file}: ${rule.reason}`);
            } else if (rule.action === 'manual') {
                manual.push(`${file}: ${rule.reason}`);
            }
            continue; // action "none" ends here
        }
        const owner = sourceOwner.get(file);
        if (owner) addModule(owner, file);
        else unmapped.push(file);
    }

    /* Modules without direct tests are reported unless a dependent test already covers their load path. */
    const untestedImpacted = [];
    for (const moduleId of impactedModules) {
        const module = byId.get(moduleId);
        if (module.tests.length) module.tests.forEach((test) => tests.add(test));
        else if (!module.coveredByDependents) untestedImpacted.push(moduleId);
    }

    // A changed source file whose whole impact has no unit test still gets the cheap build/manifest safety net.
    const hasSourceImpact = impactedModules.size > 0;
    const unitTestSelected = [...tests].some((test) => test.endsWith('.test.mjs') && test.startsWith('src/'));
    if (hasSourceImpact && !unitTestSelected) {
        registry.safetyNetTests.forEach((test) => tests.add(test));
        notes.push(
            'No unit test covers this change; added the build/manifest safety net only. Verify behaviour in a browser or with the e2e scripts.'
        );
    }
    if (withIntegration) registry.integrationTests.forEach((entry) => tests.add(entry.file));

    const missing = [...tests].filter((test) => !fileExists(test));
    if (missing.length) notes.push(`Selected tests missing on disk (fix the registry): ${missing.join(', ')}`);

    return {
        tests: fullSuite ? [] : [...tests].filter(fileExists).sort(),
        fullSuite,
        reasons,
        manual,
        untestedImpacted: untestedImpacted.sort(),
        unmapped,
        notes,
    };
}
