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

test('every repository entry exists and is used', async () => {
    const { patterns, repository } = parse(await readFile(GRAMMAR_PATH, 'utf8'));
    const used = new Set<string>();

    collectIncludes(patterns, repository, used);

    expect(Object.keys(repository).sort()).toEqual([...used].sort());
});
