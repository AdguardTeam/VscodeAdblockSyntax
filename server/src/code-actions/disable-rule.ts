/**
 * @file Code actions for disabling AGLint rules.
 */

import { ConfigCommentRuleParser, HintCommentRuleParser } from '@adguard/agtree';
import {
    CodeAction,
    CodeActionKind,
    Position,
    Range,
    TextDocumentEdit,
    TextEdit,
    uinteger,
} from 'vscode-languageserver/node';
import type { TextDocument } from 'vscode-languageserver-textdocument';

import { LF, SPACE } from '../common/constants';
import type { ServerContext } from '../context/server-context';

import { getPreviousLineText, parseConfigCommentTolerant } from './utils';

/**
 * Get the text of a line without its line break.
 *
 * @param textDocument Text document.
 * @param line Line number (0-based).
 *
 * @returns Text of the line.
 */
function getLineText(textDocument: TextDocument, line: number): string {
    return textDocument.getText(Range.create(line, 0, line, uinteger.MAX_VALUE));
}

/**
 * Create edits that disable AGLint for a filter rule with hints.
 *
 * A comment between a hint and its rule would take the hint away from the rule. A comment for the next line cannot be
 * before the hint either, because AGLint 4.0.0-beta.5 and older versions only apply it to the hint. So this disables
 * AGLint before the hints, and enables it again after the rule.
 *
 * @param textDocument Text document.
 * @param line Line number of the problem (0-based).
 * @param context Server context.
 * @param ruleCode Rule code to disable, everything is disabled without it.
 *
 * @returns Edits, or undefined if there is no hint before the line.
 */
function createEditsAroundHints(
    textDocument: TextDocument,
    line: number,
    context: ServerContext,
    ruleCode?: string | number,
): TextEdit[] | undefined {
    const isHint = (index: number): boolean => HintCommentRuleParser.isHintRule(getLineText(textDocument, index));
    const isEmpty = (index: number): boolean => getLineText(textDocument, index).trim().length === 0;

    let firstLine = line;
    for (let i = line - 1; i >= 0 && (isHint(i) || isEmpty(i)); i -= 1) {
        if (isHint(i)) {
            firstLine = i;
        }
    }

    if (firstLine === line) {
        return undefined;
    }

    // If the problem is in a hint, the rule is after it
    let lastLine = line;
    while (lastLine < textDocument.lineCount - 1 && (isHint(lastLine) || isEmpty(lastLine))) {
        lastLine += 1;
    }

    const commentType = context.aglintContext?.aglint.linter.LinterConfigCommentType;

    // A comment for the next line has to stay directly before the hints
    const previousComment = firstLine > 0
        ? parseConfigCommentTolerant(getLineText(textDocument, firstLine - 1).trim())
        : null;
    const disableNextLineType = commentType?.DisableNextLine ?? 'aglint-disable-next-line';
    if (previousComment?.command.value.toLowerCase() === disableNextLineType) {
        firstLine -= 1;
    }

    const params = ruleCode === undefined ? '' : `${SPACE}${ruleCode}`;

    return [
        TextEdit.insert(
            Position.create(firstLine, 0),
            `!${SPACE}${commentType?.Disable ?? 'aglint-disable'}${params}${LF}`,
        ),
        TextEdit.insert(
            Position.create(lastLine, getLineText(textDocument, lastLine).length),
            `${LF}!${SPACE}${commentType?.Enable ?? 'aglint-enable'}${params}`,
        ),
    ];
}

/**
 * Create code action to disable AGLint for a line (no specific rule).
 *
 * @param textDocument Text document.
 * @param line Line number (0-based).
 * @param context Server context.
 *
 * @returns Code action to disable AGLint for the line.
 */
export function createDisableAglintAction(
    textDocument: TextDocument,
    line: number,
    context: ServerContext,
): CodeAction {
    const action = CodeAction.create('Disable AGLint for this line', CodeActionKind.QuickFix);

    const editsAroundHints = createEditsAroundHints(textDocument, line, context);
    if (editsAroundHints) {
        action.edit = {
            documentChanges: [
                TextDocumentEdit.create(
                    { uri: textDocument.uri, version: textDocument.version },
                    editsAroundHints,
                ),
            ],
        };
        return action;
    }

    // Make '! aglint-disable-next-line' prefix
    const configCommentType = context.aglintContext?.aglint.linter.LinterConfigCommentType;
    const disableNextLineType = configCommentType?.DisableNextLine ?? 'aglint-disable-next-line';
    const aglintDisableNextLinePrefix = `!${SPACE}${disableNextLineType}`;

    if (line === 0) {
        // If there are no previous lines, just insert the comment before the problematic line
        action.edit = {
            documentChanges: [
                TextDocumentEdit.create(
                    { uri: textDocument.uri, version: textDocument.version },
                    [TextEdit.insert(
                        Position.create(line, 0),
                        `${aglintDisableNextLinePrefix}${LF}`,
                    )],
                ),
            ],
        };
        return action;
    }

    // If we have previous lines, check if there's already a disable comment
    const prevLine = getPreviousLineText(textDocument, line);
    if (!prevLine) {
        // Shouldn't happen, but handle gracefully
        action.edit = {
            documentChanges: [
                TextDocumentEdit.create(
                    { uri: textDocument.uri, version: textDocument.version },
                    [TextEdit.insert(
                        Position.create(line, 0),
                        `${aglintDisableNextLinePrefix}${LF}`,
                    )],
                ),
            ],
        };
        return action;
    }

    const commentNode = parseConfigCommentTolerant(
        prevLine.trim(),
        (msg) => context.connection.console.debug(`[lsp] ${msg}`),
    );
    const previousLine = line - 1;

    // If the previous line is '! aglint-disable-next-line some-rule-name', replace it
    // to '! aglint-disable-next-line' - disable AGLint completely for the line
    if (
        commentNode
        && disableNextLineType
        && commentNode.command.value === disableNextLineType
        && commentNode.params
    ) {
        delete commentNode.params;

        action.edit = {
            documentChanges: [
                TextDocumentEdit.create(
                    { uri: textDocument.uri, version: textDocument.version },
                    [TextEdit.replace(
                        Range.create(
                            Position.create(previousLine, 0),
                            Position.create(previousLine, prevLine.length),
                        ),
                        ConfigCommentRuleParser.generate(commentNode),
                    )],
                ),
            ],
        };
        return action;
    }

    // Otherwise just insert the comment before the problematic line
    action.edit = {
        documentChanges: [
            TextDocumentEdit.create(
                { uri: textDocument.uri, version: textDocument.version },
                [TextEdit.insert(
                    Position.create(line, 0),
                    `${aglintDisableNextLinePrefix}${LF}`,
                )],
            ),
        ],
    };

    return action;
}

