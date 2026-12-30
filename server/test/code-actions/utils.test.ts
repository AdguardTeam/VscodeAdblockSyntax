/**
 * @file Tests for code action utilities.
 */

import { describe, expect, it } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';

import {
    convertAglintFixToVscodeTextEdit,
    convertAglintOffsetRangeToVscodeRange,
    createTextEdits,
    getLineText,
    getPreviousLineText,
    parseConfigCommentTolerant,
} from '../../src/code-actions/utils';

describe('parseConfigCommentTolerant', () => {
    it('should parse valid config comment rules', () => {
        const result = parseConfigCommentTolerant('! aglint-disable-next-line');
        expect(result).not.toBeNull();
    });

    it('should parse config comment with specific rules', () => {
        const result = parseConfigCommentTolerant('! aglint-disable-next-line rule-name');
        expect(result).not.toBeNull();
    });

    it('should return null for invalid config comments', () => {
        const result = parseConfigCommentTolerant('invalid-rule-format!!!');
        expect(result).toBeNull();
    });

    it('should handle parsing without throwing errors', () => {
        // The parser is tolerant and returns null instead of throwing
        // Test that various invalid inputs don't throw
        expect(() => {
            parseConfigCommentTolerant('invalid!!!');
        }).not.toThrow();

        expect(() => {
            parseConfigCommentTolerant('! aglint-enable-[invalid');
        }).not.toThrow();

        expect(() => {
            parseConfigCommentTolerant('');
        }).not.toThrow();
    });
});

describe('convertAglintOffsetRangeToVscodeRange', () => {
    it('should convert offset range to VSCode range', () => {
        const content = 'hello world\nfoo bar';
        const document = TextDocument.create('file:///test.txt', 'text', 1, content);

        // Range from index 6 to 11 ("world")
        const offsetRange: [number, number] = [6, 11];
        const range = convertAglintOffsetRangeToVscodeRange(document, offsetRange);

        expect(range.start.line).toBe(0);
        expect(range.start.character).toBe(6);
        expect(range.end.line).toBe(0);
        expect(range.end.character).toBe(11);
    });

    it('should handle multi-line ranges', () => {
        const content = 'line1\nline2\nline3';
        const document = TextDocument.create('file:///test.txt', 'text', 1, content);

        // Range from start of line2 to end of line2 (index 6 to 11)
        const offsetRange: [number, number] = [6, 11];
        const range = convertAglintOffsetRangeToVscodeRange(document, offsetRange);

        expect(range.start.line).toBe(1);
        expect(range.start.character).toBe(0);
        expect(range.end.line).toBe(1);
        expect(range.end.character).toBe(5);
    });

    it('should handle zero-length ranges (insertion points)', () => {
        const content = 'hello';
        const document = TextDocument.create('file:///test.txt', 'text', 1, content);

        const offsetRange: [number, number] = [2, 2];
        const range = convertAglintOffsetRangeToVscodeRange(document, offsetRange);

        expect(range.start.line).toBe(0);
        expect(range.start.character).toBe(2);
        expect(range.end.line).toBe(0);
        expect(range.end.character).toBe(2);
    });

    it('should handle ranges at the start of document', () => {
        const content = 'hello world';
        const document = TextDocument.create('file:///test.txt', 'text', 1, content);

        const offsetRange: [number, number] = [0, 5];
        const range = convertAglintOffsetRangeToVscodeRange(document, offsetRange);

        expect(range.start.line).toBe(0);
        expect(range.start.character).toBe(0);
        expect(range.end.line).toBe(0);
        expect(range.end.character).toBe(5);
    });

    it('should handle ranges at the end of document', () => {
        const content = 'hello';
        const document = TextDocument.create('file:///test.txt', 'text', 1, content);

        const offsetRange: [number, number] = [0, 5];
        const range = convertAglintOffsetRangeToVscodeRange(document, offsetRange);

        expect(range.start.line).toBe(0);
        expect(range.start.character).toBe(0);
        expect(range.end.line).toBe(0);
        expect(range.end.character).toBe(5);
    });
});

describe('convertAglintFixToVscodeTextEdit', () => {
    it('should convert AGLint fix to VSCode text edit', () => {
        const content = 'hello world';
        const document = TextDocument.create('file:///test.txt', 'text', 1, content);

        const fix = {
            range: [6, 11] as [number, number],
            text: 'universe',
        };

        const textEdit = convertAglintFixToVscodeTextEdit(document, fix);

        expect(textEdit.range.start.line).toBe(0);
        expect(textEdit.range.start.character).toBe(6);
        expect(textEdit.range.end.line).toBe(0);
        expect(textEdit.range.end.character).toBe(11);
        expect(textEdit.newText).toBe('universe');
    });

    it('should handle deletion (empty replacement text)', () => {
        const content = 'hello world';
        const document = TextDocument.create('file:///test.txt', 'text', 1, content);

        const fix = {
            range: [5, 11] as [number, number],
            text: '',
        };

        const textEdit = convertAglintFixToVscodeTextEdit(document, fix);

        expect(textEdit.newText).toBe('');
    });

    it('should handle insertion (zero-length range)', () => {
        const content = 'hello';
        const document = TextDocument.create('file:///test.txt', 'text', 1, content);

        const fix = {
            range: [5, 5] as [number, number],
            text: ' world',
        };

        const textEdit = convertAglintFixToVscodeTextEdit(document, fix);

        expect(textEdit.range.start.character).toBe(5);
        expect(textEdit.range.end.character).toBe(5);
        expect(textEdit.newText).toBe(' world');
    });

    it('should handle multi-line replacements', () => {
        const content = 'line1\nline2';
        const document = TextDocument.create('file:///test.txt', 'text', 1, content);

        const fix = {
            range: [0, 5] as [number, number],
            text: 'first line',
        };

        const textEdit = convertAglintFixToVscodeTextEdit(document, fix);

        expect(textEdit.newText).toBe('first line');
    });
});

