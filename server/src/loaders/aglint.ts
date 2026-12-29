import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type * as AGLint from '@adguard/aglint';
import type * as AGLintCliModule from '@adguard/aglint/cli';
import type * as AGLintLinterModule from '@adguard/aglint/linter';
import { AGLINT_PACKAGE_NAME } from '@vscode-adblock-syntax/shared';
import * as resolve from 'resolve';
import { satisfies } from 'semver';
import { type Connection } from 'vscode-languageserver';

import { getErrorMessage } from '../utils/error';
import { fileExists } from '../utils/file-exists';
import { findImportError, importModule } from '../utils/import';
import { findInPackage, resolveModulePath } from '../utils/module-resolver';
import { getFolderAndParents, readPackageJson } from '../utils/package-json';
import {
    detectPackageManager,
    findGlobalPathForPackageManager,
    getDependencyInstallCommand,
    type PackageManager,
} from '../utils/package-managers';

/**
 * Minimum version of the external AGLint module that is supported by the VSCode extension.
 * If the version is lower than this, the extension cannot use the external AGLint module.
 */
const MIN_AGLINT_VERSION = '4.0.0-beta.1';

/**
 * Fields of package.json that can list AGLint as a dependency.
 */
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

/**
 * Try to resolve AGLint package.json using the resolve package.
 * This handles local node_modules, monorepos, and respects Node.js resolution algorithm.
 *
 * @param baseDir Starting directory for resolution.
 * @param globalPath Optional global node_modules path to check.
 *
 * @returns Path to AGLint's package root directory if found, undefined otherwise.
 */
function tryResolveAglintPackage(baseDir: string, globalPath?: string): string | undefined {
    const paths = [baseDir];
    if (globalPath) {
        paths.push(globalPath);
    }

    try {
        // Try to resolve package.json from AGLint package
        const packageJsonPath = resolve.sync(`${AGLINT_PACKAGE_NAME}/package.json`, {
            basedir: baseDir,
            paths,
            preserveSymlinks: false,
        });

        // Return the package root directory (parent of package.json)
        return dirname(packageJsonPath);
    } catch {
        // Try without /package.json suffix - some versions might work
        try {
            const mainPath = resolve.sync(AGLINT_PACKAGE_NAME, {
                basedir: baseDir,
                paths,
                preserveSymlinks: false,
            });
            // Walk up to find package.json
            let currentDir = dirname(mainPath);
            // eslint-disable-next-line no-await-in-loop
            while (currentDir !== dirname(currentDir)) {
                const pkgPath = join(currentDir, 'package.json');
                try {
                    // Check if this package.json is for AGLint
                    const content = JSON.parse(readFileSync(pkgPath, 'utf-8'));
                    if (content.name === AGLINT_PACKAGE_NAME) {
                        return currentDir;
                    }
                } catch {
                    // Continue searching
                }
                currentDir = dirname(currentDir);
            }
        } catch {
            // Resolution failed completely
        }
    }

    return undefined;
}

/**
 * Loaded AGLint module with instance-level rule cache.
 */
export class LoadedAglint {
    /**
     * AGLint linter module.
     */
    public linter: typeof AGLintLinterModule;

    /**
     * AGLint CLI module.
     */
    public cli: typeof AGLintCliModule;

    /**
     * Root directory of the AGLint presets.
     */
    public presetsRoot: string;

    /**
     * Version of the loaded AGLint module.
     */
    public version: string;

    /**
     * Path to the loaded AGLint module.
     */
    public modulePath: string;

    /**
     * Cache of loaded linter rules for this instance.
     */
    private ruleCache: Record<string, AGLintLinterModule.LinterRule> = {};

    /**
     * Connection for logging.
     */
    private connection: Connection;

    /**
     * Workspace directory.
     */
    private dir: string;

    /**
     * Preferred package manager name.
     */
    private packageManager: PackageManager;

