/**
 * @file Coverage provider of Vitest. The V8 provider measures the TypeScript files and creates the reports, and this
 * module adds the coverage of the grammar to them.
 *
 * Vitest loads the module in its main process, and in the workers that run the tests.
 */

import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

import v8 from '@vitest/coverage-v8';
import { type AfterSuiteRunMeta } from 'vitest';
import { type CoverageProvider, type CoverageProviderModule, type ReportContext } from 'vitest/node';

import { ADBLOCK_GRAMMAR_PATH } from '../utils/constants';
import { getErrorMessage } from '../utils/error';

import { findChangedGaps, readDiff } from './changed-gaps';
import { createGrammarModel, type FileCoverageData, type GrammarModel } from './grammar-model';

import { type GrammarCoverage, startMeasuring, takeResults } from './index';

/**
 * Results of a test file.
 */
interface TestFileCoverage {
    /**
     * Results of the V8 provider.
     */
    v8: unknown;

    /**
     * Results of the grammar.
     */
    grammar: GrammarCoverage;
}

/**
 * Coverage of all files.
 */
interface CoverageMap {
    /**
     * Coverage data by the paths of the files.
     */
    data: Partial<Record<string, FileCoverageData>>;

    /**
     * Adds the hits to the existing ones.
     *
     * @param coverage Coverage data by the paths of the files.
     */
    merge(coverage: Record<string, FileCoverageData>): void;
}

/**
 * Adds the coverage of the grammar to the V8 provider.
 *
 * @param provider V8 provider. The function changes it.
 *
 * @returns The same provider.
 */
const addGrammar = (provider: CoverageProvider): CoverageProvider => {
    const original = {
        resolveOptions: provider.resolveOptions.bind(provider),
        clean: provider.clean.bind(provider),
        onAfterSuiteRun: provider.onAfterSuiteRun.bind(provider),
        generateCoverage: provider.generateCoverage.bind(provider),
        reportCoverage: provider.reportCoverage.bind(provider),
    };
    // Results by the test files. If a file runs again, its new results replace the old ones, as in the V8 provider.
    const results = new Map<string, GrammarCoverage>();

    return Object.assign(provider, {
        resolveOptions() {
            // The V8 provider changes this option, and then the workers would not load this module
            return Object.assign(original.resolveOptions(), { provider: 'custom' });
        },

        clean(shouldClean?: boolean) {
            results.clear();

            return original.clean(shouldClean);
        },

        onAfterSuiteRun(meta: AfterSuiteRunMeta) {
            const { v8: coverage, grammar } = meta.coverage as TestFileCoverage;

            results.set(meta.testFiles.join(), grammar);

            return original.onAfterSuiteRun({ ...meta, coverage });
        },

        async generateCoverage(context: ReportContext) {
            const coverageMap = await original.generateCoverage(context) as CoverageMap;
            let model: GrammarModel;

            try {
                // The grammar has to be in the reports even if the tests did not use it
                model = createGrammarModel(ADBLOCK_GRAMMAR_PATH, await readFile(ADBLOCK_GRAMMAR_PATH, 'utf8'));
            } catch (error) {
                // If this method threw the error, then Vitest would stop the watch mode, and it would not print the
                // results of the tests
                // eslint-disable-next-line no-console
                console.error(`Coverage of the grammar: ${getErrorMessage(error)}`);
                process.exitCode = 1;

                return coverageMap;
            }

            const allResults = [{ data: model.coverage, warnings: model.warnings }, ...results.values()];

            allResults.forEach(({ data }) => {
                if (data) {
                    coverageMap.merge({ [data.path]: data });
                }
            });

            new Set(allResults.flatMap(({ warnings }) => warnings)).forEach((warning) => {
                // eslint-disable-next-line no-console
                console.warn(`Coverage of the grammar: ${warning}`);
            });

            return coverageMap;
        },

        async reportCoverage(coverageMap: CoverageMap, { allTestsRun }: ReportContext) {
            // It is undefined if the grammar has an error
            const coverage = coverageMap.data[ADBLOCK_GRAMMAR_PATH];

            // Vitest updates the thresholds only if this is true. Without the grammar, the new ones would be wrong.
            await original.reportCoverage(coverageMap, { allTestsRun: allTestsRun && !!coverage });

            if (!coverage) {
                return;
            }

            const source = await readFile(ADBLOCK_GRAMMAR_PATH, 'utf8');
            const gaps = findChangedGaps(coverage, source, readDiff(ADBLOCK_GRAMMAR_PATH));

            if (gaps.length > 0) {
                const title = `Uncovered parts in the changed lines of ${basename(ADBLOCK_GRAMMAR_PATH)}:`;

                // eslint-disable-next-line no-console
                console.log([title, ...gaps].join('\n  '));
            }
        },
    });
};

/**
 * Creates the coverage provider module.
 *
 * @param v8Module Module of the V8 provider.
 *
 * @returns Module that also measures the grammar.
 */
export const createProviderModule = (v8Module: CoverageProviderModule): CoverageProviderModule => ({
    startCoverage(options) {
        startMeasuring();

        return v8Module.startCoverage?.(options);
    },

    async takeCoverage(options): Promise<TestFileCoverage> {
        return { grammar: takeResults(), v8: await v8Module.takeCoverage?.(options) };
    },

    stopCoverage(options) {
        return v8Module.stopCoverage?.(options);
    },

    async getProvider() {
        return addGrammar(await v8Module.getProvider());
    },
});

export default createProviderModule(v8);
