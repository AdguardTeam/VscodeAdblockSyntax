/**
 * @file Utility functions to find and read package.json files.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Get a folder and every folder above it.
 *
 * @param dir Path of the folder.
 *
 * @returns Paths of the folders. The first one is the folder itself.
 */
export function getFolderAndParents(dir: string): string[] {
    const parent = dirname(dir);

    return parent === dir ? [dir] : [dir, ...getFolderAndParents(parent)];
}

/**
 * Read the package.json file of a folder.
 *
 * @param dir Path of the folder.
 *
 * @returns Content of the file, or undefined if it is missing or invalid.
 */
export function readPackageJson(dir: string): Record<string, any> | undefined {
    try {
        return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')) ?? undefined;
    } catch {
        return undefined;
    }
}
