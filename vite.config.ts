import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        mgmc: fileURLToPath(new URL('./mgmc/index.html', import.meta.url)),
        textMaker: fileURLToPath(new URL('./3d-text-maker/index.html', import.meta.url)),
      },
    },
  },
});
