/**
 * @file Finds the branches of a regex, and makes an instrumented copy of it, which shows the branches that matched.
 *
 * The copy has an empty capture group at the end of each measurable branch (see {@link BranchPoint.isMeasurable}), e.g.
 * `a()|b()` instead of `a|b`. If the group is a part of the match, then the whole branch matched. The copy matches the
 * same text in the same way as the original regex. The exceptions are rare, and they come from the regex engine:
 * - it does not find some matches of the original regex, e.g. of `(?<=:).*` in `a: b`, but it finds them with the copy,
 * - it finds nothing with a copy that has more than 999 groups, or that needs too many steps, e.g. the copy of
 *   `(?:a+)*b|a` in a long text,
 * - if a copy has more than 31 groups, and a repeated part that can be empty has a group with a back reference, then
 *   the copy can match in another way, e.g. `(?:(^)b?){2}b?\1` after many other groups.
 */

import {
    type Alternative,
    type Group,
    type Item,
    parseRegex,
    type Quantifier,
    type Range,
} from './regex-structure';

/**
 * Point of a regex where the match can continue in several ways.
 */
export interface BranchPoint extends Range {
    /**
     * Type of the point:
     * - alternation: `a|b`, each alternative is an outcome,
     * - optional: `a?`, the outcomes are "present" and "skipped",
     * - repeat: `a*`, the only outcome is "present". Tests that skip each `\s*` would not be useful.
     */
    kind: 'alternation' | 'optional' | 'repeat';

    /**
     * Places of the outcomes.
     */
    outcomes: Range[];

    /**
     * Tells if the instrumented copy shows the outcomes. It does not show them in negative lookarounds, in lookbehinds,
     * and in repeated parts that can match an empty text (a back reference always counts as a part that can be empty).
     */
    isMeasurable: boolean;
}

/**
 * Branch of a regex: index of the point, and index of the outcome.
 */
export type Branch = [point: number, outcome: number];

/**
 * Beginning of an item in the regex.
 */
export interface ItemStart {
    /**
     * Position in the text of the regex.
     */
    start: number;

    /**
     * Innermost branch around the item. The quantifier of the item does not count, e.g. `a?` has no branch in `a?b`,
     * although the match can skip it. It is undefined if there is no branch around the item.
     */
    branch?: Branch;
}

/**
 * Regex with its branches and with its instrumented copy.
 */
export interface InstrumentedRegex {
    /**
     * Text of the instrumented copy.
     */
    copy: string;

    /**
     * Numbers of the capture groups in the instrumented copy, by their original numbers. The first one is the whole
     * match.
     */
    groupNumbers: number[];

    /**
     * Branch points in the order of the text. The points that cannot be measured are here too, so the indexes are the
     * same in the text that the regex engine gets. More points can be measured there, because `vscode-textmate`
     * replaces some parts of the regexes, e.g. `\G`.
     */
    points: BranchPoint[];

    /**
     * Empty groups of the instrumented copy, and the branches that they show.
     */
    markers: { group: number; branch: Branch }[];

    /**
     * Beginnings of the items in the order of the text, without the items in the places that cannot be measured.
     */
    itemStarts: ItemStart[];
}

/**
 * Properties of the groups by their types:
 * - `isLookaround`: the group matches only a position, so its text is always empty,
 * - `isMeasurable`: the markers are reliable inside the group, see `hasMeasurableContent`.
 */
const GROUP_PROPERTIES: Record<Group['kind'], { isLookaround: boolean; isMeasurable: boolean }> = {
    capture: { isLookaround: false, isMeasurable: true },
    'non-capture': { isLookaround: false, isMeasurable: true },
    lookahead: { isLookaround: true, isMeasurable: true },
    'negative-lookahead': { isLookaround: true, isMeasurable: false },
    lookbehind: { isLookaround: true, isMeasurable: false },
    'negative-lookbehind': { isLookaround: true, isMeasurable: false },
};

/**
 * Creates the instrumented copy of a regex.
 */
class RegexInstrumenter {
    /**
     * Result, the methods extend it from the beginning of the regex to its end. The copy gets its text at the end.
     */
    public readonly result: InstrumentedRegex = {
        copy: '',
        groupNumbers: [0],
        points: [],
        markers: [],
        itemStarts: [],
    };

