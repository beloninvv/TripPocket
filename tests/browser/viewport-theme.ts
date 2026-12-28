import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';

type Scheme = 'light' | 'dark';

// WebKit on Mac cannot draw the iPhone's status icons. Check the surfaces
// and metadata the OS sees, independently of the foreground React screen.
export async function assertViewportTheme(page: Page, scheme: Scheme) {
  const expected = scheme === 'dark' ? '#08090b' : '#f2f4fa';
  await page.waitForFunction(value => getComputedStyle(document.documentElement).colorScheme === value,
    scheme, { timeout: 4000 });
  const result = await page.evaluate(() => {
    const root = document.getElementById('root');
    const edge = document.querySelector<HTMLElement>('.status-bar-bg');
    const box = edge?.getBoundingClientRect();
    const metas = Array.from(document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'));
    return {
      colors: [document.documentElement, document.body, root, edge]
        .filter(el => el !== null).map(el => getComputedStyle(el).backgroundColor),
      meta: metas.filter(tag => !tag.media || matchMedia(tag.media).matches).map(tag => tag.content.toLowerCase()),
      scheme: getComputedStyle(document.documentElement).colorScheme,
      edge: { width: innerWidth, height: innerHeight, box: box?.toJSON() },
      fullWidthEdge: !!edge && !!box && box.top === 0 && box.left === 0 && box.right >= innerWidth - 1 &&
        box.height > 10 && getComputedStyle(edge).position === 'fixed' && getComputedStyle(edge).pointerEvents === 'none',
    };
  });
  const color = scheme === 'dark' ? 'rgb(8, 9, 11)' : 'rgb(242, 244, 250)';
  assert.deepEqual(result.colors, Array(page.url().includes('/login/') ? 3 : 4).fill(color));
  assert.deepEqual(result.meta, [expected]);
  assert.equal(result.scheme, scheme);
  assert.ok(result.fullWidthEdge, 'the top edge must remain fixed without taking touch input ' + JSON.stringify(result.edge));
}

export async function checkWalletThemes(page: Page) {
  const choose = (label: string) => page.getByText(label, { exact: true }).click();
  await page.getByRole('button', { name: 'Настройки', exact: true }).click();
  await page.emulateMedia({ colorScheme: 'light' });
  await choose('Тёмная');
  await assertViewportTheme(page, 'dark');
  await page.emulateMedia({ colorScheme: 'dark' });
  await choose('Светлая');
  await assertViewportTheme(page, 'light');
  await choose('Системная');
  await assertViewportTheme(page, 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await assertViewportTheme(page, 'light');
  await page.getByRole('tab', { name: 'Добавить', exact: true }).click();
}
