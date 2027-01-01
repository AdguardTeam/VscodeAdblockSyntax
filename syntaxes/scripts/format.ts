/* eslint-disable no-console */
import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';

import { ADBLOCK_GRAMMAR_PATH } from '../utils/constants';
import { getErrorMessage } from '../utils/error';
import { formatGrammar } from '../utils/grammar-formatter';

/**
 * Formats the source grammar file. If it has a problem that needs a manual fix, then the file does not change.
 */
async function format() {
    try {
        const source = await readFile(ADBLOCK_GRAMMAR_PATH, 'utf8');
        const formatted = formatGrammar(source);

        if (formatted === source) {
            console.log('[grammar] already formatted');
        } else {
            await writeFile(ADBLOCK_GRAMMAR_PATH, formatted);
            console.log('[grammar] formatted');
        }
    } catch (error: unknown) {
        console.error(`[error] ${basename(ADBLOCK_GRAMMAR_PATH)}\n${getErrorMessage(error)}`);
        process.exitCode = 1;
    }
}

(async () => {
    await format();
})();
