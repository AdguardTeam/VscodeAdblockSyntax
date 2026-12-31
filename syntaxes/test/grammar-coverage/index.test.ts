/**
 * @file Tests for the entry point of the coverage measuring.
 */
import { expect, test } from 'vitest';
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

test('the results are separate after each test file', async () => {
    startMeasuring();

    const { source, wrapOnigLib } = measureGrammar('grammar.yaml', SOURCE);
    const registry = new Registry({
        onigLib: loadOnigLib().then(wrapOnigLib),
        loadGrammar: async () => parseRawGrammar(source, 'grammar.json'),
    });
    const grammar = (await registry.loadGrammar('text.test'))!;
    const tokenize = (line: string): void => {
        // Vitest starts the measuring before every test file, also if the grammar is already loaded
        startMeasuring();
        grammar.tokenizeLine(line, INITIAL);
    };

    tokenize('a');
    tokenize('aa');

    const first = takeResults();

    tokenize('a');

    const second = takeResults();
    const third = takeResults();

    expect([first, second].map(({ data }) => data && [data.path, Object.values(data.s)])).toEqual([
        ['grammar.yaml', [3]],
        ['grammar.yaml', [1]],
    ]);
    expect(third).toEqual({ warnings: [] });
});
