import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Vite serves the React client on :5173 during development.
// Anything going to /socket.io is forwarded to the game server on :3001,
// so the browser only ever talks to one address.
export default defineConfig({
  plugins: [react()],
  root: 'src/client',
  build: { outDir: '../../dist', emptyOutDir: true },
  server: {
    port: 5173,
    proxy: { '/socket.io': { target: 'http://localhost:3001', ws: true } },
  },
});
