/**
 * @file Formatter of the grammar file. It removes the needless quotes from the YAML strings, and gives the same layout
 * to every regex. In the regexes, it changes only the ignored whitespace and the comments, so they match the same text.
 */

import {
    isMap,
    isPair,
    isScalar,
    isSeq,
    LineCounter,
    parseDocument,
    Scalar,
    stringify,
    visit,
} from 'yaml';

/**
 * Keys of the grammar that have a regex value.
 */
export const REGEX_KEYS = ['match', 'begin', 'end', 'while'] as const;

/**
 * Inline option that turns on the free-spacing mode: the regex engine ignores the whitespace and the comments.
 */
export const FREE_SPACING_FLAG = '(?x)';

/**
 * Regexes that are longer than this must be in free-spacing mode.
 */
const MAX_ONE_LINE_REGEX_LENGTH = 30;

/**
 * Maximum line length in the grammar file.
 */
const MAX_LINE_LENGTH = 120;

/**
 * Matches a link in a comment. A link cannot be split, so its length does not count. The `#` of a comment is at the
 * beginning of the line or after whitespace, unlike the `\#` of a regex.
 */
const LINK = /(?<=(?:^|\s)#.*)https?:\/\/\S+/g;

/**
 * Indentation of one level.
 */
const INDENT = '  ';

/**
 * Matches an escaped character or a character class. The special characters have no meaning in them. A `[` must be
 * escaped in a class, because it starts a nested class, except in a POSIX class, e.g. `[[:alpha:]]`.
 */
const LITERAL = String.raw`\\.|\[\^?\]?(?:\\.|\[:\^?\w+:\]|[^[\]\\])*\]`;

/**
 * Matches the beginning of a capture group. In `(?(1)a|b)`, the `(1)` is a condition, not a group.
 */
const CAPTURE = String.raw`(?<!(?<!\\)\(\?)\((?!\?)`;

/**
 * Matches the beginning of a capture group that has a name, e.g. `(?<name>` or `(?'name'`.
 */
const NAMED_CAPTURE = String.raw`\(\?(?:P?<(?![=!])|')`;

/**
 * Matches one part of a line in a regex that is in free-spacing mode.
 */
const REGEX_PART = new RegExp(
    String.raw`(?<comment>#.*)|(?<space>\s+)|${LITERAL}|(?<capture>${CAPTURE})|(?<named>${NAMED_CAPTURE})|.`,
    'gu',
);

/**
 * Problem of a capture group that has a name.
 */
const NAMED_CAPTURE_PROBLEM = 'The group cannot have a name, because the captures refer to its number';

/**
 * Group of a regex, or the whole regex.
 */
interface RegexGroup {
    /**
     * Number of the line in the regex where the group starts, starting from 1.
     */
    line: number;

    /**
     * Tells if the group has alternatives in separate lines.
     */
    hasAlternatives: boolean;
}

/**
 * Line of a regex that is in free-spacing mode.
 */
interface RegexLine {
    /**
     * Code without the indentation.
     */
    code: string;

    /**
     * Comment without the leading `#`.
     */
    comment: string;

    /**
     * Groups that contain the line, from the outside to the inside. The first one is the whole regex.
     */
    groups: RegexGroup[];
}

/**
 * Receives the problems that the formatter cannot fix.
 *
 * @param line Number of the line, starting from 1.
 * @param message Description of the problem.
 */
type Report = (line: number, message: string) => void;

/**
 * Tells if a node of the grammar is a key that has a regex value.
 *
 * @param node Node to check.
 *
 * @returns True if the value of the key is a regex.
 */
const isRegexKey = (node: unknown): node is Scalar => isScalar(node) && REGEX_KEYS.some((key) => key === node.value);

/**
 * Replaces the escaped characters and the character classes of a regex, so only its real groups have parentheses.
 *
 * @param regex Regex to change.
 *
 * @returns Regex with a `_` in the place of the literals. They cannot be removed, because then `(\s?)` would be `(?)`.
 */
const replaceLiterals = (regex: string): string => regex.replaceAll(new RegExp(LITERAL, 'gu'), '_');

/**
 * Tells if a regex is easy to read without free-spacing mode: it is one short line, and it has at most one capture
 * group.
 *
 * @param regex Regex to check.
 *
 * @returns True if the regex can stay in one line.
 */
const isSimpleRegex = (regex: string): boolean => {
    const captures = replaceLiterals(regex).match(new RegExp(CAPTURE, 'gu')) ?? [];

    return regex.length <= MAX_ONE_LINE_REGEX_LENGTH && !regex.includes('\n') && captures.length <= 1;
};

/**
 * Indents the code of a line. The alternatives of a group are under each other, and the `|` is before them:
 * ```text
 * (?:
 *     first
 *   | second
 * )
 * ```.
 *
 * @param line Line to indent.
 *
 * @returns Indented code.
 */
const indentCode = (line: RegexLine): string => {
    const { code, groups } = line;
    const level = groups.reduce((sum, { hasAlternatives }) => sum + (hasAlternatives ? 2 : 1), 0);

    return code.startsWith('|')
        ? INDENT.repeat(level - 1) + code.replace(/^\|(?=.)/, '| ')
        : INDENT.repeat(level) + code;
};

/**
 * Formats a regex that is in free-spacing mode:
 * - the content of the groups is indented,
 * - the comments start in the same column, and they are indented like the groups,
 * - the comment of a capture group starts with the number of the group.
 *
 * @param regex Regex to format.
 * @param report Function that receives the problems.
 *
 * @returns Formatted regex.
 */
const formatRegex = (regex: string, report: Report): string => {
    const [flag, ...rest] = regex.split('\n');
    const lines: RegexLine[] = [];
    let groups: RegexGroup[] = [{ line: 1, hasAlternatives: false }];
    let captureCount = 0;
    let isBalanced = true;

    if (flag.trim() !== FREE_SPACING_FLAG) {
        report(1, `Only ${FREE_SPACING_FLAG} can be in the first line of the regex`);
    }

    rest.forEach((text, index) => {
        const line: RegexLine = { code: '', comment: '', groups };
        const reportLine = (message: string) => report(index + 2, message);
        let newCaptureCount = 0;
        let hasIgnoredSpace = false;

        Array.from(text.matchAll(REGEX_PART)).forEach(({ 0: part, groups: type = {} }) => {
            if (type.comment) {
                line.comment = part.slice(1).trim();

                // E.g. #@?#  # Separator
                if (/^#(?:\S.*\s|\s*)#(?!\S)/.test(part)) {
                    reportLine('The first # starts a comment, write \\# to match it');
                }

                return;
            }

            if (type.space) {
                // It is not a problem at the beginning of the line and after the | of an alternative
                hasIgnoredSpace = !/^\|?$/.test(line.code);
                return;
            }

            if (hasIgnoredSpace && part !== '|') {
                reportLine('The regex engine ignores this whitespace, remove it, or use \\x20 or \\s to match it');
                hasIgnoredSpace = false;
            }

            if (type.named || part === '(') {
                groups = [...groups, { line: index + 2, hasAlternatives: false }];
                newCaptureCount += type.capture ? 1 : 0;
            } else if (part === ')' && groups.length === 1) {
                reportLine('This ) has no opening parenthesis');
                isBalanced = false;
            } else if (part === ')') {
                groups = groups.slice(0, -1);
                // A closing parenthesis at the beginning of the line is on the level of the opening one
                line.groups = /^\)*$/.test(line.code) ? groups : line.groups;
            } else if (part === '|' && !line.code) {
                groups[groups.length - 1].hasAlternatives = true;
            }

            if (type.named) {
                reportLine(NAMED_CAPTURE_PROBLEM);
            } else if (part === '[') {
                reportLine('The character class is not closed in this line, or it has an unescaped [');
            }

            line.code += part;
        });

        captureCount += newCaptureCount;

        if (/.\|$/u.test(replaceLiterals(line.code))) {
            reportLine('The | must be at the beginning of the line of its alternative');
        }

        const description = line.comment.replace(/^Group \d+[.:]?\s*/, '');

        if (newCaptureCount > 1) {
            reportLine('Only one capture group can start in a line');
        } else if (newCaptureCount === 1 && !description) {
            reportLine(`Capture group ${captureCount} has no comment`);
        } else if (newCaptureCount === 1) {
            line.comment = `Group ${captureCount}. ${description}`;
        } else if (description !== line.comment) {
            reportLine('The comment has a group number, but no capture group starts in this line');
        }

        if (line.code) {
            lines.push(line);
        } else if (line.comment) {
            // The comment of the previous line continues
            lines.push({ ...line, groups: lines[lines.length - 1]?.groups ?? line.groups });
        }
    });

    groups.slice(1).forEach(({ line }) => report(line, 'The group that starts in this line is not closed'));

    // Without the pairs of the parentheses, the indentation would be wrong, and some lines could seem too long
    if (!isBalanced || groups.length > 1) {
        return regex;
    }

    const codes = lines.map(indentCode);
    const commentColumn = Math.max(...codes.map(({ length }) => length)) + INDENT.length;

    return [
        FREE_SPACING_FLAG,
        ...lines.map(({ comment, groups: { length } }, index) => (
            comment ? `${codes[index].padEnd(commentColumn)}# ${INDENT.repeat(length - 1)}${comment}` : codes[index]
        )),
    ].join('\n');
};

