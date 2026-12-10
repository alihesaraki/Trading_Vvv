import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/* core.js has DOM side effects on import, so evaluate only its self-contained formatting block. */
const source = readFileSync(new URL('./core.js', import.meta.url), 'utf8');
const block = source.slice(source.indexOf('const groupThousands'), source.indexOf('export const FLAG')).replaceAll('export ', '');
const { fmtList } = new Function(`${block}; return { fmtList };`)();

test('watchlist prices use fewer decimals as the price grows', () => {
    const cases = [
        ['97123.46', 2, '97,123.5'], ['3456.789', 3, '3,456.8'], ['612.3456', 4, '612.35'],
        ['23.45678', 5, '23.457'], ['2.34567', 5, '2.346'], ['0.123456', 6, '0.1235'],
        ['0.00001234567', 8, '0.00001235'],
    ];
    for (const [p, dec, expected] of cases) assert.equal(fmtList({ p, dec }), expected);
});

test('watchlist prices never exceed the exchange precision and handle a missing price', () => {
    assert.equal(fmtList({ p: '97123', dec: 0 }), '97,123');
    assert.equal(fmtList({ p: '0.012', dec: 3 }), '0.012');
    assert.equal(fmtList({ p: null, dec: 2 }), '–');
});