    /**
     * Creates a new LoadedAglint instance.
     *
     * @param linter AGLint linter module.
     * @param cli AGLint CLI module.
     * @param presetsRoot Root directory of the AGLint presets.
     * @param version Version of the loaded AGLint module.
     * @param modulePath Path to the loaded AGLint module.
     * @param connection Language server connection.
     * @param dir Workspace directory.
     * @param packageManager Preferred package manager name.
     */
    constructor(
        linter: typeof AGLintLinterModule,
        cli: typeof AGLintCliModule,
        presetsRoot: string,
        version: string,
        modulePath: string,
        connection: Connection,
        dir: string,
        packageManager: PackageManager,
    ) {
        this.linter = linter;
        this.cli = cli;
        this.presetsRoot = presetsRoot;
        this.version = version;
        this.modulePath = modulePath;
        this.connection = connection;
        this.dir = dir;
        this.packageManager = packageManager;
    }

    /**
     * Load a linter rule.
     *
     * @param name Name of the rule.
     *
     * @returns The loaded rule.
     *
     * @throws If the rule cannot be loaded.
     */
    public loadRule: AGLintLinterModule.LinterRunOptions['loadRule'] = async (name: string) => {
        try {
            if (this.ruleCache[name]) {
                return this.ruleCache[name];
            }

            const path = await resolveModulePath(
                this.dir,
                `${AGLINT_PACKAGE_NAME}/rules/${name}`,
                this.packageManager,
                (message: string) => {
                    this.connection.tracer.log(`[lsp] ${message}`);
                },
            );

            if (!path) {
                throw new Error(`Failed to resolve AGLint rule: ${name}`);
            }

            // Convert file path to file:// URL for dynamic import (required on Windows)
            const ruleUrl = pathToFileURL(path).toString();

            const rule = await importModule(ruleUrl);
            this.ruleCache[name] = rule;

            return rule;
        } catch (error: unknown) {
            this.connection.console.error(`[lsp] Failed to load rule '${name}': ${getErrorMessage(error)}`);
            throw error;
        }
    };
}

/**
 * Diagnose why AGLint package couldn't be loaded.
 *
 * @param connection Language server connection.
 * @param localPackageJsonPath Path to the local package.json.
 */
async function diagnoseLoadFailure(
    connection: Connection,
    localPackageJsonPath: string,
): Promise<void> {
    try {
        const packageJsonContent = await readFile(localPackageJsonPath, 'utf-8');
        const packageJson = JSON.parse(packageJsonContent);
        const installedVersion = packageJson.version as string;

        // Check if it's a version issue
        if (!satisfies(installedVersion, `>=${MIN_AGLINT_VERSION}`)) {
            connection.console.error(
                // eslint-disable-next-line max-len
                `[lsp] AGLint ${installedVersion} is not compatible with the VSCode extension (minimum required: ${MIN_AGLINT_VERSION})`,
            );
        } else if (!packageJson.exports || packageJson.type !== 'module') {
            connection.console.error(
                `[lsp] AGLint ${installedVersion} is not an ESM package (corrupted or incompatible)`,
            );
        } else {
            connection.console.error(
                `[lsp] AGLint ${installedVersion} cannot be loaded (incompatible package structure)`,
            );
        }
    } catch (error) {
        // Can't read package.json - corrupted installation
        connection.console.error(`[lsp] AGLint package.json is unreadable: ${getErrorMessage(error)}`);
    }
}

/**
 * Try to resolve AGLint using fallback method with global paths.
 *
 * @param connection Language server connection.
 * @param dir Workspace root path.
 * @param packageManager Package manager name.
 *
 * @returns Undefined (logs diagnostic info).
 */