    /**
     * Text of the original regex.
     */
    private readonly pattern: string;

    /**
     * Parts of the instrumented copy. A number is a back reference, it is the original number of the group. The new
     * number is known only at the end, because the group can be after the reference, e.g. `(?:\1b|(a))+`.
     */
    private readonly copyParts: (string | number)[] = [];

    /**
     * End of the part that is already in the instrumented copy.
     */
    private position = 0;

    /**
     * Number of the capture groups in the instrumented copy.
     */
    private groupCount = 0;

    /**
     * Creates the instrumented copy.
     *
     * @param pattern Text of the regex.
     */
    constructor(pattern: string) {
        this.pattern = pattern;
        this.addAlternatives(parseRegex(pattern), true);
        this.copyUntil(pattern.length);
        this.result.copy = this.copyParts.map((part) => (
            typeof part === 'number' ? this.createReference(part) : part
        )).join('');
    }

    /**
     * Tells if an atom can match an empty text. A back reference always counts as one that can, even if its group is
     * never empty.
     *
     * @param item Item that contains the atom.
     *
     * @returns True if the atom can be empty without its quantifier.
     */
    private canBeEmpty(item: Item): boolean {
        const { atom, group, backReference } = item;

        if (group) {
            return GROUP_PROPERTIES[group.kind].isLookaround || group.alternatives.some(({ items }) => (
                items.every((inner) => inner.quantifier?.min === 0 || this.canBeEmpty(inner))
            ));
        }

        return backReference !== undefined || /^(?:[$^]|\\[AbBGKyYzZ])/.test(this.pattern.slice(atom.start, atom.end));
    }

    /**
     * Tells if the markers would be reliable inside an atom. They are not reliable in these cases:
     * - negative lookaround: it matches only if its content does not match, so no marker in it is a part of the match,
     * - lookbehind: the markers would change the order in which the engine tries the alternatives,
     * - repeated part that can match an empty text: the markers would change the number of the repetitions.
     *
     * @param item Item that contains the atom.
     *
     * @returns True if the content of the atom can be measured.
     */
    private hasMeasurableContent(item: Item): boolean {
        const { group, quantifier } = item;

        if (quantifier && quantifier.max > 1 && this.canBeEmpty(item)) {
            return false;
        }

        return !group || GROUP_PROPERTIES[group.kind].isMeasurable;
    }

    /**
     * Copies the original text without a change.
     *
     * @param end End of the text to copy.
     */
    private copyUntil(end: number): void {
        this.copyParts.push(this.pattern.slice(this.position, end));
        this.position = end;
    }

    /**
     * Adds an empty capture group to the copy, which shows that a branch is a part of the match.
     *
     * @param branch Point and outcome.
     */
    private addMarker(branch: Branch): void {
        this.groupCount += 1;
        this.copyParts.push('()');
        this.result.markers.push({ group: this.groupCount, branch });
    }

    /**
     * Adds the content of a group or of the whole regex.
     *
     * @param alternatives Alternatives of the group.
     * @param isMeasurable Tells if the markers are reliable here.
     * @param outerBranch Innermost branch that contains the group.
     */
    private addAlternatives(alternatives: Alternative[], isMeasurable: boolean, outerBranch?: Branch): void {
        const point = this.result.points.length;
        const hasBranches = alternatives.length > 1;

        if (hasBranches) {
            this.result.points.push({
                start: alternatives[0].start,
                end: alternatives[alternatives.length - 1].end,
                kind: 'alternation',
                outcomes: alternatives.map(({ start, end }) => ({ start, end })),
                isMeasurable,
            });
        }

        alternatives.forEach(({ end, items }, index) => {
            const branch: Branch = [point, index];

            items.forEach((item) => this.addItem(item, isMeasurable, hasBranches ? branch : outerBranch));

            if (hasBranches && isMeasurable) {
                this.copyUntil(end);
                this.addMarker(branch);
            }
        });
    }

