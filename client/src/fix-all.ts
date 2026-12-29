/**
 * @file Command that fixes every auto-fixable problem of the active document.
 */

import { FIX_ALL_ACTION_KIND } from '@vscode-adblock-syntax/shared';
import {
    type CodeAction,
    commands,
    type Disposable,
    Range,
    type TextDocument,
    type Uri,
    window as Window,
    workspace as Workspace,
} from 'vscode';

import { FIX_ALL_COMMAND, SHOW_OUTPUT_COMMAND } from './constants';
import { type AglintStatus } from './utils/status-parser';

/**
 * Button of the warnings that opens the output of AGLint.
 */
const SHOW_OUTPUT_BUTTON = 'Show Output';

/**
 * Show a warning with a button that opens the output of AGLint.
 *
 * @param message Text of the warning.
 * @param uri URI of the document. Another one may be active when the user selects the button.
 */
async function showWarning(message: string, uri: Uri): Promise<void> {
    if (await Window.showWarningMessage(message, SHOW_OUTPUT_BUTTON) === SHOW_OUTPUT_BUTTON) {
        await commands.executeCommand(SHOW_OUTPUT_COMMAND, uri);
    }
}

/**
 * Tell the user why nothing was fixed.
 *
 * @param document Document that was not fixed.
 * @param status Last known status of AGLint in the folder of the document.
 */
function showNoFixesMessage(document: TextDocument, status: AglintStatus | undefined): void {
    if (document.isUntitled || !Workspace.getWorkspaceFolder(document.uri)) {
        Window.showInformationMessage('AGLint can only fix files that are saved in an open folder.');
        return;
    }

    // The server sends its first status when it starts
    if (!status) {
        showWarning('AGLint has not started yet, so it cannot fix this file.', document.uri);
        return;
    }

    if (status.aglintEnabled === false) {
        Window.showInformationMessage('AGLint is disabled in the settings, so it cannot fix this file.');
        return;
    }

    // The error may belong to another file of the folder, so we only know that something went wrong
    if (status.error !== undefined) {
        showWarning('AGLint reported an error, so it may not have fixed this file.', document.uri);
        return;
    }

    Window.showInformationMessage('No AGLint fixes are available for this file.');
}

/**
 * Fix every auto-fixable problem of the active document.
 *
 * It applies the code action of the server, the same that users can add to `editor.codeActionsOnSave`.
 * The built-in `editor.action.codeAction` command could do this too, but it does nothing if the window has no focus.
 *
 * @param getStatus Function that returns the last known status of AGLint for a document.
 */
async function fixActiveDocument(getStatus: (uri: Uri) => AglintStatus | undefined): Promise<void> {
    const document = Window.activeTextEditor?.document;
    if (!document) {
        return;
    }

    const { uri, version } = document;
    let actions: CodeAction[] = [];
    try {
        actions = await commands.executeCommand<CodeAction[]>(
            'vscode.executeCodeActionProvider',
            uri,
            // The server fixes the whole document, but VSCode would send every problem of a larger range
            new Range(0, 0, 0, 0),
            FIX_ALL_ACTION_KIND,
        );
    } catch (error: unknown) {
        // VSCode cancels the request if the document changes in the meantime
        if (document.version === version) {
            throw error;
        }
    }

    // Do not overwrite what the user typed in the meantime. The server does not return fixes for the old text either
    if (document.version !== version) {
        Window.showInformationMessage('This file was changed while AGLint was fixing it, so nothing was fixed.');
        return;
    }

    const edit = actions.find(({ kind }) => kind?.value === FIX_ALL_ACTION_KIND)?.edit;
    if (!edit) {
        // The server sends its status before the code actions
        showNoFixesMessage(document, getStatus(uri));
        return;
    }

    if (!await Workspace.applyEdit(edit)) {
        Window.showWarningMessage('VSCode could not apply the AGLint fixes to this file.');
    }
}

/**
 * Register the command that fixes every auto-fixable problem of the active document.
 *
 * @param getStatus Function that returns the last known status of AGLint for a document.
 *
 * @returns Disposable that unregisters the command.
 */
export function registerFixAllCommand(getStatus: (uri: Uri) => AglintStatus | undefined): Disposable {
    return commands.registerCommand(FIX_ALL_COMMAND, async () => {
        try {
            await fixActiveDocument(getStatus);
        } catch (error: unknown) {
            // VSCode does not show an error if it cancels something, and that may happen without a change in the file
            const message = error instanceof Error ? error.message : String(error);
            Window.showErrorMessage(`This file could not be fixed: ${message}`);
        }
    });
}
