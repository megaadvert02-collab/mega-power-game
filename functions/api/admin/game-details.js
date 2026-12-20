
// MEGA POWER - Secure Admin Game Details API
// File: functions/api/admin/game-details.js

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

async function authenticateGameDetailsAdmin(request, env) {
  const admin = await authenticateAdminRequest(request, env);

  const canManageGames =
    admin.isPlatformOwner === true ||
    admin.permissions?.some(
      permission => permission.permission_key === "games.manage"
    );

  if (!canManageGames) {
    throw new Error("403: You do not have permission to manage games.");
  }

  return admin;
}

export async function onRequestGet({ request, env }) {
  try {
    const admin = await authenticateGameDetailsAdmin(request, env);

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

    // Platform owner can inspect any game.
    // Ordinary administrators can inspect only their own games.
    let gameQuery =
      "games" +
      "?id=eq." + encodeURIComponent(gameId);

    if (!admin.isPlatformOwner) {
      gameQuery +=
        "&admin_telegram_user_id=eq." +
        encodeURIComponent(admin.telegramUserId);
    }

    gameQuery +=
      "&select=id,name,total_numbers,group_size,entry_fee,currency,reservation_policy,status,created_at" +
      "&limit=1";

    const games = await supabaseRequest(env, gameQuery);

    if (!games || !games.length) {
      return json({
        success: false,
        error: "Game not found or you do not have permission to manage it."
      }, 404);
    }

    const game = games[0];

    // Load related records only after confirming game access.
    const encodedGameId = encodeURIComponent(gameId);

    const [slots, participants, payments] = await Promise.all([
      supabaseRequest(
        env,
        "number_slots" +
          "?game_id=eq." + encodedGameId +
          "&select=id,game_id,number,group_number,status,participant_id,reserved_at,created_at" +
          "&order=number.asc"
      ),

      supabaseRequest(
        env,
        "participants" +
          "?game_id=eq." + encodedGameId +
          "&select=id,game_id,telegram_user_id,full_name,created_at" +
          "&order=created_at.desc"
      ),

      supabaseRequest(
        env,
        "payments" +
          "?game_id=eq." + encodedGameId +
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
