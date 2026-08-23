import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  build: {
    chunkSizeWarningLimit: 700,
    rolldownOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('@walletconnect')) return 'wallet';
          if (id.includes('genlayer-js') || id.includes('node_modules/viem') || id.includes('}/ox/') || id.includes('node_modules/ox/')) return 'genlayer';
          if (id.includes('node_modules/react')) return 'react';
        },
      },
    },
  },
})
