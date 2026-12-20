
// MEGA POWER - Player Display Name Update API

async function verifyTelegram(initData, botToken) {
  const params = new URLSearchParams(initData);
  const receivedHash = params.get("hash");
  const authDate = Number(params.get("auth_date"));

  if (!receivedHash || !authDate) {
    throw new Error("Invalid Telegram authentication data.");
  }

  const now = Math.floor(Date.now() / 1000);

  if (now - authDate > 86400 || authDate > now + 60) {
    throw new Error("Telegram session expired. Reopen the Mini App.");
  }

  params.delete("hash");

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

  const verificationKey = await crypto.subtle.importKey(
    "raw",
    secret,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    verificationKey,
    encoder.encode(dataCheckString)
  );

  const calculatedHash = [...new Uint8Array(signature)]
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");

  if (calculatedHash !== receivedHash) {
    throw new Error("Telegram authentication failed.");
  }

  const user = JSON.parse(params.get("user") || "{}");

  if (!user.id) {
    throw new Error("Telegram user not found.");
  }

  return user;
}

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json();
    const { initData, displayName } = body;

    if (!initData || typeof initData !== "string") {
      return Response.json(
        { success: false, error: "Telegram authentication is required." },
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

    if (playerName.length < 2 || playerName.length > 20) {
      return Response.json(
        { success: false, error: "Name must contain 2–20 characters." },
        { status: 400 }
      );
    }

    if (/[<>]/.test(playerName)) {
      return Response.json(
        { success: false, error: "Invalid characters in display name." },
        { status: 400 }
      );
    }

    if (!env.TELEGRAM_BOT_TOKEN) {
      throw new Error("Telegram bot configuration is missing.");
    }

    const user = await verifyTelegram(
      initData,
      env.TELEGRAM_BOT_TOKEN
    );

    const supabaseUrl = env.SUPABASE_URL;
    const supabaseKey =
      env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_KEY;

    if (!supabaseUrl || !supabaseKey) {
      throw new Error("Database configuration is missing.");
    }

    const gameId = "cd20422e-5b57-40ab-a318-1c8738b3d76d";

    const response = await fetch(
      `${supabaseUrl}/rest/v1/participants?game_id=eq.${gameId}&telegram_user_id=eq.${user.id}`,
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
        result.message || result.details || "Could not update your name."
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
    return Response.json(
      {
        success: false,
        error: error.message || "Unable to update display name."
      },
      { status: 400 }
    );
  }
}
