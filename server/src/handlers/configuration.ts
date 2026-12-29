/**
 * @file Settings operations - configuration and settings management for the language server.
 */

import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { AGLINT_STATUS_NOTIFICATION } from '@vscode-adblock-syntax/shared';
import { type Connection, MessageType, ShowMessageNotification } from 'vscode-languageserver/node';

import { AglintContext } from '../context/aglint-context';
import type { ServerContext } from '../context/server-context';
import { refreshLinter, removeAllDiagnostics } from '../linting/orchestration';
import { findInstallationProblem, findMissingAglint, hasSupportedAglint } from '../loaders/aglint';
import { defaultSettings } from '../settings';
import { getErrorMessage } from '../utils/error';

/**
 * Time between the last change of the packages and the first try to load AGLint again, in milliseconds.
 * It is doubled before every further try.
 */
const RETRY_DELAY = 2000;

/**
 * Longest time between two tries, in milliseconds.
 */
const MAX_RETRY_DELAY = 60_000;

/**
 * Number of the further tries if AGLint is incomplete. Together with the first one, they take about six minutes.
 */
const MAX_RETRY_COUNT = 9;

/**
 * Fetch settings from the workspace configuration.
 *
 * @param serverContext Server context.
 * @param connection Language server connection.
 */
async function fetchSettings(serverContext: ServerContext, connection: Connection): Promise<void> {
    if (serverContext.hasConfigurationCapability) {
        const scopeUri = serverContext.workspaceRoot
            ? pathToFileURL(serverContext.workspaceRoot).toString()
            : undefined;
        const receivedSettings = await connection.workspace.getConfiguration({ scopeUri, section: 'adblock' });

        // Update the settings. No need to validate them, VSCode does this for us based on the schema
        // specified in the package.json
        // Other LSP clients may send only some of the settings or nothing, so use the default ones for the rest
        serverContext.updateSettings({ ...defaultSettings, ...receivedSettings });
    } else {
        serverContext.updateSettings(defaultSettings);
    }
}

/**
 * Handle cache management when cache setting changes.
 *
 * @param serverContext Server context.
 * @param connection Language server connection.
 * @param previousEnableCache Previous cache enable state.
 */
function handleCacheChanges(
    serverContext: ServerContext,
    connection: Connection,
    previousEnableCache: boolean,
): void {
    if (previousEnableCache !== serverContext.settings.enableInMemoryAglintCache) {
        if (serverContext.settings.enableInMemoryAglintCache) {
            connection.console.info('[lsp] In-memory linting cache enabled');
        } else {
            connection.console.info('[lsp] In-memory linting cache disabled');
            serverContext.lintingCache.clear();
            connection.console.debug('[lsp] Cache cleared');
        }
    }
}

/**
 * Check if settings have changed and warrant a full refresh.
 *
 * @param serverContext Server context.
 * @param previousEnableAglint Previous AGLint enable state.
 * @param previousEnableCache Previous cache enable state.
 *
 * @returns True if settings changed and need processing.
 */
function shouldProcessSettings(
    serverContext: ServerContext,
    previousEnableAglint: boolean,
    previousEnableCache: boolean,
): boolean {
    // If nothing changed and AGLint is already initialized OR loading failed, skip heavy work
    if (
        (serverContext.aglintContext || serverContext.aglintLoadingFailed)
        && previousEnableAglint === serverContext.settings.enableAglint
        && previousEnableCache === serverContext.settings.enableInMemoryAglintCache
    ) {
        return false;
    }
    return true;
}

/**
 * Tell the user if AGLint is listed in package.json, but it is not installed.
 *
 * AGLint is loaded again whenever package.json or node_modules changes, so the user is only told once.
 *
 * @param workspaceRoot Workspace root path.
 * @param serverContext Server context.
 * @param connection Language server connection.
 */
