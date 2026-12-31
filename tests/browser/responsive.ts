/**
 * After a production export, run PWA_RESPONSIVE=1 npm run test:web:e2e.
 * Uses the same disposable database, login, browser and CSP as pwa-smoke.
 * These are touch viewport checks. Only Chromium can emulate nonzero safe
 * area insets via CDP. WebKit runs the same layouts with its native insets.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import type { Locator, Page } from 'playwright-core';
import { checkFundGuideSync } from './fund-guide-sync';
import { assertViewportTheme } from './viewport-theme';

const profiles = [
  { width: 320, height: 568, colorScheme: 'light', top: 0, bottom: 0, side: 0 },
  { width: 360, height: 740, colorScheme: 'light', top: 0, bottom: 0, side: 0 },
  { width: 390, height: 844, colorScheme: 'light', top: 47, bottom: 34, side: 0 },
  { width: 412, height: 915, colorScheme: 'dark', top: 0, bottom: 0, side: 0 },
  { width: 430, height: 932, colorScheme: 'dark', top: 59, bottom: 34, side: 0 },
  { width: 568, height: 320, colorScheme: 'dark', top: 0, bottom: 0, side: 0 },
  { width: 844, height: 390, colorScheme: 'dark', top: 0, bottom: 21, side: 47 },
] as const;
const entryProfiles = [
  { width: 568, height: 320, colorScheme: 'light', top: 0, bottom: 0, side: 0 },
  ...profiles,
] as const;

export async function runResponsiveSuite(page: Page, directory: string, signIn: () => Promise<void>) {
  const session = page.context().browser()?.browserType().name() === 'chromium'
    ? await page.context().newCDPSession(page) : null;
  const errors: string[] = [];
  let captures = 0;
  page.setDefaultTimeout(10_000);
  const tab = (name: string) => page.getByRole('tab', { name, exact: true }).tap();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const visible = (text: string) => page.getByText(text, { exact: true }).filter({ visible: true }).last();
  const shot = async (label: string) => {
    await page.screenshot({ path: path.join(directory, label + '.png'), animations: 'disabled' });
    captures++;
  };

  async function check(screen: string, lastAction: Locator, focus: 'top' | 'action' = 'top', expectedAmount?: string) {
    await lastAction.waitFor();
    console.log('Checking ' + screen);
    for (const profile of expectedAmount ? entryProfiles : profiles) {
      const { width, height, colorScheme } = profile;
      const { top, bottom, side } = session ? profile : { top: 0, bottom: 0, side: 0 };
      const label = [screen, width, colorScheme].join('-');
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await session?.send('Emulation.setSafeAreaInsetsOverride', { insets: { top, bottom, left: side, right: side } });
      // WebKit can acknowledge a resize before the fixed elements are laid out.
      await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      if (expectedAmount || ['login', 'en-locked'].includes(screen)) await assertViewportTheme(page, colorScheme);
      const issues = await lastAction.evaluate((action, { width, height, top, bottom, side, expectedAmount }) => {
        let root = action.closest<HTMLElement>('.tp-page,.tp-entry,.tp-edit-entry,.tp-trip-form,.tp-sheet-body,main');
        if (!root) {
          root = action.parentElement!;
          while (root.parentElement && !/scroll|auto/.test(getComputedStyle(root).overflowY)) root = root.parentElement;
        }
        const problems: string[] = [];
        const scroller = root.querySelector<HTMLElement>('.entry-scroll,.trip-form-scroll,.edit-entry-scroll') ?? root;
        window.scrollTo(0, 0);
        document.body.scrollTop = 0;
        scroller.scrollTop = 0;
        const calendar = root.querySelector('.entry-calendar');
        if (calendar) {
          const tabs = calendar.querySelector('.entry-days')!.getBoundingClientRect();
          const frame = calendar.querySelector('.tp-date-frame')!.getBoundingClientRect();
          const input = calendar.querySelector('.tp-date-input')!.getBoundingClientRect();
          if (Math.abs(tabs.left - frame.left) > 1 || Math.abs(tabs.right - frame.right) > 1 ||
              input.left < frame.left || input.right > frame.right || !input.width || !input.height) {
            problems.push('date field outside the calendar insets');
          }
        }
        // Check before Playwright scrolls to the action. The fixed footer shortens the visible area.
        if (expectedAmount) {
          const input = scroller.querySelector<HTMLInputElement>('.entry-amount input');
          const clip = scroller.getBoundingClientRect();
          const box = input?.getBoundingClientRect();
          if (input?.value !== expectedAmount || !box || !box.width || !box.height) {
            problems.push('missing entered amount');
          } else if (box.top < clip.top - 1 || box.bottom > clip.bottom + 1) {
            problems.push(`amount y=${box.top}…${box.bottom} outside entry-scroll y=${clip.top}…${clip.bottom}`);
          }
        }
        if (innerWidth !== width || innerHeight !== height || document.documentElement.scrollWidth > width + 1) {
          problems.push('unexpected page viewport ' + innerWidth + '×' + innerHeight);
        }
        if (scroller.clientHeight < 80) problems.push('content height ' + scroller.clientHeight);
        const bounds = root.getBoundingClientRect();
        if (bounds.top < top - 1 || bounds.left < side - 1 || bounds.right > width - side + 1) {
          problems.push('content outside safe area');
        }
        // The month selector intentionally overhangs its row inside the padded card.
        const targets = 'button,[role=button],h1,h2,.journal-meta,.report-line:not(.report-range),.report-caption,.report-ring,' +
          '.entry-amount input,.edit-entry-amount input,.trip-form-budget input,.example-pair b,.example-trip-copy strong';
        for (const item of new Set([root, scroller, ...root.querySelectorAll<HTMLElement>(targets)])) {
          if (!item.clientWidth || item.scrollWidth <= item.clientWidth + 2) continue;
          problems.push((item.className || item.tagName) + ' overflows by ' + (item.scrollWidth - item.clientWidth));
        }
        if (root.matches('[data-testid="wallet-locked"]')) {
          if (document.querySelector('.tp-dock')) problems.push('dock visible while locked');
        } else if (root.matches('.tp-entry,.tp-journal,.report,.tp-trips,.tp-funds') || location.pathname === '/settings') {
          const tabs = document.querySelectorAll<HTMLElement>('.tp-dock button');
          if (tabs.length !== 5) problems.push('missing tabs');
          for (const item of tabs) {
            const box = item.getBoundingClientRect();
            if (box.left < side || box.right > width - side || box.bottom > height - bottom + 1 ||
                box.height < 40 || item.scrollWidth > item.clientWidth + 1) problems.push('dock ' + item.ariaLabel);
          }
        }
        return problems;
      }, { width, height, top, bottom, side, expectedAmount });
      if (focus === 'top') await shot(label);
      await lastAction.evaluate(node => node.scrollIntoView({ block: 'center' }));
      await lastAction.tap({ trial: true });
      const box = await lastAction.boundingBox();
      if (!box || box.x < side - 1 || box.x + box.width > width - side + 1 ||
          box.y + box.height / 2 < top || box.y + box.height / 2 > height - bottom) issues.push('action outside safe area');
      if (focus === 'action') {
        await shot(label);
      } else if (width === 320 && await lastAction.evaluate(node => {
        for (let parent = node.parentElement; parent; parent = parent.parentElement) {
          if (parent.scrollTop > 0) return true;
        }
        return false;
      })) {
        await shot(label + '-scrolled');
      }
      if (issues.length) {
        const message = label + ': ' + [...new Set(issues)].join(', ');
        console.log(message);
        errors.push(message);
      }
    }
  }

  // Model the available height when a software keyboard resizes the layout viewport.
  async function keyboard(screen: string, field: Locator, submit: Locator) {
    await session?.send('Emulation.setSafeAreaInsetsOverride', { insets: {} });
    await page.setViewportSize({ width: 320, height: 568 });
    await field.tap();
    for (const viewport of [{ width: 320, height: 284 }, { width: 568, height: 190 }]) {
      await page.setViewportSize(viewport);
      await field.scrollIntoViewIfNeeded();
      await field.tap({ trial: true });
      assert.ok(await field.evaluate(node => node === document.activeElement), screen + ' lost focus');
      await shot(screen + '-keyboard-' + viewport.width);
      await submit.tap({ trial: true });
    }
    await page.setViewportSize({ width: 320, height: 568 });
  }

  await check('login', page.locator('#email'));
  await signIn();
  await check('metrics-notice', page.getByTestId('metrics-notice-dismiss'), 'action');
  await page.getByTestId('metrics-notice-dismiss').tap();
  const entry = page.locator('.tp-entry');
  const chips = entry.locator('.entry-chips');
  await chips.getByText('Еда', { exact: true }).tap();
  const amount = entry.locator('.entry-amount input');
  const entryAmount = '1234,56';
  await amount.fill(entryAmount);
  await amount.blur();
  await check('entry', entry.locator('.entry-save'), 'top', entryAmount);
  await keyboard('amount', amount, entry.locator('.entry-save'));
  await entry.locator('.entry-calculator').tap();
  await check('calculator', entry.locator('.entry-math button').last());
  await entry.locator('.entry-calculator').tap();
  await entry.getByText('Доход', { exact: true }).tap();
  await check('income', entry.getByPlaceholder('Откуда доход?'));
  await entry.locator('.entry-date').tap();
  await check('income-calendar', entry.locator('.entry-date-done'));
  await entry.locator('.entry-date-done').tap();
  await entry.getByText('Расход', { exact: true }).tap();
  await entry.locator('.entry-date').tap();
  await check('calendar', entry.locator('.entry-date-done'));
  await entry.locator('.entry-date-done').tap();
  await entry.locator('.tp-profile').tap();
  await check('settings', visible('Категории'));
  await button('Оставить отзыв').tap();
  const sheet = page.locator('.tp-sheet');
  const message = sheet.locator('textarea');
  await message.fill('Можно добавить ещё один пример?');
  await check('feedback', button('Скопировать'));
  await keyboard('feedback', message, button('Скопировать'));
  await sheet.locator('.tp-sheet-close').tap();
  await page.getByTestId('metrics-details').tap();
  await check('metrics', page.getByTestId('metrics-privacy'));
  await page.getByTestId('metrics-details').tap();
  await visible('Категории').tap();
  const tools = page.locator('.tp-tools');
  await check('categories', tools.locator('.new-sphere'));
  await tools.locator('.new-sphere').tap();
  const sphere = 'ДолгосрочныеПрофессиональныеПроектыБезПробелов';
  const category = 'СпециализированноеОборудованиеДляТренировок';
  await tools.locator('#sphere-name').fill(sphere);
  await keyboard('sphere', tools.locator('#sphere-name'), tools.locator('.tools-add button'));
  await check('sphere', tools.locator('.tools-add button'));
  await tools.locator('.tools-add button').tap();
  for (const name of ['Зал', 'Форма', 'Занятия', 'Корт', category]) {
    await tools.getByPlaceholder('Новая категория').fill(name);
    await tools.locator('.tools-add button').tap();
    await tools.getByText(name, { exact: true }).waitFor();
  }
  await check('custom', tools.locator('.sphere-edit'));
  await tools.locator('.tools-close').tap();
  for (const [label, slug] of [['Шаблоны трат', 'templates'], ['Калькулятор валют', 'converter'], ['Мои курсы валют', 'rates']]) {
    await visible(label).tap();
    await check(slug, tools.locator('input').last());
    await tools.locator('.tools-close').tap();
  }
  await tab('Добавить');
  await entry.locator('.entry-sphere select').selectOption({ label: sphere });
  await chips.getByRole('button', { name: 'Ещё', exact: true }).tap();
  await chips.getByRole('button', { name: category }).tap();
  await chips.getByRole('button', { name: 'Свернуть', exact: true }).tap();
  assert.equal(await chips.getByRole('button', { name: category }).getAttribute('aria-pressed'), 'true');
  await entry.locator('.entry-amount input').fill('1234567,89');
  await check('many', chips.getByRole('button', { name: category }));
  await entry.getByPlaceholder('На что потратил?').fill('Проверка экрана');
  await keyboard('entry', entry.locator('.entry-line input'), entry.locator('.entry-save'));
  await entry.locator('.entry-save').tap();
  await entry.locator('.entry-saved').waitFor();
  await tab('Журнал');
  const record = page.locator('.journal-record').filter({ hasText: 'Проверка экрана' });
  await check('journal', record);
  await page.locator('[aria-controls=journal-search]').tap();
  await page.getByRole('searchbox').fill('Проверка');
  await check('search', page.getByRole('searchbox'));
  await page.getByRole('searchbox').fill('');
  await page.locator('[aria-controls=journal-search]').tap();
  const filters = page.locator('[aria-controls=journal-filters]');
  const longSphere = page.locator('.journal-filters').getByText(sphere);
  await filters.tap();
  await check('journal-filters', longSphere);
  await longSphere.tap();
  await filters.tap();
  await session?.send('Emulation.setSafeAreaInsetsOverride', { insets: {} });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.waitForFunction(() => innerWidth === 320 && innerHeight === 568);
  const removeSphere = button(`Снять фильтр «${sphere}»`);
  assert.ok(await page.locator('.journal-active-filters').evaluate(row => row.scrollWidth <= row.clientWidth));
  await removeSphere.tap();
  assert.equal(await filters.getAttribute('aria-pressed'), 'false');
  await record.tap();
  await check('edit', page.locator('.edit-entry-details .tp-date-input'));
  await keyboard('edit', page.locator('.edit-entry-details input').first(), button('Сохранить'));
  await button('Сохранить').tap();
  await tab('Обзор');
  await check('report', page.locator('.report-details'));
  await page.locator('.report-filter').tap();
  await check('report-filters', page.locator('.report-tools select'));
  await page.locator('.report-details').tap();
  const ring = page.getByRole('group', { name: 'Доли расходов по категориям' });
  await ring.getByRole('button', { name: new RegExp(category + ', 100%') }).press('Enter');
  await page.locator('.report-ring-center').getByText(category, { exact: true }).waitFor();
  assert.equal(await ring.locator('circle').evaluate(el => getComputedStyle(el).strokeDasharray), 'none');
  assert.equal(await page.locator('.report-breakdown .report-mean').count(), 0);
  await check('ring', page.locator('.report-breakdown .report-item').first(), 'action');
  await page.locator('.chart-choice button').last().tap();
  await check('details', page.locator('.report-grid button').last());
  await page.locator('.report-heading button').tap();
  await tab('Поездки');
  await check('trips-empty', button('Новая поездка'));
  await page.locator('.tp-trips .tp-how').tap();
  await sheet.getByRole('switch').tap();
  await check('guide-trip', sheet.locator('.sheet-main'));
  await sheet.locator('.sheet-main').tap();
  await button('Новая поездка').tap();
  await page.getByPlaceholder('Например, Аргентина 2026').fill('Острова Средиземноморья');
  await page.locator('.trip-form-budget input').fill('1234567,89');
  await check('trip-form', page.locator('.trip-form-dates input').last());
  await keyboard('trip-form', page.locator('.trip-form-budget input'), button('Создать'));
  // Keep the trip local through the layout checks, regardless of browser speed.
  await page.context().setOffline(true);
  await button('Создать').tap();
  await check('trips', page.locator('.tp-trip-overview'));
  await page.locator('.tp-trip-edit').tap();
  await check('trip-edit', button('Удалить'));
  await button('Отмена').tap();
  await page.locator('.tp-trip-overview').tap();
  await check('trip-report', page.locator('.report-mode select'));
  await tab('Копилки');
  await check('funds-empty', button('Новая копилка'));
  await checkFundGuideSync(page, action => check('guide-fund', action));
  await button('Новая копилка').tap();
  await page.getByPlaceholder('Например, ремонт').fill('Путешествие вокруг света');
  await check('fund-form', button('Сохранить'));
  await keyboard('fund-form', page.getByPlaceholder('Например, ремонт'), button('Сохранить'));
  await button('Сохранить').tap();
  await check('funds', page.locator('.fund-card'));
  await page.locator('.fund-card').tap();
  await visible('Отложить').tap();
  await page.locator('input[placeholder="0"]:visible').fill('1234567');
  await check('deposit', button('Сохранить'));
  await button('Сохранить').tap();
  await check('fund-detail', page.locator('.fd-entry'));
  await page.locator('.fd-options summary').tap();
  await check('fund-menu', button('В архив'));
  await button('В архив').tap();
  await check('archived', button('Восстановить'));
  await page.locator('.fd-back').tap();
  await button('Архив · 1').tap();
  await check('archive', page.locator('.fund-card'));
  await page.locator('.fund-card').tap();
  await button('Восстановить').tap();
  await page.locator('.fd-actions').waitFor();
  await page.locator('.fd-back').tap();
  await tab('Добавить');
  const currency = entry.getByRole('combobox', { name: 'Валюта', exact: true });
  await currency.selectOption('EUR');
  await entry.locator('.entry-payment select').selectOption({ label: 'Путешествие вокруг света · RUB' });
  const fundAmount = '99999,89';
  await amount.fill(fundAmount);
  assert.equal((await entry.locator('.entry-amount label').innerText()).trim(), '₽');
  assert.equal(await button('Всё я').count(), 0);
  assert.ok(await entry.locator('.entry-save').isEnabled());
  await check('fund-purchase', entry.locator('.entry-save'), 'top', fundAmount);
  await entry.locator('.entry-payment select').selectOption('card');
  assert.equal(await currency.inputValue(), 'EUR');
  assert.ok(await amount.isVisible());
  assert.equal(await amount.inputValue(), fundAmount);
  await currency.selectOption('RUB');
  await tab('Копилки');
  await page.locator('.tp-funds .tp-profile').tap();
  await visible('Синхронизировать').tap();
  await visible('Синхронизировано').waitFor();
  const download = page.waitForEvent('download');
  await visible('Экспорт данных (JSON)').tap();
  const backup = await (await download).path();
  const chooser = page.waitForEvent('filechooser');
  await visible('Импорт из бэкапа').tap();
  await (await chooser).setFiles(backup);
  await page.getByTestId('backup-months').tap();
  await page.getByRole('alert').waitFor({ state: 'hidden' });
  await check('backup', page.getByTestId('backup-save-copy'));
  await page.getByTestId('backup-cancel').tap();
  await visible('English').tap();
  await tab('Add');
  await amount.fill(entryAmount);
  await amount.blur();
  await check('en-entry', entry.locator('.entry-line input'), 'top', entryAmount);
  await tab('Journal');
  await check('en-journal', record);
  await tab('Overview');
  await page.locator('.report-mode select').selectOption('');
  await check('en-report', page.locator('.report-details'));
  await tab('Trips');
  await check('en-trips', page.locator('.tp-trip-overview'));
  await tab('Funds');
  await check('en-funds', page.locator('.fund-card'));
  await page.locator('.tp-funds .tp-profile').tap();
  await page.getByTestId('metrics-details').tap();
  await check('en-metrics', page.getByTestId('metrics-privacy'));
  await page.getByTestId('metrics-details').tap();
  await visible('Categories').tap();
  await check('en-categories', tools.locator('.new-sphere'));
  await tools.locator('.tools-close').tap();
  await visible('Manage').tap();
  await visible('This device').waitFor();
  await visible('Enable PIN').tap();
  await check('en-security', page.getByTestId('device-pin'), 'action');
  const submitPin = async () => {
    await page.getByTestId('device-pin').fill('0123');
    await page.getByTestId('submit-pin').tap();
  };
  await submitPin();
  await visible('Confirm PIN').waitFor();
  await submitPin();
  if (process.env.PWA_WEBAUTHN === '1') {
    await check('en-passkey-settings', page.getByTestId('device-settings'), 'action');
    await page.getByTestId('device-settings').tap();
    await submitPin();
    await check('en-passkey-create', page.getByTestId('create-device-key'), 'action');
    await page.getByTestId('create-device-key').tap();
    await visible('Disconnect passkey').waitFor();
  } else {
    await page.getByTestId('device-needs-domain').waitFor();
  }
  await visible('Lock now').tap();
  await check('en-locked', page.getByTestId('device-pin'), 'action');
  if (process.env.PWA_WEBAUTHN === '1') {
    await check('en-unlock', page.getByTestId('device-unlock'), 'action');
    await page.getByTestId('device-unlock').tap();
  } else await submitPin();
  await page.getByRole('tab', { name: 'Journal', exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log('Responsive suite passed, ' + captures + ' screenshots in ' + directory);
}
