import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import react from '@astrojs/react';
import { jsdomPolyfill } from '../../package/shared/src';

export default defineConfig({
  outDir: '../../dist/apps/dcp-guide',
  // Keep the pre-Astro 7 HTML whitespace handling so rendered spacing does not change.
  compressHTML: true,
  integrations: [mdx(), react()],
  vite: {
    plugins: [jsdomPolyfill()],
    resolve: {
      // Bundle astro's own cookie@2; otherwise the prerender chunk in dist/ resolves the
      // root-hoisted cookie@0.7 (from express), which lacks the exports astro needs.
      noExternal: ['cookie'],
    },
  }
});
