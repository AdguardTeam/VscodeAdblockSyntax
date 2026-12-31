import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        setupFiles: [
            './test/setup/custom-matchers/index.ts',
        ],
        watch: false,
        coverage: {
            provider: 'custom',
            customProviderModule: './grammar-coverage/vitest-provider.ts',
            include: ['utils/**/*.ts', 'scripts/**/*.ts', 'grammar-coverage/**/*.ts'],
            reporter: [['text', { maxCols: 120 }], 'html'],
            thresholds: {
                // If there are fewer uncovered parts, then Vitest writes the new numbers into this file
                autoUpdate: true,
                // Number of the parts that can be uncovered (the negative sign means this)
                '**/*.yaml-tmlanguage': { statements: -109, branches: -203 },
            },
        },
    },
});
