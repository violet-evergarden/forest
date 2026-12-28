import { defineConfig } from 'vite';

export default defineConfig({
  // 相对路径：构建产物可部署在任意子路径下（如 GitHub Pages 的 https://<user>.github.io/<repo>/）
  base: './',
  server: { host: true, port: 5173 },
  preview: { host: true, port: 4173 },
  build: { target: 'es2022', chunkSizeWarningLimit: 1600 },
});
