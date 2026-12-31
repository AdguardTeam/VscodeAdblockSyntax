/**
 * @file Tests for the structure, the layout and the examples of the grammar file.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from 'vitest';
import {
    LineCounter,
    parse,
    parseDocument,
    visit,
} from 'yaml';

import { formatGrammar } from '../utils/grammar-formatter';
import { loadOnigLib } from '../utils/onig-lib';

/**
 * Rule of the grammar that matches a text with one regex, or with a regex for its beginning and one for its end.
 */
interface Rule {
    /**
     * First line of the rule in the grammar file, starting from 1.
     */
    line: number;

    /**
     * Regex of the whole text, or of its beginning.
     */
    begin: string;

    /**
     * Regex of the end of the text.
     */
    end?: string;

    /**
     * Texts from the `# Example: …` comments above the rule.
     */
    examples: string[];
}

const source = await readFile(join(__dirname, '../adblock.yaml-tmlanguage'), 'utf8');
const { createOnigScanner } = await loadOnigLib();

/**
 * Collects the rules of the grammar that have a regex.
 *
 * @returns Rules in the order of the file.
 */
const getRules = (): Rule[] => {
    const lines = source.split('\n');
    const lineCounter = new LineCounter();
    const rules: Rule[] = [];

    visit(parseDocument(source, { lineCounter }), {
        Map(_, node) {
            const begin = node.get('match') ?? node.get('begin');
            const end = node.get('end') as string | undefined;

            if (typeof begin !== 'string') {
                return;
            }

            const { line } = lineCounter.linePos(node.range![0]);
            const examples: string[] = [];

            for (let index = line - 2; /^\s*#/.test(lines[index]); index -= 1) {
                const [, example] = lines[index].match(/# Example: (.*)/) ?? [];

                if (example) {
                    examples.unshift(example);
                }
            }

            rules.push({
                line,
                begin,
                end,
                examples,
            });
        },
    });

    return rules;
};

/**
 * Finds the first match of a regex.
 *
 * @param regex Regex to find.
 * @param text Text to search in.
 * @param position Beginning of the search.
 *
 * @returns Start and end of the match, or undefined if there is no match.
 */
const findMatch = (regex: string, text: string, position: number): { start: number; end: number } | undefined => (
    createOnigScanner([regex]).findNextMatchSync(text, position, 0)?.captureIndices[0]
);

const rules = getRules();

/**
 * Collects the names of the repository entries that a part of the grammar includes, also indirectly.
 *
 * @param node Part of the grammar.
 * @param repository Repository of the grammar.
 * @param used Names that were already found. The new names are added to it.
 */
const collectIncludes = (node: unknown, repository: Record<string, unknown>, used: Set<string>): void => {
    Object.entries(node ?? {}).forEach(([key, value]) => {
        if (key === 'include' && value.startsWith('#')) {
            const name = value.slice(1);

            if (!used.has(name)) {
                used.add(name);
                collectIncludes(repository[name], repository, used);
            }
        } else if (typeof value === 'object') {
            collectIncludes(value, repository, used);
        }
    });
};

test('the file is formatted', () => {
    expect(source, 'run `pnpm --filter @vscode-adblock-syntax/syntaxes format`').toBe(formatGrammar(source));
});

test('every repository entry exists and is used', () => {
    const { patterns, repository } = parse(source);
    const used = new Set<string>();

    collectIncludes(patterns, repository, used);

    expect(Object.keys(repository).sort()).toEqual([...used].sort());
});

test('every rule has an example if its regex is in free-spacing mode', () => {
    const withoutExample = rules.filter(({ begin, examples }) => begin.startsWith('(?x)') && examples.length === 0);

    expect(withoutExample.map(({ line }) => `line ${line}`)).toEqual([]);
});

test.each(rules.flatMap(({ examples, ...rule }) => examples.map((example) => ({ example, ...rule }))))(
    'line $line matches the whole example $example',
    ({ example, begin, end }) => {
        let match = findMatch(begin, example, 0);

        expect(match?.start).toBe(0);

        // The end can match inside the text too, e.g. the escaped bracket in [^\]]
        while (end && match && match.end < example.length) {
            match = findMatch(end, example, match.end);
        }

        expect(match?.end).toBe(example.length);
    },
);
