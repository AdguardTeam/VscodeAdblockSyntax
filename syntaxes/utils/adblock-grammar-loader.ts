/**
 * @file Grammar loader for tests.
 */

import { readFile } from 'node:fs/promises';

import { type IGrammar, parseRawGrammar, Registry } from 'vscode-textmate';

import { measureGrammar } from '../grammar-coverage';

import { ADBLOCK_GRAMMAR_PATH } from './constants';
import { convertYamlToPlist } from './grammar-converter';
import { loadOnigLib } from './onig-lib';

/**
 * Scope name for the adblock grammar.
 */
const ADBLOCK_GRAMMAR_SCOPE = 'text.adblock';

/**
 * Scope name for the JavaScript grammar.
 */
const JS_GRAMMAR_SCOPE = 'source.js';

/**
 * Dummy grammar for JavaScript (raw).
 */
const DUMMY_JS_GRAMMAR = JSON.stringify({
    name: 'JavaScript',
    scopeName: 'source.js',
    patterns: [],
    repository: {},
});

/**
 * Fake file name for the dummy JavaScript grammar.
 */
const DUMMY_JS_GRAMMAR_FILE_NAME = 'dummy-js-grammar.json';

/**
 * Loads a grammar from YAML source, converts it to PList, and loads it into a registry.
 * Highly inspired by https://github.com/microsoft/vscode-textmate#using.
 *
 * @returns The grammar or null if it could not be loaded.
 *
 * @throws If the grammar could not be loaded.
 */
export async function loadAdblockGrammar(): Promise<IGrammar | null> {
    // Read the raw contents of the grammar file
    const rawYaml = await readFile(ADBLOCK_GRAMMAR_PATH, 'utf8');

    // If the coverage is measured, then the grammar has tags in its regexes, but it gives the same tokens
    const { source, wrapOnigLib } = measureGrammar(ADBLOCK_GRAMMAR_PATH, rawYaml);

    // Convert the raw yaml into a plist
    const plist = convertYamlToPlist(source);

    // Create a registry that can create a grammar from a scope name
    const registry = new Registry({
        onigLib: loadOnigLib().then(wrapOnigLib),

        // Load the grammar from the plist
        loadGrammar: async (scopeName) => {
            switch (scopeName) {
                case ADBLOCK_GRAMMAR_SCOPE:
                    return parseRawGrammar(plist);

                case JS_GRAMMAR_SCOPE:
                    // "Fake json file name" should be specified for triggering the JSON
                    // parser in the textmate library
                    return parseRawGrammar(DUMMY_JS_GRAMMAR, DUMMY_JS_GRAMMAR_FILE_NAME);

                default:
                    throw new Error(`Unknown scope name: ${scopeName}`);
            }
        },
    });

    // Load the adblock grammar from the registry by its scope name
    return registry.loadGrammarWithEmbeddedLanguages(ADBLOCK_GRAMMAR_SCOPE, 1, {
        [JS_GRAMMAR_SCOPE]: 2,
    });
}
