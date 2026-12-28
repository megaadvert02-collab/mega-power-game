
// MEGA POWER - Dynamic Game Number Reservation API
// Supports both MEGA POWER Telegram bots.
// Preserves existing reservation and wallet deduction logic.

import {
  verifyMegaPowerTelegramUser
} from "../_lib/mega-power-telegram-auth.js";

export async function onRequestPost({ request, env }) {
  try {
    const supabaseUrl = env.SUPABASE_URL;
    const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !serviceKey) {
      throw new Error("Supabase configuration is missing.");
    }

    const body = await request.json();

    const { initData, numbers, displayName } = body;
    const gameId = body.game_id || body.gameId;

    if (!initData || !Array.isArray(numbers) || !gameId) {
      return Response.json(
        { success: false, error: "Missing reservation information." },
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

    if (
      typeof displayName !== "string" ||
      displayName.trim().length < 2 ||
      displayName.trim().length > 20 ||
      /[<>]/.test(displayName)
    ) {
      return Response.json(
        {
          success: false,
          error: "Choose a valid short name between 2 and 20 characters."
        },
        { status: 400 }
      );
    }

    const playerName = displayName.trim();

    // Authenticate using either configured Telegram bot.
    const user = await verifyMegaPowerTelegramUser(
      initData,
      env
    );

    const headers = {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`
    };

    // Load authoritative game settings from the database.
    const gameResponse = await fetch(
      `${supabaseUrl}/rest/v1/games?select=id,total_numbers,entry_fee,status&id=eq.${gameId}&limit=1`,
      { headers }
    );

    const games = await gameResponse.json();

    if (!gameResponse.ok) {
      throw new Error(games?.message || "Could not load game.");
    }

    if (!Array.isArray(games) || games.length === 0) {
      return Response.json(
        { success: false, error: "Game not found." },
        { status: 404 }
      );
    }

    const game = games[0];
    const capacity = Number(game.total_numbers);
    const entryFee = Number(game.entry_fee);

    if (game.status !== "open") {
      return Response.json(
        { success: false, error: "This game is not open for reservations." },
        { status: 400 }
      );
    }

    if (
      !Number.isSafeInteger(capacity) ||
      capacity < 1 ||
      !Number.isSafeInteger(entryFee) ||
      entryFee < 1
    ) {
      throw new Error("Game settings are invalid.");
    }

    if (
      numbers.length < 1 ||
      numbers.length > capacity ||
      numbers.some(
        n => !Number.isInteger(n) || n < 1 || n > capacity
      ) ||
      new Set(numbers).size !== numbers.length
    ) {
      return Response.json(
        { success: false, error: "Invalid number selection." },
        { status: 400 }
      );
    }

    // The database reservation function performs the actual wallet
    // deduction and number reservation transaction.
    const response = await fetch(
      `${supabaseUrl}/rest/v1/rpc/reserve_numbers`,
      {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          p_game_id: gameId,
          p_telegram_user_id: String(user.id),
          p_full_name: playerName,
          p_numbers: numbers
        })
      }
    );

    const responseText = await response.text();

    let result;

    try {
      result = responseText ? JSON.parse(responseText) : null;
    } catch {
      throw new Error("Unexpected response from Supabase.");
    }

    if (!response.ok) {
      return Response.json(
        {
          success: false,
          error:
            result?.message ||
            result?.details ||
            result?.hint ||
            "Reservation failed."
        },
        { status: 400 }
      );
    }

    // Copy the verified global customer phone number to this game's participant record.
    const customerProfileQuery = new URLSearchParams({
      select: "phone_number,display_name",
      telegram_user_id: "eq." + String(user.id),
      limit: "1"
    });
    const customerProfileResponse = await fetch(
      `${supabaseUrl}/rest/v1/mega_power_customer_profiles?${customerProfileQuery}`,
      { headers }
    );
    const customerProfiles = await customerProfileResponse.json().catch(() => null);
    if (customerProfileResponse.ok && Array.isArray(customerProfiles) && customerProfiles.length) {
      const participantParams = new URLSearchParams({
        game_id: "eq." + gameId,
        telegram_user_id: "eq." + String(user.id)
      });
      await fetch(`${supabaseUrl}/rest/v1/participants?${participantParams}`, {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json", Prefer: "return=minimal" },
        body: JSON.stringify({
          full_name: customerProfiles[0].display_name,
          phone_number: customerProfiles[0].phone_number
        })
      });
    }

    // Save only the username from Telegram's verified initData user object.
    const telegramUsername = typeof user.username === "string"
      ? user.username.replace(/^@/, "").trim()
      : "";
    if (/^[A-Za-z0-9_]{5,32}$/.test(telegramUsername)) {
      const participantParams = new URLSearchParams({
        game_id: "eq." + gameId,
        telegram_user_id: "eq." + String(user.id)
      });
      await fetch(`${supabaseUrl}/rest/v1/participants?${participantParams}`, {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json", Prefer: "return=minimal" },
        body: JSON.stringify({ telegram_username: telegramUsername })
      });
    }

    return Response.json({
      success: true,
      reservation_id: result,
      numbers,
      total: numbers.length * entryFee,
      player_name: playerName,
      message: "Numbers reserved successfully."
    });

  } catch (error) {
    return Response.json(
      {
        success: false,
        error: error.message || "Reservation failed."
      },
      { status: 500 }
    );
  }
}
