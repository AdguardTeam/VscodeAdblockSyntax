import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import { isAbsolute, join } from 'node:path';

import preferredPM from 'preferred-pm';

import { getFolderAndParents, readPackageJson } from './package-json';

/**
 * Checks if the current platform is Windows.
 */
const isWindows = os.platform() === 'win32';

/**
 * Maximum time in milliseconds to wait for a package manager in one lookup, even if the lookup needs several commands.
 * The server cannot do anything else in this time.
 */
const LOOKUP_TIMEOUT = 5000;

export type TraceFunction = (message: string) => void;

export const NPM = 'npm' as const;
export const YARN = 'yarn' as const;
export const PNPM = 'pnpm' as const;
export const BUN = 'bun' as const;

export type PackageManager = typeof NPM | typeof YARN | typeof PNPM | typeof BUN;

/**
 * Supported package managers and their lock files.
 */
const LOCK_FILES: ReadonlyMap<PackageManager, readonly string[]> = new Map([
    [NPM, ['package-lock.json', 'npm-shrinkwrap.json']],
    [YARN, ['yarn.lock']],
    [PNPM, ['pnpm-lock.yaml']],
    [BUN, ['bun.lock', 'bun.lockb']],
]);

/**
 * Checks if a name is the name of a supported package manager.
 * The names in the files of the workspace can be any text, so they must be checked before they are used.
 *
 * @param name Name to check.
 *
 * @returns True if the package manager is supported.
 */
function isPackageManager(name: string | undefined): name is PackageManager {
    return (LOCK_FILES as ReadonlyMap<unknown, unknown>).has(name);
}

/**
 * Runs a command and returns the output.
 * Based on VSCode language server implementation.
 *
 * @param command Command to run.
 * @param args Command arguments.
 * @param timeout Maximum time in milliseconds to wait for the command.
 * @param tracer Tracer function.
 *
 * @returns The output of the command or undefined if it failed.
 */
function run(command: string, args: string[], timeout: number, tracer?: TraceFunction): string | undefined {
    const env: typeof process.env = Object.create(null);
    Object.keys(process.env).forEach((key) => {
        env[key] = process.env[key];
    });
    env.NO_UPDATE_NOTIFIER = 'true';

    const options: SpawnSyncOptionsWithStringEncoding = {
        encoding: 'utf8',
        env,
        timeout,
        // Without this, a command that ignores the default signal would still block the server
        killSignal: 'SIGKILL',
    };

    // On Windows, use .cmd extension and shell
    let cmd = command;
    if (isWindows) {
        cmd = `${command}.cmd`;
        options.shell = true;
    }

    const handler = () => {};
    try {
        process.on('SIGPIPE', handler);
        const { stdout, error } = spawnSync(cmd, args, options);

        // E.g. the package manager is not installed, or it did not finish in time
        if (error) {
            throw error;
        }

        if (!stdout) {
            if (tracer) {
                tracer(`'${cmd} ${args.join(' ')}' didn't return a value.`);
            }
            return undefined;
        }

        const out = stdout.trim();

        if (tracer) {
            tracer(`'${cmd} ${args.join(' ')}' returned: ${out}`);
        }

        if (out && isAbsolute(out)) {
            return out;
        }

        if (tracer) {
            tracer(`Command returned non-absolute path for "${cmd} ${args.join(' ')}": "${out}"`);
        }
    } catch (e) {
        if (tracer) {
            tracer(`Failed running "${cmd} ${args.join(' ')}": ${String(e)}`);
        }
    } finally {
        process.removeListener('SIGPIPE', handler);
    }
    return undefined;
}

/**
 * Creates a function that runs the commands of one lookup. The commands share the time limit of the lookup.
 *
 * @param tracer Tracer function.
 *
 * @returns Function that returns the output of a command, or undefined if it failed or there is no time left.
 */
function createLookup(tracer?: TraceFunction) {
    const deadline = Date.now() + LOOKUP_TIMEOUT;

    return (command: string, args: string[]): string | undefined => {
        const timeout = deadline - Date.now();

        // `spawnSync` would wait without a limit if the timeout was 0
        if (timeout <= 0) {
            tracer?.(`Skipped "${command} ${args.join(' ')}", because the time limit of the lookup is reached`);
            return undefined;
        }

        return run(command, args, timeout, tracer);
    };
}

/**
 * Finds the global node_modules directory for npm.
 *
 * @param tracer Tracer function.
 *
 * @returns The global node_modules directory for npm or undefined if it could not be found.
 */
export function findNpmRoot(tracer?: TraceFunction) {
    const lookup = createLookup(tracer);

    // Try direct approach first (faster)
    const direct = lookup('npm', ['root', '-g']);
    if (direct) {
        return direct;
    }

    // Fallback: use `npm config get prefix` like VSCode does
    // This is more reliable on Windows where the path structure is different
    const prefix = lookup('npm', ['config', 'get', 'prefix']);
    if (!prefix || prefix.length === 0) {
        return undefined;
    }

    // On Windows: prefix\node_modules
    // On Unix: prefix/lib/node_modules
    const candidate = isWindows ? join(prefix, 'node_modules') : join(prefix, 'lib', 'node_modules');

    if (existsSync(candidate)) {
        if (tracer) {
            tracer(`Found npm global node_modules via prefix at: ${candidate}`);
        }
        return candidate;
    }

    return undefined;
}

/**
 * Finds the global node_modules directory for yarn.
 *
 * @param tracer Tracer function.
 *
 * @returns The global node_modules directory for yarn or undefined if it could not be found.
 */