describe('getLineText', () => {
    it('should return the text of a line without its line break', () => {
        const document = TextDocument.create('file:///test.txt', 'text', 1, 'line 0\r\n\n\tline 2 ');

        expect([0, 1, 2].map((line) => getLineText(document, line))).toEqual(['line 0', '', '\tline 2 ']);
    });
});

describe('getPreviousLineText', () => {
    it('should return previous line text', () => {
        const content = 'line 0\nline 1\nline 2';
        const document = TextDocument.create('file:///test.txt', 'text', 1, content);

        const previousLine = getPreviousLineText(document, 1);

        expect(previousLine).toBe('line 0');
    });

    it('should return undefined for line 0', () => {
        const content = 'line 0\nline 1';
        const document = TextDocument.create('file:///test.txt', 'text', 1, content);

        const previousLine = getPreviousLineText(document, 0);

        expect(previousLine).toBeUndefined();
    });

    it('should handle empty previous lines', () => {
        const content = '\nline 1';
        const document = TextDocument.create('file:///test.txt', 'text', 1, content);

        const previousLine = getPreviousLineText(document, 1);

        expect(previousLine).toBe('');
    });

    it('should get previous line for line 2', () => {
        const content = 'line 0\nline 1\nline 2';
        const document = TextDocument.create('file:///test.txt', 'text', 1, content);

        const previousLine = getPreviousLineText(document, 2);

        expect(previousLine).toBe('line 1');
    });

    it('should handle long lines correctly', () => {
        const longLine = 'a'.repeat(1000);
        const content = `${longLine}\nline 1`;
        const document = TextDocument.create('file:///test.txt', 'text', 1, content);

        const previousLine = getPreviousLineText(document, 1);

        expect(previousLine).toBe(longLine);
    });

    it('should handle lines with special characters', () => {
        const content = 'line with $pecial ch@racters!\nnext line';
        const document = TextDocument.create('file:///test.txt', 'text', 1, content);

        const previousLine = getPreviousLineText(document, 1);

        expect(previousLine).toBe('line with $pecial ch@racters!');
    });

    it('should handle lines with tabs and spaces', () => {
        const content = '\t\tindented line\nnext line';
        const document = TextDocument.create('file:///test.txt', 'text', 1, content);

        const previousLine = getPreviousLineText(document, 1);

        expect(previousLine).toBe('\t\tindented line');
    });
});

