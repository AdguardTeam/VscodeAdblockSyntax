/**
 * @file Finds the branches of a regex that are a part of a match.
 *
 * The instrumented copy of the regex searches from the same position, if it is possible, without the line break that
 * `vscode-textmate` adds to the text. If it finds the same match as the original regex, then its empty groups show the
 * branches.
 */

import {
    type IOnigCaptureIndex,
    type IOnigLib,
    type OnigScanner,
    type OnigString,
} from 'vscode-textmate';

import { type Branch, type InstrumentedRegex, instrumentRegex } from './regex-instrument';

/**
 * Successful search of a regex.
 */
export interface RegexSearch {
    /**
     * Text of the regex.
     */
    pattern: string;

    /**
     * Text where the regex was searched.
     */
    text: OnigString;

    /**
     * Beginning of the search in the text.
     */
    startPosition: number;

    /**
     * Options of the search.
     */
    options: number;

    /**
     * Places of the capture groups, the first one is the whole match.
     */
    groups: IOnigCaptureIndex[];
}

/**
 * Finds the branches of a match.
 *
 * @throws If the instrumented copy cannot be created, or it finds another match.
 */
export type BranchFinder = (search: RegexSearch) => Branch[];

/**
 * Instrumented copy of a regex that is ready to use.
 */
interface RegexCopy extends InstrumentedRegex {
    /**
     * Scanner that contains only this copy.
     */
    scanner: OnigScanner;
}

/**
 * Text of `vscode-oniguruma`. The engine works with the bytes of the UTF-8 text.
 */
interface EngineText extends OnigString {
    /**
     * Converts the positions of the engine.
     *
     * @param offset Number of the byte in the UTF-8 text.
     *
     * @returns Number of the character in the text.
     */
    convertUtf8OffsetToUtf16(offset: number): number;
}

/**
 * Position of a group in the engine if the group is not a part of the match.
 */
const NOT_MATCHED = 0xFFFFFFFF;

/**
 * Parts of a regex that do not match a line break, although they can contain `\n`: the other escapes, e.g. the `\\` of
 * `\\n`, and the negated character classes, e.g. `[^\n]`.
 */
const NO_LINE_BREAK_PATTERN = /\\[^n]|\[\^(?:\\[^]|[^\\\]])*\]/g;

/**
 * Finds the end of the tested text. `vscode-textmate` adds a line break to each line, but it is not a part of the text
 * that the test tokenizes.
 *
 * @param text Text that `vscode-textmate` gives to the engine.
 *
 * @returns Position after the last character of the tested text.
 */
export const getTextEnd = (text: OnigString): number => text.content.length - Number(text.content.endsWith('\n'));

/**
 * Searches the instrumented copy of the regex.
 *
 * @param copy Instrumented copy.
 * @param search Search of the original regex.
 * @param text Text for the copy. It can be shorter than the text of the original search.
 *
 * @returns Branches of the match, or undefined if the match is different.
 */
const searchCopy = (copy: RegexCopy, search: RegexSearch, text: EngineText): Branch[] | undefined => {
    const { groups, startPosition, options } = search;
    const { length } = text.content;
    // If the text has non-ASCII characters, then the conversion replaces `NOT_MATCHED` with the end of the text. The
    // empty groups can be there too, so this text returns the positions without the conversion.
    const rawText = Object.create(text, { convertUtf8OffsetToUtf16: { value: (offset: number) => offset } });
    const copyGroups = copy.scanner.findNextMatchSync(rawText, startPosition, options)?.captureIndices;

    const isSame = copyGroups && groups.every(({ start, end }, index) => {
        const group = copyGroups[copy.groupNumbers[index]];

        // What the original regex found after the end of the text is the same as nothing
        return [[start, group.start], [end, group.end]].every(([position, offset]) => (
            Math.min(position, length) === Math.min(text.convertUtf8OffsetToUtf16(offset), length)
        ));
    });

    if (!isSame) {
        return undefined;
    }

    return copy.markers.filter(({ group }) => copyGroups[group].start !== NOT_MATCHED).map(({ branch }) => branch);
};

/**
 * Creates a function that finds the branches of the matches.
 *
 * @param lib Regex engine.
 *
 * @returns Function.
 */
export const createBranchFinder = (lib: IOnigLib): BranchFinder => {
    const copies = new Map<string, RegexCopy>();

    const getCopy = (pattern: string): RegexCopy => {
        let copy = copies.get(pattern);

        if (!copy) {
            const regex = instrumentRegex(pattern);

            copy = { ...regex, scanner: lib.createOnigScanner([regex.copy]) };
            copies.set(pattern, copy);
        }

        return copy;
    };

    return (search) => {
        const { pattern, startPosition } = search;
        const text = search.text as EngineText;
        const copy = getCopy(pattern);
        const textEnd = getTextEnd(text);
        let branches: Branch[] | undefined;

        // A part such as `\s*` at the end of the regex takes the line break too. It is not in the tested text, so if it
        // is possible, then the branches come from a search without it. Only a regex with `\n` needs the line break.
        const needsLineBreak = pattern.replace(NO_LINE_BREAK_PATTERN, '').includes('\\n');

        if (startPosition <= textEnd && !needsLineBreak) {
            const testedText = lib.createOnigString(text.content.slice(0, textEnd)) as EngineText;

            branches = searchCopy(copy, search, testedText);
            testedText.dispose?.();
        }

        branches ??= searchCopy(copy, search, text);

        if (!branches) {
            throw new Error('The instrumented copy of the regex finds another match');
        }

        return branches;
    };
};
