/* eslint-disable import/no-extraneous-dependencies */
import { copyFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { defineConfig } from '@rspack/cli';
import { type Compiler } from '@rspack/core';

const isProduction = process.env.NODE_ENV === 'production';

/**
 * Copies the script that the language client runs on macOS and Linux to terminate a server that does not stop.
 * The client looks for it next to its own code. `CopyRspackPlugin` would lose the permission to execute it.
 *
 * @param compiler Rspack compiler.
 */
const copyTerminateScript = (compiler: Compiler): void => {
    const script = 'terminateProcess.sh';
    const source = resolve(dirname(require.resolve('vscode-languageclient/node')), script);

    compiler.hooks.afterEmit.tap('CopyTerminateScript', ({ outputOptions }) => {
        copyFileSync(source, resolve(outputOptions.path!, 'vendors', script));
    });
};

export default defineConfig({
    target: 'node',
    mode: isProduction ? 'production' : 'development',

    stats: 'normal',

    entry: {
        extension: './src/extension.ts',
    },

    output: {
        path: resolve(__dirname, 'out'),
        filename: '[name].js', // -> extension.js
        chunkFilename: '[name].[contenthash:8].js', // -> vendors.abc12345.js, agtree-compatibility.def67890.js
        libraryTarget: 'commonjs2',
        clean: true,
    },

    resolve: {
        extensions: ['.ts', '.js'],
    },

    module: {
        rules: [
            {
                test: /\.ts$/,
                use: {
                    loader: 'builtin:swc-loader',
                    options: {
                        jsc: {
                            parser: {
                                syntax: 'typescript',
                            },
                            target: 'es2020',
                        },
                    },
                },
                exclude: /node_modules/,
            },
        ],
    },

    externals: {
        vscode: 'commonjs vscode',
    },

    plugins: [copyTerminateScript],

    optimization: {
        minimize: isProduction,
        splitChunks: {
            chunks: 'all',
            minSize: 20000,
            cacheGroups: {
                // Automatically split all other vendors by package name
                defaultVendors: {
                    test: /[\\/]node_modules[\\/]/,
                    name(module: any) {
                        const { context } = module;

                        // Handle pnpm's .pnpm directory structure
                        // pnpm creates these paths:
                        // - node_modules/.pnpm/<package>@<version>/node_modules/<package>
                        // - node_modules/.pnpm/@scope+package@<version>/node_modules/@scope/package
                        // - node_modules/.pnpm/node_modules/<package> (edge case)
                        const pnpmMatch = context.match(
                            /[\\/]\.pnpm[\\/](?:@?[^@/\\]+@[^/\\]+[\\/])?node_modules[\\/]((?:@[^/\\]+[\\/])?[^/\\]+)/,
                        );
                        if (pnpmMatch) {
                            const packageName = pnpmMatch[1]
                                .replace('@', '')
                                .replace(/\//g, '-');
                            return `vendors/${packageName}`;
                        }

                        // Standard node_modules structure (npm/yarn)
                        // - node_modules/<package>
                        // - node_modules/@scope/package
                        const packageNameMatch = context.match(
                            /[\\/]node_modules[\\/]((?:@[^/\\]+[\\/])?[^/\\]+)/,
                        );
                        if (packageNameMatch) {
                            const packageName = packageNameMatch[1]
                                .replace('@', '')
                                .replace(/\//g, '-');
                            return `vendors/${packageName}`;
                        }

                        return 'vendors/vendor';
                    },
                    chunks: 'all',
                    priority: 10,
                    reuseExistingChunk: true,
                },
            },
        },
    },

    devtool: isProduction ? false : 'source-map',
});
