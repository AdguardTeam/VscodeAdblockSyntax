/**
 * @file Linting orchestration - public APIs for linting operations.
 */

import { fileURLToPath } from 'node:url';

import type { LinterConfigFile } from '@adguard/aglint/cli';
import type { LinterConfig } from '@adguard/aglint/linter';
import { AGLINT_STATUS_NOTIFICATION } from '@vscode-adblock-syntax/shared';
import type { Connection, Diagnostic, TextDocuments } from 'vscode-languageserver/node';
import type { TextDocument } from 'vscode-languageserver-textdocument';

import type { ServerContext } from '../context/server-context';
import { getErrorMessage, getErrorStack } from '../utils/error';
import { isFileUri } from '../utils/uri';

import {
    createLinterRunOptions,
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
 * Convert the resolved config of a file to the config of the linter. It keeps every option,
 * because the installed AGLint may have more of them than the version that we know.
 *
 * @param config Resolved config of the file.
 *
 * @returns Linter config.
 */
function normalizeLinterConfig(config: LinterConfigFile): LinterConfig {
    return { ...config, rules: config.rules ?? {} };
}

/**
 * Check if inline config comments, such as `aglint-disable-next-line`, have an effect in the document.
 *
 * @param textDocument Document to check.
 * @param serverContext Server context.
 *
 * @returns False if the config of the document turns them off, true otherwise.
 */
export async function isInlineConfigAllowed(
    textDocument: TextDocument,
    serverContext: ServerContext,
): Promise<boolean> {
    try {
        const config = await getLinterConfig(textDocument, serverContext);

        return !config || normalizeLinterConfig(config).allowInlineConfig !== false;
    } catch (error: unknown) {
        serverContext.connection.console.error(
            `[lsp] Failed to get the config of the document: ${textDocument.uri}, ${getErrorMessage(error)}`,
        );
        return true;
    }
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
 * Notify the client if AGLint failed to lint or fix a document, or if it works again for every open document.
 *
 * @param uri URI of the document.
 * @param error Error message of the last run, or undefined if there was no error or the document was closed.
 * @param serverContext Server context.
 * @param connection Language server connection.
 */
export async function updateLintingStatus(
    uri: string,
    error: string | undefined,
    serverContext: ServerContext,
    connection: Connection,
): Promise<void> {
    const { failedDocuments, settings } = serverContext;

    if (error !== undefined) {
        failedDocuments.add(uri);
        await connection.sendNotification(AGLINT_STATUS_NOTIFICATION, { error });
        return;
    }

    if (failedDocuments.delete(uri) && failedDocuments.size === 0) {
        await connection.sendNotification(AGLINT_STATUS_NOTIFICATION, { aglintEnabled: settings.enableAglint });
    }
}

/**
 * Lint the document and send the diagnostics to VSCode. The result is dropped if it is outdated, i.e. the document
 * was changed, closed or linted again (e.g. with a new config), or AGLint was disabled while the document was linted.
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

    // Changes update the same document object, so the version has to be saved
    const { uri, version } = textDocument;

    const linting = Symbol(uri);
    serverContext.latestLintings.set(textDocument, linting);

    const isOutdated = () => (
        !isDocumentOpen(textDocument, serverContext)
        || serverContext.latestLintings.get(textDocument) !== linting
        || textDocument.version !== version
        || !serverContext.settings.enableAglint
    );

    const sendDiagnostics = (diagnostics: Diagnostic[]) => {
        if (!isOutdated()) {
            connection.sendDiagnostics({ uri, diagnostics });
        }
    };

    let errorMessage: string | undefined;

    try {
        // Check if document should be linted
        if (!(await shouldLintDocument(textDocument, serverContext))) {
            sendDiagnostics([]);
            return;
        }

        // Get linter config
        const config = await getLinterConfig(textDocument, serverContext);
        if (!config) {
            sendDiagnostics([]);
            return;
        }

        // Do not lint the whole file if the result would be dropped
        if (isOutdated()) {
            return;
        }

        // Normalize config for linting
        const normalizedConfig = normalizeLinterConfig(config);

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
            isOutdated,
        );

        sendDiagnostics(diagnostics);
    } catch (error: unknown) {
        errorMessage = getErrorMessage(error);

        let message = `AGLint failed to lint the document: ${uri}, got error: ${errorMessage}`;
        const stack = getErrorStack(error);
        if (stack) {
            message += `, ${stack}`;
        }
        connection.console.error(`[lsp] ${message}`);

        // Reset the diagnostics for the document
        sendDiagnostics([]);
    } finally {
        // The close handler has already removed the error of a closed document, so nothing would remove a new one
        if (!isOutdated()) {
            await updateLintingStatus(uri, errorMessage, serverContext, connection);
        }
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
 * Remove all diagnostics of a document.
 *
 * @param uri URI of the document.
 * @param connection Language server connection.
 */
export function removeDiagnostics(uri: string, connection: Connection): void {
    connection.sendDiagnostics({ uri, diagnostics: [] });
}

/**
 * Remove all diagnostics from all open text documents.
 *
 * @param documents Text document manager.
 * @param connection Language server connection.
 */
export function removeAllDiagnostics(documents: TextDocuments<TextDocument>, connection: Connection): void {
    documents.all().forEach(({ uri }) => removeDiagnostics(uri, connection));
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

/**
 * Get the text of the document with every automatic fix of AGLint applied. The document itself is not changed.
 *
 * @param textDocument Document to fix.
 * @param serverContext Server context.
 *
 * @returns Fixed text or undefined if the document is not lintable.
 */
export async function getFixedText(
    textDocument: TextDocument,
    serverContext: ServerContext,
): Promise<string | undefined> {
    if (!(await shouldLintDocument(textDocument, serverContext))) {
        return undefined;
    }

    const config = await getLinterConfig(textDocument, serverContext);
    if (!config) {
        return undefined;
    }

    const { fixedSource } = await serverContext.aglintContext!.aglint.linter.lintWithFixes(
        createLinterRunOptions(textDocument, serverContext, normalizeLinterConfig(config)),
    );

    return fixedSource;
}
