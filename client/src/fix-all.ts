/**
 * @file Command that fixes every auto-fixable problem of the active document.
 */

import { FIX_ALL_ACTION_KIND } from '@vscode-adblock-syntax/shared';
import {
    type CodeAction,
    commands,
    type Disposable,
    Range,
    window as Window,
    workspace as Workspace,
} from 'vscode';

import { FIX_ALL_COMMAND } from './constants';

/**
 * Fix every auto-fixable problem of the active document.
 *
 * It applies the code action of the server, the same that users can add to `editor.codeActionsOnSave`.
 * The built-in `editor.action.codeAction` command could do this too, but it does nothing if the window has no focus.
 */
async function fixActiveDocument(): Promise<void> {
    const document = Window.activeTextEditor?.document;
    if (!document) {
        return;
    }

    const { uri, version } = document;
    const actions = await commands.executeCommand<CodeAction[]>(
        'vscode.executeCodeActionProvider',
        uri,
        new Range(0, 0, document.lineCount, 0),
        FIX_ALL_ACTION_KIND,
    );

    const edit = actions.find(({ kind }) => kind?.value === FIX_ALL_ACTION_KIND)?.edit;
    if (!edit) {
        Window.showInformationMessage('No AGLint fixes are available for this file.');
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
 * @returns Disposable that unregisters the command.
 */
export function registerFixAllCommand(): Disposable {
    return commands.registerCommand(FIX_ALL_COMMAND, fixActiveDocument);
}
