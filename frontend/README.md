# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Babel](https://babeljs.io/) (or [oxc](https://oxc.rs) when used in [rolldown-vite](https://vite.dev/guide/rolldown)) for Fast Refresh
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/) for Fast Refresh

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend updating the configuration to enable type-aware lint rules:

```js
export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...

      // Remove tseslint.configs.recommended and replace with this
      tseslint.configs.recommendedTypeChecked,
      // Alternatively, use this for stricter rules
      tseslint.configs.strictTypeChecked,
      // Optionally, add this for stylistic rules
      tseslint.configs.stylisticTypeChecked,

      // Other configs...
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```

You can also install [eslint-plugin-react-x](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-x) and [eslint-plugin-react-dom](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-dom) for React-specific lint rules:

```js
// eslint.config.js
import reactX from 'eslint-plugin-react-x'
import reactDom from 'eslint-plugin-react-dom'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...
      // Enable lint rules for React
      reactX.configs['recommended-typescript'],
      // Enable lint rules for React DOM
      reactDom.configs.recommended,
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```

## Content Security Policy

Production builds inject a `<meta http-equiv="Content-Security-Policy">` into
`index.html` (marker `<!--csp-->`, plugin `html-csp` in `vite.config.ts`, policy
in `scripts/csp.ts`). The dev server carries none (HMR needs inline scripts).

`connect-src` is built from the same variables the code reads:
`VITE_WS_URL`, `VITE_PLATFORM_API_URL`, `VITE_SOCIAL_API_URL`,
`VITE_VIDEO_ENDPOINT`, `VITE_CELL_RESOLVER_URL` (each http(s) origin also gets
its ws(s) twin), plus the Cognito regional endpoint derived from
`VITE_COGNITO_USER_POOL_ID`. Hosts only known at runtime (LVS/IVS hosts in the
realtime-token response) go in `VITE_CSP_EXTRA_CONNECT` (space or comma
separated origins). Set these when running `npm run build`.

`frame-ancestors` is ignored in a meta tag, so the host (CloudFront/ALB) must send
`Content-Security-Policy: frame-ancestors 'none'` (and `X-Frame-Options: DENY`)
as a response header. `'wasm-unsafe-eval'` is in `script-src` because the
MediaPipe effects bundle (`public/media-effects`) needs it.
