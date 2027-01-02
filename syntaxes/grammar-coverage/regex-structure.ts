/**
 * @file Parser for the structure of a regex: its groups, alternatives and quantifiers, with their places in the text.
 *
 * It is not a full parser, every other part of the regex is only an atom. It throws an error if it finds a syntax that
 * it does not know or that would make the measuring unreliable, so a rare syntax cannot give a wrong result.
 */

/**
 * Place of a part in the text of the regex.
 */
export interface Range {
    /**
     * Position of the first character.
     */
    start: number;

    /**
     * Position after the last character.
     */
    end: number;
}

/**
 * Quantifier, e.g. `*`, `+?` or `{2,3}`.
 */
export interface Quantifier extends Range {
    /**
     * Lowest number of the repetitions.
     */
    min: number;

    /**
     * Highest number of the repetitions, it can be infinite.
     */
    max: number;

    /**
     * Tells how the regex engine chooses the number of the repetitions:
     * - greedy (`*`): it tries the highest number first,
     * - lazy (`*?`): it tries the lowest number first,
     * - possessive (`*+`): it takes the highest number, and never tries another one.
     */
    kind: 'greedy' | 'lazy' | 'possessive';
}

/**
 * Part of the regex between parentheses.
 */
export interface Group {
    /**
     * Type of the group. The atomic group (`(?>…)`) and the group with options (`(?i:…)`) are non-capture groups too.
     */
    kind: 'capture' | 'non-capture' | 'lookahead' | 'negative-lookahead' | 'lookbehind' | 'negative-lookbehind';

    /**
     * Alternatives of the group. There is only one if the group has no `|`.
     */
    alternatives: Alternative[];
}

/**
 * Smallest unit of a regex that can have a quantifier, together with its quantifier.
 */
export interface Item extends Range {
    /**
     * Place of the item without its quantifier.
     */
    atom: Range;

    /**
     * Group, if the atom is a group.
     */
    group?: Group;

    /**
     * Number of the capture group that the atom refers to, if the atom is a back reference, e.g. `\1`.
     */
    backReference?: number;

    /**
     * Quantifier of the atom.
     */
    quantifier?: Quantifier;
}

/**
 * Part of a group or of the whole regex between two `|` characters. Its place does not contain the whitespace and the
 * comments of the free-spacing mode around it.
 */
export interface Alternative extends Range {
    /**
     * Items of the alternative.
     */
    items: Item[];
}

/**
 * Types of the groups by their opening part. Every other opening part that `GROUP_OPENING` accepts belongs to a
 * non-capture group.
 */
const GROUP_KINDS: Record<string, Group['kind']> = {
    '(': 'capture',
    '(?=': 'lookahead',
    '(?!': 'negative-lookahead',
    '(?<=': 'lookbehind',
    '(?<!': 'negative-lookbehind',
};

/**
 * Matches the opening part of a group. The other types are not supported, e.g. `(?<name>…)`, `(?x:…)` and `(*…)`.
 */
