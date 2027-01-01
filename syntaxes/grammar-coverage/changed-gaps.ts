/**
 * @file Lists the uncovered parts of the grammar in the changed lines. The reports of Vitest show every uncovered part,
 * but not which ones are new.
 */

import { execFileSync } from 'node:child_process';
import { basename, dirname } from 'node:path';

import { getErrorMessage } from '../utils/error';

import { type FileCoverageData, type Location, type Position } from './grammar-model';

/**
 * Branch that the changes are compared with.
 */
const BASE_BRANCH = 'origin/master';

/**
 * Uncovered part of the grammar.
 */
interface Gap extends Location {
    /**
     * Explanation, if the text of the part is not enough.
     */
    note?: string;
}

/**
 * Compares two positions.
 *
 * @param a First position.
 * @param b Second position.
 *
 * @returns Negative number if the first position is before the second one, positive if it is after it, or 0.
 */
const comparePositions = (a: Position, b: Position): number => a.line - b.line || a.column - b.column;

/**
 * Reads the changes of a file since the last commit that is also in the base branch.
 *
 * @param path Path of the file.
 *
 * @returns Output of `git diff-index`. It is empty if there is no Git repository, e.g. in the Docker image of the CI.
 */
export const readDiff = (path: string): string => {
    // Unlike `git diff`, this command ignores settings such as `diff.interHunkContext` or `diff.external`
    const command = ['diff-index', '--unified=0', '--merge-base', BASE_BRANCH, '--', basename(path)];

    try {
        return execFileSync('git', command, {
            cwd: dirname(path),
            encoding: 'utf8',
            // The last one is `stderr`, the message of the error contains it
            stdio: ['ignore', 'pipe', 'pipe'],
        });
    } catch (error) {
        // eslint-disable-next-line no-console
        console.log([
            `Git cannot find the changes since ${BASE_BRANCH}, so the uncovered parts in them are not listed:`,
            getErrorMessage(error).trim(),
        ].join('\n'));

        return '';
    }
};

/**
 * Finds the uncovered parts in the changed lines of the grammar.
 *
 * @param coverage Coverage of the grammar.
 * @param source Content of the grammar file.
 * @param diff Changes of the grammar file, without context lines.
 *
 * @returns Description of each part, in the order of the file. If a part is not covered, then the parts that begin
 * inside it are not listed.
 */
export const findChangedGaps = (coverage: FileCoverageData, source: string, diff: string): string[] => {
    const changedLines: number[] = [];

    // E.g. @@ -10,2 +12,3 @@ means that the lines 12, 13 and 14 are new
    Array.from(diff.matchAll(/^@@ \S+ \+(\d+)(?:,(\d+))? @@/gm)).forEach(([, start, count = '1']) => {
        for (let index = 0; index < Number(count); index += 1) {
            changedLines.push(Number(start) + index);
        }
    });

    const statementGaps: Gap[] = Object.entries(coverage.statementMap)
        .filter(([id]) => !coverage.s[Number(id)])
        .map(([, location]) => location);
    const branchGaps: Gap[] = Object.entries(coverage.branchMap).flatMap(([id, { type, locations }]) => (
        locations
            .map((location, index) => ({
                ...location,
                // The second outcome of an optional part is that the match skips it, and its place is the quantifier
                note: type === 'optional' && index === 1 ? 'never skipped' : undefined,
            }))
            .filter((_, index) => !coverage.b[Number(id)][index])
    ));
    const lines = source.split('\n');
    let lastEnd: Position = { line: 0, column: 0 };

    return [...statementGaps, ...branchGaps]
        .filter(({ start, end }) => changedLines.some((line) => line >= start.line && line <= end.line))
        .sort((a, b) => comparePositions(a.start, b.start) || comparePositions(b.end, a.end))
        .flatMap(({ start, end, note }) => {
            // The ends are not compared, because a line of a regex ends after its comment, but a branch ends before it
            if (comparePositions(start, lastEnd) <= 0) {
                return [];
            }

            lastEnd = end;

            const text = lines[start.line - 1].slice(start.column, start.line === end.line ? end.column + 1 : undefined)
                .trim();

            return `${start.line}:${start.column + 1} ${text}${note ? ` (${note})` : ''}`;
        });
};
