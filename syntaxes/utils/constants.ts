/**
 * @file Common constants of the build script and the tests.
 */

import { join } from 'node:path';

/**
 * Path of the grammar file.
 */
export const ADBLOCK_GRAMMAR_PATH = join(__dirname, '../adblock.yaml-tmlanguage');

/**
 * Scope name of the grammar, every token has it.
 */
export const BASE_SCOPE = 'text.adblock';
