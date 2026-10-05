import { defineConfig } from 'vite';
import { CREDIT_NOTICE } from './src/credits.ts';

const banner = `/*!\n${CREDIT_NOTICE.map((l) => ` * ${l}`).join('\n')}\n */`;

/**
 * Credit for the top of every built JS chunk holding the game's own code (not the
 * third-party three/rapier/postprocessing chunks). A post-banner is added after
 * minification, so it can't be stripped, and before hashing, so cache names change with it.
 */
function creditBanner(chunk: { moduleIds: readonly string[] }): string {
  return chunk.moduleIds.some((id) => id.includes('/src/') && !id.includes('node_modules')) ? banner : '';
}

export default defineConfig({
  // Relative base so the build works when served from any path.
  base: './',
  server: { port: 5173, host: true },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      output: {
        postBanner: creditBanner,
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
