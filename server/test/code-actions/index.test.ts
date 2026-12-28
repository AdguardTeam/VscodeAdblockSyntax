/* eslint-disable @typescript-eslint/no-restricted-imports */
/**
 * @file Tests for the quick fixes of the diagnostics.
 */

import * as linter from '@adguard/aglint/linter';
import {
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';

import { handleCodeAction } from '../../src/code-actions';
import { createMockServerContext } from '../helpers';

const URI = 'file:///test/workspace/filter.txt';

/**
 * Creates a diagnostic in the first line.
 *
 * @param code Code of the diagnostic.
 * @param data Data of the diagnostic.
 *
 * @returns Diagnostic.
 */
const createDiagnostic = (code?: string, data?: unknown) => ({
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
    message: 'Test problem',
    code,
    data,
});

/**
 * Requests the quick fixes of the given diagnostics.
 *
 * @param diagnostics Diagnostics.
 * @param config Resolved config of the document.
 *
 * @returns Titles of the quick fixes, and the mock function that returns the config.
 */
const getQuickFixes = async (diagnostics: unknown[], config = {}) => {
    const document = TextDocument.create(URI, 'adblock', 1, '||example.com^');
    const getResolvedConfig = vi.fn(async () => config);
    const context = createMockServerContext({
        documents: { get: () => document } as any,
        aglintContext: { aglint: { linter }, linterTree: { getResolvedConfig } } as any,
    });
    const actions = await handleCodeAction({ textDocument: { uri: URI }, context: { diagnostics } } as any, context);

    return { titles: actions?.map(({ title }) => title), getResolvedConfig };
};

describe('quick fixes', () => {
    const fixable = createDiagnostic('test-rule', { fix: { range: [0, 1], text: '' } });
    const parsingError = createDiagnostic();

    it('should offer to disable the problems with a comment', async () => {
        const { titles } = await getQuickFixes([fixable, parsingError]);

        expect(titles).toEqual([
            "Fix AGLint rule 'test-rule'",
            "Disable AGLint rule 'test-rule' for this line",
            'Disable AGLint for this line',
            expect.stringMatching(/^Remove/),
            'Fix all auto-fixable problems',
        ]);
    });

    it('should not offer comments if the config does not allow them', async () => {
        const { titles } = await getQuickFixes([fixable, parsingError], { allowInlineConfig: false });

        expect(titles).toEqual([
            "Fix AGLint rule 'test-rule'",
            expect.stringMatching(/^Remove/),
            'Fix all auto-fixable problems',
        ]);
    });

    it('should not offer another comment for an unused disable comment', async () => {
        const { titles } = await getQuickFixes([createDiagnostic('unused-disable-directive')]);

        expect(titles).toEqual([]);
    });

    it('should not read the config if there are no problems', async () => {
        const { titles, getResolvedConfig } = await getQuickFixes([]);

        expect(titles).toEqual([]);
        expect(getResolvedConfig).not.toHaveBeenCalled();
    });
});
