import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    '.next/**',
    'out/**',
    'build/**',
    'next-env.d.ts',
    // Vendored minified opus-recorder encoder worker (served statically).
    'public/opus/**',
    // Drop-in vanilla browser script prepared for the external laempanadas.com.br site repo.
    'docs/site-laempanadas/**',
  ]),
]);

export default eslintConfig;
