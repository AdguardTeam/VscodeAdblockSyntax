/**
 * @file Command that fixes every auto-fixable problem of the active document.
 */

import { FIX_ALL_ACTION_KIND } from '@vscode-adblock-syntax/shared';
import {
    type CodeAction,
    commands,
    type Disposable,
    Range,
    type Uri,
    window as Window,
    workspace as Workspace,
} from 'vscode';

import { FIX_ALL_COMMAND } from './constants';
import { type AglintStatus } from './utils/status-parser';

/**
 * Tell the user why nothing was fixed.
 *
 * @param status Last known status of AGLint in the folder of the document.
 */
function showNoFixesMessage(status: AglintStatus | undefined): void {
    if (status?.aglintEnabled === false) {
        Window.showInformationMessage('AGLint is disabled in the settings, so it cannot fix this file.');
        return;
    }

    // The error may belong to another file of the folder, so we only know that something went wrong
    if (status?.error !== undefined) {
        Window.showWarningMessage('AGLint reported an error, so it may not have fixed this file. See its output.');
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
    const actions = await commands.executeCommand<CodeAction[]>(
        'vscode.executeCodeActionProvider',
        uri,
        // The server fixes the whole document, but VSCode would send every problem of a larger range
        new Range(0, 0, 0, 0),
        FIX_ALL_ACTION_KIND,
    );

    const edit = actions.find(({ kind }) => kind?.value === FIX_ALL_ACTION_KIND)?.edit;
    if (!edit) {
        // The server sends its status before the code actions
        showNoFixesMessage(getStatus(uri));
        return;
    }

    // Do not overwrite what the user typed in the meantime
    if (document.version === version) {
        await Workspace.applyEdit(edit);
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
    return commands.registerCommand(FIX_ALL_COMMAND, () => fixActiveDocument(getStatus));
}
