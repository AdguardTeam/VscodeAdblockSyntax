/**
 * @file Finds the parts of the grammar that the coverage measures, and writes tags into the grammar, which show where
 * each regex comes from.
 *
 * The tags are comments inside the regexes, because the regex engine gets only the text of the regexes:
 * - `(?#r5)` is at the beginning of the regex number 5,
 * - `(?#<3)(?!)` and `(?#>3)(?!)` are before and after the rules of the include number 3. `(?!)` never matches.
 */

import { basename } from 'node:path';

import {
    type Document,
    isMap,
    isScalar,
    isSeq,
    LineCounter,
    type Node,
    Pair,
    parseDocument,
    Scalar,
    visit,
    type YAMLMap,
} from 'yaml';

import { getErrorMessage } from '../utils/error';

import { getCharacterPositions } from './character-positions';
import {
    type Branch,
    type BranchPoint,
    instrumentRegex,
    type ItemStart,
} from './regex-instrument';

/**
 * Position in the grammar file.
 */
export interface Position {
    /**
     * Number of the line, starting from 1.
     */
    line: number;

    /**
     * Number of the column, starting from 0.
     */
    column: number;
}

/**
 * Place of a part in the grammar file. An empty part has no characters, so its place is a character next to it.
 */
export interface Location {
    /**
     * Position of the first character.
     */
    start: Position;

    /**
     * Position of the last character.
     */
    end: Position;
}

/**
 * Coverage data of a file in the format of Istanbul, because the reports of Vitest use that.
 */
export interface FileCoverageData {
    /**
     * Path of the file.
     */
    path: string;

    /**
     * Places of the statements by their ids. A statement is a regex, a further line of a regex, an `include`, or an
     * entry of `captures`, `beginCaptures` etc.
     */
    statementMap: Record<number, Location>;

    /**
     * Number of the hits of each statement.
     */
    s: Record<number, number>;

    /**
     * Measurable branch points of the regexes by their ids.
     */
    branchMap: Record<number, { type: BranchPoint['kind']; line: number; loc: Location; locations: Location[] }>;

    /**
     * Number of the hits of each outcome of the branch points.
     */
    b: Record<number, number[]>;

    /**
     * Functions by their ids. A function is an entry of the repository.
     */
    fnMap: Record<number, { name: string; line: number; decl: Location; loc: Location }>;

    /**
     * Number of the hits of each function.
     */
    f: Record<number, number>;
}

/**
 * Creates a tag, see the file comment.
 *
 * @param type `r` for a regex, `<` for the beginning of an include, `>` for its end.
 * @param id Index of the regex or the include in the model.
 *
 * @returns Tag.
 */
const createTag = (type: 'r' | '<' | '>', id: number): string => `(?#${type}${id})`;

/**
 * Matches the tag at the beginning of a regex. Its groups are the type and the index.
 */
