
// MEGA POWER - Player Shared Wallet Balance API
// Uses the dedicated MEGA POWER Telegram bot token.

async function verifyTelegram(initData, botToken) {
  if (!botToken) {
    throw new Error("MEGA_POWER_ADMIN_BOT_TOKEN is not configured.");
  }

  const params = new URLSearchParams(initData);
  const receivedHash = params.get("hash");

  if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash)) {
    throw new Error("Invalid Telegram authentication data.");
  }

  const authDate = Number(params.get("auth_date"));
  const now = Math.floor(Date.now() / 1000);

  if (!authDate || now - authDate > 86400 || authDate > now + 60) {
    throw new Error("Telegram session expired. Reopen the Mini App.");
  }

  params.delete("hash");

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const encoder = new TextEncoder();

  // Correct Telegram Web App HMAC derivation.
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

  let difference = 0;

  for (let i = 0; i < 64; i++) {
    difference |=
      calculatedHash.charCodeAt(i) ^
      receivedHash.toLowerCase().charCodeAt(i);
  }

  if (difference !== 0) {
    throw new Error("Telegram authentication failed.");
  }

  let user;

  try {
    user = JSON.parse(params.get("user") || "null");
  } catch {
    throw new Error("Invalid Telegram user data.");
  }

  if (!Number.isSafeInteger(user?.id) || user.id <= 0) {
    throw new Error("Telegram user not found.");
  }

  return user;
}

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json();
    const initData = body.initData;

    if (!initData || typeof initData !== "string") {
      return Response.json(
        {
          success: false,
          error: "Telegram authentication data is required."
        },
        { status: 400 }
      );
    }

    const supabaseUrl = env.SUPABASE_URL;
    const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
    const botToken = env.MEGA_POWER_ADMIN_BOT_TOKEN;

    if (!supabaseUrl || !supabaseKey || !botToken) {
      throw new Error("Server configuration is missing.");
    }

    const user = await verifyTelegram(initData, botToken);

    const walletUrl =
      `${supabaseUrl}/rest/v1/wallets` +
      `?select=balance,currency` +
      `&telegram_user_id=eq.${user.id}` +
      `&currency=eq.ETB`;

    const response = await fetch(walletUrl, {
      method: "GET",
      headers: {
        apikey: supabaseKey,
        Authorization: `Bearer ${supabaseKey}`,
        "Content-Type": "application/json"
      }
    });

    const result = await response.json();

    if (!response.ok) {
      throw new Error(
        result?.message ||
        result?.details ||
        "Could not load wallet balance."
      );
    }

    if (!Array.isArray(result) || result.length === 0) {
      return Response.json(
        {
          success: true,
          balance: 0,
          currency: "ETB"
        },
        {
          headers: {
            "Cache-Control": "no-store"
          }
        }
      );
    }

    return Response.json(
      {
        success: true,
        balance: Number(result[0].balance) || 0,
        currency: result[0].currency || "ETB"
      },
      {
        headers: {
          "Cache-Control": "no-store"
        }
      }
    );

  } catch (error) {
    const message = error.message || "Unable to load wallet balance.";

    return Response.json(
      {
        success: false,
        error: message
      },
      {
        status:
          message.includes("Telegram authentication") ||
          message.includes("Telegram session") ? 401 : 500,
        headers: {
          "Cache-Control": "no-store"
        }
      }
    );
  }
}
