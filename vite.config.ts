import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// The build emits ONE self-contained dist/index.html so the game keeps its
// original promise: works offline, loads from a home screen, no CDN, no fonts.
export default defineConfig({
  plugins: [viteSingleFile({ removeViteModuleLoader: true, useRecommendedBuildConfig: true })],
  build: {
    target: 'es2022',
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    reportCompressedSize: false,
    chunkSizeWarningLimit: 4000
  },
  server: { port: 3000, strictPort: false }
});
