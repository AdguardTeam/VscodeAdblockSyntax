/**
 * @file Tests for the module resolver.
 */

import { join } from 'node:path';

import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';

import { findInPackage, resolveModulePath } from '../../src/utils/module-resolver';
import { findGlobalPathForPackageManager, NPM } from '../../src/utils/package-managers';
import { useTempFolder } from '../helpers';

// There are no global packages
vi.mock('../../src/utils/package-managers', async (importOriginal) => ({
    ...await importOriginal<object>(),
    findGlobalPathForPackageManager: vi.fn(),
}));

describe('findInPackage', () => {
    const temp = useTempFolder();

    it('should only find a package from its own folder if Node.js finds it too', () => {
        const installedDir = join(temp.dir, 'node_modules/package');
        temp.write('node_modules/package/package.json', {});

        temp.write('package.json', { name: 'package' });
        expect(findInPackage(temp.dir, 'package')).toBe(installedDir);

        temp.write('package.json', { name: 'other', exports: './main.js' });
        expect(findInPackage(temp.dir, 'package')).toBe(installedDir);

        temp.write('package.json', { name: 'package', exports: './main.js' });
        expect(findInPackage(temp.dir, 'package')).toBe(temp.dir);

        // Only the nearest package.json counts
        temp.write('packages/app/package.json', { name: 'app' });
        expect(findInPackage(join(temp.dir, 'packages/app'), 'package')).toBe(installedDir);
    });
});

describe('resolveModulePath', () => {
    const temp = useTempFolder();

    // This only fails without `findInPackage` if Node.js remembers a missing package.json, e.g. 24.22 and 26 do that
    it.each([
        ['package', 'package', 'dist/main.js'],
        ['@scope/package', '@scope/package', 'dist/main.js'],
        ['@scope/package/module', '@scope/package', 'dist/module.js'],
    ])('should find %s if it is installed after the first search', async (moduleName, packageName, file) => {
        const search = (cwd = temp.dir) => resolveModulePath(cwd, moduleName, NPM, () => {});
        // Node.js only looks for the package if node_modules exists
        temp.write('node_modules/other/package.json', {});
        expect(await search()).toBeUndefined();

        temp.write(`node_modules/${packageName}/package.json`, {
            exports: { '.': './dist/main.js', './module': './dist/module.js' },
        });
        temp.write(`node_modules/${packageName}/${file}`, '');

        const expected = join(temp.dir, 'node_modules', packageName, file);
        expect(await search()).toBe(expected);
        expect(await search(join(temp.dir, 'packages/app'))).toBe(expected);
    });

    it('should find a package from its own folder, but not from the other packages in it', async () => {
        const search = (path: string) => (
            resolveModulePath(join(temp.dir, path), '@scope/package/module', NPM, () => {})
        );
        temp.write('package.json', { name: '@scope/package', exports: { './module': './dist/module.js' } });
        temp.write('dist/module.js', '');
        temp.write('packages/app/package.json', { name: 'app' });

        expect(await search('')).toBe(join(temp.dir, 'dist/module.js'));
        expect(await search('filters')).toBe(join(temp.dir, 'dist/module.js'));
        expect(await search('packages/app')).toBeUndefined();
    });

    describe('with global packages', () => {
        const search = () => resolveModulePath(join(temp.dir, 'project'), 'package/module', NPM, () => {});

        const install = (dir: string, exports = { './module': './module.js' }): string => {
            temp.write(`${dir}/package/package.json`, { exports });
            temp.write(`${dir}/package/module.js`, '');

            return join(temp.dir, dir, 'package/module.js');
        };

        beforeEach(() => {
            temp.write('project/package.json', {});
            vi.mocked(findGlobalPathForPackageManager).mockResolvedValue(join(temp.dir, 'global'));
        });

        afterEach(() => {
            vi.mocked(findGlobalPathForPackageManager).mockReset();
        });

        it('should find a global package', async () => {
            const globalModule = install('global');

            expect(await search()).toBe(globalModule);
        });

        it('should not return a package that is installed during the search, as it may be incomplete', async () => {
            let localModule: string | undefined;
            vi.mocked(findGlobalPathForPackageManager).mockImplementationOnce(async () => {
                localModule = install('project/node_modules');
                return join(temp.dir, 'global');
            });

            expect(await search()).toBeUndefined();
            expect(await search()).toBe(localModule);
        });

        it('should find an updated package, although this process remembers the old package.json', async () => {
            install('project/node_modules', {} as any);
            expect(await search()).toBeUndefined();

            const localModule = install('project/node_modules');
            expect(await search()).toBe(localModule);
        });
    });

    it('should return undefined if the package does not have the module', async () => {
        temp.write('node_modules/package/package.json', { exports: { '.': './index.js' } });

        expect(await resolveModulePath(temp.dir, 'package/module', NPM, () => {})).toBeUndefined();
    });
});
