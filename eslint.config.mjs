import js from '@eslint/js'
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript'
import { flatConfigs as importX } from 'eslint-plugin-import-x'
import noOnlyTests from 'eslint-plugin-no-only-tests'
import simpleImportSort from 'eslint-plugin-simple-import-sort'
import unusedImports from 'eslint-plugin-unused-imports'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: ['**/build/**', '**/node_modules/**'],
  },
  {
    files: ['**/*.ts', '**/*.tsx'],
    extends: [
      js.configs.recommended,
      importX.recommended,
      importX.typescript,
      tseslint.configs.recommendedTypeChecked,
      tseslint.configs.strict,
    ],
    languageOptions: {
      globals: { ...globals.node, ...globals.mocha },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    settings: {
      'import-x/resolver-next': [createTypeScriptImportResolver()],
    },
    plugins: {
      'simple-import-sort': simpleImportSort,
      'no-only-tests': noOnlyTests,
      'unused-imports': unusedImports,
    },
    rules: {
      quotes: [
        'error',
        'single',
        { avoidEscape: true, allowTemplateLiterals: false },
      ],
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      '@typescript-eslint/no-empty-function': 'off',
      // Flags checks that can never fail; not in the `strict` preset.
      '@typescript-eslint/no-unnecessary-condition': 'error',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          varsIgnorePattern: '^_',
          argsIgnorePattern: '^_',
          caughtErrors: 'none',
        },
      ],
      'import-x/no-cycle': 'error',
      'import-x/no-default-export': 'error',
      'import-x/no-extraneous-dependencies': [
        'error',
        { devDependencies: false },
      ],
      'import-x/no-unresolved': ['error', { ignore: ['^knex/types/tables$'] }],
      'no-constant-condition': 'off',
      // Off: the code leans on patterns these flag, and rewriting it buys nothing.
      'no-useless-assignment': 'off',
      '@typescript-eslint/no-unused-expressions': 'off',
      'no-only-tests/no-only-tests': 'error',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            '.',
            '..',
            '../..',
            '../../..',
            {
              name: 'lodash',
              message: 'Import [module] from lodash/[module] instead',
            },
          ],
          patterns: ['**/old/**'],
        },
      ],
      'simple-import-sort/imports': 'error',
      'simple-import-sort/exports': 'error',
      'unused-imports/no-unused-imports': 'error',
    },
  },
  {
    // The e2e harness is plain JavaScript so it runs without a build step.
    // Callbacks passed to page.evaluate run in the browser.
    files: ['packages/e2e/**/*.{mjs,cjs}'],
    extends: [js.configs.recommended],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
    plugins: { 'simple-import-sort': simpleImportSort },
    rules: {
      'simple-import-sort/imports': 'error',
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    // Branded primitives (e.g. `interface StarkKey extends String`) are deliberate.
    files: ['packages/types/src/**/*.ts'],
    rules: {
      '@typescript-eslint/no-wrapper-object-types': 'off',
    },
  },
  {
    files: ['**/test/**/*.ts', '**/*.test.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/unbound-method': 'off',
      'import-x/no-extraneous-dependencies': 'off',
    },
  }
)
