/**
 * @file Tests for the entry point of the coverage measuring.
 */
import { expect, test, vi } from 'vitest';
import { INITIAL, parseRawGrammar, Registry } from 'vscode-textmate';

import { measureGrammar, startMeasuring, takeResults } from '../../grammar-coverage';
import { loadOnigLib } from '../../utils/onig-lib';

import { hideResults } from './helpers';

const SOURCE = 'scopeName: text.test\npatterns:\n  - match: a\n';

hideResults();

test('nothing changes without measuring', async () => {
    const onigLib = await loadOnigLib();
    const { source, wrapOnigLib } = measureGrammar('grammar.yaml', SOURCE);

    expect(source).toBe(SOURCE);
    expect(wrapOnigLib(onigLib)).toBe(onigLib);
});

test.each([
    ['not started', () => {}],
    ['started', startMeasuring],
])('there are no results yet if the measuring is %s', (_, prepare) => {
    prepare();

    expect(takeResults()).toEqual({ warnings: [] });
});

test('the results are separate after each test file', async () => {
    startMeasuring();

    const { source, wrapOnigLib } = measureGrammar('grammar.yaml', SOURCE);
    const registry = new Registry({
        onigLib: loadOnigLib().then(wrapOnigLib),
        loadGrammar: async () => parseRawGrammar(source, 'grammar.json'),
    });
    const grammar = (await registry.loadGrammar('text.test'))!;

    grammar.tokenizeLine('a', INITIAL);
    // The results do not change if Vitest starts the measuring again
    startMeasuring();
    grammar.tokenizeLine('aa', INITIAL);

    const first = takeResults();

    // Without isolation, Vitest can start the measuring only once for all test files
    grammar.tokenizeLine('a', INITIAL);

    const second = takeResults();
    const third = takeResults();

    expect([first, second].map(({ data }) => data && [data.path, Object.values(data.s)])).toEqual([
        ['grammar.yaml', [3]],
        ['grammar.yaml', [1]],
    ]);
    expect(third).toEqual({ warnings: [] });
});

test('the tests can have another copy of the module than the provider', async () => {
    startMeasuring();
    vi.resetModules();

    const copy = await import('../../grammar-coverage');

    expect(copy.startMeasuring).not.toBe(startMeasuring);
    expect(copy.measureGrammar('grammar.yaml', SOURCE).source).not.toBe(SOURCE);
});
