import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const configuredPort = Number(env.PORT || env.VITE_PORT || 8080);
  const port = Number.isFinite(configuredPort) ? configuredPort : 8080;

  return {
    plugins: [react()],
    server: {
      host: 'localhost',
      port,
      strictPort: false,
    },
    optimizeDeps: {
      exclude: ['lucide-react'],
    },
  };
});
