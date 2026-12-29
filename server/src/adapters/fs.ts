/**
 * @file File system adapter that connects AGLint to the documents opened in the editor.
 */

import type * as AGLintCliModule from '@adguard/aglint/cli';

import type { OpenDocuments } from './open-documents';

/**
 * Create a file system adapter that reads open documents from the editor,
 * and leaves everything else to the Node.js adapter of the loaded AGLint.
 *
 * AGLint comes from the workspace of the user, and newer versions may require more methods from the adapter
 * than the version we compile with. Extending its own adapter guarantees that all of them exist.
 *
 * @param cli CLI module of the loaded AGLint.
 * @param openDocuments Open documents by their path.
 *
 * @returns File system adapter for the loaded AGLint.
 */
export function createLspFileSystemAdapter(
    cli: Pick<typeof AGLintCliModule, 'NodeFileSystemAdapter'>,
    openDocuments: Pick<OpenDocuments, 'get'>,
): AGLintCliModule.FileSystemAdapter {
    /**
     * Node.js file system adapter that prefers open documents over the disk.
     */
    class LspFileSystemAdapter extends cli.NodeFileSystemAdapter {
        /** @inheritdoc */
        public async readFile(path: string): Promise<string> {
            return openDocuments.get(path)?.getText() ?? super.readFile(path);
        }
    }

    return new LspFileSystemAdapter();
}
