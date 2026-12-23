// MEGA POWER - Player Display Name Create / Update API
// Supports both configured MEGA POWER Telegram bots.
// Creates a participant profile before the first reservation, or updates
// the existing participant name without reserving numbers or charging a wallet.

import {
  verifyMegaPowerTelegramUser
} from "../_lib/mega-power-telegram-auth.js";

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json();
    const { initData, displayName } = body;
    const gameId = body.game_id || body.gameId;

    if (!initData || typeof initData !== "string" || !gameId) {
      return Response.json(
        {
          success: false,
          error: "Telegram authentication and game ID are required."
        },
        { status: 400 }
      );
    }

    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(gameId)
    ) {
      return Response.json(
        { success: false, error: "Invalid game ID." },
        { status: 400 }
      );
    }

    if (typeof displayName !== "string") {
      return Response.json(
        { success: false, error: "Enter a valid display name." },
        { status: 400 }
      );
    }

    const playerName = displayName.trim();

    if (
      playerName.length < 2 ||
      playerName.length > 20 ||
      /[<>]/.test(playerName)
    ) {
      return Response.json(
        {
          success: false,
          error: "Name must contain 2–20 valid characters."
        },
        { status: 400 }
      );
    }

    const supabaseUrl = env.SUPABASE_URL;
    const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !supabaseKey) {
      throw new Error("Server configuration is missing.");
    }

    // Authenticate the player using either configured Telegram bot.
    const user = await verifyMegaPowerTelegramUser(initData, env);

    // Upsert the participant profile by its existing unique identity:
    // (game_id, telegram_user_id). This does not reserve numbers or charge
    // the player's wallet. A later reserve_numbers call reuses this row.
    const response = await fetch(
      `${supabaseUrl}/rest/v1/participants?on_conflict=game_id,telegram_user_id`,
      {
        method: "POST",
        headers: {
          apikey: supabaseKey,
          Authorization: `Bearer ${supabaseKey}`,
          "Content-Type": "application/json",
          Prefer: "resolution=merge-duplicates,return=representation"
        },
        body: JSON.stringify({
          game_id: gameId,
          telegram_user_id: String(user.id),
          full_name: playerName
        })
      }
    );

    const responseText = await response.text();
    let result = null;

    try {
      result = responseText ? JSON.parse(responseText) : null;
    } catch {
      throw new Error("Unexpected response from Supabase.");
    }

    if (!response.ok) {
      throw new Error(
        result?.message ||
        result?.details ||
        result?.hint ||
        "Could not save your player name."
      );
    }

    if (!Array.isArray(result) || result.length === 0) {
      throw new Error("Your player name could not be saved. Please try again.");
    }

    return Response.json({
      success: true,
      message: "Your player name has been saved.",
      displayName: playerName,
      participant_id: result[0].id
    });

  } catch (error) {
    const message = error.message || "Unable to save your player name.";

    const isAuthError =
      message.includes("Telegram") ||
      message.includes("authentication") ||
      message.includes("Authentication");

    return Response.json(
      {
        success: false,
        error: message
      },
      {
        status: isAuthError ? 401 : 500
      }
    );
  }
}
