const currencies = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'INR', 'JPY', 'SGD', 'IDR', 'VND'];
const quotes = currencies.filter(code => code !== 'EUR');
const rateUrl = 'https://api.frankfurter.dev/v2/rates?base=EUR&quotes=' + quotes.join(',');
const maxRateAge = 7 * 86400000;
let cached;
let pending;

async function loadRates() {
  const response = await fetch(rateUrl, {signal:AbortSignal.timeout(5000)});
  if (!response.ok) throw new Error('Exchange rate service unavailable.');
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error('Exchange rates are incomplete.');
  const rates = {EUR:1};
  const now = Date.now();
  let oldest = now;
  for (const {base, quote, rate, date} of rows) {
    const timestamp = Date.parse(date);
    if (base !== 'EUR' || !quotes.includes(quote) || !Number.isFinite(rate) || rate <= 0 ||
        !Number.isFinite(timestamp) || now - timestamp > maxRateAge) continue;
    rates[quote] = rate;
    oldest = Math.min(oldest, timestamp);
  }
  if (!quotes.every(code => Object.hasOwn(rates, code))) throw new Error('Exchange rates are incomplete or out of date.');
  cached = {rates, date:oldest, loadedAt:now};
  return rates;
}

async function exchangeRates() {
  if (cached && Date.now() - cached.loadedAt < 3600000) return cached.rates;
  pending ??= loadRates().finally(() => { pending = null; });
  try {
    return await pending;
  } catch {
    if (cached && Date.now() - cached.date <= maxRateAge) return cached.rates;
    throw new Error('Exchange rates are temporarily unavailable. Please try again.');
  }
}

module.exports = {currencies, exchangeRates};