async function reportMissingAglint(
    workspaceRoot: string,
    serverContext: ServerContext,
    connection: Connection,
): Promise<void> {
    if (serverContext.missingAglintReported) {
        return;
    }

    const missingAglint = await findMissingAglint(workspaceRoot);

    // The user may have disabled AGLint during the loading
    if (!missingAglint || !serverContext.settings.enableAglint) {
        return;
    }

    const { folder, installCommand } = missingAglint;
    // Only the packages of the workspace are watched, not the ones in the folders above it
    const message = folder === workspaceRoot
        ? `AGLint is listed in package.json, but not installed. Run '${installCommand}' to enable linting.`
        : `AGLint is listed in ${join(folder, 'package.json')}, but not installed. `
            + `Run '${installCommand}' there, then reload the window to enable linting.`;

    serverContext.setMissingAglintReported(true);
    // `connection.window.showWarningMessage` sends a request, which fails if the message is still open when
    // the window is closed. We do not need an answer, so a notification is enough.
    connection.sendNotification(ShowMessageNotification.type, {
        type: MessageType.Warning,
        message,
    });
}

/**
 * Initialize AGLint context if needed.
 *
 * @param serverContext Server context.
 * @param connection Language server connection.
 * @param isLastTry Whether to stop waiting for the end of the installation.
 *
 * @returns `ready` if initialization succeeded or was not needed, `incomplete` if AGLint has to be loaded later,
 * because its installation is not complete, `failed` otherwise.
 */
async function ensureAglintContext(
    serverContext: ServerContext,
    connection: Connection,
    isLastTry: boolean,
): Promise<'ready' | 'incomplete' | 'failed'> {
    // Check if initialization is needed
    if (
        serverContext.aglintContext
        || serverContext.aglintLoadingFailed
        || serverContext.aglintLoading
    ) {
        return 'ready';
    }

    if (!serverContext.workspaceRoot) {
        connection.console.error('[lsp] Workspace root is not defined');
        removeAllDiagnostics(serverContext.documents, connection);
        return 'failed';
    }

    // Set loading flag to prevent concurrent initialization
    serverContext.setAglintLoading(true);

    try {
        // The packages may be installed right now, e.g. in the terminal of the window that is just opened
        const problem = await findInstallationProblem(serverContext.workspaceRoot);
        // AGLint may also be installed later, while the global one is searched, so this has to be read before that
        const isInstalled = hasSupportedAglint(serverContext.workspaceRoot);

        // If only an empty folder is left, e.g. from an interrupted installation, the last try ignores it like the
        // loader, so a global AGLint can be used. In other cases, never import an incomplete AGLint in this process
        if (problem && (isInstalled || !isLastTry)) {
            serverContext.setAglintLoadingFailed(true);
            removeAllDiagnostics(serverContext.documents, connection);

            if (isLastTry) {
                connection.console.error(`[lsp] AGLint is installed, but it cannot be loaded: ${problem}`);
                return 'failed';
            }

            connection.console.info(`[lsp] AGLint cannot be loaded yet, will check it again: ${problem}`);
            return 'incomplete';
        }

        let context: AglintContext | undefined;

        try {
            context = await AglintContext.create(
                connection,
                serverContext.openDocuments,
                serverContext.workspaceRoot,
                serverContext.initialDebugMode,
            );
        } catch (error: unknown) {
            // E.g. something is missing from the installed AGLint
            connection.console.error(`[lsp] AGLint could not be initialized: ${getErrorMessage(error)}`);
        }

        serverContext.updateAglintContext(context);

        if (!context) {
            serverContext.setAglintLoadingFailed(true);
            connection.console.info(
                '[lsp] AGLint loading failed. Will retry when package.json or node_modules changes.',
            );
            if (isInstalled) {
                // The check above did not find a problem, so this process may remember something from another version
                connection.console.error(
                    '[lsp] AGLint is installed, but it could not be loaded. Reloading the window may help.',
                );
            }
            removeAllDiagnostics(serverContext.documents, connection);
            await reportMissingAglint(serverContext.workspaceRoot, serverContext, connection);
            return 'failed';
        }

        return 'ready';
    } finally {
        // Always clear loading flag
        serverContext.setAglintLoading(false);
    }
}

