import { readFileSync } from 'node:fs';

import semver from 'semver';
import { describe, expect, it } from 'vitest';

/**
 * Read a package.json file.
 *
 * @param path Path of the file, relative to this one.
 *
 * @returns Content of the file.
 */
const readPackageJson = (path: string): { version: string; engines: { vscode: string } } => (
    JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
);

describe('supported versions of VSCode', () => {
    const { vscode: supportedVersions } = readPackageJson('../../package.json').engines;

    it('should not include a version in which the language client does not start', () => {
        const { engines } = readPackageJson('../node_modules/vscode-languageclient/package.json');

        expect(
            semver.subset(supportedVersions, engines.vscode),
            `engines.vscode is ${supportedVersions}, but vscode-languageclient needs ${engines.vscode}`,
        ).toBe(true);
    });

    it('should start with the version of the VSCode types, so newer APIs are not used by mistake', () => {
        const { version: typesVersion } = readPackageJson('../node_modules/@types/vscode/package.json');

        expect(
            semver.satisfies(semver.minVersion(supportedVersions)!, `~${typesVersion}`),
            `engines.vscode is ${supportedVersions}, but the version of @types/vscode is ${typesVersion}`,
        ).toBe(true);
    });
});
