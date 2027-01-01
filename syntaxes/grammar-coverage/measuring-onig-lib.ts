/**
 * @file Regex engine for `vscode-textmate` that also measures the coverage of the grammar.
 *
 * The tokens cannot change, because their matches always come from the original regexes. When a regex with branches
 * matches, its instrumented copy runs too, and that shows which branches are a part of the match.
 */

import { type IOnigLib, type OnigString } from 'vscode-textmate';

import { getErrorMessage } from '../utils/error';

import { createBranchFinder, getTextEnd, type RegexSearch } from './branch-finder';
import {
    type FileCoverageData,
    type GrammarModel,
    type MeasuredInclude,
    type MeasuredRegex,
} from './grammar-model';
import { countMatch } from './hit-counter';
import { type Branch } from './regex-instrument';

/**
 * Results of the measuring.
 */
export interface GrammarCoverage {
    /**
     * Coverage data of the grammar. It is undefined until the first match that counts.
     */
    data?: FileCoverageData;

    /**
     * Messages about the matches whose branches could not be measured.
     */
    warnings: string[];
}

/**
 * Regex that `vscode-textmate` gives to the engine.
 */
interface Pattern {
    /**
     * Text of the regex without the tag. It can be a bit different from the text in the grammar, e.g. an `end` regex
     * contains the text of the `begin` group instead of `\1`.
     */
    text: string;

    /**
     * Index of the regex in the list of `vscode-textmate`.
     */
    index: number;

    /**
     * The same regex in the model. It is undefined if the regex comes from another grammar.
     */
    regex?: MeasuredRegex;

    /**
     * Includes that the regex comes from.
     */
    includes: MeasuredInclude[];
}

/**
 * Tag at the beginning of a regex, see the file comment of `grammar-model.ts`.
 */
const TAG_PATTERN = /^\(\?#([r<>])(\d+)\)/;

/**
 * Finds the regexes in the list of `vscode-textmate`, and removes their tags.
 *
 * @param sources Regexes with tags. The beginning and the end of the includes are also in the list.
 * @param model Model of the grammar.
 *
 * @returns Regexes without tags.
 */
const getPatterns = (sources: string[], model: GrammarModel): Pattern[] => {
    const patterns: Pattern[] = [];
    let includes: MeasuredInclude[] = [];

    sources.forEach((source, index) => {
        const [tag = '', type, id] = TAG_PATTERN.exec(source) ?? [];

        if (type === '<') {
            includes = [...includes, model.includes[Number(id)]];
        } else if (type === '>') {
            includes = includes.slice(0, -1);
        } else {
            patterns.push({
                text: source.slice(tag.length),
                index,
                regex: tag ? model.regexes[Number(id)] : undefined,
                includes,
            });
        }
    });

    return patterns;
};

/**
 * Creates a regex engine that measures the coverage of the grammar.
 *
 * @param lib Original regex engine.
 * @param model Model of the grammar. The engine has to get the regexes of its tagged source.
 * @param getResults Returns the results to extend. They can be different at each match, because every test file has its
 * own results.
 *
 * @returns Regex engine that finds the same matches as the original one.
 */
export const createMeasuringOnigLib = (
    lib: IOnigLib,
    model: GrammarModel,
    getResults: () => GrammarCoverage,
): IOnigLib => {
    const findBranches = createBranchFinder(lib);
    const regexesWithWarning = new Set<MeasuredRegex>();

    const getBranches = (regex: MeasuredRegex, search: RegexSearch): Branch[] => {
        if (regex.branchIds.every((id) => id === undefined)) {
            return [];
        }

        try {
            return findBranches(search);
        } catch (error) {
            if (!regexesWithWarning.has(regex)) {
                regexesWithWarning.add(regex);
                getResults().warnings.push(
                    `${regex.place}: No branch data for some matches of the regex, e.g. in `
                    + `${JSON.stringify(search.text.content)}: ${getErrorMessage(error)}`,
                );
            }

            return [];
        }
    };

    const measure = ({ regex, includes }: Pattern, search: RegexSearch): void => {
        const { text, groups } = search;
        const textEnd = getTextEnd(text);
        const [{ start, end }] = groups;

        // An empty match of a `match` regex does not count, because the scope of the rule is not applied to any text
        if (!regex || (regex.key === 'match' && Math.min(end, textEnd) <= start)) {
            return;
        }

        const branches = getBranches(regex, search);
        const results = getResults();

        results.data ??= JSON.parse(JSON.stringify(model.coverage)) as FileCoverageData;
        countMatch(results.data, {
            regex,
            includes,
            groups,
            textEnd,
            branches,
        });
    };

    return {
        createOnigString: (content) => lib.createOnigString(content),
        createOnigScanner: (sources) => {
            const patterns = getPatterns(sources, model);
            const scanner = lib.createOnigScanner(patterns.map(({ text }) => text));

            return {
                dispose: () => scanner.dispose?.(),
                findNextMatchSync: (text, startPosition, options) => {
                    const match = scanner.findNextMatchSync(text, startPosition, options);

                    if (!match) {
                        return null;
                    }

                    const pattern = patterns[match.index];

                    measure(pattern, {
                        pattern: pattern.text,
                        // `vscode-textmate` always gives the result of `createOnigString`
                        text: text as OnigString,
                        startPosition,
                        options,
                        groups: match.captureIndices,
                    });

                    return { ...match, index: pattern.index };
                },
            };
        },
    };
};
