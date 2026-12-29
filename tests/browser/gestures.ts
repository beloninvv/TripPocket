import assert from 'node:assert/strict';
import type { Locator, Page } from 'playwright-core';

// Chromium accepts touch sequences. Playwright WebKit can tap, but uses a
// mouse for drags, so it only covers the shared pointer handlers.
export async function drag(page: Page, target: Locator, from: number, to: number, dy = 0, cancel = false) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  assert.ok(box);
  const y = box.y + box.height / 2;
  const x = (n: number) => box.x + box.width * (from + (to - from) * n);
  if (page.context().browser()?.browserType().name() === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x(0), y }] });
      for (let i = 1; i <= 6; i++) {
        const progress = cancel ? i / 6 : 1 - (1 - i / 6) ** 2;
        // Hold the finger still beyond Chromium's 100 ms velocity history, then
        // move the final 1/36 of the way. A fling can swallow the following tap on Linux.
        if (!cancel && i === 6) await page.waitForTimeout(120);
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ x: x(progress), y: y + dy * progress }],
        });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] });
    } finally { await cdp.detach(); }
  } else {
    assert.ok(!cancel);
    await page.mouse.move(x(0), y);
    await page.mouse.down();
    await page.mouse.move(x(1), y + dy, { steps: 6 });
    await page.mouse.up();
  }
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

export async function checkChartDrag(page: Page) {
  const chart = page.locator('.report-chart-card .report-bars');
  const days = chart.getByRole('button');
  const chosen = Math.floor(await days.count() * 0.53);
  await drag(page, chart, 0.18, 0.53);
  assert.equal(await days.nth(chosen).getAttribute('aria-pressed'), 'true');
  if (page.context().browser()?.browserType().name() === 'chromium') {
    await drag(page, chart, 0.49, 0.82, 0, true);
    assert.equal(await days.nth(chosen).getAttribute('aria-pressed'), 'true');
  }
  await drag(page, chart, 0.5, 0.53, -31);
  assert.equal(await days.nth(chosen).getAttribute('aria-pressed'), 'true');
  await days.nth(chosen).tap();
  assert.equal(await chart.locator('[aria-pressed=true]').count(), 0);
}

export async function checkJournalSwipe(page: Page) {
  const first = page.locator('.journal-row').first();
  const action = first.locator('.journal-delete');
  const record = first.locator('.journal-record');
  await record.tap({ trial: true });
  if (page.context().browser()?.browserType().name() === 'chromium') {
    await drag(page, record, 0.8, 0.42, 0, true);
    assert.equal(await action.isEnabled(), false);
  }
  await drag(page, record, 0.65, 0.63, -32);
  assert.equal(await action.isEnabled(), false);
  await drag(page, record, 0.8, 0.42);
  await first.locator('.journal-delete:enabled').waitFor();
  await record.tap();
  assert.equal(await action.isEnabled(), false);
  await record.press('ArrowLeft');
  assert.equal(await action.isEnabled(), true);
  await record.press('Escape');
  assert.equal(await action.isEnabled(), false);
  assert.equal(await page.locator('.tp-edit-entry:visible').count(), 0);
}
