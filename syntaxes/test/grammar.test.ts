/**
 * @file Tests for the structure of the grammar file.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from 'vitest';
import { parse } from 'yaml';

const GRAMMAR_PATH = join(__dirname, '../adblock.yaml-tmlanguage');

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

/**
 * Removes the comments and the whitespace from a regex in free-spacing mode. They are normal characters if they are
 * escaped or in a character class, so they stay there.
 *
 * @param regex Regex with comments and whitespace.
 *
 * @returns Regex in one line.
 */
const removeLayout = (regex: string): string => regex.replace(/(\\.|\[(?:\\.|[^\]\\])+\])|#.*|\s+/g, '$1');

test('every repository entry exists and is used', async () => {
    const { patterns, repository } = parse(await readFile(GRAMMAR_PATH, 'utf8'));
    const used = new Set<string>();

    collectIncludes(patterns, repository, used);

    expect(Object.keys(repository).sort()).toEqual([...used].sort());
});

test('the regex of the options is the same in every cosmetic rule', async () => {
    const source = await readFile(GRAMMAR_PATH, 'utf8');
    const { repository } = parse(source);
    const copies: { name: string; regex: string }[] = [];

    for (const [name, { patterns = [] }] of Object.entries<any>(repository)) {
        for (const rule of patterns) {
            const captures = rule.captures ?? rule.beginCaptures;

            if (captures?.['1']?.patterns?.[0]?.include === '#cosmeticRulesOptions') {
                // The options are before the domain list, which is the first (.*?)
                copies.push({ name, regex: removeLayout(rule.match ?? rule.begin).split('(.*?)')[0] });
            }
        }
    }

    // No rule with options is missing from the list
    expect(copies).toHaveLength(source.split('#cosmeticRulesOptions').length - 1);
    expect(copies).toEqual(copies.map(({ name }) => ({ name, regex: copies[0].regex })));
});