async function tryFallbackResolution(
    connection: Connection,
    dir: string,
    packageManager: PackageManager,
): Promise<undefined> {
    // Get global node_modules path if available
    const globalPath = await findGlobalPathForPackageManager(packageManager);
    const aglintPackageDir = tryResolveAglintPackage(dir, globalPath);
    const localPackageJsonPath = aglintPackageDir ? join(aglintPackageDir, 'package.json') : undefined;

    if (aglintPackageDir) {
        connection.console.info(`[lsp] AGLint found at: ${aglintPackageDir}`);
    }

    if (localPackageJsonPath) {
        // Package exists locally - read it to diagnose the issue
        await diagnoseLoadFailure(connection, localPackageJsonPath);
        return undefined;
    }

    // Try to check if package.json can be resolved (for better error messages)
    const aglintPackageJsonPath = await resolveModulePath(
        dir,
        `${AGLINT_PACKAGE_NAME}/package.json`,
        packageManager,
        (message: string) => {
            connection.tracer.log(`[lsp] ${message}`);
        },
    );

    if (aglintPackageJsonPath && (await fileExists(aglintPackageJsonPath))) {
        // Package exists globally but can't be loaded
        connection.console.error(
            '[lsp] AGLint is installed globally but cannot be loaded (likely incompatible version)',
        );
    } else {
        // Package is truly not installed
        connection.console.info('[lsp] AGLint package is not installed');
    }

    return undefined;
}

/**
 * Load AGLint submodules (linter and CLI).
 *
 * @param connection Language server connection.
 * @param dir Workspace root path.
 * @param packageManager Package manager name.
 * @param aglint Main AGLint module.
 * @param aglintPath Path to AGLint main module.
 *
 * @returns LoadedAglint instance or undefined if loading failed.
 */
async function loadAglintSubmodules(
    connection: Connection,
    dir: string,
    packageManager: PackageManager,
    aglint: typeof AGLint,
    aglintPath: string,
): Promise<LoadedAglint | undefined> {
    // Resolve linter module
    const linterPath = await resolveModulePath(
        dir,
        `${AGLINT_PACKAGE_NAME}/linter`,
        packageManager,
        (message: string) => {
            connection.tracer.log(`[lsp] ${message}`);
        },
    );
    if (!linterPath) {
        connection.console.error('[lsp] Failed to resolve AGLint linter module');
        return undefined;
    }

    // Resolve CLI module
    const cliPath = await resolveModulePath(
        dir,
        `${AGLINT_PACKAGE_NAME}/cli`,
        packageManager,
        (message: string) => {
            connection.tracer.log(`[lsp] ${message}`);
        },
    );
    if (!cliPath) {
        connection.console.error('[lsp] Failed to resolve AGLint CLI module');
        return undefined;
    }

    // Convert file paths to file:// URLs for dynamic import (required on Windows)
    const linterUrl = pathToFileURL(linterPath).toString();
    const cliUrl = pathToFileURL(cliPath).toString();

    // Load the submodules
    const cli = await importModule(cliUrl) as typeof AGLintCliModule;
    const pathAdapter = new cli.NodePathAdapter();
    const linter = await importModule(linterUrl) as typeof AGLintLinterModule;

    // aglintPath points to .../dist/index.js, we need to go up to the package root
    // and then to config-presets directory
    const packageRoot = pathAdapter.dirname(pathAdapter.dirname(aglintPath));
    const presetsRoot = pathAdapter.join(packageRoot, 'config-presets');

    return new LoadedAglint(
        linter,
        cli,
        presetsRoot,
        aglint.version,
        aglintPath,
        connection,
        dir,
        packageManager,
    );
}

/**
 * AGLint that is listed in a package.json, but not installed.
 */
interface MissingAglint {
    /**
     * Path of the folder of the package.json: the workspace root or a folder above it.
     */
    folder: string;

    /**
     * Command that installs AGLint in that folder.
     */
    installCommand: string;
}

/**
 * Find out if the workspace depends on AGLint, but it is not installed there, e.g. because the user has just cloned
 * the repository.
 *
 * @param dir Workspace root path.
 *
 * @returns The missing AGLint, or undefined if AGLint is installed or it is not listed in any package.json.
 */
