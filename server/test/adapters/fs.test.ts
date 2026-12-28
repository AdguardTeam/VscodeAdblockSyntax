/* eslint-disable @typescript-eslint/no-restricted-imports */
/**
 * @file Tests for the file system adapter.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import * as cli from '@adguard/aglint/cli';
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
} from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';

import { createLspFileSystemAdapter } from '../../src/adapters/fs';

/**
 * Creates a text document manager with the given open documents.
 *
 * @param uris URIs of the open documents.
 *
 * @returns Text document manager.
 */
const createDocuments = (...uris: string[]) => ({
    all: () => uris.map((uri) => TextDocument.create(uri, 'adblock', 1, 'from editor')),
}) as any;

describe('createLspFileSystemAdapter', () => {
    let dir: string;

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), 'aglint-fs-adapter-'));
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    describe('readFile', () => {
        it.each([
            'plain.txt',
            'with space.txt',
            'szűrő (1) & más.txt',
            '100%.txt',
        ])('should prefer the open document over the disk: %s', async (name) => {
            const path = join(dir, name);
            await writeFile(path, 'from disk');

            // VSCode and the clients that follow the WHATWG URL standard encode some characters differently
            for (const uri of [URI.file(path).toString(), pathToFileURL(path).href]) {
                const adapter = createLspFileSystemAdapter(cli, createDocuments('untitled:Untitled-1', uri));
                // eslint-disable-next-line no-await-in-loop
                expect(await adapter.readFile(path)).toBe('from editor');
            }
        });

        it('should read the file from the disk if it is not open', async () => {
            const path = join(dir, 'a.txt');
            await writeFile(path, 'from disk');

            const adapter = createLspFileSystemAdapter(cli, createDocuments(URI.file(join(dir, 'b.txt')).toString()));

            expect(await adapter.readFile(path)).toBe('from disk');
        });
    });

    it('should have the methods that only the adapter of the loaded AGLint has', async () => {
        /**
         * Adapter of a newer AGLint version.
         */
        class NewerNodeFileSystemAdapter extends cli.NodeFileSystemAdapter {
            /**
             * Method that does not exist in the AGLint version we compile with.
             *
             * @param a First path.
             * @param b Second path.
             *
             * @returns True if the paths are the same.
             */
            // eslint-disable-next-line class-methods-use-this
            public async isSameFile(a: string, b: string): Promise<boolean> {
                return a === b;
            }
        }

        const adapter = createLspFileSystemAdapter(
            { NodeFileSystemAdapter: NewerNodeFileSystemAdapter },
            createDocuments(),
        ) as NewerNodeFileSystemAdapter;

        expect(await adapter.isSameFile('/a', '/a')).toBe(true);
        expect(await adapter.exists(dir)).toBe(true);
    });
});