describe('createTextEdits', () => {
    it.each([
        ['nothing', 'a\nb\nc', 'a\nb\nc', 0],
        ['some lines', 'a\nb\nc\nd', 'x\nb\ny\nd', 2],
        ['lines with CRLF', 'a\r\nb\r\nc', 'x\r\nb\r\ny', 2],
        ['a removed line', 'a\nb\nc', 'a\nc', 1],
        ['a removed line with CRLF', 'a\r\nb\r\nc', 'a\r\nc', 1],
        ['a removed first line', 'a\nb', 'b', 1],
        ['a removed last line', 'a\nb', 'a', 1],
        ['a removed final newline', 'a\n', 'a', 1],
        ['an added line', 'a\nb', 'a\nx\nb', 1],
        ['an added last line', 'a\nb', 'a\nb\nc', 1],
        ['a repeated line', 'a\na\na', 'a\na', 1],
        ['everything', 'a\nb', '', 1],
        ['an empty document', '', 'a\nb', 1],
    ])('should create the edits for %s', (_, oldText, newText, expectedCount) => {
        const document = TextDocument.create('file:///test.txt', 'adblock', 1, oldText);

        const edits = createTextEdits(document, newText);

        expect(edits).toHaveLength(expectedCount);
        expect(TextDocument.applyEdits(document, edits)).toBe(newText);
    });

    it('should only edit the changed lines', () => {
        const document = TextDocument.create('file:///test.txt', 'adblock', 1, 'aa\r\nbb\r\ncc');

        expect(createTextEdits(document, 'aa\r\nx\r\ncc')).toEqual([
            { range: { start: { line: 1, character: 0 }, end: { line: 1, character: 2 } }, newText: 'x' },
        ]);
    });

    it('should not edit the lines between two places where the number of lines changes', () => {
        const rules = Array.from({ length: 1000 }, (_, i) => `||example${i}.com^`);
        const oldText = ['example.com##.a, .b', ...rules, 'example.org##.c, .d'].join('\n');
        const newText = ['example.com##.a', 'example.com##.b', ...rules, 'example.org##.c', 'example.org##.d']
            .join('\n');
        const document = TextDocument.create('file:///test.txt', 'adblock', 1, oldText);

        const edits = createTextEdits(document, newText);

        expect(edits.map(({ range }) => [range.start.line, range.end.line])).toEqual([[0, 0], [1001, 1001]]);
        expect(TextDocument.applyEdits(document, edits)).toBe(newText);
    });

    it('should not edit the first line if the last one is removed', () => {
        const document = TextDocument.create('file:///test.txt', 'adblock', 1, 'a\nb');

        expect(createTextEdits(document, 'a')).toEqual([
            { range: { start: { line: 0, character: 1 }, end: { line: 1, character: 1 } }, newText: '' },
        ]);
    });

    describe('with many changed lines in one place', () => {
        const SPLIT_RULE = 'example.com##.a, .b';
        const RULES = Array.from({ length: 2000 }, (_, i) => `||example${i}.com^`);

        /**
         * Create the edits between two texts, and check that they result in the new text.
         *
         * @param oldLines Lines of the old text.
         * @param newLines Lines of the new text.
         *
         * @returns First and last edited line of every edit, and the number of lines in the new text of the edit.
         */
        const getEditedLines = (oldLines: string[], newLines: string[]): number[][] => {
            const document = TextDocument.create('file:///test.txt', 'adblock', 1, oldLines.join('\n'));
            const edits = createTextEdits(document, newLines.join('\n'));

            expect(TextDocument.applyEdits(document, edits)).toBe(newLines.join('\n'));

            return edits.map(({ range, newText }) => [
                range.start.line,
                range.end.line,
                newText.split('\n').length,
            ]);
        };

        /**
         * Change some of the rules.
         *
         * @param isChanged Function that tells from the index of a rule if it is changed.
         *
         * @returns Rules with the changes.
         */
        const changeRules = (isChanged: (index: number) => boolean): string[] => {
            return RULES.map((rule, i) => (isChanged(i) ? `${rule}$third-party` : rule));
        };

        it.each([
            [2],
            [500],
        ])('should edit %i changed lines one by one, and not the lines below them', (count) => {
            const oldLines = [...RULES, SPLIT_RULE, 'last'];
            const newLines = [...changeRules((i) => i < count), 'example.com##.a', 'example.com##.b', 'last'];

            expect(getEditedLines(oldLines, newLines)).toEqual([
                ...Array.from({ length: count }, (_, i) => [i, i, 1]),
                [RULES.length, RULES.length, 2],
            ]);
        });

        it('should only replace the lines up to the last change if too many lines are changed', () => {
            const oldLines = ['first', ...RULES, SPLIT_RULE, ...RULES];
            const newLines = [
                'first',
                ...changeRules((i) => i < 501),
                'example.com##.a',
                'example.com##.b',
                ...RULES,
            ];

            expect(getEditedLines(oldLines, newLines)).toEqual([[1, RULES.length + 1, RULES.length + 2]]);
        });

        it('should not edit the lines around too many added or removed lines', () => {
            const short = ['a', 'b', 'c'];
            const long = ['a', ...RULES, 'b', 'c'];

            // The line endings of the added and the removed lines belong to the edits
            expect(getEditedLines(short, long)).toEqual([[1, 1, RULES.length + 1]]);
            expect(getEditedLines(long, short)).toEqual([[1, RULES.length + 1, 1]]);
        });

        it('should not edit the unchanged lines between too many changed lines if no line is added or removed', () => {
            const isChanged = (i: number) => i < 1500 && i !== 700;

            expect(getEditedLines(RULES, changeRules(isChanged))).toEqual(
                RULES.flatMap((_, i) => (isChanged(i) ? [[i, i, 1]] : [])),
            );
        });
    });

    it('should always create edits that result in the new text', () => {
        // Every text with at most 4 lines that are 'a', 'b' or empty
        const texts = [['a'], ['b'], ['']];
        for (let i = 0; i < texts.length; i += 1) {
            if (texts[i].length < 4) {
                texts.push(...['a', 'b', ''].map((line) => [...texts[i], line]));
            }
        }

        const failures = ['\n', '\r\n'].flatMap((lineEnding) => texts.flatMap((oldLines) => {
            const document = TextDocument.create('file:///test.txt', 'adblock', 1, oldLines.join(lineEnding));

            return texts
                .map((newLines) => newLines.join(lineEnding))
                .filter((newText) => TextDocument.applyEdits(document, createTextEdits(document, newText)) !== newText)
                .map((newText) => [document.getText(), newText]);
        }));

        expect(failures).toEqual([]);
    });
});
