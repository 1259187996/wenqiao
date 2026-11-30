import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import pkg from './package.json'

/** 只负责渲染层（React）。主进程与 preload 由 tsc 编译到 dist/ */
export default defineConfig({
  root: path.resolve(__dirname, 'src/renderer'),
  base: './',
  plugins: [react()],
  define: {
    // 侧边栏显示的版本号跟随 package.json，避免手写常量与安装包版本不一致。
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  resolve: {
    alias: { '@': path.resolve(__dirname, 'src/renderer/src') },
  },
  build: {
    outDir: path.resolve(__dirname, 'dist/renderer'),
    emptyOutDir: true,
    target: 'es2022',
  },
  server: {
    port: Number(process.env.VITE_PORT || 5180),
    // 浏览器预览模式：把 /api 代理到本地 API，避免跨域。
    // Electron 模式走 IPC，不经过这里。
    proxy: process.env.MUYU_API_PORT
      ? {
          '/api': {
            target: `http://127.0.0.1:${process.env.MUYU_API_PORT}`,
            changeOrigin: true,
          },
        }
      : undefined,
  },
})
