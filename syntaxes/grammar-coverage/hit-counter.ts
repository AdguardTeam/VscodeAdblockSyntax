/**
 * @file Counts the matches of the regexes in the coverage data.
 */

import { type IOnigCaptureIndex } from 'vscode-textmate';

import {
    type FileCoverageData,
    type MeasuredCapture,
    type MeasuredInclude,
    type MeasuredRegex,
} from './grammar-model';
import { type Branch } from './regex-instrument';

/**
 * Match of a regex.
 */
export interface RegexMatch {
    /**
     * Regex that matched.
     */
    regex: MeasuredRegex;

    /**
     * Includes that the regex comes from.
     */
    includes: MeasuredInclude[];

    /**
     * Places of the capture groups, the first one is the whole match.
     */
    groups: IOnigCaptureIndex[];

    /**
     * End of the tested text. The groups can contain the line break after it, which `vscode-textmate` adds to the text.
     */
    textEnd: number;

    /**
     * Branches of the regex that are a part of the match.
     */
    branches: Branch[];
}

/**
 * Finds the entries of `captures` that are applied to some text. An entry has no effect if the text of its group
 * already has tokens, e.g. from the rules of an outer group. It works like the `handleCaptures` function of
 * `vscode-textmate`, but it does not know the tokens from before the match.
 *
 * @param match Match of a regex.
 *
 * @returns Entries with an effect.
 */
const findEffectiveCaptures = (match: RegexMatch): Set<MeasuredCapture> => {
    const { regex, groups, textEnd } = match;
    const [{ start: matchStart, end: matchEnd }] = groups;
    const effectiveCaptures = new Set<MeasuredCapture>();
    // Entries that contain the current position, from the innermost to the outermost
    const openCaptures: { capture: MeasuredCapture; end: number }[] = [];
    // The text has tokens until this position
    let position = matchStart;

    const addToken = (end: number, captures = openCaptures.map(({ capture }) => capture)): void => {
        if (position < Math.min(end, textEnd)) {
            captures.forEach((capture) => effectiveCaptures.add(capture));
        }

        position = Math.max(position, end);
    };

    const closeCaptures = (start: number): void => {
        while (openCaptures.length > 0 && openCaptures[0].end <= start) {
            addToken(openCaptures[0].end);
            openCaptures.shift();
        }
    };

    for (const capture of regex.captures) {
        const { start, end, length } = groups[capture.group] ?? { length: 0 };

        if (length > 0) {
            if (start > matchEnd) {
                break;
            }

            closeCaptures(start);
            addToken(start);

            if (capture.hasPatterns) {
                addToken(end, [capture]);
            } else if (capture.hasName) {
                openCaptures.unshift({ capture, end });
            }
        }
    }

    closeCaptures(Infinity);

    return effectiveCaptures;
};

/**
 * Counts a match in the coverage data.
 *
 * @param coverage Coverage data to change.
 * @param match Match of a regex.
 */
export const countMatch = (coverage: FileCoverageData, match: RegexMatch): void => {
    const { s, b, f } = coverage;
    const { regex, includes, branches } = match;
    // Two arrays are never equal, so the set contains texts, e.g. `1,0`
    const takenBranches = new Set(branches.map(String));

    [
        regex,
        ...regex.lines.filter(({ branch }) => !branch || takenBranches.has(String(branch))),
        ...findEffectiveCaptures(match),
        ...includes,
    ].forEach(({ statementId }) => {
        s[statementId] += 1;
    });

    branches.forEach(([point, outcome]) => {
        const branchId = regex.branchIds[point];

        // The regex of the engine can have more measurable points, e.g. it has the text of a group instead of `\1`
        if (branchId) {
            b[branchId][outcome] += 1;
        }
    });

    new Set([regex, ...includes].map(({ functionId }) => functionId)).forEach((functionId) => {
        if (functionId) {
            f[functionId] += 1;
        }
    });
};
