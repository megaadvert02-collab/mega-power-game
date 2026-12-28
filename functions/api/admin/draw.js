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
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(gameId)) {
      return json({ success: false, error: "A valid game ID is required." }, 400);
    }
    if (!["automatic", "manual"].includes(mode)) {
      return json({ success: false, error: "Choose Automatic or Manual Draw." }, 400);
    }

    const result = await supabaseRequest(env, "rpc/mega_power_draw_game_winners", {
      method: "POST",
      body: JSON.stringify({
        p_game_id: gameId,
        p_admin_telegram_user_id: admin.telegramUserId,
        p_draw_mode: mode
      })
    });

    if (!result?.success) {
      return json({ success: false, error: "The draw could not be completed." }, 400);
    }
    const winnerNotifications = await notifyMegaPowerWinners(
      env,
      gameId,
      result.draws || result.winners || []
    );
    return json({ success: true, ...result, winner_notifications: winnerNotifications });
  } catch (error) {
    const message = String(error.message || "Winner draw failed.");
    const status = message.startsWith("401:") ? 401 :
      message.startsWith("403:") ? 403 : 400;
    return json({ success: false, error: message.replace(/^(401|403):\s*/, "") }, status);
  }
}