/**
 * Pull the settings from VSCode and update the settings variable. It also
 * re-builts the cached paths and revalidates any open text documents.
 *
 * "In this model the clients simply sends an empty change event to signal that the settings have
 * changed and must be reread".
 *
 * @see https://github.com/microsoft/vscode-languageserver-node/issues/380#issuecomment-414691493
 *
 * @param serverContext Server context.
 * @param connection Language server connection.
 * @param isLastTry Whether to stop waiting for the end of the installation of AGLint.
 *
 * @returns True if AGLint has to be loaded later, because its installation is not complete.
 */
export async function pullSettings(
    serverContext: ServerContext,
    connection: Connection,
    isLastTry = false,
): Promise<boolean> {
    const previousEnableAglint = serverContext.settings.enableAglint;
    const previousEnableCache = serverContext.settings.enableInMemoryAglintCache;

    // Fetch updated settings
    await fetchSettings(serverContext, connection);

    // Turning AGLint off and on tries the loading again. No file event tells us if a global AGLint is installed
    if (previousEnableAglint !== serverContext.settings.enableAglint) {
        serverContext.setAglintLoadingFailed(false);
    }

    // Check if we need to process settings changes
    if (!shouldProcessSettings(serverContext, previousEnableAglint, previousEnableCache)) {
        return false;
    }

    // Handle cache changes
    handleCacheChanges(serverContext, connection, previousEnableCache);

    // Send status notification about AGLint being enabled/disabled
    // It replaces every earlier error, and the documents are linted again below
    serverContext.failedDocuments.clear();
    connection.sendNotification(AGLINT_STATUS_NOTIFICATION, { aglintEnabled: serverContext.settings.enableAglint });

    // If AGLint is disabled, clean up and return early
    if (!serverContext.settings.enableAglint) {
        removeAllDiagnostics(serverContext.documents, connection);
        connection.console.debug('[lsp] AGLint is disabled');
        return false;
    }

    connection.console.debug('[lsp] AGLint integration is enabled');

    // Initialize AGLint context if needed
    const contextState = await ensureAglintContext(serverContext, connection, isLastTry);

    // Loading may have failed earlier too, but the notification above has replaced that error.
    // The user may have disabled AGLint during the loading
    if (serverContext.aglintLoadingFailed && serverContext.settings.enableAglint) {
        connection.sendNotification(AGLINT_STATUS_NOTIFICATION, { error: 'AGLint could not be loaded' });
    }

    if (contextState !== 'ready') {
        return contextState === 'incomplete';
    }

    await refreshLinter(serverContext, connection);
    return false;
}

/**
 * Create a function to retry AGLint loading after package.json or node_modules changes, or if AGLint is incomplete.
 *
 * It waits for file system operations to settle. Package managers may create the folder of AGLint long before its
 * files, and no other change is reported after that, so it checks an incomplete AGLint again and again, but less and
 * less often. It stops after about six minutes. After that, only a new change of the watched files or turning AGLint
 * off and on starts it again, e.g. the end of the installation of a dependency does not.
 *
 * @param serverContext Server context.
 * @param connection Language server connection.
 *
 * @returns Function that schedules the retry. A new call replaces the earlier one.
 */
export function createRetryAglintLoading(serverContext: ServerContext, connection: Connection): () => void {
    let timer: NodeJS.Timeout | undefined;

    /**
     * Schedule a try.
     *
     * @param retryCount Number of the earlier tries since the last change.
     */
    const schedule = (retryCount: number): void => {
        clearTimeout(timer);

        timer = setTimeout(async () => {
            // The packages changed during the loading. If it fails, AGLint has to be loaded again
            if (serverContext.aglintLoading) {
                schedule(retryCount);
                return;
            }

            if (!serverContext.aglintLoadingFailed || !serverContext.settings.enableAglint) {
                return;
            }

            connection.console.info('[lsp] Retrying AGLint loading after package changes settled');
            serverContext.setAglintLoadingFailed(false);

            const currentTimer = timer;
            const isIncomplete = await pullSettings(serverContext, connection, retryCount === MAX_RETRY_COUNT);

            // If something changed during the call, the next try is already scheduled
            if (isIncomplete && timer === currentTimer) {
                schedule(retryCount + 1);
            }
        }, Math.min(RETRY_DELAY * 2 ** retryCount, MAX_RETRY_DELAY));
    };

    return () => schedule(0);
}
