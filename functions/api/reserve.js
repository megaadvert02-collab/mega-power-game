
// MEGA POWER - Player-Selected Name Number Reservation API

async function verifyTelegram(initData, botToken) {
  if (!botToken) {
    throw new Error("Telegram bot token is not configured");
  }

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");

  if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) {
    throw new Error("Invalid Telegram verification hash");
  }

  params.delete("hash");

  const authDate = Number(params.get("auth_date"));
  const now = Math.floor(Date.now() / 1000);

  if (
    !authDate ||
    now - authDate > 86400 ||
    authDate > now + 60
  ) {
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
    throw new Error("Telegram verification failed");
  }

  let user;

  try {
    user = JSON.parse(params.get("user") || "null");
  } catch {
    throw new Error("Invalid Telegram user data");
  }

  if (!Number.isSafeInteger(user?.id) || !user.first_name) {
    throw new Error("Telegram user not found");
  }

  return user;
}

export async function onRequestPost({ request, env }) {
  try {
    const supabaseUrl = env.SUPABASE_URL;
    const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !serviceKey) {
      throw new Error(
        "Missing Supabase URL or service role key in Cloudflare"
      );
    }

    const body = await request.json();

    const { initData, numbers, displayName } = body;

    if (!initData || !Array.isArray(numbers)) {
      return Response.json(
        { error: "Missing reservation information" },
        { status: 400 }
      );
    }

    // Require a name chosen by the player.
    if (
      typeof displayName !== "string" ||
      displayName.trim().length < 2 ||
      displayName.trim().length > 20
    ) {
      return Response.json(
        {
          error: "Please choose a short name between 2 and 20 characters."
        },
        { status: 400 }
      );
    }

    const playerName = displayName.trim();

    if (/[<>]/.test(playerName)) {
      return Response.json(
        { error: "Your short name contains invalid characters." },
        { status: 400 }
      );
    }

    if (
      numbers.length < 1 ||
      numbers.length > 50 ||
      numbers.some(
        n => !Number.isInteger(n) || n < 1 || n > 50
      ) ||
      new Set(numbers).size !== numbers.length
    ) {
      return Response.json(
        { error: "Invalid number selection" },
        { status: 400 }
      );
    }

    // Verify Telegram identity.
    // Telegram profile name is NOT used as the player's display name.
    const user = await verifyTelegram(
      initData,
      env.TELEGRAM_BOT_TOKEN
    );

    const response = await fetch(
      `${supabaseUrl}/rest/v1/rpc/reserve_numbers`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": serviceKey,
          "Authorization": `Bearer ${serviceKey}`
        },
        body: JSON.stringify({
          p_game_id: "cd20422e-5b57-40ab-a318-1c8738b3d76d",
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
      throw new Error("Unexpected response from Supabase");
    }

    if (!response.ok) {
      const message =
        result?.message ||
        result?.details ||
        result?.hint ||
        "Reservation failed";

      return Response.json(
        { error: message },
        { status: 400 }
      );
    }

    return Response.json({
      success: true,
      reservation_id: result,
      numbers,
      total: numbers.length * 20,
      player_name: playerName,
      message: "Numbers purchased successfully"
    });

  } catch (error) {
    return Response.json(
      { error: error.message || "Server error" },
      { status: 400 }
    );
  }
}
