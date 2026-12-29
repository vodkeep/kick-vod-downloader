import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const load = (locale: string): Record<string, { message: string }> =>
  JSON.parse(readFileSync(new URL(`../public/_locales/${locale}/messages.json`, import.meta.url), 'utf8'));

it.each(['es', 'zh_CN'])('%s 的 key 和占位符与英文一致', (locale) => {
  const shape = (messages: ReturnType<typeof load>) =>
    Object.entries(messages).map(([key, { message }]) => `${key} ${(message.match(/\$\d/g) ?? []).sort().join()}`).sort();
  expect(shape(load(locale))).toEqual(shape(load('en')));
});

it('没有代码用不到的文案', () => {
  const root = new URL('../', import.meta.url);
  const source = ['components', 'composables', 'entrypoints', 'utils']
    .flatMap((dir) => readdirSync(new URL(dir, root), { recursive: true }).map((file) => `${dir}/${file}`))
    .filter((file) => /\.(ts|vue)$/.test(file) && !file.endsWith('.test.ts'))
    .concat('wxt.config.ts')
    .map((file) => readFileSync(new URL(file, root), 'utf8'))
    .join('\n');
  const unused = Object.keys(load('en')).filter((key) => !source.includes(`'${key}'`) && !source.includes(`__MSG_${key}__`));
  expect(unused).toEqual([]);
});
