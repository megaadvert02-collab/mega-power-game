
// MEGA POWER - Player Shared Wallet Balance API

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
    throw new Error("Telegram verification failed");
  }

  let user;

  try {
    user = JSON.parse(params.get("user") || "null");
  } catch {
    throw new Error("Invalid Telegram user data");
  }

  if (!Number.isSafeInteger(user?.id) || user.id <= 0) {
    throw new Error("Telegram user not found");
  }

  return user;
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error("Supabase configuration is missing");
    }

    if (!env.TELEGRAM_BOT_TOKEN) {
      throw new Error("Telegram bot token is not configured");
    }

    let body;

    try {
      body = await request.json();
    } catch {
      return Response.json(
        { success: false, error: "Invalid request body" },
        { status: 400 }
      );
    }

    const initData = body?.initData;

    if (typeof initData !== "string" || !initData.trim()) {
      return Response.json(
        { success: false, error: "Telegram authentication is required" },
        { status: 401 }
      );
    }

    const user = await verifyTelegram(
      initData,
      env.TELEGRAM_BOT_TOKEN
    );

    const key = env.SUPABASE_SERVICE_ROLE_KEY;

    const response = await fetch(
      `${env.SUPABASE_URL}/rest/v1/wallets?select=balance,currency&telegram_user_id=eq.${user.id}&currency=eq.ETB`,
      {
        method: "GET",
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          Accept: "application/json"
        }
      }
    );

    const responseText = await response.text();

    let data;

    try {
      data = responseText ? JSON.parse(responseText) : [];
    } catch {
      throw new Error("Supabase returned invalid JSON");
    }

    if (!response.ok) {
      throw new Error(
        data?.message ||
        data?.error ||
        "Could not retrieve wallet balance"
      );
    }

    const balance = data.length
      ? Number(data[0].balance)
      : 0;

    if (!Number.isSafeInteger(balance) || balance < 0) {
      throw new Error("Invalid wallet balance returned by database");
    }

    return Response.json(
      {
        success: true,
        balance,
        currency: "ETB"
      },
      {
        headers: {
          "Cache-Control": "no-store"
        }
      }
    );

  } catch (error) {
    return Response.json(
      {
        success: false,
        error: error.message || "Server error"
      },
      { status: 400 }
    );
  }
}
