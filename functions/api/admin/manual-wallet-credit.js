// MEGA POWER - Manager Manual Verified Player Wallet Credit API
// Managers may credit players only in games they own. Platform Owner may
// perform the same operation across games. All credits are recorded in the
// wallet ledger and a dedicated audit table.

import {
  authenticateAdminRequest,
  supabaseRequest
} from "./_auth.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });
}

export async function onRequestPost({ request, env }) {
  try {
    const admin = await authenticateAdminRequest(request, env);

    const canManageGames =
      admin.isPlatformOwner === true ||
      admin.permissions?.some(
        permission => permission.permission_key === "games.manage"
      );

    if (!canManageGames) {
      return json({
        success: false,
        error: "You do not have permission to manage games."
      }, 403);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ success: false, error: "Invalid JSON request." }, 400);
    }

    const gameId = String(body.game_id || "");
    const playerId = String(body.player_telegram_user_id || "");
    const amount = Number(body.amount);
    const note = typeof body.note === "string" ? body.note.trim() : "";

    const uuidPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (!uuidPattern.test(gameId)) {
      return json({ success: false, error: "Invalid game ID." }, 400);
    }

    if (!/^[1-9]\d*$/.test(playerId) || !Number.isSafeInteger(Number(playerId))) {
      return json({ success: false, error: "Enter a valid player Telegram ID." }, 400);
    }

    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000000000) {
      return json({
        success: false,
        error: "Enter a whole ETB amount between 1 and 1,000,000,000."
      }, 400);
    }

    if (note.length > 250) {
      return json({ success: false, error: "Note must be 250 characters or fewer." }, 400);
    }

    const result = await supabaseRequest(
      env,
      "rpc/mega_power_admin_manual_verified_wallet_credit",
      {
        method: "POST",
        body: JSON.stringify({
          p_game_id: gameId,
          p_admin_telegram_user_id: admin.telegramUserId,
          p_player_telegram_user_id: playerId,
          p_amount: amount,
          p_note: note || null,
          p_is_platform_owner: admin.isPlatformOwner === true
        })
      }
    );

    const credit = Array.isArray(result) ? result[0] : result;

    if (!credit?.success) {
      throw new Error("Wallet credit was not confirmed by the database.");
    }

    return json({
      success: true,
      message: "Manual verified payment added. Player wallet credited successfully.",
      credit
    });

  } catch (error) {
    const message = String(error.message || "Could not credit player wallet.");
    const match = message.match(/^(401|403):/);
    const status = match ? Number(match[1]) : 400;

    return json({
      success: false,
      error: message.replace(/^(401|403):\\s*/, "")
    }, status);
  }
}
