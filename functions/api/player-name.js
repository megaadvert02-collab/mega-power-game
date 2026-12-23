
// MEGA POWER - Dynamic Player Display Name Update API
// Supports both MEGA POWER Telegram bots.
// Preserves existing player-name validation and database behavior.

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

    // Accept either configured Telegram bot.
    const user = await verifyMegaPowerTelegramUser(
      initData,
      env
    );

    const response = await fetch(
      `${supabaseUrl}/rest/v1/participants?game_id=eq.${encodeURIComponent(gameId)}&telegram_user_id=eq.${user.id}`,
      {
        method: "PATCH",
        headers: {
          apikey: supabaseKey,
          Authorization: `Bearer ${supabaseKey}`,
          "Content-Type": "application/json",
          Prefer: "return=representation"
        },
        body: JSON.stringify({
          full_name: playerName
        })
      }
    );

    const result = await response.json();

    if (!response.ok) {
      throw new Error(
        result?.message ||
        result?.details ||
        "Could not update your name."
      );
    }

    if (!Array.isArray(result) || result.length === 0) {
      return Response.json(
        {
          success: false,
          error: "You must participate in this game before editing your name."
        },
        { status: 404 }
      );
    }

    return Response.json({
      success: true,
      message: "Your display name has been updated.",
      displayName: playerName
    });

  } catch (error) {
    const message =
      error.message || "Unable to update display name.";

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
