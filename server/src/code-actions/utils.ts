/**
 * @file Shared utilities for code actions.
 */

import type { LinterFixCommand, LinterOffsetRange } from '@adguard/aglint/linter';
import type { ConfigCommentRule } from '@adguard/agtree';
import { ConfigCommentRuleParser } from '@adguard/agtree';
import {
    Position,
    Range,
    TextEdit,
    uinteger,
} from 'vscode-languageserver/node';
import type { TextDocument } from 'vscode-languageserver-textdocument';

import { EMPTY, LF } from '../common/constants';
import { getErrorMessage } from '../utils/error';

/**
 * Parse AGLint config comment rule in a tolerant way (does not throw on parsing error).
 *
 * @param rule Rule to parse.
 * @param logError Optional error logging function.
 *
 * @returns AGLint config comment rule node or null if parsing failed.
 */
export function parseConfigCommentTolerant(
    rule: string,
    logError?: (message: string) => void,
): ConfigCommentRule | null {
    try {
        return ConfigCommentRuleParser.parse(rule);
    } catch (error: unknown) {
        if (logError) {
            logError(`'${rule}' is not a valid AGLint config comment rule: ${getErrorMessage(error)}`);
        }
        return null;
    }
}

/**
 * Convert AGLint offset range to VSCode range.
 *
 * @param textDocument Text document.
 * @param range AGLint offset range.
 *
 * @returns VSCode range.
 */
export function convertAglintOffsetRangeToVscodeRange(
    textDocument: TextDocument,
    range: LinterOffsetRange,
): Range {
    const [startOffset, endOffset] = range;
    const start = textDocument.positionAt(startOffset);
    const end = textDocument.positionAt(endOffset);
    return Range.create(start, end);
}

/**
 * Convert AGLint fix to VSCode text edit.
 *
 * @param textDocument Text document.
 * @param fix AGLint fix.
 *
 * @returns VSCode text edit.
 */
export function convertAglintFixToVscodeTextEdit(textDocument: TextDocument, fix: LinterFixCommand): TextEdit {
    return TextEdit.replace(
        convertAglintOffsetRangeToVscodeRange(textDocument, fix.range),
        fix.text,
    );
}

/**
 * Get the text of a line without its line break.
 *
 * @param textDocument Text document.
 * @param line Line number (0-based).
 *
 * @returns Text of the line.
 */
export function getLineText(textDocument: TextDocument, line: number): string {
    return textDocument.getText(
        Range.create(
            Position.create(line, 0),
            // Note: we do not know the length of the line, so we use the max value
            Position.create(line, uinteger.MAX_VALUE),
        ),
    );
}

/**
 * Get previous line text from document.
 *
 * @param textDocument Text document.
 * @param line Line number (0-based).
 *
 * @returns Previous line text or undefined if line is 0.
 */
export function getPreviousLineText(textDocument: TextDocument, line: number): string | undefined {
    return line === 0 ? undefined : getLineText(textDocument, line - 1);
}

/**
 * Number of added and removed lines in one place, after which we do not look for the next unchanged line.
 * A changed line counts as one removed and one added line.
 * Fixes change, split or remove single rules, so the next unchanged line is usually very close.
 */
const MAX_CHANGED_LINES = 1000;

/**
 * Find the closest lines after a difference that are the same in both texts.
 *
 * @param oldLines Lines of the old text.
 * @param newLines Lines of the new text.
 * @param oldStart First different line of the old text.
 * @param newStart First different line of the new text.
 *
 * @returns Indexes of the same line in the old and in the new text. If there is no such line nearby,
 * the first lines of the common end of both texts.
 */
function findNextCommonLine(
    oldLines: string[],
    newLines: string[],
    oldStart: number,
    newStart: number,
): [number, number] {
    const maxDistance = Math.min(MAX_CHANGED_LINES, oldLines.length - oldStart + newLines.length - newStart);

    for (let distance = 1; distance <= maxDistance; distance += 1) {
        for (let removed = 0; removed <= distance; removed += 1) {
            const oldLine = oldStart + removed;
            const newLine = newStart + distance - removed;

            if (
                oldLine < oldLines.length
                && newLine < newLines.length
                && oldLines[oldLine] === newLines[newLine]
            ) {
                return [oldLine, newLine];
            }
        }
    }

    let oldEnd = oldLines.length;
    let newEnd = newLines.length;
    while (oldEnd > oldStart && newEnd > newStart && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
        oldEnd -= 1;
        newEnd -= 1;
    }

    return [oldEnd, newEnd];
}

/**
 * Get the length of a line without the CR of the CRLF line ending. The position after a CR cannot be edited.
 *
 * @param line Line without its LF.
 *
 * @returns Length of the line.
 */
function getLineLength(line: string): number {
    return line.replace(/\r$/, EMPTY).length;
}

/**
 * Create the text edits that change the text of the document to the new text. Unchanged lines are not edited,
 * so the editor keeps the cursor and the folded regions there. The only exception is if very many lines are different
 * in one place, see {@link MAX_CHANGED_LINES}, and the number of lines changes there or below it: then everything
 * from there up to the common end of both texts is replaced.
 *
 * @param textDocument Text document.
 * @param newText New text of the document.
 *
 * @returns Text edits, at least one for every place that is different.
 */
export function createTextEdits(textDocument: TextDocument, newText: string): TextEdit[] {
    const oldLines = textDocument.getText().split(LF);
    const newLines = newText.split(LF);
    const edits: TextEdit[] = [];

    /**
     * Replace the content of some lines. It keeps the ending of the last line.
     *
     * @param oldStart First line to replace.
     * @param oldEnd Line after the last line to replace.
     * @param lines New lines.
     */
    const replaceLines = (oldStart: number, oldEnd: number, lines: string[]): void => {
        edits.push(TextEdit.replace(
            Range.create(oldStart, 0, oldEnd - 1, getLineLength(oldLines[oldEnd - 1])),
            lines.join(LF).replace(/\r$/, EMPTY),
        ));
    };

    let oldStart = 0;
    let newStart = 0;

    while (oldStart < oldLines.length || newStart < newLines.length) {
        if (oldLines[oldStart] === newLines[newStart]) {
            oldStart += 1;
            newStart += 1;
            continue;
        }

        const [oldEnd, newEnd] = findNextCommonLine(oldLines, newLines, oldStart, newStart);
        const lines = newLines.slice(newStart, newEnd);

        if (oldEnd - oldStart === lines.length) {
            // The same number of lines is changed, so edit them one by one
            for (let i = 0; i < lines.length; i += 1) {
                if (lines[i] !== oldLines[oldStart + i]) {
                    replaceLines(oldStart + i, oldStart + i + 1, [lines[i]]);
                }
            }
        } else if (oldStart < oldEnd && lines.length > 0) {
            replaceLines(oldStart, oldEnd, lines);
        } else if (oldEnd < oldLines.length) {
            // Whole lines are only added or only removed
            edits.push(TextEdit.replace(
                Range.create(oldStart, 0, oldEnd, 0),
                lines.map((line) => `${line}${LF}`).join(EMPTY),
            ));
        } else {
            // The last line has no line ending, so add or remove the one before the lines
            edits.push(TextEdit.replace(
                Range.create(
                    oldStart - 1,
                    getLineLength(oldLines[oldStart - 1]),
                    oldEnd - 1,
                    getLineLength(oldLines[oldEnd - 1]),
                ),
                lines.map((line) => `${LF}${line}`).join(EMPTY),
            ));
        }

        oldStart = oldEnd;
        newStart = newEnd;
    }

    return edits;
}
