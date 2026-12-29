/**
 * @file Tests for the AGLint loader.
 */

import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
    afterEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

import { findInstallationProblem, findMissingAglint, hasSupportedAglint } from '../../src/loaders/aglint';
import { findImportError } from '../../src/utils/import';
import { useTempFolder } from '../helpers';

const LISTING = { devDependencies: { '@adguard/aglint': '^4.0.0' } };

describe('findMissingAglint', () => {
    const temp = useTempFolder();

    it.each([
        'dependencies',
        'devDependencies',
        'optionalDependencies',
        'peerDependencies',
    ])('should return the command if AGLint is listed in %s', async (field) => {
        temp.write('package.json', { [field]: { '@adguard/aglint': '^4.0.0' } });

        expect(await findMissingAglint(temp.dir)).toEqual({ folder: temp.dir, installCommand: 'npm install' });
    });

    it('should find AGLint that is only listed in the root of the monorepo', async () => {
        temp.write('package.json', LISTING);
        temp.write('pnpm-lock.yaml', '');
        temp.write('packages/app/package.json', { devDependencies: { eslint: '^9.0.0' } });

        expect(await findMissingAglint(join(temp.dir, 'packages/app'))).toEqual({
            folder: temp.dir,
            installCommand: 'pnpm install',
        });
    });

    it.each(['', 'packages/app'])('should return undefined with Yarn Plug\'n\'Play in "%s"', async (path) => {
        temp.write('package.json', LISTING);
        temp.write('.pnp.cjs', '');

        expect(await findMissingAglint(join(temp.dir, path))).toBeUndefined();
    });

    it('should return undefined if AGLint is installed, even if its version is not supported', async () => {
        temp.write('package.json', { devDependencies: { '@adguard/aglint': '^2.0.0' } });
        temp.write('node_modules/@adguard/aglint/package.json', { name: '@adguard/aglint', version: '2.0.0' });

        expect(await findMissingAglint(temp.dir)).toBeUndefined();
    });

    it('should return undefined if AGLint is not listed', async () => {
        temp.write('package.json', { devDependencies: { eslint: '^9.0.0' } });

        expect(await findMissingAglint(temp.dir)).toBeUndefined();
    });

    it.each([
        ['missing', undefined],
        ['invalid', '{'],
        ['null', 'null'],
    ])('should return undefined if package.json is %s', async (_, content) => {
        if (content !== undefined) {
            temp.write('package.json', content);
        }

        expect(await findMissingAglint(temp.dir)).toBeUndefined();
    });
});

describe('findInstallationProblem', () => {
    const temp = useTempFolder();

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    const writeAglint = (version: string): void => {
        temp.write('node_modules/@adguard/aglint/package.json', {
            name: '@adguard/aglint',
            version,
            type: 'module',
            exports: { '.': './index.js', './linter': './linter.js', './cli': './cli.js' },
        });
        temp.write('node_modules/@adguard/aglint/index.js', '');
        temp.write('node_modules/@adguard/aglint/linter.js', 'import "dependency";');
        temp.write('node_modules/@adguard/aglint/cli.js', '');
    };

    it.each(['index.js', 'linter.js', 'cli.js'])('should check %s, because the extension loads it', async (file) => {
        writeAglint('4.0.0');
        temp.write('node_modules/@adguard/aglint/linter.js', '');
        expect(await findInstallationProblem(temp.dir)).toBeUndefined();

        temp.write(`node_modules/@adguard/aglint/${file}`, 'import "missing";');
        expect(await findInstallationProblem(temp.dir)).toMatch(/Cannot find package 'missing'/);
    });

    it('should also check AGLint if its own repository is open', async () => {
        temp.write('package.json', {
            name: '@adguard/aglint',
            version: '4.0.0',
            type: 'module',
            exports: { '.': './index.js', './linter': './index.js', './cli': './index.js' },
        });
        // It is not built yet
        expect(await findInstallationProblem(temp.dir)).toMatch(/Cannot find module/);

        temp.write('index.js', '');
        expect(await findInstallationProblem(temp.dir)).toBeUndefined();
    });

    it('should return undefined if AGLint is not in node_modules', async () => {
        expect(await findInstallationProblem(temp.dir)).toBeUndefined();
    });

    it('should report every step of the installation until AGLint is complete', async () => {
        mkdirSync(join(temp.dir, 'node_modules/@adguard/aglint'), { recursive: true });
        expect(await findInstallationProblem(temp.dir)).toBe('its package.json is missing or invalid');

        writeAglint('4.0.0');
        expect(await findInstallationProblem(temp.dir)).toMatch(/Cannot find package 'dependency'/);

        temp.write('node_modules/dependency/package.json', { name: 'dependency', main: 'index.js' });
        temp.write('node_modules/dependency/index.js', '');
        expect(await findInstallationProblem(temp.dir)).toBeUndefined();
        // The earlier problems are not remembered in this process
        await expect(import(join(temp.dir, 'node_modules/@adguard/aglint/linter.js'))).resolves.toBeDefined();
    });

    it('should accept AGLint from NODE_PATH, because the server can load it too', async () => {
        writeAglint('4.0.0');
        temp.write('node_modules/@adguard/aglint/linter.js', '');
        vi.stubEnv('NODE_PATH', join(temp.dir, 'node_modules'));

        expect(await findImportError(tmpdir(), ['@adguard/aglint', '@adguard/aglint/linter'])).toBeUndefined();
    });

    it('should leave it to the loader to report a version that is not supported', async () => {
        writeAglint('2.0.0');

        expect(await findInstallationProblem(temp.dir)).toBeUndefined();
    });
});

describe('hasSupportedAglint', () => {
    const temp = useTempFolder();

    it('should only accept a supported version', () => {
        mkdirSync(join(temp.dir, 'node_modules/@adguard/aglint'), { recursive: true });
        expect(hasSupportedAglint(temp.dir)).toBe(false);

        temp.write('node_modules/@adguard/aglint/package.json', { version: '3.0.3' });
        expect(hasSupportedAglint(temp.dir)).toBe(false);

        temp.write('node_modules/@adguard/aglint/package.json', { version: '4.0.0' });
        expect(hasSupportedAglint(temp.dir)).toBe(true);
    });
});
