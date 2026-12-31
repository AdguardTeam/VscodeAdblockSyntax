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
    stringify,
    visit,
} from 'yaml';

/**
 * Keys of the grammar that have a regex value.
 */
const REGEX_KEYS = new Set<unknown>(['match', 'begin', 'end', 'while']);

/**
 * Inline option that turns on the free-spacing mode: the regex engine ignores the whitespace and the comments.
 */
const FREE_SPACING_FLAG = '(?x)';

/**
 * Regexes that are longer than this must be in free-spacing mode.
 */
const MAX_ONE_LINE_REGEX_LENGTH = 30;

/**
 * Maximum line length in the grammar file.
 */
const MAX_LINE_LENGTH = 120;

/**
 * Indentation of one level.
 */
const INDENT = '  ';

/**
 * Matches an escaped character or a character class. The special characters have no meaning in them.
 */
const LITERAL = String.raw`\\.|\[\^?\]?(?:\\.|\[:\w+:\]|[^\]\\])*\]`;

/**
 * Matches the beginning of a capture group.
 */
const CAPTURE = String.raw`\((?!\?)`;

/**
 * Matches one part of a line in a regex that is in free-spacing mode.
 */
const REGEX_PART = new RegExp(
    String.raw`(?<comment>#.*)|(?<space>\s+)|${LITERAL}|(?<capture>${CAPTURE})|(?<named>\(\?P?<\w+>)|.`,
    'gu',
);

/**
 * Group of a regex, or the whole regex.
 */
interface RegexGroup {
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
 * Tells if a regex is easy to read without free-spacing mode: it is short, and it has at most one capture group.
 *
 * @param regex Regex to check.
 *
 * @returns True if the regex can stay in one line.
 */
const isSimpleRegex = (regex: string): boolean => {
    const captures = regex.replaceAll(new RegExp(LITERAL, 'gu'), '').match(new RegExp(CAPTURE, 'gu')) ?? [];

    return regex.length <= MAX_ONE_LINE_REGEX_LENGTH && captures.length <= 1;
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

    if (code.startsWith('|')) {
        return `${INDENT.repeat(level - 1)}| ${code.slice(1)}`.trimEnd();
    }

    return code && INDENT.repeat(level) + code;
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
    let groups: RegexGroup[] = [{ hasAlternatives: false }];
    let captureCount = 0;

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
                return;
            }

            if (type.space) {
                // It is not a problem at the beginning of the line and after the | of an alternative
                hasIgnoredSpace = !/^\|?$/.test(line.code);
                return;
            }

            if (hasIgnoredSpace) {
                reportLine('The regex engine ignores the whitespace in the regex, use \\x20 or \\s to match it');
                hasIgnoredSpace = false;
            }

            if (type.capture || type.named || part === '(') {
                groups = [...groups, { hasAlternatives: false }];
                newCaptureCount += type.capture ? 1 : 0;
            } else if (part === ')') {
                groups = groups.slice(0, -1);
                // A closing parenthesis at the beginning of the line is on the level of the opening one
                line.groups = /^\)*$/.test(line.code) ? groups : line.groups;
            } else if (part === '|' && !line.code && groups.length > 0) {
                groups[groups.length - 1].hasAlternatives = true;
            }

            if (type.named) {
                reportLine('The group cannot have a name, because the captures refer to its number');
            } else if (part === '[') {
                reportLine('The character class is not closed in this line');
            }

            line.code += part;
        });

        captureCount += newCaptureCount;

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

    if (groups.length !== 1) {
        report(1, 'The parentheses of the regex are not balanced');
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
        Scalar(key, node, path) {
            const { value } = node;

            if (typeof value !== 'string') {
                return;
            }

            const parent = path[path.length - 1];
            const { line: firstLine } = lineCounter.linePos(node.range![0]);

            if (key === 'value' && isPair(parent) && isScalar(parent.key) && REGEX_KEYS.has(parent.key.value)) {
                if (value.startsWith(FREE_SPACING_FLAG)) {
                    const report: Report = (line, message) => problems.push(`Line ${firstLine + line}: ${message}`);

                    Object.assign(node, { type: 'BLOCK_LITERAL', value: formatRegex(value, report) });
                    return;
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
            const quotedType = /["\\]/.test(value) ? 'QUOTE_SINGLE' : 'QUOTE_DOUBLE';

            Object.assign(node, { type: isPlain ? 'PLAIN' : quotedType });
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

    const result = document.toString({ lineWidth: 0 });

    result.split('\n').forEach((line, index) => {
        if (line.length > MAX_LINE_LENGTH && !line.includes('://')) {
            problems.push(`Line ${index + 1} is too long after formatting: ${line.trim()}`);
        }
    });

    if (problems.length > 0) {
        throw new Error(problems.join('\n'));
    }

    return result;
};
