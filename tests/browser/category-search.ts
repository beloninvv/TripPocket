import assert from 'node:assert/strict';
import path from 'node:path';
import type { Page } from 'playwright-core';

export async function checkCategorySearch(page: Page, directory: string) {
  const tools = page.locator('.tp-tools');
  const button = (name: string) => tools.getByRole('button', { name, exact: true });
  const draft = tools.getByPlaceholder('Новая категория');
  const toggle = button('Поиск по категориям');
  const search = tools.getByRole('searchbox', { name: 'Поиск по категориям' });
  const rows = tools.getByRole('listitem');
  await button('Доход').click();
  await draft.fill('Черновик');
  await toggle.click();
  await search.fill('  пРоЧеЕ  ');
  await rows.getByText('Общие', { exact: true }).waitFor();
  await rows.getByText('Доход', { exact: true }).waitFor();
  assert.equal(await rows.getByText('Прочее', { exact: true }).count(), 2);
  assert.ok(await draft.isHidden());
  await page.screenshot({ path: path.join(directory, 'category-search.png'), animations: 'disabled' });
  for (const group of ['Общие', 'Доход']) {
    const remove = button(`Удалить · Прочее · ${group}`);
    await Promise.all([
      page.waitForEvent('dialog', { timeout: 5000 }).then(async dialog => {
        await dialog.dismiss();
        assert.equal(dialog.type(), 'confirm');
        assert.equal(dialog.message(), `${group}\n\nУдалить «Прочее»?`);
      }),
      remove.click(),
    ]);
    assert.equal(await rows.getByText('Прочее', { exact: true }).count(), 2);
  }

  const size = page.viewportSize()!;
  try {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => getComputedStyle(document.documentElement).colorScheme === 'dark');
    await search.fill('кОр');
    await rows.getByText('Корт', { exact: true }).waitFor();
    await rows.getByText('Сфера «Тренировки»', { exact: true }).waitFor();
    assert.equal(await rows.count(), 1);
    await page.screenshot({ path: path.join(directory, 'category-search-dark.png'), animations: 'disabled' });
    await search.fill('НетСовпадений'.repeat(15));
    await tools.getByText('Категории не найдены.', { exact: false }).waitFor();
    assert.equal(await rows.count(), 0);
    assert.ok(await tools.evaluate(node => node.scrollWidth <= node.clientWidth));
    assert.equal(await search.getAttribute('autocomplete'), 'off');
    assert.ok(await toggle.evaluate(node => node.getBoundingClientRect().right <= innerWidth));
    await button('Очистить поиск').click();
    await tools.getByRole('heading', { name: 'Доход' }).waitFor();
    await rows.getByText('Зарплата', { exact: true }).waitFor();
    assert.equal(await draft.inputValue(), 'Черновик');
    assert.equal(await rows.getByText('Корт', { exact: true }).count(), 0);
    await search.fill('Корт');
    await rows.getByText('Корт', { exact: true }).waitFor();
    await toggle.click();
    await search.waitFor({ state: 'hidden' });
    await draft.waitFor();
    assert.equal(await draft.inputValue(), 'Черновик');
    assert.equal(await button('Доход').getAttribute('aria-pressed'), 'true');
  } finally {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize(size);
  }
}
