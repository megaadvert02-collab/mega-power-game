
// MEGA POWER - Dynamic Game Number Reservation API

async function verifyTelegram(initData, botToken) {
  if (!botToken) {
    throw new Error("Telegram bot token is not configured.");
  }

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");

  if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) {
    throw new Error("Invalid Telegram verification hash.");
  }

  params.delete("hash");

  const authDate = Number(params.get("auth_date"));
  const now = Math.floor(Date.now() / 1000);

  if (!authDate || now - authDate > 86400 || authDate > now + 60) {
    throw new Error("Telegram session expired. Reopen the app.");
  }

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const encoder = new TextEncoder();

  const secretKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode("WebAppData"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const secret = await crypto.subtle.sign(
    "HMAC",
    secretKey,
    encoder.encode(botToken)
  );

  const validationKey = await crypto.subtle.importKey(
    "raw",
    secret,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    validationKey,
    encoder.encode(dataCheckString)
  );

  const calculatedHash = [...new Uint8Array(signature)]
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");

  let difference = 0;

  for (let i = 0; i < 64; i++) {
    difference |=
      calculatedHash.charCodeAt(i) ^
      hash.toLowerCase().charCodeAt(i);
  }

  if (difference !== 0) {
    throw new Error("Telegram verification failed.");
  }

  let user;

  try {
    user = JSON.parse(params.get("user") || "null");
  } catch {
    throw new Error("Invalid Telegram user data.");
  }

  if (!Number.isSafeInteger(user?.id)) {
    throw new Error("Telegram user not found.");
  }

  return user;
}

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

    const user = await verifyTelegram(
      initData,
      env.TELEGRAM_BOT_TOKEN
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
