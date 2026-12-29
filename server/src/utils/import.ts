import { execFile } from 'node:child_process';

/**
 * Helper function to import the module dynamically.
 *
 * @param path Path to the module.
 *
 * @returns Loaded module.
 *
 * @throws If the module cannot be found.
 */
export const importModule = async (path: string): Promise<any> => {
    const module = await import(/* webpackIgnore: true */ path);

    // Module may have a default export
    if ('default' in module) {
        return module.default;
    }

    return module;
};

/**
 * Script that imports the modules given in its arguments, and prints the error if it fails.
 * It finds the modules like the server, see `resolveModulePath`. Its first argument is the folder that needs them,
 * because the working directory is always a real path, but the server searches from the path of the workspace,
 * which may be a symbolic link.
 */
const IMPORT_SCRIPT = `
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const [dir, ...names] = process.argv.slice(1);
const { resolve } = createRequire(dir + '/package.json');
Promise.all(names.map(async (name) => import(pathToFileURL(resolve(name))))).then(
    () => process.exit(0),
    (error) => process.stdout.write(String(error), () => process.exit(1)),
);
`;

/**
 * Time limit of the import in the new process, in milliseconds.
 */
const IMPORT_TIMEOUT = 30_000;

/**
 * Check in a new process if modules can be imported.
 *
 * Node.js remembers which packages were missing. If this process imports a package while it is being installed,
 * the import may fail even after the installation is complete.
 *
 * @param cwd Folder that needs the modules.
 * @param moduleNames Names of the modules.
 * @param timeout Time limit of the import, in milliseconds.
 *
 * @returns The error of the import. It is undefined if the modules can be imported, or if the new process cannot be
 * started, so only this process can try the import.
 */
export function findImportError(
    cwd: string,
    moduleNames: string[],
    timeout = IMPORT_TIMEOUT,
): Promise<string | undefined> {
    return new Promise((resolve) => {
        execFile(
            process.execPath,
            ['--eval', IMPORT_SCRIPT, '--', cwd, ...moduleNames],
            // In VSCode, the executable is Electron
            { cwd, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout },
            (error, stdout) => {
                if (error?.killed) {
                    resolve(`the import did not finish in ${timeout / 1000} seconds`);
                } else if (!error || typeof error.code === 'string') {
                    // The code is a text, e.g. ENOENT, if the process was not started. Otherwise, it is the exit code
                    resolve(undefined);
                } else {
                    const reason = error.signal ? `signal ${error.signal}` : `exit code ${error.code}`;
                    // E.g. a module may end the process itself, so there is no text
                    resolve(stdout.trim() || `the import ended with ${reason}`);
                }
            },
        );
    });
}
