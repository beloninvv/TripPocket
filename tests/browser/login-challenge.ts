import assert from 'node:assert/strict';
import type { BrowserContext } from 'playwright-core';

const challengeScript = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

export const challengeFixture = `
  window.turnstile = {
    render(node, options) {
      if (!node.isConnected || options.sitekey !== 'fixture-key' ||
          options.action !== 'trippocket-otp') throw new Error('Invalid challenge config');
      const button = document.createElement('button');
      button.type = 'button';
      button.id = 'fixture-verify';
      button.textContent = 'Test verification';
      button.onclick = () => options.callback('fixture-response');
      node.appendChild(button);
      return 'fixture';
    },
    reset() {}
  };
`;

// The ordinary test mailer disables the challenge. Exercise the exported
// login page with verification required, without contacting Cloudflare or
// sending a message. Keep the fixture and all intercepted requests on one tab.
export async function checkLoginChallenge(context: BrowserContext, origin: string) {
  const page = await context.newPage();
  const sent: unknown[] = [];
  let scripts = 0;
  let blocked = true;
  let registrationOpen = false;
  try {
    await page.route('**/*', async route => {
      const request = route.request();
      const url = request.url();
      if (url === origin + '/api/auth-config') {
        return route.fulfill({ json: {
          challengeRequired: true, siteKey: 'fixture-key', action: 'trippocket-otp', registrationOpen,
        } });
      }
      if (url === origin + '/api/otp/request') {
        sent.push(request.postDataJSON());
        return route.fulfill({ status: 202, json: {} });
      }
      if (url === challengeScript) {
        scripts++;
        if (blocked) return route.abort();
        return route.fulfill({ contentType: 'application/javascript', body: challengeFixture });
      }
      if (new URL(url).origin !== origin || request.method() !== 'GET') return route.abort();
      return route.continue();
    });

    await page.goto(origin + '/login/');
    await page.locator('#email-error.show').waitFor({ timeout: 5000 });
    assert.equal(scripts, 1, 'login must request the challenge script, even before the first sign-in');
    assert.ok(await page.locator('#request-btn').isDisabled());
    blocked = false;
    await page.reload();
    await page.locator('#fixture-verify').waitFor({ state: 'attached', timeout: 5000 });
    assert.equal(scripts, 2);
    await page.fill('#email', 'invite@trippocket.test');
    await page.click('#request-btn');
    await page.locator('#email-error.show').waitFor({ timeout: 5000 });
    assert.deepEqual(sent, []);
    await page.click('#fixture-verify');
    await page.click('#request-btn');
    await page.locator('#code-step').waitFor({ timeout: 5000 });
    assert.deepEqual(sent, [{ email: 'invite@trippocket.test', turnstileToken: 'fixture-response' }]);
    registrationOpen = true;
    await page.reload();
    await page.locator('#fixture-verify').waitFor({ state: 'attached' });
    const notice = page.locator('#signup-notice');
    assert.ok(await notice.isVisible());
    assert.match(await notice.innerText(), /владельцу TripPocket|owner of TripPocket/);
    assert.ok(await page.locator('[data-i18n="privacyHint"]').isHidden());
    assert.doesNotMatch(await page.locator('body').innerText(), /приглаш|invit/i);
    const first = await notice.boundingBox();
    const button = await page.locator('#request-btn').boundingBox();
    assert.ok(first && button && first.y + first.height <= button.y);
    await page.fill('#email', 'member@example.org');
    await page.click('#fixture-verify');
    await page.click('#request-btn');
    await page.locator('#code-step').waitFor({ timeout: 5000 });
    assert.deepEqual(sent.at(-1), {
      email: 'member@example.org', turnstileToken: 'fixture-response', signupNotice: 'email-v1',
    });
    assert.doesNotMatch(await page.locator('body').innerText(), /приглаш|invit/i);
  } finally {
    await page.close();
  }
}
