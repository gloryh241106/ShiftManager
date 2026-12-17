import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // In development the Express API runs on port 3000; on Vercel /api is served by the same origin.
    proxy: { '/api': 'http://localhost:3000' },
  },
});
