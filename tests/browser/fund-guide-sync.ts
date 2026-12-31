import assert from 'node:assert/strict';
import type { Locator, Page } from 'playwright-core';
import type { WirePullResponse } from '../../src/sync/types';

/** Enter offline with the newly created trip still queued. */
export async function checkFundGuideSync(page: Page, checkLayout: (action: Locator) => Promise<void>) {
  const funds = page.locator('.tp-funds');
  const guide = funds.locator('.tp-how');
  const sheet = page.locator('.tp-sheet');
  const next = sheet.locator('.sheet-main');
  const takeBack = next.and(sheet.getByRole('button', { name: /^Вернуть себе\s/ }));
  const pull = () => page.waitForResponse(r => r.url().includes('/api/sync/pull?') && r.ok());

  await guide.tap();
  await next.tap();
  await next.tap();
  await takeBack.waitFor();

  // The HTTP response precedes applying the cursor and reloading the funds.
  // Observe the whole reload, even if it finishes between Playwright calls.
  const refresh = await funds.evaluateHandle(node => {
    const state = { done: false };
    const observer = new MutationObserver(records => {
      if (records.some(record => record.oldValue === 'true')) {
        observer.disconnect();
        state.done = true;
      }
    });
    observer.observe(node, { attributeFilter: ['aria-busy'], attributeOldValue: true });
    return state;
  });
  const [changed] = await Promise.all([
    pull(),
    page.context().setOffline(false).then(() => page.evaluate(() => window.dispatchEvent(new Event('online')))),
  ]);
  const trip: WirePullResponse = await changed.json();
  assert.ok(trip.changes.some(change => change.entity === 'trips' && change.kind === 'put'));
  assert.ok(!trip.changes.some(change => change.entity === 'funds' || change.entity === 'fund_entries'));
  await page.waitForFunction(state => state.done || !document.querySelector('.tp-sheet'), refresh);
  await refresh.dispose();
  assert.ok(await takeBack.isVisible(), 'trip sync interrupted the fund guide');

  const [unchanged] = await Promise.all([
    pull(),
    page.evaluate(() => window.dispatchEvent(new Event('focus'))),
  ]);
  assert.equal(new URL(unchanged.url()).searchParams.get('cursor'), trip.nextCursor);
  assert.deepEqual((await unchanged.json()).changes, []);
  await checkLayout(takeBack);
  await sheet.locator('.tp-sheet-close').tap();
  await sheet.waitFor({ state: 'detached' });

  await guide.tap();
  await sheet.getByRole('button', { name: /^Отложить\s/ }).tap();
  await next.tap();
  await takeBack.tap();
  await sheet.getByRole('button', { name: 'Готово', exact: true }).tap();
  await sheet.waitFor({ state: 'detached' });

  await guide.tap();
  await next.waitFor();
  // Trigger tab navigation directly because the modal intercepts pointer input.
  await page.locator('.tp-dock [aria-label="Поездки"]').dispatchEvent('click');
  await sheet.waitFor({ state: 'detached' });
  await page.getByRole('tab', { name: 'Копилки', exact: true }).tap();
  await guide.waitFor();
  assert.equal(await funds.locator('.fund-card').count(), 0);
}
