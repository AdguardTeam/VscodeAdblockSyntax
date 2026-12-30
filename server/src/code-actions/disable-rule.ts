/**
 * @file Code actions for disabling AGLint rules.
 */

import {
    CommentRuleParser,
    type ConfigCommentRule,
    ConfigCommentRuleParser,
    HintCommentRuleParser,
} from '@adguard/agtree';
import {
    CodeAction,
    CodeActionKind,
    Position,
    Range,
    TextDocumentEdit,
    TextEdit,
} from 'vscode-languageserver/node';
import type { TextDocument } from 'vscode-languageserver-textdocument';

import { LF, SPACE } from '../common/constants';
import type { ServerContext } from '../context/server-context';

import { getLineText, getPreviousLineText, parseConfigCommentTolerant } from './utils';

/**
 * Names of the AGLint comments that the quick fixes use.
 */
interface CommentCommands {
    /**
     * Disables AGLint until it is enabled again.
     */
    disable: string;

    /**
     * Enables AGLint again.
     */
    enable: string;

    /**
     * Disables AGLint for the next line.
     */
    disableNextLine: string;
}

/**
 * Get the names of the AGLint comments.
 *
 * @param context Server context.
 *
 * @returns Names of the comments, in lower case.
 */
function getCommentCommands(context: ServerContext): CommentCommands {
    const commentType = context.aglintContext?.aglint.linter.LinterConfigCommentType;

    return {
        disable: commentType?.Disable ?? 'aglint-disable',
        enable: commentType?.Enable ?? 'aglint-enable',
        disableNextLine: commentType?.DisableNextLine ?? 'aglint-disable-next-line',
    };
}

/**
 * Create the text of an AGLint comment.
 *
 * @param command Name of the comment.
 * @param ruleCodes Rule codes, the comment is for all rules without them.
 *
 * @returns Text of the comment, without a line break.
 */
function createComment(command: string, ruleCodes: (string | number)[]): string {
    const comment = `!${SPACE}${command}`;

    return ruleCodes.length > 0 ? `${comment}${SPACE}${ruleCodes.join(', ')}` : comment;
}

/**
 * Get the comment directly before a line that disables AGLint for the next line.
 *
 * @param textDocument Text document.
 * @param line Line number (0-based).
 * @param context Server context.
 *
 * @returns Parsed comment, or null if there is no such comment before the line.
 */
function getDisableNextLineComment(
    textDocument: TextDocument,
    line: number,
    context: ServerContext,
): ConfigCommentRule | null {
    const previousLine = getPreviousLineText(textDocument, line);
    if (!previousLine) {
        return null;
    }

    const comment = parseConfigCommentTolerant(
        previousLine.trim(),
        (msg) => context.connection.console.debug(`[lsp] ${msg}`),
    );

    return comment?.command.value.toLowerCase() === getCommentCommands(context).disableNextLine ? comment : null;
}

/**
 * Get comments that disable the same rules as the comments with rule codes before a line, if the rules are not enabled
 * again.
 *
 * AGLint 4.0.0-beta.5 and older versions ignore a comment if its name is not in lower case. So the names have the same
 * spelling as before the line, otherwise these versions would hide problems that they still report.
 *
 * @param textDocument Text document.
 * @param line Line number (0-based).
 * @param context Server context.
 *
 * @returns Texts of the comments, one for each spelling of the name.
 */
function createSameDisableComments(textDocument: TextDocument, line: number, context: ServerContext): string[] {
    const { disable, enable } = getCommentCommands(context);
    // Rule codes with the name of the comment that disables them
    const disabledRules = new Map<string, string>();

    for (let i = 0; i < line; i += 1) {
        const comment = parseConfigCommentTolerant(getLineText(textDocument, i));
        const name = comment?.command.value ?? '';
        const command = name.toLowerCase();

        if (comment?.params?.type === 'ParameterList') {
            for (const param of comment.params.children) {
                // Every version knows the name in lower case, so another spelling does not replace it
                if (param && command === disable && disabledRules.get(param.value) !== disable) {
                    disabledRules.set(param.value, name);
                } else if (param && command === enable) {
                    disabledRules.delete(param.value);
                }
            }
        } else if (command === enable) {
            disabledRules.clear();
        }
    }

    return [...new Set(disabledRules.values())].map((name) => (
        createComment(name, [...disabledRules.keys()].filter((ruleCode) => disabledRules.get(ruleCode) === name))
    ));
}

