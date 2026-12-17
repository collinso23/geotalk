// Builds the page into web/dist, which the geotalk server serves.
// Run from the project folder: `npm run build` (or `npm run dev:page` to rebuild on save).
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
});
