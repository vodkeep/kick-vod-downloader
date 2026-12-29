import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// 单测不需要 WXT 的浏览器环境，只要 @ 别名能解析；用到浏览器接口的地方由用例自己模拟
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)) } },
});
