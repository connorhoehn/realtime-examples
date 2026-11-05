// frontend/eslint.config.mjs
//
// ESLint 9 flat config — minimal base + scoped guardrails.
//
// Why this exists:
//   The CLAUDE.md "Frontend component discipline (LOAD-BEARING)" rule
//   bans inline `style={{...}}` attributes in hangout/call files
//   (HangoutOverlay, HangoutDemoPage). Composites from
//   `@connorhoehn/ui-components` plus Tailwind v4 tokens are the only
//   correct surface. Before this config, `npm run lint` returned
//   "no matching configuration" — the project had no enforcement,
//   and the inline-style ban depended entirely on PR review.
//
// What this config does:
//   - Base ruleset is intentionally PERMISSIVE so existing code in
//     the rest of `frontend/src/` doesn't immediately fail. Pre-
//     existing patterns elsewhere are out of scope per hub#1289;
//     auto-migrating them would balloon the PR and conflict with
//     other in-flight refactors. They become warn-only.
//   - The scoped `hangout-only-no-inline-style` block adds an
//     ERROR-level rule on the hangout surface. Reintroducing
//     `style={{...}}` in HangoutOverlay or HangoutDemoPage will
//     break `npm run lint` with a clear message.
//
// Scope reasoning:
//   We don't want to fail CI on the first run for pre-existing
//   issues in pages we haven't audited. Once the rest of the
//   frontend has been ui-components-migrated (the "self-driven
//   backlog" in the constitution), the scoped block can widen.

import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
// Imported through the alias this repo installs the library under; the plugin
// recognises library components from both `@connorhoehn/ui-components*` and
// `@connorhoehnslalom/ui-components*` imports.
import uiComponents from '@connorhoehn/ui-components/eslint-plugin';
import { UI_BASELINE } from './eslint.ui-baseline.mjs';

export default [
  // -------------------------------------------------------------------------
  // Global ignores — directories ESLint should never look at.
  // -------------------------------------------------------------------------
  {
    ignores: [
      'dist/**',
      'build/**',
      'node_modules/**',
      'coverage/**',
      'e2e/**',
      'e2e-integration/**',
      'playwright-report/**',
      'test-results/**',
      // public/ ships hand-written service workers that use browser
      // globals (`self`, `fetch`) ESLint's bundled env doesn't know
      // about; TypeScript already validates these and ESLint adds
      // no value over a service worker tsconfig.
      'public/**',
    ],
  },

  // -------------------------------------------------------------------------
  // Base — applied to all JS/TS files. Permissive: warnings only.
  // typescript-eslint's recommended ruleset, downgraded so the
  // existing tree doesn't immediately red-line.
  // -------------------------------------------------------------------------
  {
    ...js.configs.recommended,
    rules: Object.fromEntries(
      Object.entries(js.configs.recommended.rules ?? {}).map(([rule, val]) => {
        // TypeScript handles undefined-symbol detection better than
        // ESLint's `no-undef` (which doesn't understand TS ambient
        // declarations, globalThis augmentations, or per-file
        // /// <reference> directives). Disable it entirely; TS's
        // strict-null + isolatedModules catch the real bugs.
        if (rule === 'no-undef') return [rule, 'off'];
        if (val === 'error' || (Array.isArray(val) && val[0] === 'error')) {
          return [rule, 'warn'];
        }
        return [rule, val];
      }),
    ),
  },
  ...tseslint.configs.recommended.map((c) => ({
    ...c,
    rules: Object.fromEntries(
      Object.entries(c.rules ?? {}).map(([rule, val]) => {
        // Downgrade any error-level rule to warn. Keep 'off' entries
        // off. This lets the base recommendations document our
        // intent without blocking initial adoption.
        if (val === 'error' || (Array.isArray(val) && val[0] === 'error')) {
          return [rule, 'warn'];
        }
        return [rule, val];
      }),
    ),
  })),

  // -------------------------------------------------------------------------
  // React Hooks + Fast Refresh — applied to all JS/TS files.
  // -------------------------------------------------------------------------
  {
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      // Hooks-rule violations are real bugs (call order, missing deps).
      // Keep these as warn so pre-existing offenders don't break the
      // build, but they show up in editor lint.
      'react-hooks/rules-of-hooks': 'warn',
      'react-hooks/exhaustive-deps': 'warn',
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true },
      ],
    },
  },

  // -------------------------------------------------------------------------
  // SCOPED — hangout & call surface. CLAUDE.md LOAD-BEARING rule:
  // no inline `style={{...}}`. Reintroduction breaks lint with a
  // pointer to the right pattern.
  // -------------------------------------------------------------------------
  {
    files: [
      'src/pages/Hangout*.tsx',
      'src/components/hangout/**/*.{ts,tsx}',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "JSXAttribute[name.name='style']",
          message:
            'Inline `style={{...}}` is banned in hangout files (CLAUDE.md LOAD-BEARING rule). Use Tailwind v4 classes via `@connorhoehn/ui-components` composites. If a needed primitive does not exist in ui-components, ship it there FIRST, then use it.',
        },
      ],
    },
  },

  // -------------------------------------------------------------------------
  // ui-components ESLint plugin — `configs.recommended` (2.501.0+):
  // no raw <button>/<input>/<select>/<textarea>/<table>, no inline style, no
  // arbitrary token values, explicit Button variants (errors), and no
  // hand-rolled separators on page files (warn).
  //
  // Files that already broke a rule on adoption are listed with counts in
  // `eslint.ui-baseline.mjs`; for those files only, those rules drop to
  // `warn` so the tree passes. Every other file — including every new one —
  // gets the errors. Fix a file, then delete its baseline entry
  // (`node scripts/ui-eslint-baseline.mjs` regenerates the list).
  // -------------------------------------------------------------------------
  ...uiComponents.configs.recommended,
  ...Object.entries(UI_BASELINE).map(([file, counts]) => ({
    name: `ui-components/baseline/${file}`,
    files: [file],
    rules: Object.fromEntries(Object.keys(counts).map((rule) => [rule, 'warn'])),
  })),
];
