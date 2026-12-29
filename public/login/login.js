(() => {
  'use strict';

  const I18N = {
    ru: {
      signInTitle: 'Вход',
      enterEmail: 'Введите свою почту. Мы пришлём код для входа.',
      testTitle: 'Вход · Тест',
      signupNotice: 'При первом входе создадим личный кошелёк и один раз отправим ваш адрес почты владельцу TripPocket. Код и данные кошелька в это письмо не попадут.',
      openCodeSentTo: 'Проверьте почту. Для входа нужен 8-значный код из письма на',
      emailLabel: 'Email',
      requestCode: 'Получить код',
      metricsHint: 'Ведём статистику первого входа, разделов, действий и типа устройства. События связаны с аккаунтом до 90 дней. Суммы и заметки в статистику не попадают.',
      privacyHint: 'Код получат только приглашённые пользователи.',
      codeTitle: 'Введите код',
      codeSentTo: 'Если адрес приглашён, мы отправили 8-значный код на',
      codeDeliveryHint: 'Письмо может прийти через пару минут. Проверьте и папку «Спам».',
      codeLabel: 'Код из письма',
      codeHelp: '8 цифр, можно вставить из письма.',
      verify: 'Войти',
      resend: 'Отправить ещё раз',
      changeEmail: 'Изменить email',
      installHint: 'Приложение можно установить на главный экран. Вход и синхронизация требуют интернета.',
      browser_ios: 'Чтобы установить TripPocket, откройте ссылку в Safari и выберите «Поделиться» → «На экран “Домой”».',
      browser_android: 'Чтобы установить TripPocket, откройте ссылку в Chrome и выберите в меню «Установить приложение».',
      browser_other: 'Чтобы установить TripPocket, откройте ссылку в обычном браузере.',
      emailInvalid: 'Введите корректный адрес почты.',
      emailRequired: 'Введите адрес почты.',
      challengeRequired: 'Подтвердите, что вы не робот.',
      challengeFailed: 'Проверка не пройдена. Обновите страницу и попробуйте снова.',
      challengeConfig: 'Проверка браузера временно недоступна. Попробуйте позже.',
      requestFailed: 'Не удалось отправить код. Проверьте соединение и попробуйте снова.',
      rateLimited: 'Слишком много попыток. Повторите через {{seconds}} с.',
      resendIn: 'Повторить через {{seconds}} с',
      codeInvalid: 'Код неверный или истёк. Проверьте цифры и попробуйте снова.',
      codeLength: 'Введите все 8 цифр.',
      verifyFailed: 'Не удалось войти. Проверьте соединение и попробуйте снова.',
      unavailable: 'Сервер временно недоступен. Попробуйте через минуту.',
      checking: 'Проверяем…',
      sending: 'Отправляем…',
      verifying: 'Входим…',
      sessionExpired: 'Сессия истекла. Войдите снова. Неотправленные изменения остались на устройстве.',
      accountChanged: 'Аккаунт изменился. Войдите снова.',
      signedOut: 'Вы вышли из аккаунта.',
      turnstileLoading: 'Загружаем проверку браузера…',
      turnstileFailed: 'Не удалось загрузить проверку браузера. Проверьте соединение и обновите страницу.'
    },
    en: {
      signInTitle: 'Sign in',
      enterEmail: 'Enter your email address. We’ll send you a sign-in code.',
      testTitle: 'Sign in · Test',
      signupNotice: 'On your first sign-in, we create a private wallet and email your address to the owner of TripPocket once. This notice excludes your code and wallet data.',
      openCodeSentTo: 'Check your email. Enter the 8-digit code sent to',
      emailLabel: 'Email',
      requestCode: 'Send code',
      metricsHint: 'We link first sign-in, screen visits, platform and feature use to your account for up to 90 days. Statistics exclude amounts and notes.',
      privacyHint: 'Only invited users will receive a code.',
      codeTitle: 'Enter the code',
      codeSentTo: 'If the address is invited, we sent an 8-digit code to',
      codeDeliveryHint: 'Delivery may take a moment. Check your spam folder too.',
      codeLabel: 'Code from the email',
      codeHelp: '8 digits; you can paste it from the email.',
      verify: 'Sign in',
      resend: 'Send again',
      changeEmail: 'Change email',
      installHint: 'You can install this app on your home screen. Sign-in and sync need a network.',
      browser_ios: 'To install TripPocket, open this link in Safari and choose Share → Add to Home Screen.',
      browser_android: 'To install TripPocket, open this link in Chrome and choose Install app from the menu.',
      browser_other: 'To install TripPocket, open this link in your regular browser.',
      emailInvalid: 'Enter a valid email address.',
      emailRequired: 'Enter your email address.',
      challengeRequired: 'Confirm that you are not a robot.',
      challengeFailed: 'Verification failed. Reload the page and try again.',
      challengeConfig: 'Browser verification is temporarily unavailable. Try again later.',
      requestFailed: 'Could not send the code. Check your connection and try again.',
      rateLimited: 'Too many attempts. Try again in {{seconds}} s.',
      resendIn: 'Retry in {{seconds}} s',
      codeInvalid: 'The code is wrong or expired. Check the digits and try again.',
      codeLength: 'Enter all 8 digits.',
      verifyFailed: 'Sign-in failed. Check your connection and try again.',
      unavailable: 'The server is temporarily unavailable. Try again in a minute.',
      checking: 'Checking…',
      sending: 'Sending…',
      verifying: 'Signing in…',
      sessionExpired: 'Your session expired. Sign in again. Unsynced changes remain on this device.',
      accountChanged: 'The account changed. Sign in again.',
      signedOut: 'You are signed out.',
      turnstileLoading: 'Loading browser verification…',
      turnstileFailed: 'Could not load browser verification. Check your connection and reload the page.'
    }
  };

  const lang = (navigator.language || 'en').toLowerCase().startsWith('ru') ? 'ru' : 'en';
  const text = I18N[lang];
  document.documentElement.lang = lang;
  document.title = lang === 'ru' ? 'TripPocket — вход' : 'TripPocket — sign in';

  function t(key) {
    return text[key] || key;
  }
  function tf(key, vars) {
    return t(key).replace(/\{\{(\w+)\}\}/g, (_, name) => String(vars[name] ?? ''));
  }
  for (const node of document.querySelectorAll('[data-i18n]')) {
    node.textContent = t(node.getAttribute('data-i18n'));
  }

  const $ = (id) => document.getElementById(id);
  // Detect capabilities rather than guessing which messenger opened the link.
  // Never register a worker or put any sign-in page in the offline cache.
  let canInstall = false;
  try {
    canInstall = window.isSecureContext && typeof navigator.serviceWorker?.register === 'function';
  } catch { /* The embedding browser can restrict access to service workers. */ }
  // An in-flight sign-in may still have the previous HTML during a rollout.
  if (!canInstall && $('browser-hint')) {
    const platform = /iPhone|iPad|iPod/i.test(navigator.userAgent) ? 'ios' :
      /Android/i.test(navigator.userAgent) ? 'android' : 'other';
    $('browser-hint').textContent = t('browser_' + platform);
    $('browser-hint').hidden = false;
    document.querySelector('[data-i18n="installHint"]').hidden = true;
  }
  const emailSection = document.querySelector('section[aria-labelledby="email-title"]');
  const codeStep = $('code-step');
  const emailForm = $('email-form');
  const emailInput = $('email');
  const requestBtn = $('request-btn');
  const emailError = $('email-error');
  const emailStatus = $('email-status');
  const codeForm = $('code-form');
  const codeInput = $('code');
  const verifyBtn = $('verify-btn');
  const codeError = $('code-error');
  const codeStatus = $('code-status');
  const resendBtn = $('resend-btn');
  const changeEmailBtn = $('change-email-btn');
  const notice = $('notice');
  const sentEmail = $('sent-email');
  // An id of "turnstile" also creates window.turnstile in Safari and Chrome.
  // Keep the widget container separate from the provider's global API.
  const turnstileContainer = document.querySelector('.turnstile');

  let config = null;
  let turnstileWidget = null;
  let turnstileToken = null;
  let busy = false;
  let resendUntil = 0;
  let cooldownTimer = null;

  const reason = new URLSearchParams(location.search).get('reason');
  if (reason === 'expired' || reason === 'account_changed' || reason === 'signed_out') {
    const key = reason === 'expired' ? 'sessionExpired' : reason === 'account_changed' ? 'accountChanged' : 'signedOut';
    notice.textContent = t(key);
    notice.hidden = false;
  }

  function showError(node, message) {
    node.textContent = message;
    node.classList.add('show');
  }
  function clearError(node) {
    node.textContent = '';
    node.classList.remove('show');
  }
  function setBusy(kind) {
    busy = Boolean(kind);
    requestBtn.disabled = busy;
    verifyBtn.disabled = busy;
    resendBtn.disabled = busy || Date.now() < resendUntil;
    emailInput.disabled = busy;
    codeInput.disabled = busy;
    if (kind === 'request') {
      requestBtn.textContent = t('sending');
      emailStatus.textContent = t('sending');
    } else if (kind === 'verify') {
      verifyBtn.textContent = t('verifying');
      codeStatus.textContent = t('verifying');
    }
  }
  function setIdle() {
    busy = false;
    requestBtn.disabled = false;
    verifyBtn.disabled = false;
    emailInput.disabled = false;
    codeInput.disabled = false;
    requestBtn.textContent = t('requestCode');
    verifyBtn.textContent = t('verify');
    emailStatus.textContent = '';
    codeStatus.textContent = '';
    updateResendLabel();
  }
  function retryAfterMs(response) {
    const raw = response.headers.get('retry-after');
    if (!raw) return null;
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
    const date = Date.parse(raw);
    return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
  }
  function startCooldown(ms) {
    resendUntil = Date.now() + Math.max(ms, 0);
    updateResendLabel();
    if (cooldownTimer) clearInterval(cooldownTimer);
    cooldownTimer = setInterval(updateResendLabel, 500);
  }
  function updateResendLabel() {
    const remaining = Math.max(0, Math.ceil((resendUntil - Date.now()) / 1000));
    if (remaining > 0) {
      resendBtn.disabled = true;
      resendBtn.textContent = tf('resendIn', { seconds: remaining });
    } else {
      resendBtn.disabled = busy;
      resendBtn.textContent = t('resend');
      if (cooldownTimer) {
        clearInterval(cooldownTimer);
        cooldownTimer = null;
      }
    }
  }
  function resetTurnstile() {
    turnstileToken = null;
    if (window.turnstile && turnstileWidget !== null) {
      try { window.turnstile.reset(turnstileWidget); } catch (_) {}
    }
  }
  function requireChallenge() {
    if (!config) return false;
    if (!config.challengeRequired) return true;
    if (!turnstileToken) {
      showError(codeStep.hidden ? emailError : codeError, t('challengeRequired'));
      return false;
    }
    return true;
  }
  async function fetchJson(path, options) {
    const deadline = Date.now() + 15_000;
    let controller = new AbortController();
    let timer;
    const expired = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('Request timed out'));
        controller.abort();
      }, 15_000);
    });
    const send = () => fetch(path, { ...options, signal: controller.signal });
    // The standalone login page can only retry the public config, before headers.
    async function getResponse() {
      if (path !== '/api/auth-config' || options.method !== 'GET' || navigator.onLine === false) {
        return send();
      }
      const timeout = new Error('Connection timed out');
      let firstTimer;
      const stalled = new Promise((_, reject) => {
        firstTimer = setTimeout(() => reject(timeout), 4000);
      });
      try {
        return await Promise.race([send(), stalled]);
      } catch (error) {
        if (!(error instanceof TypeError || error === timeout) || controller.signal.aborted ||
            navigator.onLine === false || Date.now() >= deadline) throw error;
        controller.abort();
        controller = new AbortController();
        return send();
      } finally {
        clearTimeout(firstTimer);
      }
    }
    try {
      const response = await Promise.race([getResponse(), expired]);
      const data = response.ok && response.status !== 204
        ? await Promise.race([response.json(), expired]) : null;
      return { response, data };
    } finally {
      clearTimeout(timer);
    }
  }
  async function postJson(path, body) {
    let response, data;
    try {
      ({ response, data } = await fetchJson(path, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body)
      }));
    } catch (_) {
      return { kind: 'network' };
    }
    if (response.ok) return { kind: 'ok', data };
    if (response.status === 403) return { kind: 'challenge' };
    if (response.status === 429) return { kind: 'rate', ms: retryAfterMs(response) };
    if (response.status === 503) return { kind: 'unavailable', ms: retryAfterMs(response) };
    if (response.status === 401 || response.status === 400) return { kind: 'invalid' };
    return { kind: 'failed', status: response.status };
  }

  async function requestCode(email) {
    clearError(emailError);
    if (!email) {
      showError(emailError, t('emailRequired'));
      emailInput.setAttribute('aria-invalid', 'true');
      emailInput.focus();
      return false;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      showError(emailError, t('emailInvalid'));
      emailInput.setAttribute('aria-invalid', 'true');
      emailInput.focus();
      return false;
    }
    emailInput.removeAttribute('aria-invalid');
    if (!requireChallenge()) return false;
    setBusy('request');
    const result = await postJson('/api/otp/request', {
      email,
      ...(config.registrationOpen ? { signupNotice: 'email-v1' } : {}),
      ...(turnstileToken ? { turnstileToken } : {})
    });
    resetTurnstile();
    if (result.kind === 'ok') {
      sentEmail.textContent = email;
      emailSection.hidden = true;
      codeStep.hidden = false;
      codeInput.value = '';
      clearError(codeError);
      codeStatus.textContent = '';
      startCooldown(60_000);
      setIdle();
      codeInput.focus();
      return true;
    }
    setIdle();
    if (result.kind === 'challenge') {
      showError(emailError, t('challengeFailed'));
    } else if (result.kind === 'rate') {
      showError(emailError, tf('rateLimited', { seconds: Math.ceil((result.ms || 60_000) / 1000) }));
      startCooldown(result.ms || 60_000);
    } else if (result.kind === 'unavailable') {
      showError(emailError, t('unavailable'));
    } else {
      showError(emailError, t('requestFailed'));
    }
    return false;
  }

  emailForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (busy) return;
    void requestCode(emailInput.value.trim());
  });

  codeForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    clearError(codeError);
    const code = codeInput.value.replace(/\D/g, '').slice(0, 8);
    codeInput.value = code;
    if (code.length !== 8) {
      showError(codeError, t('codeLength'));
      codeInput.setAttribute('aria-invalid', 'true');
      codeInput.focus();
      return;
    }
    codeInput.removeAttribute('aria-invalid');
    setBusy('verify');
    const result = await postJson('/api/otp/verify', {
      email: emailInput.value.trim(),
      ...(config.registrationOpen ? { signupNotice: 'email-v1' } : {}),
      otp: code
    });
    if (result.kind === 'ok') {
      // Full document navigation into the isolated app. No code or token
      // is ever placed in the URL.
      codeInput.value = '';
      resetTurnstile();
      // The reset is restricted to this tab, this owner and a successful
      // OTP verification. A URL parameter or an existing cookie cannot reset it.
      try {
        const recovery = sessionStorage.getItem('trippocket.pin.recovery');
        sessionStorage.removeItem('trippocket.pin.recovery');
        if (reason === 'pin' && recovery && result.data?.user?.id === recovery) {
          localStorage.removeItem('trippocket.pin.v1.' + recovery);
        }
      } catch (_) { /* Leave the device lock in place if storage failed. */ }
      location.replace('/');
      return;
    }
    setIdle();
    codeInput.value = '';
    codeInput.focus();
    if (result.kind === 'invalid') {
      showError(codeError, t('codeInvalid'));
    } else if (result.kind === 'rate') {
      showError(codeError, tf('rateLimited', { seconds: Math.ceil((result.ms || 60_000) / 1000) }));
      startCooldown(result.ms || 60_000);
    } else if (result.kind === 'unavailable') {
      showError(codeError, t('unavailable'));
    } else {
      showError(codeError, t('verifyFailed'));
    }
  });

  codeInput.addEventListener('input', () => {
    const digits = codeInput.value.replace(/\D/g, '').slice(0, 8);
    if (codeInput.value !== digits) codeInput.value = digits;
  });

  resendBtn.addEventListener('click', () => {
    if (busy || Date.now() < resendUntil) return;
    void requestCode(emailInput.value.trim());
  });

  changeEmailBtn.addEventListener('click', () => {
    codeStep.hidden = true;
    emailSection.hidden = false;
    codeInput.value = '';
    clearError(codeError);
    clearError(emailError);
    codeStatus.textContent = '';
    resetTurnstile();
    emailInput.focus();
  });

  async function loadTurnstile() {
    if (!config.challengeRequired) {
      requestBtn.disabled = false;
      return;
    }
    if (!config.siteKey) {
      showError(emailError, t('challengeConfig'));
      requestBtn.disabled = true;
      return;
    }
    emailStatus.textContent = t('turnstileLoading');
    try {
      await new Promise((resolve, reject) => {
        if (typeof window.turnstile?.render === 'function') return resolve();
        const script = document.createElement('script');
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.defer = true;
        script.onload = resolve;
        script.onerror = reject;
        document.head.appendChild(script);
      });
      turnstileWidget = window.turnstile.render(turnstileContainer, {
        sitekey: config.siteKey,
        action: config.action,
        size: emailForm.clientWidth < 300 ? 'compact' : 'flexible',
        callback: (token) => { turnstileToken = token; clearError(emailError); },
        'expired-callback': () => { turnstileToken = null; },
        'error-callback': () => {
          turnstileToken = null;
          showError(emailError, t('turnstileFailed'));
        }
      });
      emailStatus.textContent = '';
      requestBtn.disabled = false;
    } catch (_) {
      emailStatus.textContent = '';
      requestBtn.disabled = true;
      showError(emailError, t('turnstileFailed'));
    }
  }

  (async () => {
    try {
      const { response, data } = await fetchJson('/api/auth-config', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { accept: 'application/json' }
      });
      if (!response.ok || typeof data?.challengeRequired !== 'boolean') throw new Error('config');
      config = {
        testEnvironment: data.testEnvironment === true,
        registrationOpen: data.registrationOpen === true,
        challengeRequired: data.challengeRequired === true,
        siteKey: typeof data.siteKey === 'string' ? data.siteKey : null,
        action: typeof data.action === 'string' ? data.action : 'trippocket-otp'
      };
    } catch (_) {
      config = { challengeRequired: true, siteKey: null, action: 'trippocket-otp' };
    }
    if (config.testEnvironment) $('email-title').textContent = t('testTitle');
    if (config.registrationOpen) {
      $('signup-notice').textContent = t('signupNotice');
      $('signup-notice').hidden = false;
      document.querySelector('[data-i18n="codeSentTo"]').textContent = t('openCodeSentTo');
    } else {
      document.querySelector('[data-i18n="privacyHint"]').hidden = false;
    }
    await loadTurnstile();
  })();

  if (canInstall) emailInput.focus();
})();
