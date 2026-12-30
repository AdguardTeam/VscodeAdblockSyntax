/**
 * Kind of the code action that fixes every auto-fixable problem of a document.
 *
 * The server provides it, the client runs it, and users can add it to `editor.codeActionsOnSave`.
 */
export const FIX_ALL_ACTION_KIND = 'source.fixAll.aglint';
