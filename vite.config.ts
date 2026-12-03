// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        // サードパーティ依存を役割別 vendor チャンクへ分離し、500kB 超の単一バンドル警告を解消する
        manualChunks(id: string) {
          const normalized = id.replace(/\\/g, '/');
          if (!normalized.includes('/node_modules/')) {
            return undefined;
          }
          if (
            normalized.includes('/node_modules/react/') ||
            normalized.includes('/node_modules/react-dom/') ||
            normalized.includes('/node_modules/scheduler/')
          ) {
            return 'vendor-react';
          }
          if (normalized.includes('/node_modules/zod/')) {
            return 'vendor-zod';
          }
          if (normalized.includes('/node_modules/js-yaml/')) {
            return 'vendor-yaml';
          }
          return 'vendor';
        },
      },
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
