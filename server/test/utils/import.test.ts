/**
 * @file Tests for the import check in a new process.
 */

import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

import {
    afterEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

import { findImportError } from '../../src/utils/import';
import { useTempFolder } from '../helpers';

describe('findImportError', () => {
    const temp = useTempFolder();

    const writePackage = (code: string, dir = '.'): void => {
        temp.write(`${dir}/node_modules/package/package.json`, { type: 'module', exports: './index.js' });
        temp.write(`${dir}/node_modules/package/index.js`, code);
    };

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('should start the executable of VSCode as Node.js', async () => {
        vi.stubEnv('ELECTRON_RUN_AS_NODE', undefined);
        writePackage('if (!process.env.ELECTRON_RUN_AS_NODE) { throw new Error("This is not Node.js"); }');

        expect(await findImportError(temp.dir, ['package'])).toBeUndefined();
    });

    it('should find a package above the workspace if the workspace is a symbolic link', async () => {
        writePackage('', 'project');
        mkdirSync(join(temp.dir, 'real'));
        symlinkSync(join(temp.dir, 'real'), join(temp.dir, 'project/workspace'), 'junction');

        expect(await findImportError(join(temp.dir, 'project/workspace'), ['package'])).toBeUndefined();
    });

    it('should tell if the import takes too long', async () => {
        writePackage('await new Promise((resolve) => { setTimeout(resolve, 20_000); });');

        expect(await findImportError(temp.dir, ['package'], 500)).toBe('the import did not finish in 0.5 seconds');
    });

    it.each([
        ['process.exit(2);', 'the import ended with exit code 2'],
        ['process.kill(process.pid, "SIGKILL"); await new Promise((resolve) => { setTimeout(resolve, 5000); });',
            'the import ended with signal SIGKILL'],
    ])('should tell how the process ended if the module ended it: %s', async (code, expected) => {
        writePackage(code);

        expect(await findImportError(temp.dir, ['package'])).toBe(expected);
    });

    it('should not report an error if the process cannot be started', async () => {
        expect(await findImportError(join(temp.dir, 'missing'), ['package'])).toBeUndefined();
    });
});
