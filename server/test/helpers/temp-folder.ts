/**
 * @file Helper for the tests that need real files.
 */

import {
    mkdirSync,
    mkdtempSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach } from 'vitest';

/**
 * Creates an empty folder before every test, and deletes it after the test.
 *
 * @returns Object with the path of the current folder, and with a function that writes a file in it.
 */
export function useTempFolder() {
    const temp = {
        dir: '',
        /**
         * Writes a file.
         *
         * @param path Path of the file, relative to the folder.
         * @param content Content of the file. Anything but a string is written as JSON.
         */
        write: (path: string, content: unknown): void => {
            const fullPath = join(temp.dir, path);
            mkdirSync(dirname(fullPath), { recursive: true });
            writeFileSync(fullPath, typeof content === 'string' ? content : JSON.stringify(content));
        },
    };

    beforeEach(() => {
        temp.dir = realpathSync(mkdtempSync(join(tmpdir(), 'vscode-adblock-')));
    });

    afterEach(() => {
        rmSync(temp.dir, { recursive: true, force: true });
    });

    return temp;
}
