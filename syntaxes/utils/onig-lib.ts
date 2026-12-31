/**
 * @file Loader of the Oniguruma regex engine for tests. VSCode uses the same engine for the grammars.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { loadWASM, OnigScanner, OnigString } from 'vscode-oniguruma';
import { type IOnigLib } from 'vscode-textmate';

import { getErrorMessage } from './error';

/**
 * Loads the regex engine.
 *
 * @returns Regex engine that logs the incorrect regexes.
 */
export async function loadOnigLib(): Promise<IOnigLib> {
    // Load the wasm library for the oniguruma regex engine
    // eslint-disable-next-line max-len
    await loadWASM(await readFile(join(__dirname, '../', 'node_modules/vscode-oniguruma/release/onig.wasm')));

    return {
        createOnigScanner(patterns: string[]) {
            try {
                return new OnigScanner(patterns);
            } catch (error) {
                // Make logging more helpful by trying to find the invalid pattern
                for (const pattern of patterns) {
                    try {
                        new OnigScanner([pattern]);
                    } catch (e) {
                        let message: string;
                        message = 'Invalid pattern:';
                        message += '\n';
                        message += pattern;
                        message += '\n';
                        message += 'Got error from OnigScanner: ';
                        message += getErrorMessage(e);
                        // eslint-disable-next-line no-console
                        console.error(message);
                        break;
                    }
                }
                throw error;
            }
        },
        createOnigString(s: string) { return new OnigString(s); },
    };
}