export function findYarnRoot(tracer?: TraceFunction) {
    const lookup = createLookup(tracer);

    // Yarn Classic: `yarn global dir` prints the global node_modules directory
    // Yarn Berry still supports global installs via plugin; fall back to config if needed
    const dir = lookup('yarn', ['global', 'dir']);
    if (dir) {
        return dir;
    }

    // Yarn Berry: try reading the configured global folder (if present)
    const berry = lookup('yarn', ['config', 'get', 'globalFolder']);
    if (berry && existsSync(berry)) {
        const candidate = join(berry, 'global', 'node_modules');

        if (existsSync(candidate)) {
            return candidate;
        }
    }
    return undefined;
}

/**
 * Finds the global node_modules directory for pnpm.
 *
 * @param tracer Tracer function.
 *
 * @returns The global node_modules directory for pnpm or undefined if it could not be found.
 */
export function findPnpmRoot(tracer?: TraceFunction) {
    // pnpm: `pnpm root -g` prints the global node_modules directory
    return createLookup(tracer)('pnpm', ['root', '-g']);
}

/**
 * Finds the global bin directory for pnpm.
 *
 * @param tracer Tracer function.
 *
 * @returns The global bin directory for pnpm or undefined if it could not be found.
 */
export function findPnpmBin(tracer?: TraceFunction) {
    // pnpm: `pnpm bin -g` prints the global bin dir (may require `pnpm setup` first)
    return createLookup(tracer)('pnpm', ['bin', '-g']);
}

/**
 * Finds the global node_modules directory for bun.
 *
 * @param tracer Tracer function.
 *
 * @returns The global node_modules directory for bun or undefined if it could not be found.
 */
export function findBunRoot(tracer?: TraceFunction) {
    // Bun uses ~/.bun by default; configurable via bunfig.toml [install.globalDir]
    // If BUN_INSTALL is set, prefer it.
    const bunInstall = process.env.BUN_INSTALL ?? join(os.homedir(), '.bun');
    const candidate = join(bunInstall, 'install', 'global', 'node_modules');
    if (existsSync(candidate)) {
        if (tracer) {
            tracer(`Found Bun global node_modules at ${candidate}`);
        }
        return candidate;
    }
    // If the user customized bunfig, we could try to read bunfig.toml, but that's optional.
    return undefined;
}

/**
 * Finds the global node_modules directory for the specified package manager.
 *
 * @param packageManager The package manager to find the global node_modules directory for.
 * @param tracer Tracer function.
 *
 * @returns The global node_modules directory for the specified package manager or undefined if it could not be found.
 */
export async function findGlobalPathForPackageManager(
    packageManager: PackageManager,
    tracer?: TraceFunction,
): Promise<string | undefined> {
    switch (packageManager) {
        case NPM: return findNpmRoot(tracer);
        case YARN: return findYarnRoot(tracer);
        case PNPM: return findPnpmRoot(tracer);
        case BUN: return findBunRoot(tracer);
        default: return undefined;
    }
}

/**
 * Detects the package manager whose global packages the workspace can use.
 *
 * It does not read the `packageManager` field, because the global AGLint may come from another package manager.
 *
 * @param dir Workspace root path.
 *
 * @returns Package manager name. If it cannot be detected or it is not supported, it is npm.
 */
export async function detectPackageManager(dir: string): Promise<PackageManager> {
    try {
        const name = (await preferredPM(dir))?.name;

        return isPackageManager(name) ? name : NPM;
    } catch {
        // E.g. node_modules/.modules.yaml is not valid
        return NPM;
    }
}

/**
 * Gets the command that installs the dependencies listed in the package.json of a folder.
 *
 * The nearest folder decides that has a `packageManager` field or a lock file. `preferred-pm` alone is not enough:
 * it does not read the field, and it takes the packages of a Bun workspace for Yarn packages.
 *
 * @param dir Path of the folder.
 *
 * @returns The command, e.g. `pnpm install`.
 */
export async function getDependencyInstallCommand(dir: string): Promise<string> {
    for (const folder of getFolderAndParents(dir)) {
        // E.g. pnpm@10.0.0
        const name = String(readPackageJson(folder)?.packageManager).split('@')[0];
        if (isPackageManager(name)) {
            return `${name} install`;
        }

        for (const [packageManager, lockFiles] of LOCK_FILES) {
            if (lockFiles.some((lockFile) => existsSync(join(folder, lockFile)))) {
                return `${packageManager} install`;
            }
        }
    }

    const packageManager = await detectPackageManager(dir);

    // `preferred-pm` takes every workspace without a lock file for a Yarn workspace, but npm has workspaces too
    return `${packageManager === YARN ? NPM : packageManager} install`;
}

/**
 * Gets the installation command for the specified package manager.
 *
 * @param pm The package manager to get the installation command for.
 * @param pkg The package to install.
 * @param global Whether to install the package globally.
 *
 * @returns The installation command for the specified package manager.
 */
export function getInstallationCommand(pm: PackageManager, pkg: string, global = false) {
    switch (pm) {
        case NPM: return `npm install ${global ? '-g ' : ''}${pkg}`;
        case YARN: return global ? `yarn global add ${pkg}` : `yarn add ${pkg}`; // fix
        case PNPM: return `pnpm ${global ? 'add -g' : 'add'} ${pkg}`; // prefer `add`
        case BUN: return `bun ${global ? 'add -g' : 'add'} ${pkg}`; // prefer `add`
        default: return 'Unknown package manager';
    }
}
