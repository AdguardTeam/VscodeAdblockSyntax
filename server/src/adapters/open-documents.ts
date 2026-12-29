/**
 * @file Finds the documents that are open in the editor by their path.
 */

import type { TextDocuments } from 'vscode-languageserver';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';

import { isFileUri } from '../utils/uri';

/**
 * Open documents by their path. LSP clients encode the same path differently, and the text document manager
 * only knows the URI that the client uses, so it cannot find them without checking every document.
 */
export class OpenDocuments {
    /**
     * Text document manager.
     */
    private readonly documents: Pick<TextDocuments<TextDocument>, 'get' | 'onDidOpen' | 'onDidClose'>;

    /**
     * URIs of the open files that the client uses, by their normalized form.
     */
    private readonly uris = new Map<string, string>();

    /**
     * Starts to follow the open documents, so it has to be created before the client opens the first one.
     *
     * @param documents Text document manager.
     */
    constructor(documents: Pick<TextDocuments<TextDocument>, 'get' | 'onDidOpen' | 'onDidClose'>) {
        this.documents = documents;

        documents.onDidOpen(({ document: { uri } }) => {
            if (isFileUri(uri)) {
                this.uris.set(URI.parse(uri).toString(), uri);
            }
        });

        documents.onDidClose(({ document: { uri } }) => {
            if (isFileUri(uri)) {
                this.uris.delete(URI.parse(uri).toString());
            }
        });
    }

    /**
     * Get an open document.
     *
     * @param path Path of the file.
     *
     * @returns Document, or undefined if the file is not open.
     */
    public get(path: string): TextDocument | undefined {
        const uri = this.uris.get(URI.file(path).toString());

        return uri === undefined ? undefined : this.documents.get(uri);
    }
}
