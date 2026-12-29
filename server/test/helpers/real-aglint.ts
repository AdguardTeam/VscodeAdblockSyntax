/* eslint-disable @typescript-eslint/no-restricted-imports */
/**
 * @file Test helper that runs the real AGLint.
 */

import * as linter from '@adguard/aglint/linter';
import { vi } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';

import { importModule } from '../../src/utils/import';

import { createMockConnection, createMockServerContext } from './mocks';

/**
 * Creates an open document with the given config, and a server context with the real AGLint.
 *
 * @param source Text of the document.
 * @param config Resolved config of the document.
 *
 * @returns Document, server context and mock functions.
 */
export function setupRealAglint(source: string, config: Record<string, unknown>) {
    const document = TextDocument.create('file:///test/workspace/filter.txt', 'adblock', 1, source);
    const lint = vi.fn(linter.lint);
    const lintWithFixes = vi.fn(linter.lintWithFixes);
    const getResolvedConfig = vi.fn(async () => config);
    const connection = { ...createMockConnection(), sendDiagnostics: vi.fn() };
    const context = createMockServerContext({
        connection,
        documents: { get: () => document } as any,
        aglintContext: {
            aglint: {
                linter: { ...linter, lint, lintWithFixes },
                loadRule: (name: string) => importModule(`@adguard/aglint/rules/${name}`),
            },
            debuggerInstance: { module: () => undefined },
            fsAdapter: { exists: async () => true },
            linterTree: { isIgnored: async () => false, getResolvedConfig },
        } as any,
    });

    return {
        document,
        context,
        connection,
        lint,
        lintWithFixes,
        getResolvedConfig,
    };
}
