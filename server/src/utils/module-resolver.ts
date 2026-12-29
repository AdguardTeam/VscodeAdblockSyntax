/**
 * @file Utility functions to find module installations.
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import { Files } from 'vscode-languageserver/node';

import { getErrorMessage } from './error';
import { getFolderAndParents, readPackageJson } from './package-json';
import { findGlobalPathForPackageManager, type PackageManager, type TraceFunction } from './package-managers';

/**
 * Find a file or folder of a package that is installed in the current working directory or in the folders above it.
 * Like in Node.js, it can also be the package that contains the current working directory.
 *
 * @param cwd Current working directory.
 * @param moduleName Name of the package or of a module in it, e.g. `@scope/package/module`.
 * @param path Path in the package. By default, it is the folder of the package.
 *
 * @returns Path of the file or folder, or undefined if it does not exist.
 */
export function findInPackage(cwd: string, moduleName: string, path = ''): string | undefined {
    const packageName = moduleName.split('/').slice(0, moduleName.startsWith('@') ? 2 : 1).join('/');
    const lookupPaths = createRequire(`${cwd}/package.json`).resolve.paths(packageName) ?? [];
    const packageDirs = lookupPaths.map((lookupPath) => join(lookupPath, packageName));

    // Node.js only finds a package from its own folder if it has the "exports" field
    const ownDir = getFolderAndParents(cwd).find((folder) => existsSync(join(folder, 'package.json')));
    const ownPackageJson = ownDir && readPackageJson(ownDir);
    if (ownPackageJson && ownPackageJson.name === packageName && ownPackageJson.exports) {
        packageDirs.unshift(ownDir);
    }

    return packageDirs
        .map((packageDir) => join(packageDir, path))
        .find((fullPath) => existsSync(fullPath));
}

/**
 * Resolve the path to the module. First, we try to find it in the current
 * working directory, then we try to find it in the global path of the package
 * managers in the given priority order.
 *
 * @param cwd Current working directory.
 * @param packageName Package name to search for global module installation.
 * @param packageManager Package manager to search for global module installation.
 * @param tracer Trace function.
 *
 * @returns Path to the module or `undefined` if not found.
 */
export async function resolveModulePath(
    cwd: string,
    packageName: string,
    packageManager: PackageManager,
    tracer: TraceFunction,
): Promise<string | undefined> {
    tracer(`Resolving module path for "${packageName}" using package manager: ${packageManager}`);
    tracer(`Current working directory: ${cwd}`);

    // First, try to find the module in the current working directory
    // Some Node.js versions (24.22 in VSCode, and 26) remember if a package.json was missing, so they would not find
    // a package that is installed later. Only ask Node.js if the package is there. The tests need this too, but only
    // with these versions: Node.js 22 does not remember it
    const isInstalled = findInPackage(cwd, packageName, 'package.json') !== undefined;
    if (isInstalled) {
        // Use Node's native createRequire which properly handles "exports" field
        try {
            // Create a require function from the cwd context
            const requireFromCwd = createRequire(`${cwd}/package.json`);
            const modulePath = requireFromCwd.resolve(packageName);

            // If we found it, return the path and abort the search
            if (modulePath) {
                tracer(`Found module "${packageName}" in local directory: ${modulePath}`);
                return modulePath;
            }
        } catch (error: unknown) {
            tracer(`Module "${packageName}" not found in local directory: ${getErrorMessage(error)}`);
            // Continue searching in the global path
        }
    }

    // Find the global path for the actual package manager
    tracer(`Searching for global path using package manager: ${packageManager}`);
    const globalPath = await findGlobalPathForPackageManager(packageManager, tracer);

    // If we didn't find the global path, continue with the next package manager,
    // because the current one seems to be not installed
    if (!globalPath) {
        tracer(`No global path found for package manager: ${packageManager}`);
        return undefined;
    }

    tracer(`Found global path for ${packageManager}: ${globalPath}`);

    // Otherwise, try to find the module in the found global path
    try {
        tracer(`Attempting to resolve "${packageName}" from global path: ${globalPath}`);
        const modulePath = await Files.resolve(packageName, globalPath, cwd, tracer);

        // It also searches in the current working directory. If the package was installed there during the search,
        // it may still be incomplete, so do not load it now
        if (!isInstalled && findInPackage(cwd, packageName, 'package.json')) {
            tracer(`Module "${packageName}" was installed in local directory during the search`);
            return undefined;
        }

        if (modulePath) {
            tracer(`Found module "${packageName}" in global path: ${modulePath}`);
            return modulePath;
        }
        tracer(`Module "${packageName}" not found in global path`);
    } catch (error: unknown) {
        tracer(`Error resolving "${packageName}" from global path: ${getErrorMessage(error)}`);
        // Error tolerance: if the function throws an error, we ignore it,
        // and continue with the next package manager. In the worst case,
        // we will return undefined, which means that the module is not installed
    }

    return undefined;
}
