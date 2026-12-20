
// MEGA POWER - Admin Game Details API
// File: functions/api/admin/game-details.js

import {
  supabaseRequest,
  hashAdminSessionToken,
  getAdminSessionCookie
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

async function authenticateAdmin(request, env) {
  const token = getAdminSessionCookie(request);

  if (!token) {
    throw new Error("401: Admin login required.");
  }

  const tokenHash = await hashAdminSessionToken(env, token);

  const sessions = await supabaseRequest(
    env,
    "mega_power_admin_sessions" +
      "?token_hash=eq." + encodeURIComponent(tokenHash) +
      "&revoked_at=is.null" +
      "&expires_at=gt." + encodeURIComponent(new Date().toISOString()) +
      "&select=telegram_user_id" +
      "&limit=1"
  );

  if (!sessions || !sessions.length) {
    throw new Error("401: Admin session expired. Please log in again.");
  }

  const telegramId = sessions[0].telegram_user_id;

  const assignments = await supabaseRequest(
    env,
    "mega_power_admin_assignments" +
      "?telegram_user_id=eq." + encodeURIComponent(telegramId) +
      "&status=eq.active" +
      "&select=id" +
      "&limit=1"
  );

  if (!assignments || !assignments.length) {
    throw new Error("403: Active administrator access required.");
  }

  return telegramId;
}

export async function onRequestGet({ request, env }) {
  try {
    const adminTelegramId = await authenticateAdmin(request, env);
    const url = new URL(request.url);
    const gameId = url.searchParams.get("game_id");

    if (!gameId) {
      return json({
        success: false,
        error: "Missing game_id."
      }, 400);
    }

    // Validate UUID format.
    const uuidPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (!uuidPattern.test(gameId)) {
      return json({
        success: false,
        error: "Invalid game ID."
      }, 400);
    }

    // Only load a game owned by the logged-in administrator.
    const games = await supabaseRequest(
      env,
      "games" +
        "?id=eq." + encodeURIComponent(gameId) +
        "&admin_telegram_user_id=eq." +
        encodeURIComponent(adminTelegramId) +
        "&select=id,name,total_numbers,group_size,entry_fee,currency,reservation_policy,status,created_at" +
        "&limit=1"
    );

    if (!games || !games.length) {
      return json({
        success: false,
        error: "Game not found or you do not have permission to manage it."
      }, 404);
    }

    const game = games[0];

    // Load the selected game's number slots, participants and payments.
    const [slots, participants, payments] = await Promise.all([
      supabaseRequest(
        env,
        "number_slots" +
          "?game_id=eq." + encodeURIComponent(gameId) +
          "&select=id,game_id,number,group_number,status,participant_id,reserved_at,created_at" +
          "&order=number.asc"
      ),

      supabaseRequest(
        env,
        "participants" +
          "?game_id=eq." + encodeURIComponent(gameId) +
          "&select=id,game_id,telegram_user_id,full_name,created_at" +
          "&order=created_at.desc"
      ),

      supabaseRequest(
        env,
        "payments" +
          "?game_id=eq." + encodeURIComponent(gameId) +
          "&select=id,game_id,participant_id,amount,payment_method,transaction_reference,status,confirmed_at,created_at" +
          "&order=created_at.desc"
      )
    ]);

    return json({
      success: true,
      game,
      slots: slots || [],
      participants: participants || [],
      payments: payments || []
    });

  } catch (error) {
    const message = error.message || "Unable to load game details.";

    let status = 500;

    if (message.startsWith("401:")) status = 401;
    if (message.startsWith("403:")) status = 403;

    return json({
      success: false,
      error: message.replace(/^(401|403):\s*/, "")
    }, status);
  }
}
