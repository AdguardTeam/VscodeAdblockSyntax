/**
 * @file Entry point of the coverage measuring of the grammar.
 *
 * The coverage provider starts the measuring, then the grammar loader asks for a measured grammar, and at the end the
 * provider takes the results. Vitest does not share the loaded modules between the provider and the tests, so the
 * results are in the global object.
 */

import { type IOnigLib } from 'vscode-textmate';

import { createGrammarModel } from './grammar-model';
import { createMeasuringOnigLib, type GrammarCoverage } from './measuring-onig-lib';

export { type GrammarCoverage } from './measuring-onig-lib';

/**
 * Grammar for the tests.
 */
interface TestGrammar {
    /**
     * Content of the grammar file. If the coverage is measured, then its regexes have tags. The tokens are the same.
     */
    source: string;

    /**
     * Prepares the regex engine for this grammar.
     *
     * @param lib Original regex engine.
     *
     * @returns Regex engine that the grammar has to use.
     */
    wrapOnigLib: (lib: IOnigLib) => IOnigLib;
}

/**
 * Global object with the results. They are undefined if the coverage is not measured. The `hideResults` function of the
 * tests uses the same property.
 */
const store = globalThis as { grammarCoverage?: GrammarCoverage };

/**
 * Starts the measuring. It has an effect on the grammars that are loaded after this.
 */
export const startMeasuring = (): void => {
    store.grammarCoverage ??= { warnings: [] };
};

/**
 * Takes the results, so the next ones start from zero.
 *
 * @returns Results since the last call.
 */
export const takeResults = (): GrammarCoverage => {
    const { grammarCoverage: results = { warnings: [] } } = store;

    store.grammarCoverage = { warnings: [] };

    return results;
};

/**
 * Prepares a grammar for the measuring. It does nothing if the coverage is not measured. Only one grammar can be
 * measured, because the results contain the data of one file.
 *
 * @param path Path of the grammar file.
 * @param source Content of the grammar file.
 *
 * @returns Grammar for the tests.
 */
export const measureGrammar = (path: string, source: string): TestGrammar => {
    if (!store.grammarCoverage) {
        return { source, wrapOnigLib: (lib) => lib };
    }

    const model = createGrammarModel(path, source);

    return {
        source: model.taggedSource,
        wrapOnigLib: (lib) => createMeasuringOnigLib(lib, model, () => store.grammarCoverage!),
    };
};
