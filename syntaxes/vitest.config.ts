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
        },
    },
});
