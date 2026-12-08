import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'
// 画布离线资产虚拟模块（virtual:canvas-*），main/canvas/prototype-compiler 依赖
import { canvasOfflineAssetsPlugin } from './src/main/canvas/offline-assets-plugin'

// Node 25+ ships a global localStorage that shadows jsdom's; switch it off for test workers.
const flags = process.allowedNodeEnvironmentFlags
const webstorageOff = flags.has('--no-webstorage') ? ['--no-webstorage'] : flags.has('--no-experimental-webstorage') ? ['--no-experimental-webstorage'] : []

export default defineConfig({
  plugins: [react(), canvasOfflineAssetsPlugin(process.cwd())],
  test: {
    environment: 'jsdom',
    globals: true,
    execArgv: webstorageOff,
    setupFiles: ['src/renderer/src/test/setup.ts'],
    // Several main-process suites drive real git/spawn fixtures; the 5s default flakes on a
    // loaded Windows runner (observed as STACK_TRACE_ERROR timeouts in git-stage-hunk,
    // git-branches, git-conflict-discard when a build ran concurrently).
    testTimeout: 20_000,
    hookTimeout: 30_000,
    include: [
      'src/renderer/src/**/*.test.{ts,tsx}',
      'src/main/**/*.test.ts',
      'src/worker/**/*.test.ts',
      'packages/shared/**/*.test.ts',
      'packages/session-ui/**/*.test.ts',
      'packages/session-ui/**/*.test.tsx',
      'src/browser-runtime/**/*.test.ts',
      'src/extension-compat/**/*.test.ts',
      // 自建中转是给 VPS 直接跑的 .mjs（不需要构建），测试也放它旁边
      'scripts/relay/**/*.test.mjs',
    ],
    exclude: ['node_modules/**', 'out/**', 'dist/**', 'e2e/**'],
  },
  resolve: {
    alias: {
      '@renderer': resolve('src/renderer/src'),
      '@shared': resolve('packages/shared'),
      '@session-ui': resolve('packages/session-ui/src'),
      '@extension-compat': resolve('src/extension-compat'),
    },
  },
})
