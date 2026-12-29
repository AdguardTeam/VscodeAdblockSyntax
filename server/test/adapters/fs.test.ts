/* eslint-disable @typescript-eslint/no-restricted-imports */
/**
 * @file Tests for the file system adapter.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
 * Creates the open documents with a single document.
 *
 * @param openPath Path of the document.
 * @param text Text of the document.
 *
 * @returns Open documents.
 */
const createOpenDocuments = (openPath?: string, text = 'from editor') => ({
    get: (path: string) => (
        path === openPath ? TextDocument.create(URI.file(path).toString(), 'adblock', 1, text) : undefined
    ),
});

describe('createLspFileSystemAdapter', () => {
    let dir: string;

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), 'aglint-fs-adapter-'));
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    describe('readFile', () => {
        it.each(['from editor', ''])('should prefer the open document over the disk: "%s"', async (text) => {
            const path = join(dir, 'a.txt');
            await writeFile(path, 'from disk');

            const adapter = createLspFileSystemAdapter(cli, createOpenDocuments(path, text));

            expect(await adapter.readFile(path)).toBe(text);
        });

        it('should read the file from the disk if it is not open', async () => {
            const path = join(dir, 'a.txt');
            await writeFile(path, 'from disk');

            const adapter = createLspFileSystemAdapter(cli, createOpenDocuments(join(dir, 'b.txt')));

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
            createOpenDocuments(),
        ) as NewerNodeFileSystemAdapter;

        expect(await adapter.isSameFile('/a', '/a')).toBe(true);
        expect(await adapter.exists(dir)).toBe(true);
    });
});
