import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import {defineConfig} from 'vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(
  fs.readFileSync(path.resolve(rootDir, 'package.json'), 'utf-8')
);

function excludeAiStudioScreenshotsPlugin() {
  return {
    name: 'exclude-aistudio-screenshots',
    closeBundle() {
      const aistudioOut = path.resolve(rootDir, 'dist', 'assets', 'aistudio');
      if (fs.existsSync(aistudioOut)) {
        fs.rmSync(aistudioOut, { recursive: true, force: true });
      }
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss(), excludeAiStudioScreenshotsPlugin()],
    define: {
      __APP_VERSION__: JSON.stringify(
        (process.env.VITE_APP_VERSION || pkg.version || '1.68.4').trim()
      ),
    },
    resolve: {
      alias: {
        '@': path.resolve(rootDir, '.'),
      },
      dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
    },
    optimizeDeps: {
      entries: ['index.html', 'src/**/*.{ts,tsx}'],
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        'lucide-react',
        'motion/react',
        '@capacitor/core',
        '@capacitor/app',
        '@capacitor/filesystem',
        '@capacitor/local-notifications',
        'firebase/app',
        'firebase/auth',
        'firebase/firestore',
      ],
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
