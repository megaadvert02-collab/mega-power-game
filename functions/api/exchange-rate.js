// MEGA_POWER: Public customer display rate from the National Bank of Ethiopia.
// This is an indicative reference rate, not a payment or settlement rate.

function findUsdRate(value, seen = new Set()) {
  if (!value || typeof value !== "object" || seen.has(value)) return null;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findUsdRate(item, seen);
      if (found) return found;
    }
    return null;
  }
  const code = String(
    value.currency_code || value.currencyCode || value.CurrencyCode ||
    value.code || value.currency?.CurrencyCode || value.currency?.code || ""
  ).toUpperCase();
  if (code === "USD") {
    const rate = Number(
      value.weighted_average ?? value.weightedAverage ??
      value.weighted_average_rate ?? value.weightedAverageRate ??
      value.WeightedAverage ?? value.indicative_rate ?? value.indicativeRate ??
      value.rate ?? value.mid
    );
    if (Number.isFinite(rate) && rate > 0) return rate;
  }
  for (const child of Object.values(value)) {
    const found = findUsdRate(child, seen);
    if (found) return found;
  }
  return null;
}

export async function onRequestGet() {
  try {
    const now = new Date();
    const dateFormatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Addis_Ababa",
      year: "numeric", month: "2-digit", day: "2-digit"
    });
    const today = dateFormatter.format(now);
    const [year, month, day] = today.split("-").map(Number);
    const addDays = (date, offset) => {
      const d = new Date(Date.UTC(date[0], date[1] - 1, date[2] + offset));
      return d.toISOString().slice(0, 10);
    };

    // NBE publishes indicative rates on business days. Search back for the
    // most recent published date so weekends/holidays keep displaying a dated rate.
    for (let offset = 0; offset <= 7; offset++) {
      const rateDate = addDays([year, month, day], -offset);
      const response = await fetch(
        "https://api.nbe.gov.et/api/filter-exchange-rates?date=" + rateDate,
        { headers: { Accept: "application/json" }, cf: { cacheTtl: 1800 } }
      );
      if (!response.ok) continue;
      const data = await response.json().catch(() => null);
      const rate = findUsdRate(data);
      if (rate) {
        return Response.json(
          { success: true, currency: "USD", base: "ETB", etb_per_usd: rate,
            rate_date: rateDate, source: "National Bank of Ethiopia — indicative daily rate" },
          { headers: { "Cache-Control": "public, max-age=1800, s-maxage=1800" } }
        );
      }
    }
    return Response.json(
      { success: false, error: "The latest NBE USD reference rate is temporarily unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return Response.json(
      { success: false, error: "Could not retrieve the current USD/ETB reference rate." },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }
}
