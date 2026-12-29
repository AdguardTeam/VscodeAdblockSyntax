/**
 * @file Tests for finding the open documents by their path.
 */

import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import { TextDocuments } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';

import { OpenDocuments } from '../../src/adapters/open-documents';

const DIR = resolve('/project');

describe('OpenDocuments', () => {
    let documents: TextDocuments<TextDocument>;
    let openDocuments: OpenDocuments;

    /**
     * Handlers of the notifications of the client.
     */
    let handlers: Record<string, (params: unknown) => void>;

    beforeEach(() => {
        handlers = {};
        const connection = new Proxy({}, {
            get: (_, name: string) => (handler: (params: unknown) => void) => {
                handlers[name] = handler;
                return { dispose: () => {} };
            },
        });

        documents = new TextDocuments(TextDocument);
        openDocuments = new OpenDocuments(documents);
        documents.listen(connection as Parameters<typeof documents.listen>[0]);
    });

    /**
     * Opens a document in the client.
     *
     * @param uri URI of the document.
     * @param text Text of the document.
     */
    const open = (uri: string, text = 'text') => {
        handlers.onDidOpenTextDocument!({
            textDocument: {
                uri,
                text,
                languageId: 'adblock',
                version: 1,
            },
        });
    };

    it.each([
        'plain.txt',
        'with space.txt',
        'szűrő (1) & más.txt',
        '100%.txt',
    ])('should find a document regardless of the encoding of its URI: %s', (name) => {
        const path = join(DIR, name);

        // VSCode and the clients that follow the WHATWG URL standard encode some characters differently
        for (const uri of [URI.file(path).toString(), pathToFileURL(path).href]) {
            open(uri);
            expect(openDocuments.get(path)?.uri).toBe(uri);

            handlers.onDidCloseTextDocument!({ textDocument: { uri } });
            expect(openDocuments.get(path)).toBeUndefined();
        }
    });

    it('should return the current text of the document', () => {
        const path = join(DIR, 'a.txt');
        const uri = URI.file(path).toString();
        open(uri, 'old');

        handlers.onDidChangeTextDocument!({ textDocument: { uri, version: 2 }, contentChanges: [{ text: 'new' }] });

        expect(openDocuments.get(path)?.getText()).toBe('new');
    });

    it('should not find other documents', () => {
        open('untitled:Untitled-1');
        open(URI.file(join(DIR, 'b.txt')).toString());

        expect(openDocuments.get(join(DIR, 'a.txt'))).toBeUndefined();
    });

    it('should forget a document after it is closed', () => {
        const path = join(DIR, 'a.txt');
        const uri = URI.file(path).toString();
        open(uri);
        handlers.onDidCloseTextDocument!({ textDocument: { uri } });
        const get = vi.spyOn(documents, 'get');

        expect(openDocuments.get(path)).toBeUndefined();
        expect(get).not.toHaveBeenCalled();
    });

    it('should not check every open document', () => {
        open(URI.file(join(DIR, 'a.txt')).toString());
        const all = vi.spyOn(documents, 'all');
        const keys = vi.spyOn(documents, 'keys');

        openDocuments.get(join(DIR, 'a.txt'));

        expect(all).not.toHaveBeenCalled();
        expect(keys).not.toHaveBeenCalled();
    });
});
