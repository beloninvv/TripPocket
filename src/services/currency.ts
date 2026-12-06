import {
  listTripTransactions,
  updateTransaction,
} from '../repositories/transactionsRepo';
import { getRate, lastRatesUpdate, upsertRates } from '../repositories/ratesRepo';
import { assertWriteIdentity, captureWriteIdentity } from './accountGuard';
import { AccountIdentityMismatchError } from '../sync/identity';

/**
 * Сервис валют: тянет курсы с бесплатного API (без ключа), кэширует в SQLite,
 * конвертирует суммы в базовую валюту поездки. Офлайн — берёт последний кэш.
 *
 * Соглашение о хранении: rate = сколько `base` за 1 единицу `currency`.
 *   amount_base = amount * rate
 */

const API = 'https://open.er-api.com/v6/latest';
const STALE_MS = 12 * 60 * 60 * 1000; // 12 часов

type ApiResponse = {
  result: string;
  base_code: string;
  rates: Record<string, number>; // 1 base = rates[X] единиц X
};

/**
 * Загружает курсы для базовой валюты и кладёт в кэш (инвертируя под наше
 * соглашение currency→base). Возвращает true при успехе.
 */
export async function fetchAndCacheRates(base: string): Promise<boolean> {
  // A background refresh must never write rates into a different account after
  // a logout/switch, and must never hold a save open indefinitely. In a
  // browser that already reports itself offline, skip the request entirely.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  const identity = captureWriteIdentity();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6_000);
  try {
    const res = await fetch(`${API}/${base}`, { signal: controller.signal });
    if (!res.ok) return false;
    const data = (await res.json()) as ApiResponse;
    if (data.result !== 'success' || !data.rates) return false;

    // API: 1 base = rates[cur] cur  →  нам нужно base за 1 cur = 1 / rates[cur]
    const inverted: Record<string, number> = {};
    for (const [cur, rate] of Object.entries(data.rates)) {
      if (rate > 0) inverted[cur] = 1 / rate;
    }
    assertWriteIdentity(identity);
    await upsertRates(base, inverted);
    return true;
  } catch (error) {
    if (error instanceof AccountIdentityMismatchError) return false;
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

/** Обновляет курсы, только если кэш устарел (или его нет). */
export async function ensureRatesFresh(base: string): Promise<void> {
  const last = await lastRatesUpdate(base);
  if (last == null || Date.now() - last > STALE_MS) {
    await fetchAndCacheRates(base);
  }
}

export type Conversion = {
  amountBase: number | null; // null, если курс неизвестен (офлайн, нет кэша)
  rate: number | null;
};

/**
 * Пересчитывает сумму из `currency` в `base`. Берёт курс из кэша; если его нет —
 * пробует один раз дозагрузить. Никогда не бросает.
 */
export async function convertToBase(
  amount: number,
  currency: string,
  base: string
): Promise<Conversion> {
  if (currency === base) return { amountBase: amount, rate: 1 };

  let row = await getRate(base, currency);
  if (!row) {
    await fetchAndCacheRates(base);
    row = await getRate(base, currency);
  }
  if (!row) return { amountBase: null, rate: null };

  return { amountBase: amount * row.rate, rate: row.rate };
}

/**
 * Пересчитывает amount_base всех записей поездки в новую базовую валюту —
 * нужно при смене base_currency у поездки. Учитывает ручные курсы.
 */
export async function reconvertTripExpenses(tripId: string, base: string): Promise<void> {
  const identity = captureWriteIdentity();
  await ensureRatesFresh(base);
  const txs = await listTripTransactions(tripId);
  for (const tx of txs) {
    const { amountBase, rate } = await convertToBase(tx.amount, tx.currency, base);
    assertWriteIdentity(identity);
    await updateTransaction(tx.id, { amountBase, rateUsed: rate });
  }
}
