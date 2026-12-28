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
    let winnerDetails = winner || {};
    let telegramId = String(
      winnerDetails.player_telegram_user_id ||
      winnerDetails.telegram_user_id ||
      winnerDetails.winner_telegram_user_id ||
      ""
    ).trim();

    // The live-draw RPC intentionally returns a compact winner object;
    // retrieve the persisted Telegram ID from the authoritative draw row.
    if (!telegramId && env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
      try {
        const winnerQuery = new URLSearchParams({
          game_id: "eq." + gameId,
          select: "player_telegram_user_id,winner_name,winning_number,place,prize_amount",
          limit: "1"
        });
        if (winnerDetails.place != null) winnerQuery.set("place", "eq." + winnerDetails.place);
        else if (winnerDetails.winning_number != null) winnerQuery.set("winning_number", "eq." + winnerDetails.winning_number);
        const lookup = await fetch(
          String(env.SUPABASE_URL).replace(/\\/$/, "") + "/rest/v1/mega_power_game_draw_results?" + winnerQuery,
          { headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY, Accept: "application/json" } }
        );
        if (lookup.ok) {
          const rows = await lookup.json();
          if (rows?.[0]) winnerDetails = { ...rows[0], ...winnerDetails };
          telegramId = String(winnerDetails.player_telegram_user_id || "").trim();
        }
      } catch {}
    }
    if (!/^[1-9]\d{0,19}$/.test(telegramId)) {
      skipped++;
      continue;
    }

    const name = String(winnerDetails.winner_name || winnerDetails.full_name || winnerDetails.player_name || "Player").slice(0, 80);
    const place = Number(winnerDetails.place || winnerDetails.winner_place || 0);
    const number = winnerDetails.winning_number ?? winnerDetails.number ?? "—";
    const prize = Number(winnerDetails.prize_amount || 0);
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
