// Standalone UI rehearsal. Uses only synthetic in-memory data, no API or database.
const { chromium } = require('playwright-core'),
  assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch({ executablePath: chromium.executablePath(), headless: true });
  try {
    for (const width of [320, 390, 728, 1240]) {
      const page = await browser.newPage({ viewport: { width, height: 960 } });
      page.setDefaultTimeout(5000);
      const errs = [];
      page.on('pageerror', (e) => {
        errs.push(e.message);
        console.log(String(e));
      });
      page.on('request', (r) => {
        if (!r.url().startsWith('file://')) errs.push('network');
      });
      await page.goto('file://' + process.cwd() + '/docs/design/everyday.html');
      const go = async (k) =>
        page
          .locator('[data-go="' + k + '"]:visible')
          .first()
          .click();
      const nav = async (i) =>
        page
          .locator('.menu:visible [data-go="screen' + i + '"]')
          .first()
          .click();
      const fill = (id, v) => page.locator('#' + id).fill(String(v));
      const amount = (n) => page.locator('[aria-label="Сумма"]').fill(String(n));
      const inspect = () =>
        page.evaluate(() => {
          let leaks = [
            document.documentElement,
            ...document.querySelectorAll('.scroll,.group,.line,.record,.item,.sheet,.menu'),
          ]
            .filter((e) => e.scrollWidth > e.clientWidth + 1)
            .map((e) => [e.className, e.scrollWidth, e.clientWidth]);
          return leaks;
        });
      const check = async () => assert.deepEqual(await inspect(), []);
      const sum = async () =>
        Number(
          (await page.locator('.price:visible').first().innerText())
            .replace(/[^0-9,]/g, '')
            .replace(',', '.'),
        );
      await check();
      assert.ok(
        (await page
          .locator('.scroll:visible')
          .first()
          .evaluate((e) => e.scrollHeight - e.clientHeight)) <= 1,
        'Expense form should fit without scrolling at ' + width,
      );
      for (let id of [1, 0]) {
        await go('theme' + id);
        for (let i = 1; i <= 6; i++) {
          await nav(i);
          await check();
        }
      }
      await nav(3);
      assert.equal(await sum(), 57089);
      await nav(5);
      await go('newfund');
      await fill('name', 'Мой ремонт');
      await fill('goal', 25000);
      await go('apply');
      await go('move1');
      await fill('movevalue', 20000);
      await go('apply');
      assert.equal(await sum(), 20000);
      await nav(3);
      assert.equal(await sum(), 57089);
      await nav(5);
      await go('fund2');
      await go('spend');
      await amount(5000);
      await go('cat4');
      await page.locator('[aria-label="Заметка"]').fill('Обои');
      await go('save');
      await nav(3);
      assert.equal(await sum(), 62089);
      const wallet = await page.locator('.detail:visible').last().innerText();
      assert(wallet.includes('Изменение кошелька') && wallet.includes('Изменение копилок'));
      await go('filters');
      await page.locator('#skipfund').check();
      await go('apply');
      assert.equal(await sum(), 57089);
      assert.equal(await page.locator('.detail:visible').last().innerText(), wallet);
      await nav(5);
      await go('fund2');
      assert.equal(await sum(), 15000);
      await go('move2');
      await fill('movevalue', 17000);
      await go('apply');
      assert.match(await page.locator('.amountError').innerText(), /сумму/);
      await fill('movevalue', 1000);
      await go('apply');
      assert.equal(await sum(), 14000);
      await nav(2);
      await go('filter3');
      assert.equal(await page.locator('.records .item:visible').count(), 2);
      await go('filter0');
      await page.locator('[aria-label="Поиск"]').fill('обои');
      await go('entry1');
      await go('edit1');
      await amount(3500);
      await go('save');
      await nav(5);
      await go('fund2');
      assert.equal(await sum(), 15500);
      await go('entry1');
      await go('delete1');
      await go('apply');
      assert.equal(await sum(), 19000);
      await nav(1);
      await go('templates');
      await go('use0');
      await go('bind');
      await go('save');
      await nav(4);
      assert.equal(await sum(), 224);
      await go('createtrip');
      await fill('name', 'Тверь');
      await fill('goal', 20000);
      await go('apply');
      await go('new');
      await amount('273,50');
      await go('save');
      await nav(4);
      assert.equal(await sum(), 273.5);
      await nav(6);
      await go('manage0');
      await fill('label', 'Музыка');
      await go('addlabel0');
      await go('close');
      await go('currencies');
      await page.locator('#fx4').check();
      await go('apply');
      await nav(1);
      await go('cat16');
      await page.locator('[data-choice=currency]').selectOption('4');
      await amount('1000');
      await go('save');
      await nav(3);
      await go('period0');
      await go('bar-12');
      await go('period1');
      await go('period2');
      await go('group1');
      await check();
      await nav(6);
      await go('profile');
      await go('revoke');
      await go('logout');
      await go('login');
      await check();
      await page.locator('#reset').click();
      await nav(1);
      await amount(31000);
      await go('bind');
      await go('save');
      await nav(3);
      assert.equal(await sum(), 88089);
      await go('filters');
      await page.locator('#skipbig').check();
      await go('apply');
      assert.equal(await sum(), 57089);
      await go('filters');
      await page.locator('#skiptrips').check();
      await go('apply');
      assert.equal(await sum(), 34969);
      await go('filters');
      await page.locator('#skiptrips').uncheck();
      await go('apply');
      await nav(2);
      await go('entry0');
      await go('edit0');
      await page.locator('[data-choice=large]').selectOption('2');
      await go('save');
      await nav(3);
      assert.equal(await sum(), 88089);
      assert.deepEqual(errs, []);
      await page.close();
      console.log(width, 'passed');
    }
  } finally {
    await browser.close();
  }
})();