/**
 * Create code action to disable a specific AGLint rule for a line.
 *
 * @param textDocument Text document.
 * @param line Line number (0-based).
 * @param ruleCode Rule code to disable.
 * @param context Server context.
 *
 * @returns Code action to disable the specific rule.
 */
export function createDisableRuleAction(
    textDocument: TextDocument,
    line: number,
    ruleCode: string | number,
    context: ServerContext,
): CodeAction {
    const action = CodeAction.create(
        `Disable AGLint rule '${ruleCode}' for this line`,
        CodeActionKind.QuickFix,
    );

    const editsAroundHints = createEditsAroundHints(textDocument, line, context, ruleCode);
    if (editsAroundHints) {
        action.edit = {
            documentChanges: [
                TextDocumentEdit.create(
                    { uri: textDocument.uri, version: textDocument.version },
                    editsAroundHints,
                ),
            ],
        };
        return action;
    }

    // Make '! aglint-disable-next-line' prefix
    const disableNextLineType = context.aglintContext?.aglint.linter
        .LinterConfigCommentType.DisableNextLine ?? 'aglint-disable-next-line';
    const aglintDisableNextLinePrefix = `!${SPACE}${disableNextLineType}`;

    if (line === 0) {
        // If there are no previous lines, just insert the comment before the problematic line
        action.edit = {
            documentChanges: [
                TextDocumentEdit.create(
                    { uri: textDocument.uri, version: textDocument.version },
                    [TextEdit.insert(
                        Position.create(line, 0),
                        `${aglintDisableNextLinePrefix}${SPACE}${ruleCode}${LF}`,
                    )],
                ),
            ],
        };
        return action;
    }

    // If we have previous lines, check if there's already a disable comment
    const prevLine = getPreviousLineText(textDocument, line);
    if (!prevLine) {
        // Shouldn't happen, but handle gracefully
        action.edit = {
            documentChanges: [
                TextDocumentEdit.create(
                    { uri: textDocument.uri, version: textDocument.version },
                    [TextEdit.insert(
                        Position.create(line, 0),
                        `${aglintDisableNextLinePrefix}${SPACE}${ruleCode}${LF}`,
                    )],
                ),
            ],
        };
        return action;
    }

    const commentNode = parseConfigCommentTolerant(
        prevLine.trim(),
        (msg) => context.connection.console.debug(`[lsp] ${msg}`),
    );
    const previousLine = line - 1;

    // If the previous line is '! aglint-disable-next-line some-rule-name', add the new rule
    if (
        commentNode
        && disableNextLineType
        && commentNode.command.value === disableNextLineType
        && commentNode.params
        && commentNode.params.type === 'ParameterList'
    ) {
        commentNode.params.children.push({
            type: 'Value',
            value: String(ruleCode),
        });

        action.edit = {
            documentChanges: [
                TextDocumentEdit.create(
                    { uri: textDocument.uri, version: textDocument.version },
                    [TextEdit.replace(
                        Range.create(
                            Position.create(previousLine, 0),
                            Position.create(previousLine, prevLine.length),
                        ),
                        ConfigCommentRuleParser.generate(commentNode),
                    )],
                ),
            ],
        };
        return action;
    }

    // Otherwise just insert the comment before the problematic line
    action.edit = {
        documentChanges: [
            TextDocumentEdit.create(
                { uri: textDocument.uri, version: textDocument.version },
                [TextEdit.insert(
                    Position.create(line, 0),
                    `${aglintDisableNextLinePrefix}${SPACE}${ruleCode}${LF}`,
                )],
            ),
        ],
    };

    return action;
}

/**
 * Create code action to remove a problematic rule entirely.
 *
 * @param textDocument Text document.
 * @param line Line number (0-based).
 *
 * @returns Code action to remove the rule.
 */
export function createRemoveRuleAction(textDocument: TextDocument, line: number): CodeAction {
    const action = CodeAction.create('Remove this rule', CodeActionKind.QuickFix);

    action.edit = {
        documentChanges: [
            TextDocumentEdit.create(
                { uri: textDocument.uri, version: textDocument.version },
                [TextEdit.del(Range.create(
                    Position.create(line, 0),
                    Position.create(line + 1, 0),
                ))],
            ),
        ],
    };

    return action;
}
