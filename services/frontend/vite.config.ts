import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Runs on the host, never in Docker (see CLAUDE.md).
// Port 5173 is fixed: the gateway and collector CORS rules allow only http://localhost:5173.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  preview: { port: 5173, strictPort: true },
});
