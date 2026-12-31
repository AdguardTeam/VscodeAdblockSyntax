/* eslint-disable no-console */
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { getErrorMessage } from '../utils/error';
import { formatGrammar } from '../utils/grammar-formatter';

const GRAMMAR_PATH = fileURLToPath(new URL('../adblock.yaml-tmlanguage', import.meta.url));

/**
 * Formats the source grammar file. If it has a problem that needs a manual fix, then the file does not change.
 */
async function format() {
    try {
        const source = await readFile(GRAMMAR_PATH, 'utf8');
        const formatted = formatGrammar(source);

        if (formatted !== source) {
            await writeFile(GRAMMAR_PATH, formatted);
        }

        console.log(`[grammar] ${formatted === source ? 'already formatted' : 'formatted'}`);
    } catch (error: unknown) {
        console.error(`[error] adblock.yaml-tmlanguage\n${getErrorMessage(error)}`);
        process.exitCode = 1;
    }
}

(async () => {
    await format();
})();
