import { constants } from 'node:fs';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { type Configuration, rspack } from '@rspack/core';
import {
    afterAll,
    beforeAll,
    describe,
    expect,
    it,
} from 'vitest';

import config from '../rspack.config';

describe('build', () => {
    let outDir: string;

    beforeAll(async () => {
        outDir = await mkdtemp(join(tmpdir(), 'client-build-'));
        const options = config as Configuration;

        const stats = await promisify(rspack)({
            ...options,
            context: resolve(__dirname, '..'),
            output: { ...options.output, path: outDir },
        });

        expect(stats?.hasErrors()).toBe(false);
    });

    afterAll(async () => {
        await rm(outDir, { recursive: true, force: true });
    });

    // The language client does not log if it cannot run this script
    it('should have the script that terminates the server next to the language client', async () => {
        await expect(access(join(outDir, 'vendors/vscode-languageclient.js'))).resolves.toBeUndefined();
        await expect(access(join(outDir, 'vendors/terminateProcess.sh'), constants.X_OK)).resolves.toBeUndefined();
    });
});
