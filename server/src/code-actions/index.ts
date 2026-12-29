/**
 * @file Code action handler - provides quick fixes for AGLint diagnostics and the source action that fixes everything.
 */

import { FIX_ALL_ACTION_KIND } from '@vscode-adblock-syntax/shared';
import {
    type CodeAction,
    CodeActionKind,
    type CodeActionParams,
    type Diagnostic,
} from 'vscode-languageserver/node';
import type { TextDocument } from 'vscode-languageserver-textdocument';

import type { ServerContext } from '../context/server-context';

import { createDisableAglintAction, createDisableRuleAction, createRemoveRuleAction } from './disable-rule';
import { createFixAction, createSuggestionActions } from './fix-actions';
import { createFixAllQuickFix, createFixAllSourceAction, resolveFixAllQuickFix } from './fix-all';

/**
 * Check if the client asks for the given kind of code actions. Kinds are hierarchical,
 * e.g. `source.fixAll` includes `source.fixAll.aglint`.
 *
 * @param requestedKinds Kinds that the client asks for.
 * @param kind Kind to check.
 *
 * @returns True if the kind is requested.
 */
function isKindRequested(requestedKinds: CodeActionKind[], kind: CodeActionKind): boolean {
    return requestedKinds.some((requestedKind) => (
        requestedKind === CodeActionKind.Empty
        || requestedKind === kind
        || kind.startsWith(`${requestedKind}.`)
    ));
}

/**
 * Create the quick fixes for the given diagnostics.
 *
 * @param textDocument Text document.
 * @param diagnostics Diagnostics to fix.
 * @param context Server context.
 *
 * @returns Array of quick fixes.
 */
function createQuickFixes(textDocument: TextDocument, diagnostics: Diagnostic[], context: ServerContext): CodeAction[] {
    const actions: CodeAction[] = [];
    let hasFix = false;

    for (const diagnostic of diagnostics) {
        const { code, range } = diagnostic;
        const { line } = range.start;

        // If no code, it's likely a parsing error - offer to disable AGLint or remove the rule
        if (!code) {
            actions.push(createDisableAglintAction(textDocument, line, context));
            actions.push(createRemoveRuleAction(textDocument, line));
            continue;
        }

        // If there's a fix available, offer to apply it
        if (diagnostic.data?.fix) {
            const fixAction = createFixAction(textDocument, code, diagnostic.data.fix, context);
            if (fixAction) {
                actions.push(fixAction);
                hasFix = true;
            }
        }

        // If there are suggestions, offer to apply them
        if (diagnostic.data?.suggestions) {
            const suggestionActions = createSuggestionActions(
                textDocument,
                code,
                diagnostic.data.suggestions,
                context,
            );
            actions.push(...suggestionActions);
        }

        // Always offer to disable the specific rule
        actions.push(createDisableRuleAction(textDocument, line, code, context));
    }

    // If any of the problems is fixable, also offer to fix the whole document
    if (hasFix) {
        actions.push(createFixAllQuickFix(textDocument));
    }

    return actions;
}

/**
 * Handle code action request from the client.
 *
 * @param params Code action parameters.
 * @param context Server context.
 *
 * @returns Array of code actions.
 */
export async function handleCodeAction(
    params: CodeActionParams,
    context: ServerContext,
): Promise<CodeAction[] | undefined> {
    const textDocument = context.documents.get(params.textDocument.uri);
    if (textDocument === undefined) {
        return undefined;
    }

    const { diagnostics, only } = params.context;
    const actions: CodeAction[] = [];

    if (!only || isKindRequested(only, CodeActionKind.QuickFix)) {
        actions.push(...createQuickFixes(textDocument, diagnostics, context));
    }

    // Source actions need another run of AGLint, so only create them if the client explicitly asks for them,
    // e.g. when the user saves the document
    if (only && isKindRequested(only, FIX_ALL_ACTION_KIND)) {
        const fixAllAction = await createFixAllSourceAction(textDocument.uri, context);
        if (fixAllAction) {
            actions.push(fixAllAction);
        }
    }

    return actions;
}

/**
 * Handle code action resolve request from the client.
 *
 * @param action Code action that the user selected.
 * @param context Server context.
 *
 * @returns Code action with its edit.
 */
export async function handleCodeActionResolve(action: CodeAction, context: ServerContext): Promise<CodeAction> {
    return resolveFixAllQuickFix(action, context);
}
