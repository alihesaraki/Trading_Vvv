import js from '@eslint/js';
import globals from 'globals';

/* Every file under src/ is an ES module (see scripts/manifest.mjs); the build bundles them into IIFEs and publishes their
   exports on globalThis. Modules still reach each other's names through that shared global scope, so `no-undef` stays off for
   src/ (a bare global is a runtime contract, not a typo); everything that can be judged per file is on. */
export default [
    { ignores: ['dist/**', 'node_modules/**', 'assets/**', '_pages/**', '_site/**'] },
    js.configs.recommended,
    {
        files: ['src/**/*.js'],
        languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...globals.browser } },
        rules: {
            'no-undef': 'off',
            'no-redeclare': 'error',
            'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_' }],
            'no-empty': ['error', { allowEmptyCatch: true }],
            'no-control-regex': 'off',
            eqeqeq: ['warn', 'smart'],
            'no-var': 'warn',
            'prefer-const': 'warn',
        },
    },
    {
        files: ['**/*.mjs', 'scripts/**/*.mjs', 'tests/**/*.mjs', 'src/**/*.test.mjs'],
        languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...globals.node } },
        rules: { 'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none' }], 'no-empty': ['error', { allowEmptyCatch: true }], 'no-control-regex': 'off' },
    },
    {
        files: ['**/*.cjs'],
        languageOptions: { ecmaVersion: 2023, sourceType: 'commonjs', globals: { ...globals.node, ...globals.browser } },
        rules: { 'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none' }], 'no-empty': ['error', { allowEmptyCatch: true }] },
    },
];
