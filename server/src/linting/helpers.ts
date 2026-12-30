/**
 * @file Internal helpers for linting operations.
 */

import { fileURLToPath } from 'node:url';

import type { LinterConfig, LinterRunOptions } from '@adguard/aglint/linter';
import type { Connection } from 'vscode-languageserver/node';
import type { TextDocument } from 'vscode-languageserver-textdocument';

import type { ServerContext } from '../context/server-context';
import { isFileUri } from '../utils/uri';

import { createLintCacheKey } from './cache';
import { convertLinterResultToDiagnostics } from './diagnostics';

/**
 * Debounce delay for linting files.
 * It is used to avoid too frequent linting when the user modifies the file.
 */
export const LINT_FILE_DEBOUNCE_DELAY = 100;

/**
 * Check if a document should be linted.
 *
 * @param textDocument Document to check.
 * @param serverContext Server context.
 *
 * @returns True if document should be linted.
 */
export async function shouldLintDocument(
    textDocument: TextDocument,
    serverContext: ServerContext,
): Promise<boolean> {
    if (
        !isFileUri(textDocument.uri)
        || !serverContext.workspaceRoot
        || !serverContext.settings.enableAglint
        || !serverContext.aglintContext
    ) {
        return false;
    }

    const documentPath = fileURLToPath(textDocument.uri);

    // The file of an open document may be missing, e.g. it was deleted or it is not saved yet.
    // AGLint cannot find the config for such files.
    if (!(await serverContext.aglintContext.fsAdapter.exists(documentPath))) {
        return false;
    }

    const isIgnored = await serverContext.aglintContext.linterTree.isIgnored(documentPath);
    return !isIgnored;
}

/**
 * Try to get diagnostics from cache.
 *
 * @param textDocument Document to lint.
 * @param serverContext Server context.
 * @param connection Language server connection.
 * @param config Linter config.
 *
 * @returns Cached diagnostics if found, undefined otherwise.
 */
export function tryGetCachedDiagnostics(
    textDocument: TextDocument,
    serverContext: ServerContext,
    connection: Connection,
    config: LinterConfig,
): ReturnType<typeof convertLinterResultToDiagnostics> | undefined {
    if (!serverContext.settings.enableInMemoryAglintCache) {
        return undefined;
    }

    const configHash = serverContext.aglintContext!.aglint.cli.getLinterConfigHash(config);
    const cacheKey = createLintCacheKey(
        textDocument.uri,
        serverContext.aglintContext!.aglint.version,
        textDocument.getText(),
        configHash,
    );

    const cachedDiagnostics = serverContext.lintingCache.get(cacheKey);
    if (cachedDiagnostics) {
        connection.console.debug(
            `[lsp] Linting completed for: ${fileURLToPath(textDocument.uri)} (from cache)`,
        );
    }

    return cachedDiagnostics;
}

/**
 * Create the options to run the linter on the document.
 *
 * @param textDocument Document to lint.
 * @param serverContext Server context.
 * @param config Linter config.
 *
 * @returns Linter options without metadata.
 */
export function createLinterRunOptions(
    textDocument: TextDocument,
    serverContext: ServerContext,
    config: LinterConfig,
): LinterRunOptions {
    const { aglint, debuggerInstance } = serverContext.aglintContext!;

    return {
        fileProps: {
            filePath: fileURLToPath(textDocument.uri),
            content: textDocument.getText(),
            cwd: serverContext.workspaceRoot!,
        },
        config,
        subParsers: aglint.linter.defaultSubParsers,
        loadRule: aglint.loadRule,
        debug: debuggerInstance.module('linter-core'),
    };
}

/**
 * Perform actual linting of the document.
 *
 * @param textDocument Document to lint.
 * @param serverContext Server context.
 * @param connection Language server connection.
 * @param config Linter config.
 * @param isOutdated Function that tells if the document or the settings changed since the linting started.
 *
 * @returns Diagnostics from linting.
 */
export async function performLinting(
    textDocument: TextDocument,
    serverContext: ServerContext,
    connection: Connection,
    config: LinterConfig,
    isOutdated: () => boolean,
): Promise<ReturnType<typeof convertLinterResultToDiagnostics>> {
    const documentPath = fileURLToPath(textDocument.uri);

    connection.console.debug(`[lsp] Linting file: ${documentPath}`);

    const linterRunOptions: LinterRunOptions = {
        ...createLinterRunOptions(textDocument, serverContext, config),
        // Need to include metadata to get the rule documentation
        includeMetadata: true,
    };

    const linterResult = await serverContext.aglintContext!.aglint.linter.lint(linterRunOptions);
    const diagnostics = convertLinterResultToDiagnostics(linterResult, serverContext.aglintContext!);

    // Store result in cache if caching is enabled. An outdated result belongs to an older version of the document
    if (serverContext.settings.enableInMemoryAglintCache && !isOutdated()) {
        const configHash = serverContext.aglintContext!.aglint.cli.getLinterConfigHash(config);
        const cacheKey = createLintCacheKey(
            textDocument.uri,
            serverContext.aglintContext!.aglint.version,
            linterRunOptions.fileProps.content,
            configHash,
        );
        serverContext.lintingCache.set(cacheKey, diagnostics);
    }

    connection.console.debug(`[lsp] Linting completed for: ${documentPath}`);

    return diagnostics;
}
