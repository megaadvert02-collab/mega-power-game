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
    const user = await verifyMegaPowerTelegramUser(initData, env);
    const headers = {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY
    };
    const profileQuery = new URLSearchParams({
      select: "display_name,phone_number",
      telegram_user_id: "eq." + String(user.id),
      limit: "1"
    });
    const profileResponse = await fetch(
      env.SUPABASE_URL + "/rest/v1/mega_power_customer_profiles?" + profileQuery.toString(),
      { headers }
    );
    const profileRows = await profileResponse.json().catch(() => null);
    if (!profileResponse.ok) {
      throw new Error(profileRows?.message || "Could not load your saved customer profile.");
    }
    let profile = Array.isArray(profileRows) && profileRows.length ? profileRows[0] : null;

    // Pre-fill an older per-game name if this customer has not yet created a global profile.
    if (!profile) {
      const legacyQuery = new URLSearchParams({
        select: "full_name,phone_number",
        game_id: "eq." + gameId,
        telegram_user_id: "eq." + String(user.id),
        limit: "1"
      });
      const legacyResponse = await fetch(
        env.SUPABASE_URL + "/rest/v1/participants?" + legacyQuery.toString(),
        { headers }
      );
      const legacyRows = await legacyResponse.json().catch(() => null);
      if (!legacyResponse.ok) {
        throw new Error(legacyRows?.message || "Could not load your saved player name.");
      }
      if (Array.isArray(legacyRows) && legacyRows.length) {
        profile = {
          display_name: legacyRows[0].full_name || "",
          phone_number: legacyRows[0].phone_number || ""
        };
      }
    }

    return Response.json({
      success: true,
      exists: Boolean(profile?.display_name && profile?.phone_number),
      displayName: profile?.display_name || "",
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

    // Save one global profile so customers do not repeat registration for each game.
    const profileResponse = await fetch(
      `${supabaseUrl}/rest/v1/mega_power_customer_profiles?on_conflict=telegram_user_id`,
      {
        method: "POST",
        headers: {
          apikey: supabaseKey,
          Authorization: `Bearer ${supabaseKey}`,
          "Content-Type": "application/json",
          Prefer: "resolution=merge-duplicates,return=representation"
        },
        body: JSON.stringify({
          telegram_user_id: String(user.id),
          display_name: playerName,
          phone_number: normalizedPhone
        })
      }
    );
    const profileText = await profileResponse.text();
    let savedProfile = null;
    try {
      savedProfile = profileText ? JSON.parse(profileText) : null;
    } catch {
      throw new Error("Unexpected response while saving your customer profile.");
    }
    if (!profileResponse.ok || !Array.isArray(savedProfile) || !savedProfile.length) {
      throw new Error(
        savedProfile?.message ||
        savedProfile?.details ||
        "Could not save your customer profile."
      );
    }

    // Keep every existing game participant row in sync with the customer's chosen name.
    const participantUpdate = await fetch(
      `${supabaseUrl}/rest/v1/participants?telegram_user_id=eq.${encodeURIComponent(String(user.id))}`,
      {
        method: "PATCH",
        headers: {
          apikey: supabaseKey,
          Authorization: `Bearer ${supabaseKey}`,
          "Content-Type": "application/json",
          Prefer: "return=minimal"
        },
        body: JSON.stringify({
          full_name: playerName,
          phone_number: normalizedPhone
        })
      }
    );
    if (!participantUpdate.ok) {
      const updateError = await participantUpdate.json().catch(() => null);
      throw new Error(updateError?.message || "Profile saved, but existing game names could not be synchronized.");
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
