import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
  ],
  base: '/cbt/',
  // Hapus console.* & debugger dari build production (hindari kebocoran data lewat console)
  esbuild: {
    drop: process.env.NODE_ENV === 'production' ? ['console', 'debugger'] : [],
  },
  build: {
    sourcemap: false, // jangan terbitkan source map -> kode sumber tidak terbaca di browser
    // Naikkan batas warning agar tidak spam di terminal
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks: {
          // Pisahkan vendor besar ke chunk terpisah
          'vendor-react': ['react', 'react-dom', 'react-router-dom'],
          'vendor-motion': ['framer-motion'],
          'vendor-xlsx': ['xlsx'],
          'vendor-sweetalert': ['sweetalert2'],
        }
      }
    }
  }
})