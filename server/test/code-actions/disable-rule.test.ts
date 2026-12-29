import { describe, expect, it } from 'vitest';
import type { CodeAction, TextDocumentEdit } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';

import { createDisableAglintAction, createDisableRuleAction } from '../../src/code-actions/disable-rule';
import type { ServerContext } from '../../src/context/server-context';
import { createMockConnection } from '../helpers/mocks';

const context = { connection: createMockConnection() } as unknown as ServerContext;

/**
 * Apply a quick fix to a document.
 *
 * @param lines Lines of the document.
 * @param create Function that creates the quick fix.
 * @param lineBreak Line break between the lines.
 *
 * @returns Lines of the changed document.
 */
const applyAction = (
    lines: string[],
    create: (textDocument: TextDocument) => CodeAction,
    lineBreak = '\n',
): string[] => {
    const textDocument = TextDocument.create('file:///test.txt', 'adblock', 1, lines.join(lineBreak));
    const [change] = create(textDocument).edit!.documentChanges as TextDocumentEdit[];

    return TextDocument.applyEdits(textDocument, change!.edits as never[]).split(/\r?\n/);
};

/**
 * Disable the rule `a` for a line.
 *
 * @param lines Lines of the document.
 * @param line Line number (0-based).
 * @param lineBreak Line break between the lines.
 *
 * @returns Lines of the changed document.
 */
const disableRule = (lines: string[], line: number, lineBreak?: string): string[] => (
    applyAction(lines, (textDocument) => createDisableRuleAction(textDocument, line, 'a', context), lineBreak)
);

/**
 * Disable AGLint for a line.
 *
 * @param lines Lines of the document.
 * @param line Line number (0-based).
 *
 * @returns Lines of the changed document.
 */
const disableAglint = (lines: string[], line: number): string[] => (
    applyAction(lines, (textDocument) => createDisableAglintAction(textDocument, line, context))
);

describe('disable-rule', () => {
    describe('without hints', () => {
        it('should add a comment before the line', () => {
            expect(disableRule(['ad'], 0)).toEqual(['! aglint-disable-next-line a', 'ad']);
            expect(disableRule(['x', 'ad'], 1)).toEqual(['x', '! aglint-disable-next-line a', 'ad']);
            expect(disableAglint(['x', '##+js('], 1)).toEqual(['x', '! aglint-disable-next-line', '##+js(']);
        });

        it('should change the comment that is already before the line', () => {
            expect(disableRule(['! aglint-disable-next-line b', 'ad'], 1))
                .toEqual(['! aglint-disable-next-line b, a', 'ad']);
            expect(disableAglint(['! aglint-disable-next-line b', '##+js('], 1))
                .toEqual(['! aglint-disable-next-line', '##+js(']);
        });

        it('should add a comment before the hint if the problem is in the only hint', () => {
            expect(disableRule(['!+ UNKNOWN', 'ad'], 0)).toEqual(['! aglint-disable-next-line a', '!+ UNKNOWN', 'ad']);
        });

        it('should ignore the hint of another rule', () => {
            expect(disableRule(['!+ NOT_OPTIMIZED', 'x', 'ad'], 2))
                .toEqual(['!+ NOT_OPTIMIZED', 'x', '! aglint-disable-next-line a', 'ad']);
        });
    });

    describe('with hints', () => {
        it('should not separate a hint from its rule', () => {
            const lines = ['x', '!+ PLATFORM(windows)', 'ad', 'y'];

            expect(disableRule(lines, 2)).toEqual([
                'x', '! aglint-disable a', '!+ PLATFORM(windows)', 'ad', '! aglint-enable a', 'y',
            ]);
            expect(disableAglint(lines, 2)).toEqual([
                'x', '! aglint-disable', '!+ PLATFORM(windows)', 'ad', '! aglint-enable', 'y',
            ]);
        });

        it('should work at the start and at the end of the file', () => {
            expect(disableRule(['!+ NOT_OPTIMIZED', 'ad'], 1))
                .toEqual(['! aglint-disable a', '!+ NOT_OPTIMIZED', 'ad', '! aglint-enable a']);
        });

        it('should find several hints, also with empty lines', () => {
            expect(disableRule(['x', '', '!+ NOT_OPTIMIZED', '', '!+ PLATFORM(windows)', ' ', 'ad'], 6)).toEqual([
                'x', '', '! aglint-disable a', '!+ NOT_OPTIMIZED', '', '!+ PLATFORM(windows)', ' ', 'ad',
                '! aglint-enable a',
            ]);
        });

        it('should enable AGLint after the rule if the problem is in the second hint', () => {
            expect(disableRule(['!+ NOT_OPTIMIZED', '!+ UNKNOWN', '', 'ad', 'y'], 1)).toEqual([
                '! aglint-disable a', '!+ NOT_OPTIMIZED', '!+ UNKNOWN', '', 'ad', '! aglint-enable a', 'y',
            ]);
            expect(disableRule(['!+ NOT_OPTIMIZED', '!+ UNKNOWN'], 1))
                .toEqual(['! aglint-disable a', '!+ NOT_OPTIMIZED', '!+ UNKNOWN', '! aglint-enable a']);
        });

        it('should keep a comment for the next line directly before the hint', () => {
            expect(disableRule(['x', '! AGLINT-disable-next-line b', '!+ NOT_OPTIMIZED', 'ad'], 3)).toEqual([
                'x', '! aglint-disable a', '! AGLINT-disable-next-line b', '!+ NOT_OPTIMIZED', 'ad',
                '! aglint-enable a',
            ]);
            expect(disableRule(['! aglint "b": "off"', '!+ NOT_OPTIMIZED', 'ad'], 2)).toEqual([
                '! aglint "b": "off"', '! aglint-disable a', '!+ NOT_OPTIMIZED', 'ad', '! aglint-enable a',
            ]);
        });

        it('should work with CRLF line breaks', () => {
            expect(disableRule(['!+ NOT_OPTIMIZED', 'ad', 'y'], 1, '\r\n'))
                .toEqual(['! aglint-disable a', '!+ NOT_OPTIMIZED', 'ad', '! aglint-enable a', 'y']);
        });
    });
});
