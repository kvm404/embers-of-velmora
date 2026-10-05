import { defineConfig, type Plugin } from 'vite';
import { CREDIT_NOTICE } from './src/credits.ts';

/**
 * Stamps the author credit on top of every built JS file holding the game's own
 * code (not the third-party three/rapier/postprocessing chunks). Runs in
 * generateBundle, after minification, so the minifier can't strip it.
 */
function creditBanner(): Plugin {
  const banner = `/*!\n${CREDIT_NOTICE.map((l) => ` * ${l}`).join('\n')}\n */\n`;
  return {
    name: 'credit-banner',
    apply: 'build',
    generateBundle(_opts, bundle) {
      for (const file of Object.values(bundle)) {
        if (file.type !== 'chunk') continue;
        if (file.moduleIds.some((id) => id.includes('/src/') && !id.includes('node_modules'))) file.code = banner + file.code;
      }
    },
  };
}

export default defineConfig({
  // Relative base so the build works when served from any path.
  base: './',
  plugins: [creditBanner()],
  server: { port: 5173, host: true },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes('node_modules/three')) return 'three';
          if (id.includes('@dimforge/rapier3d')) return 'rapier';
          if (id.includes('node_modules/postprocessing')) return 'postprocessing';
          return undefined;
        },
      },
    },
  },
});