const GROUP_OPENING = /^\((?:\?(?:[:>=!]|<[=!]|[im]*-?[im]+:)|(?![?*]))/;

/**
 * Matches a quantifier. `{}` and `{,}` have no number, so the engine reads them as text.
 */
const QUANTIFIER = /^(?:([?*+])|\{(?=[\d,]*\d)(\d*)(,?)(\d*)\})([?+]?)/;

const OPTIONS = /^(?:\(\?[imx]+\))+/;
const COMMENT_GROUP = /^\(\?#(?:\\[^]|[^\\)])*\)/;
const IGNORED_IN_FREE_SPACING_MODE = /^(?:[ \t\n\f\r]+|#[^\n]*)/;
const CHARACTER = /^[^]/u;

/**
 * Matches an escaped character. These escapes are not supported:
 * - some of the rare ones that have several characters, e.g. `\k<1>`, `\cX` and `\10`,
 * - `\x80` and the ones after it, because the engine can read several of them as one character,
 * - `\R`, because the engine can find another match with the instrumented copy, e.g. with the copy of `\w*\R`.
 *
 * A new form of the back references, e.g. `\k<1>`, needs a change in `parseItem` too.
 */
const ESCAPE = /^\\(?:x[0-7][\da-fA-F]|x\{[\da-fA-F]+\}|u[\da-fA-F]{4}|[pP]\{\^?\w+\}|\d(?!\d)|[^\dxupPkgcCMoR])/u;

/**
 * Parser of a regex.
 */
class RegexParser {
    /**
     * Text of the regex.
     */
    private readonly pattern: string;

    /**
     * Position of the next character to read.
     */
    private position = 0;

    /**
     * Tells if the regex is in free-spacing mode, so the whitespace and the comments are ignored.
     */
    private isFreeSpacing = false;

    /**
     * Creates a parser.
     *
     * @param pattern Text of the regex.
     */
    constructor(pattern: string) {
        this.pattern = pattern;
    }

    /**
     * Parses the whole regex.
     *
     * @returns Alternatives of the regex.
     */
    public parse(): Alternative[] {
        // The options are supported only here, because the engine reads `a(?i)b|c` as `a(?i:b|c)`
        this.isFreeSpacing = this.read(OPTIONS)?.[0].includes('x') ?? false;

        const alternatives = this.parseAlternatives();

        if (this.position < this.pattern.length) {
            throw this.createError('Closing parenthesis without a pair');
        }

        return alternatives;
    }

    /**
     * Creates an error that has the current position in its message.
     *
     * @param message Description of the problem.
     *
     * @returns Error.
     */
    private createError(message: string): Error {
        return new Error(`${message} at position ${this.position}`);
    }

    /**
     * Reads the next part of the regex if it has the given syntax.
     *
     * @param syntax Regex of the syntax, it begins with `^`.
     *
     * @returns Match of the syntax, or null if the next part is something else.
     */
    private read(syntax: RegExp): RegExpExecArray | null {
        const match = syntax.exec(this.pattern.slice(this.position));

        this.position += match ? match[0].length : 0;

        return match;
    }

    /**
     * Reads a part of the regex that must be there.
     *
     * @param syntax Regex of the syntax, it begins with `^`.
     * @param name Name of the syntax for the error message.
     *
     * @returns Text of the part.
     *
     * @throws If the next part of the regex is something else.
     */
    private expect(syntax: RegExp, name: string): string {
        const match = this.read(syntax);

        if (!match) {
            throw this.createError(`Unsupported or unclosed ${name}`);
        }

        return match[0];
    }

    /**
     * Parses the content of a group or of the whole regex, until its closing parenthesis or the end of the regex.
     *
     * @returns Alternatives.
     */
    private parseAlternatives(): Alternative[] {
        const alternatives: Alternative[] = [{ start: this.position, end: this.position, items: [] }];

        while (this.position < this.pattern.length && this.pattern[this.position] !== ')') {
            if (this.read(/^\|/)) {
                alternatives.push({ start: this.position, end: this.position, items: [] });
            } else if (!this.read(COMMENT_GROUP) && !(this.isFreeSpacing && this.read(IGNORED_IN_FREE_SPACING_MODE))) {
                this.parseItem(alternatives[alternatives.length - 1].items);
            }
        }

        return alternatives.map(({ start, end, items }) => ({
            start: items[0]?.start ?? start,
            end: items[items.length - 1]?.end ?? end,
            items,
        }));
    }

    /**
     * Parses an atom, or the quantifier of the last item.
     *
     * @param items Items of the alternative. The new item is added to it.
     */
    private parseItem(items: Item[]): void {
        const { position: start } = this;
        const lastItem = items[items.length - 1];
        const quantifier = this.parseQuantifier();

        if (quantifier) {
            if (!lastItem) {
                throw this.createError('Quantifier without an item before it');
            }

            if (lastItem.quantifier) {
                throw this.createError('Quantifier after another quantifier');
            }

            // `vscode-textmate` replaces `\0`, `\1` etc. in the `end` regexes with the text of the group (`\0` is the
            // whole match). If this text is empty, then the quantifier belongs to the item before it, e.g. in `a\1?`.
            if (/^\\\d$/.test(this.pattern.slice(lastItem.start, lastItem.end))) {
                throw this.createError('Quantifier after a back reference');
            }

            lastItem.quantifier = quantifier;
            lastItem.end = quantifier.end;
            return;
        }

        const item: Item = { start, end: start, atom: { start, end: start } };
        const character = this.pattern[start];

        if (character === '(') {
            item.group = this.parseGroup();
        } else if (character === '[') {
            this.skipCharacterClass();
        } else if (character === '\\') {
            const escape = this.expect(ESCAPE, 'escape');

            item.backReference = /^\\[1-9]$/.test(escape) ? Number(escape[1]) : undefined;
        } else {
            this.read(CHARACTER);
        }

        item.end = this.position;
        item.atom.end = this.position;
        items.push(item);
    }

    /**
     * Parses a quantifier.
     *
     * @returns Quantifier, or undefined if the next part of the regex is something else.
     */
    private parseQuantifier(): Quantifier | undefined {
        const { position: start } = this;
        const match = this.read(QUANTIFIER);

        if (!match) {
            return undefined;
        }

        const [, symbol, low, comma, high, suffix] = match;
        const quantifier: Quantifier = {
            start,
            end: this.position,
            min: symbol === '+' ? 1 : Number(low ?? 0),
            max: symbol === '?' ? 1 : Infinity,
            kind: 'greedy',
        };

        if (suffix) {
            quantifier.kind = suffix === '?' ? 'lazy' : 'possessive';
        }

        if (!symbol) {
            quantifier.max = comma ? Number(high || Infinity) : quantifier.min;

            // The engine reads `{2}?`, `{2,3}+` and `{3,2}` in an unusual way, and `{0}` does not make sense
            if (suffix === '+' || (suffix && !comma) || quantifier.min > quantifier.max || quantifier.max === 0) {
                throw this.createError('Unusual quantifier');
            }
        }

        return quantifier;
    }

    /**
     * Parses a group.
     *
     * @returns Group.
     */
    private parseGroup(): Group {
        const kind = GROUP_KINDS[this.expect(GROUP_OPENING, 'group')] ?? 'non-capture';
        const alternatives = this.parseAlternatives();

        this.expect(/^\)/, 'group');

        return { kind, alternatives };
    }

    /**
     * Reads a character class. It can contain other character classes, e.g. `[\w&&[^\d]]`.
     */
    private skipCharacterClass(): void {
        // A `]` at the beginning does not close the class
        this.expect(/^\[\^?\]?/, 'character class');

        while (!this.read(/^\]/)) {
            if (this.pattern[this.position] === '[') {
                this.skipCharacterClass();
            } else {
                // `\cX`, `\C-X` and `\M-X` are not supported here either, because their `X` can be a `]`
                this.expect(/^(?:\\[^cCM]|[^\\])/u, 'character class');
            }
        }
    }
}

/**
 * Parses the structure of a regex.
 *
 * @param pattern Text of the regex, in the syntax of Oniguruma.
 *
 * @returns Alternatives of the regex. There is only one if there is no `|` outside of the groups.
 *
 * @throws If the regex has a syntax that the measuring does not support, or if its structure is incorrect, e.g. a group
 * is not closed. Other mistakes do not give an error here, e.g. `[b-a]` or `^*`, because the regex engine finds them.
 */
export const parseRegex = (pattern: string): Alternative[] => new RegexParser(pattern).parse();
