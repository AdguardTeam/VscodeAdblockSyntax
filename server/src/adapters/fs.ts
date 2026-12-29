/**
 * @file File system adapter that connects AGLint to the documents opened in the editor.
 */

import type * as AGLintCliModule from '@adguard/aglint/cli';
import type { TextDocuments } from 'vscode-languageserver';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';

import { isFileUri } from '../utils/uri';

/**
 * Create a file system adapter that reads open documents from the LSP text document manager,
 * and leaves everything else to the Node.js adapter of the loaded AGLint.
 *
 * AGLint comes from the workspace of the user, and newer versions may require more methods from the adapter
 * than the version we compile with. Extending its own adapter guarantees that all of them exist.
 *
 * @param cli CLI module of the loaded AGLint.
 * @param documents Text document manager.
 *
 * @returns File system adapter for the loaded AGLint.
 */
export function createLspFileSystemAdapter(
    cli: Pick<typeof AGLintCliModule, 'NodeFileSystemAdapter'>,
    documents: Pick<TextDocuments<TextDocument>, 'all'>,
): AGLintCliModule.FileSystemAdapter {
    /**
     * Node.js file system adapter that prefers open documents over the disk.
     */
    class LspFileSystemAdapter extends cli.NodeFileSystemAdapter {
        /** @inheritdoc */
        public async readFile(path: string): Promise<string> {
            // LSP clients encode the same path differently, so compare the normalized URIs
            const uri = URI.file(path).toString();
            const openDocument = documents.all().find(
                (document) => isFileUri(document.uri) && URI.parse(document.uri).toString() === uri,
            );

            return openDocument ? openDocument.getText() : super.readFile(path);
        }
    }

    return new LspFileSystemAdapter();
}
