import { constants } from 'node:fs';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { rspack } from '@rspack/core';
// The main module of the package cannot be loaded with Node.js 26, because of a dependency that is only for publishing
// @ts-expect-error There are no type declarations for this module
import { listFiles } from '@vscode/vsce/out/package';
import {
    afterAll,
    beforeAll,
    describe,
    expect,
    it,
} from 'vitest';

import config from '../rspack.config';

const ROOT_DIR = resolve(__dirname, '../..');

describe('build', () => {
    let extensionDir: string;

    beforeAll(async () => {
        extensionDir = await mkdtemp(join(tmpdir(), 'client-build-'));

        const stats = await promisify(rspack)({
            ...config,
            context: join(ROOT_DIR, 'client'),
            output: { ...config.output, path: join(extensionDir, 'client/out') },
        });

        expect(stats?.hasErrors()).toBe(false);
    });

    afterAll(async () => {
        await rm(extensionDir, { recursive: true, force: true });
    });

    // The language client does not log if it cannot run this script
    it('should have the script that terminates the server next to the language client', async () => {
        const vendorsDir = join(extensionDir, 'client/out/vendors');

        await expect(access(join(vendorsDir, 'vscode-languageclient.js'))).resolves.toBeUndefined();
        await expect(access(join(vendorsDir, 'terminateProcess.sh'), constants.X_OK)).resolves.toBeUndefined();
    });

    it('should have the bundle and the script in the packaged extension', async () => {
        await expect(listFiles({
            cwd: extensionDir,
            manifest: { version: '0.0.0' },
            ignoreFile: join(ROOT_DIR, '.vscodeignore'),
            dependencies: false,
        })).resolves.toEqual(expect.arrayContaining([
            'client/out/extension.js',
            'client/out/vendors/terminateProcess.sh',
            'client/out/vendors/vscode-languageclient.js',
        ]));
    });
});