/**
 * Find the first and the last line of a filter rule with its hints.
 *
 * @param textDocument Text document.
 * @param line Line number of the filter rule or one of its hints (0-based).
 *
 * @returns Line numbers. The last line is the last hint if there is no filter rule after the hints.
 */
function findLinesWithHints(textDocument: TextDocument, line: number): { firstLine: number; lastLine: number } {
    let firstLine = line;
    for (let i = line - 1; i >= 0; i -= 1) {
        const text = getLineText(textDocument, i);
        if (HintCommentRuleParser.isHintRule(text)) {
            firstLine = i;
        } else if (text.trim().length > 0) {
            break;
        }
    }

    // If the problem is in a hint, the filter rule is after it
    let lastLine = line;
    for (let i = line; i < textDocument.lineCount; i += 1) {
        const text = getLineText(textDocument, i);
        if (HintCommentRuleParser.isHintRule(text)) {
            lastLine = i;
        } else if (text.trim().length > 0) {
            // A hint has no effect on a filter rule after a comment
            if (!CommentRuleParser.isCommentRule(text)) {
                lastLine = i;
            }
            break;
        }
    }

    return { firstLine, lastLine };
}

/**
 * Create edits that disable AGLint for a filter rule with hints.
 *
 * A comment between a hint and its rule would take the hint away from the rule. A comment for the next line cannot be
 * before the hint either, because AGLint 4.0.0-beta.5 and older versions only apply it to the hint. So this disables
 * AGLint before the hints, and enables it again after the rule.
 *
 * With `reportUnusedDisableDirectives`, AGLint can report the comment that disables the rules of the list again, if the
 * rest of the list has no problem of these rules.
 *
 * @param textDocument Text document.
 * @param line Line number of the problem (0-based).
 * @param context Server context.
 * @param ruleCodes Rule codes to disable, everything is disabled without them.
 *
 * @returns Edits, or undefined if there is no hint before the line.
 */
function createEditsAroundHints(
    textDocument: TextDocument,
    line: number,
    context: ServerContext,
    ruleCodes: (string | number)[],
): TextEdit[] | undefined {
    const { firstLine, lastLine } = findLinesWithHints(textDocument, line);

    if (firstLine === line) {
        return undefined;
    }

    const { disable, enable } = getCommentCommands(context);

    // A comment for the next line has to stay directly before the hints
    const disableLine = getDisableNextLineComment(textDocument, firstLine, context) ? firstLine - 1 : firstLine;

    const commentsAfter = [createComment(enable, ruleCodes)];
    if (ruleCodes.length === 0) {
        // A comment that enables everything also enables the rules that the list disabled before
        commentsAfter.push(...createSameDisableComments(textDocument, firstLine, context));
    }

    return [
        TextEdit.insert(Position.create(disableLine, 0), `${createComment(disable, ruleCodes)}${LF}`),
        TextEdit.insert(
            Position.create(lastLine, getLineText(textDocument, lastLine).length),
            commentsAfter.map((comment) => `${LF}${comment}`).join(''),
        ),
    ];
}

/**
 * Create an edit that adds a comment for the next line before a line.
 *
 * @param line Line number (0-based).
 * @param context Server context.
 * @param ruleCodes Rule codes to disable, everything is disabled without them.
 *
 * @returns Edit that adds the comment.
 */
function createDisableNextLineEdit(line: number, context: ServerContext, ruleCodes: (string | number)[]): TextEdit {
    const { disableNextLine } = getCommentCommands(context);

    return TextEdit.insert(Position.create(line, 0), `${createComment(disableNextLine, ruleCodes)}${LF}`);
}

