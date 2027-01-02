/**
 * @file Tests for the structure, the layout and the examples of the grammar file.
 */
import { readFile } from 'node:fs/promises';

import { expect, test } from 'vitest';
import { INITIAL, parseRawGrammar, Registry } from 'vscode-textmate';
import { LineCounter, parseDocument, visit } from 'yaml';

import { ADBLOCK_GRAMMAR_PATH } from '../utils/constants';
import { formatGrammar, FREE_SPACING_FLAG, REGEX_KEYS } from '../utils/grammar-formatter';
import { loadOnigLib } from '../utils/onig-lib';

/**
 * What the grammar does with the text of each capture group.
 */
type Captures = Record<string, { patterns?: { include?: string }[] }>;

/**
 * Rule of the grammar that matches a text with one regex, or with a regex for its beginning and one for its end.
 */
interface Rule {
    /**
     * First line of the rule in the grammar file, starting from 1.
     */
    line: number;

    /**
     * Content of the rule.
     */
    rule: { [key in typeof REGEX_KEYS[number]]?: string } & { captures?: Captures; beginCaptures?: Captures };

    /**
     * Texts from the `# Example: …` comments above the rule.
     */
    examples: string[];
}

const source = await readFile(ADBLOCK_GRAMMAR_PATH, 'utf8');
const lineCounter = new LineCounter();
const document = parseDocument(source, { lineCounter });
const { patterns, repository } = document.toJSON();
const registry = new Registry({ onigLib: loadOnigLib(), loadGrammar: async () => null });

// The grammar includes the JavaScript grammar, an empty one is enough here
await registry.addGrammar(parseRawGrammar('{ "scopeName": "source.js", "patterns": [] }', 'js.json'));

/**
 * Collects the rules of the grammar that have a regex.
 *
 * @returns Rules in the order of the file.
 */
const getRules = (): Rule[] => {
    const lines = source.split('\n');
    const rules: Rule[] = [];

    visit(document, {
        Map(_, node) {
            if (!REGEX_KEYS.some((key) => node.has(key))) {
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

            rules.push({ line, rule: node.toJSON(), examples });
        },
    });

    return rules;
};

const rules = getRules();

/**
 * Collects the names of the repository entries that a part of the grammar includes, also indirectly.
 *
 * @param node Part of the grammar.
 * @param used Names that were already found. The new names are added to it.
 */
const collectIncludes = (node: unknown, used: Set<string>): void => {
    Object.entries(node ?? {}).forEach(([key, value]) => {
        if (key === 'include' && value.startsWith('#')) {
            const name = value.slice(1);

            if (!used.has(name)) {
                used.add(name);
                collectIncludes(repository[name], used);
            }
        } else if (typeof value === 'object') {
            collectIncludes(value, used);
        }
    });
};

/**
 * Removes the comments and the whitespace from a regex in free-spacing mode. They are normal characters if they are
 * escaped or in a character class, so they stay there.
 *
 * @param regex Regex with comments and whitespace.
 *
 * @returns Regex in one line.
 */
const removeLayout = (regex: string): string => regex.replace(/(\\.|\[(?:\\.|[^\]\\])+\])|#.*|\s+/g, '$1');

test('the file is formatted', () => {
    expect(source, 'run `pnpm --filter @vscode-adblock-syntax/syntaxes format`').toBe(formatGrammar(source));
});

test('every repository entry exists and is used', () => {
    const used = new Set<string>();

    collectIncludes(patterns, used);

    expect(Object.keys(repository).sort()).toEqual([...used].sort());
});

test('the regex of the options is the same in every cosmetic rule', () => {
    const copies = rules
        .filter(({ rule: { captures, beginCaptures } }) => (
            (captures ?? beginCaptures)?.['1']?.patterns?.[0]?.include === '#cosmeticRulesOptions'
        ))
        // The options are before the domain list, which is the first (.*?)
        .map(({ line, rule }) => ({ line, regex: removeLayout(rule.match ?? rule.begin!).split('(.*?)')[0] }));

    // No rule with options is missing from the list
    expect(copies).toHaveLength(source.split('#cosmeticRulesOptions').length - 1);
    expect(copies).toEqual(copies.map(({ line }) => ({ line, regex: copies[0].regex })));
});

test('every rule has an example if its regex is in free-spacing mode', () => {
    const withoutExample = rules.filter(({ rule, examples }) => (
        REGEX_KEYS.some((key) => rule[key]?.startsWith(FREE_SPACING_FLAG)) && examples.length === 0
    ));

    expect(withoutExample.map(({ line }) => `line ${line}`)).toEqual([]);
});

test.each(rules.flatMap(({ examples, ...rule }) => examples.map((example) => ({ example, ...rule }))))(
    'line $line matches the whole example $example',
    async ({ example, line, rule }) => {
        // The outer rule starts at the beginning of the text, and (?!\G) ends it after the first match in it, so the
        // tested rule can match only once, and only from the beginning
        const grammar = await registry.addGrammar({
            scopeName: `line ${line}`,
            patterns: [{ begin: '^', end: '(?!\\G)', patterns: [{ ...rule, name: 'rule' }] }],
            repository,
        });
        const { tokens, ruleStack } = grammar.tokenizeLine(example, INITIAL);
        const matchedText = tokens
            .filter(({ scopes }) => scopes.includes('rule'))
            .map(({ startIndex, endIndex }) => example.slice(startIndex, endIndex))
            .join('');

        expect(matchedText).toBe(example);

        // A rule with a `while` regex can end only in the next line
        if (!rule.while) {
            expect(ruleStack.depth, 'the rule must end at the end of the example').toBe(INITIAL.depth);
        }
    },
);
