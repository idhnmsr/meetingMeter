const currencies = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'INR', 'JPY', 'SGD'];
const rateUrl = 'https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD,GBP,CAD,AUD,INR,JPY,SGD';
const maxRateAge = 7 * 86400000;
let cached;
let pending;

async function loadRates() {
  const response = await fetch(rateUrl, {signal:AbortSignal.timeout(5000)});
  if (!response.ok) throw new Error('Exchange rate service unavailable.');
  const data = await response.json();
  const date = Date.parse(data.date);
  if (data.base !== 'EUR' || !Number.isFinite(date) || Date.now() - date > maxRateAge) {
    throw new Error('Exchange rates are out of date.');
  }
  const rates = {EUR:1, ...data.rates};
  if (rates.EUR !== 1 || !currencies.every(code => Number.isFinite(rates[code]) && rates[code] > 0)) {
    throw new Error('Exchange rates are incomplete.');
  }
  cached = {rates, date, loadedAt:Date.now()};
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