/**
 * Create an edit that replaces the comment for the next line before a line.
 *
 * @param textDocument Text document.
 * @param line Line number after the comment (0-based).
 * @param context Server context.
 * @param comment Changed comment.
 *
 * @returns Edit that replaces the comment.
 */
function createCommentChangeEdit(
    textDocument: TextDocument,
    line: number,
    context: ServerContext,
    comment: ConfigCommentRule,
): TextEdit {
    // AGLint 4.0.0-beta.5 and older versions ignore the comment if its name is not in lower case
    const command = { ...comment.command, value: getCommentCommands(context).disableNextLine };

    return TextEdit.replace(
        Range.create(line - 1, 0, line - 1, getLineText(textDocument, line - 1).length),
        ConfigCommentRuleParser.generate({ ...comment, command }),
    );
}

/**
 * Create a quick fix that changes a document.
 *
 * @param title Title of the quick fix.
 * @param textDocument Text document to change.
 * @param edits Edits of the document.
 *
 * @returns Code action with the edits.
 */
function createQuickFix(title: string, textDocument: TextDocument, edits: TextEdit[]): CodeAction {
    const { uri, version } = textDocument;

    return CodeAction.create(
        title,
        { documentChanges: [TextDocumentEdit.create({ uri, version }, edits)] },
        CodeActionKind.QuickFix,
    );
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
    const title = 'Disable AGLint for this line';

    const editsAroundHints = createEditsAroundHints(textDocument, line, context, []);
    if (editsAroundHints) {
        return createQuickFix(title, textDocument, editsAroundHints);
    }

    // If the previous line is '! aglint-disable-next-line some-rule-name', replace it
    // to '! aglint-disable-next-line' - disable AGLint completely for the line
    const comment = getDisableNextLineComment(textDocument, line, context);
    if (comment) {
        delete comment.params;

        return createQuickFix(title, textDocument, [createCommentChangeEdit(textDocument, line, context, comment)]);
    }

    // Otherwise just insert the comment before the problematic line
    return createQuickFix(title, textDocument, [createDisableNextLineEdit(line, context, [])]);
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
    const title = `Disable AGLint rule '${ruleCode}' for this line`;

    const editsAroundHints = createEditsAroundHints(textDocument, line, context, [ruleCode]);
    if (editsAroundHints) {
        return createQuickFix(title, textDocument, editsAroundHints);
    }

    // If the previous line is '! aglint-disable-next-line some-rule-name', add the new rule. The rule can already be
    // disabled there if AGLint ignores the comment because of its spelling, then only the spelling has to change
    const comment = getDisableNextLineComment(textDocument, line, context);
    if (comment) {
        const value = String(ruleCode);
        if (
            comment.params?.type === 'ParameterList'
            && !comment.params.children.some((param) => param?.value === value)
        ) {
            comment.params.children.push({ type: 'Value', value });
        }

        return createQuickFix(title, textDocument, [createCommentChangeEdit(textDocument, line, context, comment)]);
    }

    // Otherwise just insert the comment before the problematic line
    return createQuickFix(title, textDocument, [createDisableNextLineEdit(line, context, [ruleCode])]);
}

/**
 * Create code action to remove a problematic rule entirely.
 *
 * The hints of the rule are removed too, otherwise they would apply to the next rule. If the problem is in a hint, only
 * this hint is removed.
 *
 * @param textDocument Text document.
 * @param line Line number (0-based).
 *
 * @returns Code action to remove the rule.
 */
export function createRemoveRuleAction(textDocument: TextDocument, line: number): CodeAction {
    const firstLine = HintCommentRuleParser.isHintRule(getLineText(textDocument, line))
        ? line
        : findLinesWithHints(textDocument, line).firstLine;

    return createQuickFix('Remove this rule', textDocument, [TextEdit.del(Range.create(firstLine, 0, line + 1, 0))]);
}