export async function findMissingAglint(dir: string): Promise<MissingAglint | undefined> {
    // In a monorepo, AGLint is often only listed in the root
    const folders = getFolderAndParents(dir);

    // With Yarn Plug'n'Play packages are not in node_modules, so we do not know if AGLint is installed.
    // The extension could not load it anyway
    if (tryResolveAglintPackage(dir) || folders.some((folder) => existsSync(join(folder, '.pnp.cjs')))) {
        return undefined;
    }

    const listingFolder = folders.find((folder) => {
        const packageJson = readPackageJson(folder);

        return DEPENDENCY_FIELDS.some((field) => packageJson?.[field]?.[AGLINT_PACKAGE_NAME] !== undefined);
    });

    return listingFolder
        ? { folder: listingFolder, installCommand: await getDependencyInstallCommand(listingFolder) }
        : undefined;
}

/**
 * Check if AGLint is in node_modules, and its version is supported.
 *
 * @param dir Workspace root path.
 *
 * @returns True if a supported version is there, even if its installation is not complete.
 */
export function hasSupportedAglint(dir: string): boolean {
    const packageDir = findInPackage(dir, AGLINT_PACKAGE_NAME);

    return packageDir !== undefined && satisfies(readPackageJson(packageDir)?.version, `>=${MIN_AGLINT_VERSION}`);
}

/**
 * Find out why the AGLint in node_modules cannot be loaded, e.g. because its installation is still in progress.
 * This process does not load anything from AGLint, so it can load AGLint later.
 *
 * @param dir Workspace root path.
 *
 * @returns Description of the problem. It is undefined if AGLint can be loaded, if it is not in node_modules,
 * or if its version is not supported.
 */
export async function findInstallationProblem(dir: string): Promise<string | undefined> {
    const packageDir = findInPackage(dir, AGLINT_PACKAGE_NAME);
    if (packageDir && !readPackageJson(packageDir)) {
        return 'its package.json is missing or invalid';
    }

    // Waiting does not help if the version is not supported, and the loader logs it
    if (!hasSupportedAglint(dir)) {
        return undefined;
    }

    return findImportError(dir, [AGLINT_PACKAGE_NAME, `${AGLINT_PACKAGE_NAME}/linter`, `${AGLINT_PACKAGE_NAME}/cli`]);
}

/**
 * Load the installed AGLint module.
 *
 * @param connection Language server connection.
 * @param dir Workspace root path.
 *
 * @returns The loaded AGLint module or undefined if it could not be loaded.
 */
export async function loadAglintModule(
    connection: Connection,
    dir: string,
): Promise<LoadedAglint | undefined> {
    const packageManager = await detectPackageManager(dir);

    // Try to resolve the main AGLint module
    const aglintPath = await resolveModulePath(
        dir,
        AGLINT_PACKAGE_NAME,
        packageManager,
        (message: string) => {
            connection.tracer.log(`[lsp] ${message}`);
        },
    );

    if (aglintPath) {
        connection.console.info(`[lsp] AGLint found at: ${aglintPath}`);
    }

    // If resolution failed, try fallback methods and return early
    if (!aglintPath) {
        return tryFallbackResolution(connection, dir, packageManager);
    }

    // Load the main AGLint module
    const externalAglintUrlPath = pathToFileURL(aglintPath).toString();

    try {
        const aglint = await importModule(externalAglintUrlPath) as typeof AGLint;

        // Check version compatibility
        if (!satisfies(aglint.version, `>=${MIN_AGLINT_VERSION}`)) {
            const suffix = `version: ${aglint.version}, minimum required version: ${MIN_AGLINT_VERSION}`;
            connection.console.error(
                `[lsp] External AGLint module version is not compatible with the VSCode extension (${suffix})`,
            );
            return undefined;
        }

        // Load submodules (linter and CLI)
        return await loadAglintSubmodules(
            connection,
            dir,
            packageManager,
            aglint,
            aglintPath,
        );
    } catch (error: unknown) {
        connection.console.error(
            // eslint-disable-next-line max-len
            `[lsp] Failed to load external AGLint module from: ${aglintPath}, because of the following error: ${getErrorMessage(error)}`,
        );
        return undefined;
    }
}
