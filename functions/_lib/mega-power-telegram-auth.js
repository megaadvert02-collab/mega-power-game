
// MEGA POWER - Shared Telegram Mini App Authentication
// Supports both the original MEGA POWER bot and the Admin bot.
// Never returns or exposes either bot token.

function toHex(buffer) {
  return [...new Uint8Array(buffer)]
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function calculateTelegramHash(dataCheckString, botToken) {
  const encoder = new TextEncoder();

  // Telegram Web App secret key:
  // HMAC-SHA256(key = "WebAppData", data = botToken)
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

  // Calculate the final HMAC using the derived secret.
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

  return toHex(signature);
}

function hashesMatch(calculatedHash, receivedHash) {
  if (
    typeof calculatedHash !== "string" ||
    typeof receivedHash !== "string" ||
    calculatedHash.length !== 64 ||
    receivedHash.length !== 64
  ) {
    return false;
  }

  let difference = 0;

  for (let i = 0; i < 64; i++) {
    difference |=
      calculatedHash.charCodeAt(i) ^
      receivedHash.toLowerCase().charCodeAt(i);
  }

  return difference === 0;
}

export async function verifyMegaPowerTelegramUser(initData, env) {
  if (typeof initData !== "string" || !initData.trim()) {
    throw new Error("Telegram authentication data is required.");
  }

  const originalBotToken = String(
    env.TELEGRAM_BOT_TOKEN || ""
  ).trim();

  const adminBotToken = String(
    env.MEGA_POWER_ADMIN_BOT_TOKEN || ""
  ).trim();

  const botTokens = [
    originalBotToken,
    adminBotToken
  ].filter((token, index, list) =>
    token && list.indexOf(token) === index
  );

  if (botTokens.length === 0) {
    throw new Error("Telegram bot tokens are not configured.");
  }

  const params = new URLSearchParams(initData);
  const receivedHash = params.get("hash");

  if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash)) {
    throw new Error("Invalid Telegram authentication data.");
  }

  const authDate = Number(params.get("auth_date"));
  const now = Math.floor(Date.now() / 1000);

  if (
    !Number.isSafeInteger(authDate) ||
    authDate <= 0 ||
    now - authDate > 86400 ||
    authDate > now + 60
  ) {
    throw new Error("Telegram session expired. Reopen the Mini App.");
  }

  // Telegram requires every field except "hash" to be included
  // in the alphabetically sorted data-check string.
  params.delete("hash");

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  // Try both configured bots. The matching token identifies
  // which bot launched the Telegram Mini App.
  let verified = false;

  for (const botToken of botTokens) {
    const calculatedHash = await calculateTelegramHash(
      dataCheckString,
      botToken
    );

    if (hashesMatch(calculatedHash, receivedHash)) {
      verified = true;
      break;
    }
  }

  if (!verified) {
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
