/**
 * @file Code actions that fix every auto-fixable problem of a document.
 */

import { AGLINT_STATUS_NOTIFICATION, FIX_ALL_ACTION_KIND } from '@vscode-adblock-syntax/shared';
import {
    CodeAction,
    CodeActionKind,
    TextDocumentEdit,
    type WorkspaceEdit,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';

import type { ServerContext } from '../context/server-context';
import { getFixedText, updateLintingStatus } from '../linting/orchestration';
import { getErrorMessage } from '../utils/error';

import { createTextEdits } from './utils';

/**
 * Title of the code actions.
 */
const FIX_ALL_TITLE = 'Fix all auto-fixable problems';

/**
 * Create the edit that fixes every auto-fixable problem of the document.
 *
 * @param uri URI of the document.
 * @param context Server context.
 *
 * @returns Edit or undefined if there is nothing to fix or AGLint cannot fix the document.
 */
async function createFixAllEdit(uri: string, context: ServerContext): Promise<WorkspaceEdit | undefined> {
    const { connection } = context;

    // Otherwise it would look like there is nothing to fix
    await context.waitForAglintLoading();

    const textDocument = context.documents.get(uri);
    if (!textDocument) {
        return undefined;
    }

    if (context.settings.enableAglint && context.aglintLoadingFailed) {
        connection.console.error(`[lsp] AGLint could not be loaded, so it cannot fix the document: ${uri}`);
        // This is not an error of the document: only the next start of AGLint can reset it, linting cannot
        await connection.sendNotification(AGLINT_STATUS_NOTIFICATION, { error: 'AGLint could not be loaded' });
        return undefined;
    }

    // The text document manager updates the document in place, but the offsets must belong to the linted text
    const { languageId, version } = textDocument;
    const snapshot = TextDocument.create(uri, languageId, version, textDocument.getText());
    // The user may change, close or reopen the document while AGLint runs
    const isOutdated = (): boolean => context.documents.get(uri) !== textDocument || textDocument.version !== version;
    let errorMessage: string | undefined;

    try {
        const fixedText = await getFixedText(snapshot, context);

        // Do not overwrite what the user typed in the meantime
        if (fixedText === undefined || isOutdated()) {
            return undefined;
        }

        const edits = createTextEdits(snapshot, fixedText);
        if (edits.length === 0) {
            return undefined;
        }

        return { documentChanges: [TextDocumentEdit.create({ uri, version }, edits)] };
    } catch (error: unknown) {
        errorMessage = getErrorMessage(error);
        connection.console.error(`[lsp] AGLint failed to fix the document: ${uri}, ${errorMessage}`);

        return undefined;
    } finally {
        // The result of an old text must not replace the status of the current one
        if (!isOutdated()) {
            // The client has to know about an error before it gets the answer, or it says that there is nothing to fix
            await updateLintingStatus(uri, errorMessage, context, connection);
        }
    }
}

/**
 * Create the quick fix that fixes the whole document. VSCode asks for quick fixes whenever the cursor moves,
 * so AGLint only runs when the user selects the quick fix, see {@link resolveFixAllQuickFix}.
 *
 * @param textDocument Text document.
 *
 * @returns Quick fix without an edit.
 */
export function createFixAllQuickFix(textDocument: TextDocument): CodeAction {
    return {
        ...CodeAction.create(FIX_ALL_TITLE, CodeActionKind.QuickFix),
        data: { fixAllUri: textDocument.uri },
    };
}

/**
 * Add the edit to the quick fix that fixes the whole document.
 *
 * @param action Code action that the user selected.
 * @param context Server context.
 *
 * @returns Code action with its edit. Other code actions are returned without a change.
 */
export async function resolveFixAllQuickFix(action: CodeAction, context: ServerContext): Promise<CodeAction> {
    const uri = action.data?.fixAllUri;
    if (typeof uri !== 'string') {
        return action;
    }

    return { ...action, edit: await createFixAllEdit(uri, context) };
}

/**
 * Create the source action that fixes the whole document.
 *
 * @param uri URI of the document.
 * @param context Server context.
 *
 * @returns Source action or undefined if there is nothing to fix.
 */
export async function createFixAllSourceAction(uri: string, context: ServerContext): Promise<CodeAction | undefined> {
    const edit = await createFixAllEdit(uri, context);

    return edit && CodeAction.create(FIX_ALL_TITLE, edit, FIX_ALL_ACTION_KIND);
}
