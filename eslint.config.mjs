import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import nextVitals from 'eslint-config-next/core-web-vitals';

const nextFiles = ['apps/web/**/*.{ts,tsx}', 'apps/api/**/*.{ts,tsx}'];

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/.next/**',
      '**/.next-e2e/**',
      '**/dist/**',
      '**/coverage/**',
      '**/playwright-report/**',
      '**/test-results/**',
      '**/next-env.d.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  // Next.js rules scoped to the Next apps only.
  ...nextVitals.map((c) => ({ ...c, files: nextFiles })),
  {
    files: nextFiles,
    settings: { next: { rootDir: ['apps/web', 'apps/api'] } },
  },
  // i18n: user-visible text must come from messages/*.json, never from JSX literals or attributes.
  {
    files: ['apps/web/src/**/*.tsx'],
    ignores: ['**/*.test.tsx'],
    rules: {
      'react/jsx-no-literals': [
        'error',
        {
          noStrings: false,
          noAttributeStrings: false,
          ignoreProps: true,
          allowedStrings: ['/', '·', '(', ')', '✓'],
        },
      ],
    },
  },
);
