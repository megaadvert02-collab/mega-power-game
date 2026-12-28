// MEGA POWER - Telegram bot winner notification helper.
// Sends each confirmed winner a private message through the MEGA POWER bot.
export async function notifyMegaPowerWinners(env, gameId, winners) {
  const token = String(env.TELEGRAM_BOT_TOKEN || "").trim();
  const list = Array.isArray(winners) ? winners : (winners ? [winners] : []);
  if (!list.length) return { attempted: 0, sent: 0, skipped: 0, reason: "No winner records were returned." };
  if (!token) return { attempted: list.length, sent: 0, skipped: list.length, reason: "TELEGRAM_BOT_TOKEN is not configured." };

  let gameName = "MEGA POWER";
  try {
    const response = await fetch(
      String(env.SUPABASE_URL).replace(/\/$/, "") +
      "/rest/v1/games?id=eq." + encodeURIComponent(gameId) +
      "&select=name&limit=1",
      {
        headers: {
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
          Authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY,
          Accept: "application/json"
        }
      }
    );
    if (response.ok) {
      const rows = await response.json();
      gameName = rows?.[0]?.name || gameName;
    }
  } catch {}

  let sent = 0;
  let skipped = 0;
  for (const winner of list) {
    const telegramId = String(
      winner.player_telegram_user_id ||
      winner.telegram_user_id ||
      winner.winner_telegram_user_id ||
      ""
    ).trim();
    if (!/^[1-9]\d{0,19}$/.test(telegramId)) {
      skipped++;
      continue;
    }

    const name = String(winner.winner_name || winner.full_name || winner.player_name || "Player").slice(0, 80);
    const place = Number(winner.place || winner.winner_place || 0);
    const number = winner.winning_number ?? winner.number ?? "—";
    const prize = Number(winner.prize_amount || 0);
    const message =
      "🏆 Congratulations, " + name + "!\n\n" +
      "You are an official winner in " + gameName + ".\n" +
      (place > 0 ? "Winner position: " + place + "\n" : "") +
      "Winning number: #" + number + "\n" +
      "Prize: " + prize.toLocaleString("en-US") + " ETB\n\n" +
      "Thank you for playing MEGA POWER!";

    try {
      const response = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: telegramId, text: message })
      });
      const data = await response.json().catch(() => null);
      if (response.ok && data?.ok) sent++;
      else skipped++;
    } catch {
      skipped++;
    }
  }

  return { attempted: list.length, sent, skipped };
}