    /**
     * Adds an item with its quantifier.
     *
     * @param item Item to add.
     * @param isMeasurable Tells if the markers are reliable here.
     * @param outerBranch Innermost branch that contains the item.
     */
    private addItem(item: Item, isMeasurable: boolean, outerBranch?: Branch): void {
        const { start, end, quantifier } = item;
        const isContentMeasurable = isMeasurable && this.hasMeasurableContent(item);

        if (isMeasurable) {
            this.result.itemStarts.push({ start, branch: outerBranch });
        }

        if (quantifier?.min === 0) {
            const isRepeated = quantifier.max > 1;
            const present: Range = item.atom;
            const skipped: Range = { start: quantifier.start, end };

            this.result.points.push({
                start,
                end,
                kind: isRepeated ? 'repeat' : 'optional',
                outcomes: isRepeated ? [present] : [present, skipped],
                isMeasurable: isContentMeasurable,
            });

            if (isContentMeasurable) {
                this.addMarkedItem(item, quantifier, this.result.points.length - 1);
                return;
            }
        }

        this.addAtom(item, isContentMeasurable, outerBranch);
        this.copyUntil(end);
    }

    /**
     * Adds an item that the match can skip, with markers. The engine tries the possibilities in the same order:
     * - `a?` → `(?:a()|())`, `a??` → `(?:()|a())`, `a?+` → `(?>a()|())`,
     * - `a*` → `(?:a())*`, `a*?` → `(?:a())*?`, `a*+` → `(?:a())*+`.
     *
     * @param item Item to add.
     * @param quantifier Quantifier of the item.
     * @param point Index of its branch point.
     */
    private addMarkedItem(item: Item, quantifier: Quantifier, point: number): void {
        const { start, end } = item;
        const { max, kind } = quantifier;
        const addPresent = (): void => {
            this.addAtom(item, true, [point, 0]);
            this.addMarker([point, 0]);
        };
        const addSkipped = (): void => this.addMarker([point, 1]);

        this.copyUntil(start);

        if (max > 1) {
            this.copyParts.push('(?:');
            addPresent();
            this.copyParts.push(')');
            this.copyUntil(end);
            return;
        }

        const [addFirst, addSecond] = kind === 'lazy' ? [addSkipped, addPresent] : [addPresent, addSkipped];

        this.copyParts.push(kind === 'possessive' ? '(?>' : '(?:');
        addFirst();
        this.copyParts.push('|');
        addSecond();
        this.copyParts.push(')');
        // The alternatives replace the quantifier
        this.position = end;
    }

    /**
     * Adds an item without its quantifier.
     *
     * @param item Item to add.
     * @param isMeasurable Tells if the markers are reliable inside the item.
     * @param branch Innermost branch that contains the item.
     */
    private addAtom(item: Item, isMeasurable: boolean, branch?: Branch): void {
        const { atom, group, backReference } = item;

        if (group) {
            if (group.kind === 'capture') {
                this.groupCount += 1;
                this.result.groupNumbers.push(this.groupCount);
            }

            this.addAlternatives(group.alternatives, isMeasurable, branch);
        } else if (backReference) {
            this.copyUntil(atom.start);
            this.copyParts.push(backReference);
            this.position = atom.end;
        }

        this.copyUntil(atom.end);
    }

    /**
     * Creates a back reference for the copy, when the numbers of all groups are known.
     *
     * @param group Original number of the group.
     *
     * @returns Text of the reference.
     */
    private createReference(group: number): string {
        // An `end` or `while` regex can refer to a group of its `begin` regex. Then the number is missing here, or it
        // belongs to another group. Both are harmless, because `vscode-textmate` writes the text of the group into the
        // regex before it is used.
        const groupNumber = this.result.groupNumbers[group] ?? group;

        // The engine would read `\12` as the code of a character if the group 12 is after it
        return groupNumber > 9 ? `\\k<${groupNumber}>` : `\\${groupNumber}`;
    }
}

/**
 * Finds the branches of a regex, and creates its instrumented copy.
 *
 * @param pattern Text of the regex, in the syntax of Oniguruma.
 *
 * @returns Branches and instrumented copy.
 *
 * @throws If the regex has a syntax that the measuring does not support, or its structure is incorrect.
 */
export const instrumentRegex = (pattern: string): InstrumentedRegex => new RegexInstrumenter(pattern).result;
