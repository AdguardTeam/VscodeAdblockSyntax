// The names of the comments come from the real AGLint
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import { LinterConfigCommentType } from '@adguard/aglint/linter';
import { describe, expect, it } from 'vitest';
import {
    type CodeAction,
    Range,
    type TextDocumentEdit,
    TextEdit,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';

import {
    createDisableAglintAction,
    createDisableRuleAction,
    createRemoveRuleAction,
} from '../../src/code-actions/disable-rule';
import { createMockServerContext } from '../helpers/mocks';

const context = createMockServerContext({
    aglintContext: { aglint: { linter: { LinterConfigCommentType } } } as any,
});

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

/**
 * Remove the rule in a line.
 *
 * @param lines Lines of the document.
 * @param line Line number (0-based).
 *
 * @returns Lines of the changed document.
 */
const removeRule = (lines: string[], line: number): string[] => (
    applyAction(lines, (textDocument) => createRemoveRuleAction(textDocument, line))
);

describe('disable-rule', () => {
    it('should create the same comments if AGLint is not loaded', () => {
        const lines = ['! aglint-disable b', '! aglint-disable-next-line c', '!+ NOT_OPTIMIZED', '##+js(', 'ad'];
        const notLoaded = createMockServerContext();

        for (let line = 0; line < lines.length; line += 1) {
            expect(applyAction(lines, (textDocument) => createDisableAglintAction(textDocument, line, notLoaded)))
                .toEqual(disableAglint(lines, line));
            expect(applyAction(lines, (textDocument) => createDisableRuleAction(textDocument, line, 'a', notLoaded)))
                .toEqual(disableRule(lines, line));
        }
    });

    it('should create quick fixes for the current version of the document', () => {
        const textDocument = TextDocument.create('file:///test.txt', 'adblock', 3, 'x\nad\ny');

        expect(createRemoveRuleAction(textDocument, 1)).toEqual({
            title: 'Remove this rule',
            kind: 'quickfix',
            edit: {
                documentChanges: [{
                    textDocument: { uri: 'file:///test.txt', version: 3 },
                    edits: [TextEdit.del(Range.create(1, 0, 2, 0))],
                }],
            },
        });
        expect(createDisableAglintAction(textDocument, 1, context))
            .toMatchObject({ title: 'Disable AGLint for this line', kind: 'quickfix' });
        expect(createDisableRuleAction(textDocument, 1, 'a', context))
            .toMatchObject({ title: "Disable AGLint rule 'a' for this line", kind: 'quickfix' });
    });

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

        it('should change the comment if its name is not in lower case', () => {
            // The betas of AGLint only know the name in lower case
            expect(disableRule(['! AGLINT-disable-next-line b', 'ad'], 1))
                .toEqual(['! aglint-disable-next-line b, a', 'ad']);
            expect(disableAglint(['! AGLINT-disable-next-line b', '##+js('], 1))
                .toEqual(['! aglint-disable-next-line', '##+js(']);
        });

        it('should only change the spelling if the comment already disables the rule', () => {
            expect(disableRule(['! AGLINT-disable-next-line b, a', 'ad'], 1))
                .toEqual(['! aglint-disable-next-line b, a', 'ad']);
            // Without rule codes, the comment is for all rules
            expect(disableRule(['! AGLINT-disable-next-line', 'ad'], 1)).toEqual(['! aglint-disable-next-line', 'ad']);
            expect(disableAglint(['! AGLINT-disable-next-line', '##+js('], 1))
                .toEqual(['! aglint-disable-next-line', '##+js(']);
        });

        it('should remove the space before the comment', () => {
            // AGLint ignores the comment with the space
            expect(disableRule([' ! aglint-disable-next-line b', 'ad'], 1))
                .toEqual(['! aglint-disable-next-line b, a', 'ad']);
        });

        it('should keep the description of the comment', () => {
            expect(disableRule(['! aglint-disable-next-line b -- text', 'ad'], 1))
                .toEqual(['! aglint-disable-next-line b, a -- text', 'ad']);
        });

        it('should not change other comments before the line', () => {
            expect(disableRule(['! aglint-disable b', 'ad'], 1))
                .toEqual(['! aglint-disable b', '! aglint-disable-next-line a', 'ad']);
            expect(disableRule(['', 'ad'], 1)).toEqual(['', '! aglint-disable-next-line a', 'ad']);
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
        });

        it('should enable AGLint after the last hint if there is no rule after it', () => {
            const expected = ['! aglint-disable a', '!+ NOT_OPTIMIZED', '!+ UNKNOWN', '! aglint-enable a'];

            expect(disableRule(['!+ NOT_OPTIMIZED', '!+ UNKNOWN'], 1)).toEqual(expected);
            expect(disableRule(['!+ NOT_OPTIMIZED', '!+ UNKNOWN', ''], 1)).toEqual([...expected, '']);
            expect(disableRule(['!+ NOT_OPTIMIZED', '!+ UNKNOWN', '', ' ', ''], 1)).toEqual([...expected, '', ' ', '']);
            // The problem is not in the last hint
            expect(disableRule(['!+ NOT_OPTIMIZED', '!+ UNKNOWN', '!+ PLATFORM(windows)'], 1)).toEqual([
                '! aglint-disable a', '!+ NOT_OPTIMIZED', '!+ UNKNOWN', '!+ PLATFORM(windows)', '! aglint-enable a',
            ]);
        });

        it('should not separate a comment for the next line from its rule', () => {
            expect(disableRule(['!+ NOT_OPTIMIZED', '!+ UNKNOWN', '! aglint-disable-next-line b', 'ad'], 1)).toEqual([
                '! aglint-disable a', '!+ NOT_OPTIMIZED', '!+ UNKNOWN', '! aglint-enable a',
                '! aglint-disable-next-line b', 'ad',
            ]);
        });

        it('should disable the rules again that the list disabled before', () => {
            expect(disableAglint(['! aglint-disable b', 'x', '!+ NOT_OPTIMIZED', '##+js(', 'y'], 3)).toEqual([
                '! aglint-disable b', 'x', '! aglint-disable', '!+ NOT_OPTIMIZED', '##+js(', '! aglint-enable',
                '! aglint-disable b', 'y',
            ]);
            expect(disableAglint([
                '! aglint-disable b, c', '# aglint-disable d -- text', '! aglint-enable c',
                '!+ NOT_OPTIMIZED', '##+js(',
            ], 4).slice(-2)).toEqual(['! aglint-enable', '! aglint-disable b, d']);
        });

        it('should keep the spelling of the comments that disabled the rules before', () => {
            const rule = ['!+ NOT_OPTIMIZED', '##+js('];

            // The betas of AGLint ignore names that are not in lower case, so they still report problems of these rules
            expect(disableAglint(['! AGLINT-disable b', ...rule], 2).slice(-2))
                .toEqual(['! aglint-enable', '! AGLINT-disable b']);
            expect(disableAglint(['! aglint-disable b', '! AGLINT-disable c, d', '! aglint-disable e', ...rule], 4)
                .slice(-3)).toEqual(['! aglint-enable', '! aglint-disable b, e', '! AGLINT-disable c, d']);
            // The betas disable the rule if one of the comments is in lower case
            [
                ['! aglint-disable b', '! AGLINT-disable b'],
                ['! AGLINT-disable b', '! aglint-disable b'],
            ].forEach((lines) => {
                expect(disableAglint([...lines, ...rule], 3).slice(-2))
                    .toEqual(['! aglint-enable', '! aglint-disable b']);
            });
        });

        it('should not disable other rules after the comments', () => {
            const rule = ['!+ NOT_OPTIMIZED', '##+js('];

            [
                // Enabled again
                ['! aglint-disable b', '! aglint-enable b'],
                ['! aglint-disable b', '! aglint-enable'],
                ['! aglint-disable b', '! AGLINT-enable b'],
                // Not disabled for the rest of the list
                ['! aglint-disable-next-line b', 'x'],
                ['! aglint "b": "off"'],
                // AGLint ignores comments with a space before them
                [' ! aglint-disable b'],
                [],
            ].forEach((lines) => {
                expect(disableAglint([...lines, ...rule, '! aglint-disable c'], lines.length + 1)).toEqual([
                    ...lines, '! aglint-disable', ...rule, '! aglint-enable', '! aglint-disable c',
                ]);
            });
            // The comment for one rule does not enable the others
            expect(disableRule(['! aglint-disable b', '!+ NOT_OPTIMIZED', 'ad'], 2))
                .toEqual(['! aglint-disable b', '! aglint-disable a', '!+ NOT_OPTIMIZED', 'ad', '! aglint-enable a']);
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

        it('should remove the hints with the rule', () => {
            // Otherwise the hints would apply to the next rule
            expect(removeRule(['!+ PLATFORM(windows)', '##+js(', 'example.org'], 1)).toEqual(['example.org']);
            expect(removeRule(['x', '!+ NOT_OPTIMIZED', '', '!+ PLATFORM(windows)', '##+js(', 'y'], 4))
                .toEqual(['x', 'y']);
        });

        it('should only remove the hint if the problem is in a hint', () => {
            expect(removeRule(['!+ NOT_OPTIMIZED', '!+ PLATFORM(', 'ad'], 1)).toEqual(['!+ NOT_OPTIMIZED', 'ad']);
        });

        it('should work with CRLF line breaks', () => {
            expect(disableRule(['!+ NOT_OPTIMIZED', 'ad', 'y'], 1, '\r\n'))
                .toEqual(['! aglint-disable a', '!+ NOT_OPTIMIZED', 'ad', '! aglint-enable a', 'y']);
        });
    });
});