/**
 * Formats the grammar file.
 *
 * @param source Content of the grammar file.
 *
 * @returns Formatted content.
 *
 * @throws If the file is not a valid YAML file.
 * @throws If there is a problem in the regexes that the formatter cannot fix. The message contains every problem.
 */
export const formatGrammar = (source: string): string => {
    const lineCounter = new LineCounter();
    const document = parseDocument(source, { lineCounter });
    const problems: string[] = [];

    if (document.errors.length > 0) {
        throw document.errors[0];
    }

    visit(document, {
        Pair(_, { key, value }) {
            const regex = isScalar(value) && value.value;

            if (!isRegexKey(key) || (regex && typeof regex === 'string')) {
                return;
            }

            const { line } = lineCounter.linePos(key.range![0]);
            const isQuoted = isScalar(value)
                && (value.type === Scalar.QUOTE_DOUBLE || value.type === Scalar.QUOTE_SINGLE);
            // Without quotes, it can be another value in YAML, e.g. > is an empty block, and ~ is null
            const message = isQuoted
                ? 'This regex is empty'
                : 'This regex is empty or not a string in YAML, write it between quotes';

            problems.push(`Line ${line}: ${message}`);
        },

        Scalar(key, node, path) {
            // GitHub accepts only string keys, e.g. in the captures
            const value = key === 'key' ? String(node.value) : node.value;

            if (typeof value !== 'string') {
                return;
            }

            const parent = path[path.length - 1];
            const { line: firstLine } = lineCounter.linePos(node.range![0]);

            if (key === 'value' && isPair(parent) && isRegexKey(parent.key)) {
                if (value.startsWith(FREE_SPACING_FLAG)) {
                    if (node.type !== Scalar.BLOCK_LITERAL) {
                        problems.push(`Line ${firstLine}: A regex in free-spacing mode must be in a |- block`);
                        return;
                    }

                    const report: Report = (line, message) => problems.push(`Line ${firstLine + line}: ${message}`);

                    Object.assign(node, { value: formatRegex(value, report) });
                    return;
                }

                if (new RegExp(NAMED_CAPTURE, 'u').test(replaceLiterals(value))) {
                    problems.push(`Line ${firstLine}: ${NAMED_CAPTURE_PROBLEM}`);
                }

                if (!isSimpleRegex(value)) {
                    problems.push(
                        `Line ${firstLine}: This regex is long or it has several capture groups, `
                        + `write it with comments in free-spacing mode: ${FREE_SPACING_FLAG}`,
                    );
                }
            }

            const isPlain = stringify(value, { lineWidth: 0 }).trimEnd() === value;
            // Backslashes and double quotes do not have to be escaped between single quotes
            const quotedType = /["\\]/.test(value) ? Scalar.QUOTE_SINGLE : Scalar.QUOTE_DOUBLE;

            Object.assign(node, { type: isPlain ? Scalar.PLAIN : quotedType, value });
        },
    });

    // There is an empty line between the entries of the repository, and between the rules of an entry
    const repository = document.get('repository');

    if (isMap(repository)) {
        repository.items.forEach(({ key: name, value: entry }, entryIndex) => {
            const rules = isMap(entry) && entry.get('patterns');

            Object.assign(name as object, { spaceBefore: entryIndex > 0 });

            if (isSeq(rules)) {
                rules.items.forEach((rule, ruleIndex) => {
                    Object.assign(rule as object, { spaceBefore: ruleIndex > 0 });
                });
            }
        });
    }

    // The empty lines after a comment at the end of a rule belong to the comment, so each run would add one more
    const result = document.toString({ lineWidth: 0 }).replace(/^( *#.*\n)\n{2,}/gm, '$1\n');

    result.split('\n').forEach((line, index) => {
        if (line.replace(LINK, '').length > MAX_LINE_LENGTH) {
            problems.push(
                `Line ${index + 1} after formatting: It is too long, shorten its comment or the longest line of the `
                + `regex: ${line.trim()}`,
            );
        }
    });

    if (problems.length > 0) {
        throw new Error(problems.join('\n'));
    }

    return result;
};
