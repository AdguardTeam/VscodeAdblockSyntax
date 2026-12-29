/**
 * @file Linting orchestration - public APIs for linting operations.
 */

import { fileURLToPath } from 'node:url';

import type { LinterConfigFile } from '@adguard/aglint/cli';
import type { LinterConfig } from '@adguard/aglint/linter';
import { AGLINT_STATUS_NOTIFICATION } from '@vscode-adblock-syntax/shared';
import type { Connection, TextDocuments } from 'vscode-languageserver/node';
import type { TextDocument } from 'vscode-languageserver-textdocument';

import type { ServerContext } from '../context/server-context';
import { getErrorMessage, getErrorStack } from '../utils/error';
import { isFileUri } from '../utils/uri';

import {
    LINT_FILE_DEBOUNCE_DELAY,
    performLinting,
    shouldLintDocument,
    tryGetCachedDiagnostics,
} from './helpers';

/**
 * Get the linter config for the given document.
 *
 * @param textDocument Document to get the linter config for.
 * @param serverContext Server context.
 *
 * @returns Linter config for the document or undefined if the document is not lintable.
 */
export async function getLinterConfig(
    textDocument: TextDocument,
    serverContext: ServerContext,
): Promise<LinterConfigFile | undefined> {
    // e.g. new unsaved documents
    if (!isFileUri(textDocument.uri) || !serverContext.workspaceRoot || !serverContext.aglintContext) {
        return undefined;
    }

    const config = await serverContext.aglintContext.linterTree.getResolvedConfig(fileURLToPath(textDocument.uri));

    return config;
}

/**
 * Check if the document is still open. If it was closed and opened again, it is another document.
 *
 * @param textDocument Document to check.
 * @param serverContext Server context.
 *
 * @returns True if the document is still open.
 */
function isDocumentOpen(textDocument: TextDocument, serverContext: ServerContext): boolean {
    return serverContext.documents.get(textDocument.uri) === textDocument;
}

/**
 * Notify the client if linting of a document failed, or if every open document can be linted again.
 *
 * @param uri URI of the document.
 * @param error Error message of the last linting, or undefined if there was no error or the document was closed.
 * @param serverContext Server context.
 * @param connection Language server connection.
 */
export async function updateLintingStatus(
    uri: string,
    error: string | undefined,
    serverContext: ServerContext,
    connection: Connection,
): Promise<void> {
    const { failedDocuments, documents, settings } = serverContext;

    // The document may be closed while it is linted. Nothing would remove its error after that
    if (error !== undefined && documents.get(uri)) {
        failedDocuments.add(uri);
        await connection.sendNotification(AGLINT_STATUS_NOTIFICATION, { error });
        return;
    }

    if (failedDocuments.delete(uri) && failedDocuments.size === 0) {
        await connection.sendNotification(AGLINT_STATUS_NOTIFICATION, { aglintEnabled: settings.enableAglint });
    }
}

/**
 * Lint the document and send the diagnostics to VSCode. The document may be closed at any time,
 * its diagnostics are not sent after that.
 *
 * @param textDocument Document to lint.
 * @param serverContext Server context.
 * @param connection Language server connection.
 */
export async function lintFile(
    textDocument: TextDocument,
    serverContext: ServerContext,
    connection: Connection,
): Promise<void> {
    // Linting is delayed, so the document may already be closed
    if (!isDocumentOpen(textDocument, serverContext)) {
        return;
    }

    let errorMessage: string | undefined;

    try {
        // Check if document should be linted
        if (!(await shouldLintDocument(textDocument, serverContext))) {
            connection.sendDiagnostics({ uri: textDocument.uri, diagnostics: [] });
            return;
        }

        // Get linter config
        const config = await getLinterConfig(textDocument, serverContext);
        if (!config) {
            connection.sendDiagnostics({ uri: textDocument.uri, diagnostics: [] });
            return;
        }

        // Normalize config for linting
        const normalizedConfig: LinterConfig = {
            platforms: config.platforms,
            rules: config.rules ?? {},
            allowInlineConfig: true,
        };

        // Try to get from cache first
        const cachedDiagnostics = tryGetCachedDiagnostics(
            textDocument,
            serverContext,
            connection,
            normalizedConfig,
        );

        // Perform actual linting
        const diagnostics = cachedDiagnostics ?? await performLinting(
            textDocument,
            serverContext,
            connection,
            normalizedConfig,
        );

        if (isDocumentOpen(textDocument, serverContext)) {
            connection.sendDiagnostics({ uri: textDocument.uri, diagnostics });
        }
    } catch (error: unknown) {
        errorMessage = getErrorMessage(error);

        let message = `AGLint failed to lint the document: ${textDocument.uri}, got error: ${errorMessage}`;
        const stack = getErrorStack(error);
        if (stack) {
            message += `, ${stack}`;
        }
        connection.console.error(`[lsp] ${message}`);

        // Reset the diagnostics for the document
        connection.sendDiagnostics({ uri: textDocument.uri, diagnostics: [] });
    } finally {
        await updateLintingStatus(textDocument.uri, errorMessage, serverContext, connection);
    }
}

/**
 * Create a debounced version of lintFile. Every document has its own timer,
 * so a change in one document does not cancel the linting of another one.
 *
 * @param serverContext Server context.
 * @param connection Language server connection.
 *
 * @returns Debounced lintFile function.
 */
export function createDebouncedLintFile(
    serverContext: ServerContext,
    connection: Connection,
): (textDocument: TextDocument) => void {
    const timers = new Map<string, NodeJS.Timeout>();

    return (textDocument: TextDocument) => {
        const { uri } = textDocument;

        clearTimeout(timers.get(uri));
        timers.set(uri, setTimeout(() => {
            timers.delete(uri);
            lintFile(textDocument, serverContext, connection);
        }, LINT_FILE_DEBOUNCE_DELAY));
    };
}

/**
 * Remove all diagnostics from all open text documents.
 *
 * @param documents Text document manager.
 * @param connection Language server connection.
 */
export function removeAllDiagnostics(documents: TextDocuments<TextDocument>, connection: Connection): void {
    documents.all().forEach((document) => {
        connection.sendDiagnostics({ uri: document.uri, diagnostics: [] });
    });
}

/**
 * Rebuild the cached paths and revalidate any open text documents.
 *
 * @param serverContext Server context.
 * @param connection Language server connection.
 */
export async function refreshLinter(serverContext: ServerContext, connection: Connection): Promise<void> {
    if (!serverContext.settings.enableAglint || !serverContext.workspaceRoot) {
        removeAllDiagnostics(serverContext.documents, connection);
        return;
    }

    // Revalidate any open text documents
    // Note: No need to clear cache here - cache keys include AGLint version,
    // so version changes are handled automatically
    serverContext.documents.all().forEach((doc) => lintFile(doc, serverContext, connection));
}