export const TAG_PATTERN = /^\(\?#([r<>])(\d+)\)/;

/**
 * Keys of the regexes in a rule, and the keys of their own captures. Every regex can use `captures` instead of them.
 */
const CAPTURES_KEYS = {
    match: 'captures',
    begin: 'beginCaptures',
    end: 'endCaptures',
    while: 'whileCaptures',
} as const;

/**
 * Entry of `captures`.
 */
export interface MeasuredCapture {
    /**
     * Id of its statement.
     */
    statementId: number;

    /**
     * Number of the capture group in the regex.
     */
    group: number;

    /**
     * Tells if the text of the group gets a scope.
     */
    hasName: boolean;

    /**
     * Tells if the text of the group has its own rules.
     */
    hasPatterns: boolean;
}

/**
 * Regex of the grammar.
 */
export interface MeasuredRegex {
    /**
     * Key of the regex in its rule.
     */
    key: keyof typeof CAPTURES_KEYS;

    /**
     * Place of the regex for the messages, e.g. `grammar.yaml:12:5`.
     */
    place: string;

    /**
     * Id of its statement.
     */
    statementId: number;

    /**
     * Id of the function that contains it. It is undefined if the regex is not in the repository.
     */
    functionId?: number;

    /**
     * Entries of its `captures` in the order of their groups.
     */
    captures: MeasuredCapture[];

    /**
     * Ids of the branch points in the order of the regex. The id is undefined if the point cannot be measured.
     */
    branchIds: (number | undefined)[];

    /**
     * Statements of the further lines. The branch is undefined if there is none around the first item of the line.
     */
    lines: { statementId: number; branch?: Branch }[];
}

/**
 * `include` that refers to this grammar. The regexes of other grammars cannot be measured.
 */
export interface MeasuredInclude {
    /**
     * Id of its statement.
     */
    statementId: number;

    /**
     * Id of the function that it refers to. It is undefined if it refers to the whole grammar.
     */
    functionId?: number;
}

/**
 * Parts of the grammar that the coverage measures.
 */
export interface GrammarModel {
    /**
     * Content of the grammar file with the tags.
     */
    taggedSource: string;

    /**
     * Regexes, their indexes are in the tags.
     */
    regexes: MeasuredRegex[];

    /**
     * Includes that refer to this grammar, their indexes are in the tags.
     */
    includes: MeasuredInclude[];

    /**
     * Coverage data without hits.
     */
    coverage: FileCoverageData;

    /**
     * Messages about the regexes without branch data. Their syntax or their form in the file is not supported.
     */
    warnings: string[];
}

/**
 * Map of the YAML file, e.g. a rule.
 */
type MapNode = YAMLMap<Scalar<string>, Node>;

/**
 * Key and value from a map of the YAML file.
 */
type PairNode = Pair<Scalar<string>, Node>;

/**
 * Creates the model of the grammar.
 */
class GrammarModelBuilder {
    /**
     * Result, it is complete after the end of the constructor.
     */
    public readonly model: GrammarModel;

    /**
     * Name of the grammar file for the messages.
     */
    private readonly fileName: string;

    /**
     * Content of the grammar file.
     */
    private readonly source: string;

    /**
     * Converts the positions to lines and columns.
     */
    private readonly lineCounter = new LineCounter();

    /**
     * Parsed grammar. The tags are written into it.
     */
    private readonly document: Document;

    /**
     * Ids of the functions by their names.
     */
    private readonly functionIds = new Map<string, number>();

    /**
     * Number of the ids that are already used.
     */
    private idCount = 0;

    /**
     * Creates the model.
     *
     * @param path Path of the grammar file.
     * @param source Content of the grammar file.
     */
    constructor(path: string, source: string) {
        this.fileName = basename(path);
        this.source = source;
        // The errors get their place below, in the same form as the other messages
        this.document = parseDocument(source, { lineCounter: this.lineCounter, prettyErrors: false });

        const [syntaxError] = this.document.errors;

        if (syntaxError) {
            throw new Error(`${this.describePlace(syntaxError.pos[0])}: ${syntaxError.message}`);
        }

        // A key can have no value, e.g. in `{ match }`. The errors need its place, so it gets an empty value.
        visit(this.document, {
            Pair: (_, { key, value }) => (
                value ? undefined : new Pair(key, Object.assign(new Scalar(null), { range: (key as Node).range }))
            ),
        });

        this.model = {
            taggedSource: '',
            regexes: [],
            includes: [],
            coverage: {
                path,
                statementMap: {},
                s: {},
                branchMap: {},
                b: {},
                fnMap: {},
                f: {},
            },
            warnings: [],
        };

        // The rules can refer to entries that come later
        if (this.document.has('repository')) {
            this.getMap(this.document.get('repository', true)).items.forEach((entry) => this.addFunction(entry));
        }

        this.addRule(this.document.contents);
        // JSON is valid YAML
        this.model.taggedSource = JSON.stringify(this.document);
    }

    /**
     * Describes a place for the messages.
     *
     * @param position Position in the file.
     *
     * @returns Name of the file, line and column.
     */
    private describePlace(position: number): string {
        const { line, col } = this.lineCounter.linePos(position);

        return `${this.fileName}:${line}:${col}`;
    }

    /**
     * Creates an error that has a place in its message.
     *
     * @param message Description of the problem.
     * @param node Node with the problem. It is null if the file is empty.
     *
     * @returns Error.
     */
    private createError(message: string, node: unknown): Error {
        const [start] = (node as Node | null)?.range ?? [0];

        return new Error(`${this.describePlace(start)}: ${message}`);
    }

    /**
     * Checks that a node is a map. If it had another form, e.g. an alias, then the report would be incomplete.
     *
     * @param node Node of the YAML file.
     *
     * @returns The same node.
     *
     * @throws If the node is not a map.
     */
    private getMap(node: unknown): MapNode {
        if (!isMap<Scalar<string>, Node>(node)) {
            throw this.createError('The coverage supports only a map here', node);
        }

        return node;
    }

    /**
     * Checks that a node is a string that is not empty. An alias is not supported here either.
     *
     * @param node Node of the YAML file.
     *
     * @returns The same node.
     *
     * @throws If the node is something else.
     */
    private getString(node: unknown): Scalar<string> {
        if (!isScalar<string>(node) || typeof node.value !== 'string' || !node.value) {
            throw this.createError('The coverage supports only a non-empty string here', node);
        }

        return node;
    }

    /**
     * Converts the place of a part into the format of the coverage data. If the part is empty, then the result is the
     * place of the next character, because the reports cannot show an empty place.
     *
     * @param start Position of the first character.
     * @param end Position after the last character.
     *
     * @returns Place of the part.
     */
    private locate(start: number, end: number): Location {
        const [first, last] = [start, Math.max(start, end - 1)].map((position) => {
            const { line, col } = this.lineCounter.linePos(position);

            return { line, column: col - 1 };
        });

        return { start: first, end: last };
    }

    /**
     * Converts the place of a key and its value into the format of the coverage data.
     *
     * @param pair Key and value.
     *
     * @returns Place of the part.
     */
    private locatePair(pair: PairNode): Location {
        return this.locate(pair.key.range![0], pair.value!.range![1]);
    }

    /**
     * Creates an id for a part of the coverage data.
     *
     * @returns New id.
     */
    private createId(): number {
        this.idCount += 1;

        return this.idCount;
    }

    /**
     * Adds a statement to the coverage data.
     *
     * @param location Place of the statement.
     *
     * @returns Id of the statement.
     */
    private addStatement(location: Location): number {
        const { statementMap, s } = this.model.coverage;
        const id = this.createId();

        statementMap[id] = location;
        s[id] = 0;

        return id;
    }

    /**
     * Adds an entry of the repository to the coverage data.
     *
     * @param entry Name and rule of the entry.
     */
    private addFunction(entry: PairNode): void {
        const { fnMap, f } = this.model.coverage;
        const { value: name, range } = entry.key;
        const id = this.createId();
        const decl = this.locate(range![0], range![1]);

        fnMap[id] = {
            name,
            line: decl.start.line,
            decl,
            loc: this.locatePair(entry),
        };
        f[id] = 0;
        this.functionIds.set(name, id);
    }

    /**
     * Adds the parts of a rule.
     *
     * @param node Rule. It can also be the whole grammar or an entry of `captures`.
     * @param functionId Id of the function that contains the rule.
     *
     * @throws If the rule has a form that the coverage does not support.
     */
    private addRule(node: unknown, functionId?: number): void {
        const rule = this.getMap(node);
        const captures: Record<string, MeasuredCapture[]> = {};

        rule.items.forEach(({ key: { value: key }, value }) => {
            if (key === 'patterns') {
                this.addPatterns(value, functionId);
            } else if (Object.values<string>(CAPTURES_KEYS).includes(key)) {
                captures[key] = this.getMap(value).items.map((entry) => this.addCapture(entry, functionId));
            } else if (key === 'repository' && rule === this.document.contents) {
                this.getMap(value).items.forEach((entry) => {
                    this.addRule(entry.value, this.functionIds.get(entry.key.value));
                });
            } else if (['include', 'injections', 'repository'].includes(key)) {
                throw this.createError(`The coverage does not support \`${key}\` here`, value);
            }
        });

        Object.entries(CAPTURES_KEYS).forEach(([key, capturesKey]) => {
            const pair = rule.items.find((item) => item.key.value === key);

            if (pair) {
                this.addRegex(pair, captures[capturesKey] ?? captures.captures ?? [], functionId);
            }
        });
    }

    /**
     * Adds an entry of `captures`.
     *
     * @param entry Number of the group and its rule.
     * @param functionId Id of the function that contains it.
     *
     * @returns The same entry in the model.
     */
    private addCapture(entry: PairNode, functionId?: number): MeasuredCapture {
        const rule = this.getMap(entry.value);

        this.addRule(rule, functionId);

        return {
            statementId: this.addStatement(this.locatePair(entry)),
            group: Number(entry.key.value),
            hasName: rule.has('name'),
            hasPatterns: rule.has('patterns'),
        };
    }

    /**
     * Adds the items of `patterns`, and writes tags around the includes.
     *
     * @param patterns List of the rules.
     * @param functionId Id of the function that contains the list.
     *
     * @throws If the list has a form that the coverage does not support.
     */
    private addPatterns(patterns: unknown, functionId?: number): void {
        if (!isSeq(patterns)) {
            throw this.createError('The coverage supports only a list here', patterns);
        }

        const { items } = patterns;

        items.forEach((item, index) => {
            const include = this.getMap(item).items.find(({ key }) => key.value === 'include');

            if (include) {
                items[index] = this.addInclude(item, include);
            } else {
                this.addRule(item, functionId);
            }
        });
    }

    /**
     * Adds an include, and writes tags around it. If it refers to another grammar, then nothing changes.
     *
     * @param item Item of the `patterns` that contains the include.
     * @param include Key and value of the include.
     *
     * @returns Node that has to be in the `patterns` instead of the item.
     *
     * @throws If the include is not a string, it is empty, or it refers to an entry that does not exist.
     */
    private addInclude(item: unknown, include: PairNode): unknown {
        const [grammarName, entryName] = this.getString(include.value).value.split('#');

        if (!['', '$self', '$base', this.document.get('scopeName')].includes(grammarName)) {
            // The regexes of other grammars have no tags
            return item;
        }

        const functionId = this.functionIds.get(entryName);

        if (entryName && !functionId) {
            throw this.createError(`The repository has no \`${entryName}\` entry`, include.value);
        }

        const id = this.model.includes.length;

        this.model.includes.push({ statementId: this.addStatement(this.locatePair(include)), functionId });

        // `vscode-textmate` drops a rule if all of its rules are missing, e.g. if another grammar cannot be loaded. The
        // tags contain the include too, so they are dropped together with it.
        const createTagRule = (type: '<' | '>'): object => (
            { begin: `${createTag(type, id)}(?!)`, patterns: [item] }
        );

        return this.document.createNode({ patterns: [createTagRule('<'), item, createTagRule('>')] });
    }

    /**
     * Adds a regex, and writes a tag into it.
     *
     * @param pair Key and value of the regex.
     * @param captures Entries of its `captures`.
     * @param functionId Id of the function that contains it.
     *
     * @throws If the regex is not a string or it is empty.
     */
    private addRegex(pair: PairNode, captures: MeasuredCapture[], functionId?: number): void {
        const { key } = pair;
        const string = this.getString(pair.value);
        const location = this.locatePair(pair);
        const regex: MeasuredRegex = {
            key: key.value as MeasuredRegex['key'],
            place: this.describePlace(key.range![0]),
            statementId: this.addStatement(location),
            functionId,
            captures: captures.sort((a, b) => a.group - b.group),
            branchIds: [],
            lines: [],
        };

        try {
            const positions = getCharacterPositions(this.source, string);
            const { points, itemStarts } = instrumentRegex(string.value);

            regex.branchIds = points.map((point) => this.addBranchPoint(point, positions));
            regex.lines = this.addLines(itemStarts, positions, location.start.line);
        } catch (error) {
            this.model.warnings.push(`${regex.place}: No branch data for the regex: ${getErrorMessage(error)}`);
        }

        string.value = createTag('r', this.model.regexes.length) + string.value;
        this.model.regexes.push(regex);
    }

    /**
     * Adds a branch point of a regex to the coverage data.
     *
     * @param point Branch point.
     * @param positions Position of each character of the regex in the file.
     *
     * @returns Id of the point, or undefined if it cannot be measured.
     */
    private addBranchPoint(point: BranchPoint, positions: number[]): number | undefined {
        const { branchMap, b } = this.model.coverage;
        const { kind, outcomes, isMeasurable } = point;

        if (!isMeasurable) {
            return undefined;
        }

        const loc = this.locate(positions[point.start], positions[point.end]);
        const locations = outcomes.map(({ start, end }, index) => {
            // An empty alternative is shown at the `|` before it. The first one has no `|` there.
            const first = start === end && index > 0 ? start - 1 : start;

            return this.locate(positions[first], positions[end]);
        });
        const id = this.createId();

        branchMap[id] = {
            type: kind,
            line: loc.start.line,
            loc,
            locations,
        };
        b[id] = outcomes.map(() => 0);

        return id;
    }

    /**
     * Adds the further lines of a regex to the coverage data. Without them, the reports would show only the first line
     * of the regex. A line is added only if a measurable item begins in it, and it belongs to the innermost branch
     * around its first item, see {@link ItemStart.branch}.
     *
     * @param itemStarts Beginnings of the measurable items of the regex.
     * @param positions Position of each character of the regex in the file.
     * @param firstLine Number of the first line of the regex.
     *
     * @returns Statements of the lines.
     */
    private addLines(itemStarts: ItemStart[], positions: number[], firstLine: number): MeasuredRegex['lines'] {
        const lines = new Map<number, MeasuredRegex['lines'][number]>();

        itemStarts.forEach(({ start: index, branch }) => {
            const start = positions[index];
            const { line } = this.lineCounter.linePos(start);

            if (line > firstLine && !lines.has(line)) {
                const end = start + this.source.slice(start).search(/$/m);

                lines.set(line, { statementId: this.addStatement(this.locate(start, end)), branch });
            }
        });

        return [...lines.values()];
    }
}

/**
 * Creates the model of the grammar.
 *
 * @param path Path of the grammar file.
 * @param source Content of the grammar file.
 *
 * @returns Model of the grammar.
 *
 * @throws If the file has a syntax error, or if a rule has a form that the coverage does not support, e.g. an alias. If
 * only the branches of a regex cannot be measured, then it has a message in {@link GrammarModel.warnings} instead.
 */
export const createGrammarModel = (path: string, source: string): GrammarModel => (
    new GrammarModelBuilder(path, source).model
);
