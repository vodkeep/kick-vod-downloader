import { beforeEach, expect, it, vi } from 'vitest';
import { initTheme, theme, toggleTheme } from './theme';

type Listener = (changes: Record<string, { newValue?: unknown }>, area: string) => void;
const { local, listeners } = vi.hoisted(() => ({
  local: {} as Record<string, unknown>,
  listeners: [] as Listener[],
}));

vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: { get: async () => ({ ...local }), set: async (items: object) => void Object.assign(local, items) },
      onChanged: { addListener: (listener: Listener) => listeners.push(listener) },
    },
  },
}));

const root = { dataset: {} as Record<string, string> };

beforeEach(() => {
  vi.stubGlobal('document', { documentElement: root });
  delete local.theme;
  listeners.length = 0;
});

it('读到存储之前就是深色，没有存过或值不认识时保持深色', async () => {
  local.theme = 'neon';
  const ready = initTheme();
  expect(root.dataset.theme).toBe('dark');
  await ready;
  expect(theme.value).toBe('dark');
});

it('恢复上次的选择，切换后写回存储', async () => {
  local.theme = 'light';
  await initTheme();
  expect(root.dataset.theme).toBe('light');
  await toggleTheme();
  expect([root.dataset.theme, local.theme]).toEqual(['dark', 'dark']);
});

it('跟随其他页面的切换，忽略无关的存储变化', async () => {
  await initTheme();
  listeners[0]!({ other: { newValue: 'light' } }, 'local');
  listeners[0]!({ theme: { newValue: 'light' } }, 'session');
  expect(theme.value).toBe('dark');
  listeners[0]!({ theme: { newValue: 'light' } }, 'local');
  expect(root.dataset.theme).toBe('light');
});
