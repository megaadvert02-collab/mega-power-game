// MEGA POWER - Player Display Name Create / Update API
// Supports both configured MEGA POWER Telegram bots.
// Creates a participant profile before the first reservation, or updates
// the existing participant name without reserving numbers or charging a wallet.

import {
  verifyMegaPowerTelegramUser
} from "../_lib/mega-power-telegram-auth.js";

// MEGA_POWER: Load the returning player's saved display name for this game.
export async function onRequestGet({ request, env }) {
  try {
    const url = new URL(request.url);
    const gameId = url.searchParams.get("game_id");
    const initData = request.headers.get("X-Telegram-Init-Data") || "";

    if (!initData || !gameId) {
      return Response.json(
        { success: false, error: "Telegram authentication and game ID are required." },
        { status: 400 }
      );
    }

    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(gameId)) {
      return Response.json({ success: false, error: "Invalid game ID." }, { status: 400 });
    }

    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error("Server configuration is missing.");
    }

    const user = await verifyMegaPowerTelegramUser(initData, env);
    const query = new URLSearchParams({
      select: "id,full_name,phone_number",
      game_id: "eq." + gameId,
      telegram_user_id: "eq." + String(user.id),
      limit: "1"
    });

    const response = await fetch(
      env.SUPABASE_URL + "/rest/v1/participants?" + query.toString(),
      {
        method: "GET",
        headers: {
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
          Authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY
        }
      }
    );

    const responseText = await response.text();
    let rows = [];
    try {
      rows = responseText ? JSON.parse(responseText) : [];
    } catch {
      throw new Error("Unexpected response from Supabase.");
    }

    if (!response.ok) {
      throw new Error(rows?.message || rows?.details || "Could not load your saved player profile.");
    }

    const profile = Array.isArray(rows) && rows.length ? rows[0] : null;
    return Response.json({
      success: true,
      exists: Boolean(profile),
      displayName: profile?.full_name || "",
      phoneNumber: profile?.phone_number || ""
    });
  } catch (error) {
    const message = error.message || "Unable to load your player profile.";
    const isAuthError = message.includes("Telegram") || message.includes("authentication") || message.includes("Authentication");
    return Response.json(
      { success: false, error: message },
      { status: isAuthError ? 401 : 500 }
    );
  }
}

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json();
    const { initData, displayName, phoneNumber } = body;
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
    const normalizedPhone = typeof phoneNumber === "string"
      ? phoneNumber.replace(/[\s()\-]/g, "")
      : "";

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

    if (!/^\+?[0-9]{7,15}$/.test(normalizedPhone)) {
      return Response.json(
        { success: false, error: "Enter a valid phone number with country code." },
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
          full_name: playerName,
          phone_number: normalizedPhone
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
      phoneNumber: normalizedPhone,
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
