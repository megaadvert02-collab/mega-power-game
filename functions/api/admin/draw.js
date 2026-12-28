import { notifyMegaPowerWinners } from "./_winner-notifications.js";
// MEGA POWER - Server-authoritative automatic and manual winner draw API.
import { authenticateAdminRequest, supabaseRequest } from "./_auth.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
  });
}

export async function onRequestPost({ request, env }) {
  try {
    const admin = await authenticateAdminRequest(request, env);
    const canManageGames = admin.isPlatformOwner === true ||
      admin.permissions?.some(p => p.permission_key === "games.manage");
    if (!canManageGames) {
      return json({ success: false, error: "You do not have permission to draw winners." }, 403);
    }

    const body = await request.json();
    const gameId = String(body?.game_id || "").trim();
    const mode = String(body?.mode || "").trim().toLowerCase();
    const action = String(body?.action || "").trim().toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(gameId)) {
      return json({ success: false, error: "A valid game ID is required." }, 400);
    }
    if (!["automatic", "manual"].includes(mode)) {
      return json({ success: false, error: "Choose Automatic or Manual Draw." }, 400);
    }

    const publishState = async (status, winners = [], rollStartedAt = null) => {
      await supabaseRequest(env, "mega_power_public_draw_states?on_conflict=game_id", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({
          game_id: gameId,
          mode,
          status,
          roll_started_at: rollStartedAt,
          roll_seed: Math.floor(Math.random() * 2147483647),
          winners,
          updated_at: new Date().toISOString()
        })
      });
    };

    if (action === "begin") {
      if (mode !== "manual") {
        return json({ success: false, error: "Only Manual Draw can begin a rolling phase." }, 400);
      }
      await publishState("rolling", [], new Date().toISOString());
      return json({ success: true, status: "rolling" });
    }
    if (action) {
      return json({ success: false, error: "Choose a valid draw action." }, 400);
    }

    if (mode === "automatic") {
      await publishState("rolling", [], new Date().toISOString());
    }

    let result;
    try {
      result = await supabaseRequest(env, "rpc/mega_power_draw_game_winners", {
        method: "POST",
        body: JSON.stringify({
          p_game_id: gameId,
          p_admin_telegram_user_id: admin.telegramUserId,
          p_draw_mode: mode
        })
      });
    } catch (drawError) {
      await publishState("idle", []);
      throw drawError;
    }

    if (!result?.success) {
      await publishState("idle", []);
      return json({ success: false, error: "The draw could not be completed." }, 400);
    }
    const rawWinners = result.draws || result.winners || [];
    const publicWinners = rawWinners.map(winner => ({
      place: winner.place,
      winning_number: winner.winning_number ?? winner.number,
      winner_name: winner.winner_name || "Player",
      prize_amount: winner.prize_amount || 0,
      draw_mode: mode
    }));
    let gameStatus = "";
    try {
      const games = await supabaseRequest(env,
        "games?id=eq." + encodeURIComponent(gameId) + "&select=status&limit=1");
      gameStatus = String(games?.[0]?.status || "").toLowerCase();
    } catch (_) {}
    await publishState(
      gameStatus === "completed" ? "completed" : "revealing",
      publicWinners,
      null
    );
    const winnerNotifications = await notifyMegaPowerWinners(env, gameId, rawWinners);
    return json({ success: true, ...result, winner_notifications: winnerNotifications });
  } catch (error) {
    const message = String(error.message || "Winner draw failed.");
    const status = message.startsWith("401:") ? 401 :
      message.startsWith("403:") ? 403 : 400;
    return json({ success: false, error: message.replace(/^(401|403):\s*/, "") }, status);
  }
}
