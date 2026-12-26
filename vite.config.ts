import { readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 版本号统一从 package.json 读取，界面与安装包版本保持一致
const appVersion = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8')).version as string

export default defineConfig({
  plugins: [vue()],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion)
  },
  base: './',
  // 缓存必须落在本工程内，避免 Vite 去改共享依赖目录的缓存
  // （原子替换大目录时会被沙箱拦下）
  cacheDir: fileURLToPath(new URL('./.vite', import.meta.url)),
  server: {
    port: 5174,
    strictPort: true,
    watch: {
      // 避免监听 cargo 正在写入的构建产物，导致 EBUSY 后开发服务退出
      ignored: ['**/src-tauri/**']
    }
  },
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 1600
  }
})
