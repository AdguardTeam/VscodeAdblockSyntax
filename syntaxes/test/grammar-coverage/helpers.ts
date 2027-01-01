/**
 * @file Common functions for the tests of the grammar coverage.
 */
import { afterEach, beforeEach } from 'vitest';

import { type GrammarCoverage, store } from '../../grammar-coverage';
import { type Location } from '../../grammar-coverage/grammar-model';

/**
 * Creates a function that cuts a part out of a text.
 *
 * @param source Whole text.
 *
 * @returns Function that gives the part at a place in one line, without the indentation.
 */
export const createCutter = (source: string) => ({ start, end }: Location): string => {
    const lines = source.split('\n').slice(start.line - 1, end.line);

    lines[lines.length - 1] = lines[lines.length - 1].slice(0, end.column + 1);
    lines[0] = lines[0].slice(start.column);

    return lines.map((line) => line.trim()).join(' ');
};

/**
 * Hides the results of the measuring from the tests of a file. The coverage of these tests can also be measured, and
 * then they would change their own results.
 */
export const hideResults = (): void => {
    let results: GrammarCoverage | undefined;

    beforeEach(() => {
        results = store.grammarCoverage;
        store.grammarCoverage = undefined;
    });

    afterEach(() => {
        store.grammarCoverage = results;
    });
};
