/**
 * @file Settings operations - configuration and settings management for the language server.
 */

import { pathToFileURL } from 'node:url';

import { AGLINT_STATUS_NOTIFICATION } from '@vscode-adblock-syntax/shared';
import debounce, { type DebouncedFunction } from 'debounce';
import type { Connection } from 'vscode-languageserver/node';

import { AglintContext } from '../context/aglint-context';
import type { ServerContext } from '../context/server-context';
import { refreshLinter, removeAllDiagnostics } from '../linting/orchestration';
import { defaultSettings } from '../settings';
import { getErrorMessage } from '../utils/error';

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
 * Initialize AGLint context if needed.
 *
 * @param serverContext Server context.
 * @param connection Language server connection.
 *
 * @returns True if initialization succeeded or was not needed, false if failed.
 */
async function ensureAglintContext(
    serverContext: ServerContext,
    connection: Connection,
): Promise<boolean> {
    // Check if initialization is needed
    if (
        serverContext.aglintContext
        || serverContext.aglintLoadingFailed
        || serverContext.aglintLoading
    ) {
        return true;
    }

    if (!serverContext.workspaceRoot) {
        connection.console.error('[lsp] Workspace root is not defined');
        removeAllDiagnostics(serverContext.documents, connection);
        return false;
    }

    // Set loading flag to prevent concurrent initialization
    serverContext.setAglintLoading(true);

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
    } finally {
        // Always clear loading flag
        serverContext.setAglintLoading(false);
    }

    serverContext.updateAglintContext(context);

    if (!context) {
        serverContext.setAglintLoadingFailed(true);
        connection.console.info(
            '[lsp] AGLint loading failed. Will retry when package.json or node_modules changes.',
        );
        removeAllDiagnostics(serverContext.documents, connection);
        return false;
    }

    return true;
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
 */
export async function pullSettings(serverContext: ServerContext, connection: Connection): Promise<void> {
    const previousEnableAglint = serverContext.settings.enableAglint;
    const previousEnableCache = serverContext.settings.enableInMemoryAglintCache;

    // Fetch updated settings
    await fetchSettings(serverContext, connection);

    // Check if we need to process settings changes
    if (!shouldProcessSettings(serverContext, previousEnableAglint, previousEnableCache)) {
        return;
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
        return;
    }

    connection.console.debug('[lsp] AGLint integration is enabled');

    // Initialize AGLint context if needed
    const contextReady = await ensureAglintContext(serverContext, connection);

    // Loading may have failed earlier too, but the notification above has replaced that error.
    // The user may have disabled AGLint during the loading
    if (serverContext.aglintLoadingFailed && serverContext.settings.enableAglint) {
        connection.sendNotification(AGLINT_STATUS_NOTIFICATION, { error: 'AGLint could not be loaded' });
    }

    if (!contextReady) {
        return;
    }

    await refreshLinter(serverContext, connection);
}

/**
 * Create a debounced function to retry AGLint loading after package.json or node_modules changes.
 * Waits 2 seconds for file system operations to settle before attempting reload.
 *
 * @param serverContext Server context.
 * @param connection Language server connection.
 *
 * @returns Debounced retry function.
 */
export function createRetryAglintLoading(
    serverContext: ServerContext,
    connection: Connection,
): DebouncedFunction<() => Promise<void>> {
    return debounce(async () => {
        if (serverContext.aglintLoadingFailed && !serverContext.aglintLoading) {
            connection.console.info('[lsp] Retrying AGLint loading after package changes settled');
            serverContext.setAglintLoadingFailed(false);
            await pullSettings(serverContext, connection);
        }
    }, 2000);
}
