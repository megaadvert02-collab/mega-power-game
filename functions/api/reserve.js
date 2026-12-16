
async function verifyTelegram(initData, botToken) {
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");

  if (!hash) throw new Error("Missing Telegram verification hash");

  params.delete("hash");

  const authDate = Number(params.get("auth_date"));

  if (!authDate || Date.now() / 1000 - authDate > 86400 ||
      authDate > Date.now() / 1000 + 60) {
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

  if (calculatedHash !== hash) {
    throw new Error("Telegram verification failed");
  }

  const user = JSON.parse(params.get("user") || "null");

  if (!user?.id) throw new Error("Telegram user not found");

  return user;
}

export async function onRequestPost({ request, env }) {
  try {
    const { initData, numbers } = await request.json();

    if (!initData || !Array.isArray(numbers)) {
      return Response.json(
        { error: "Missing reservation information" },
        { status: 400 }
      );
    }

    if (
      numbers.length < 1 ||
      numbers.length > 50 ||
      numbers.some(n => !Number.isInteger(n) || n < 1 || n > 50) ||
      new Set(numbers).size !== numbers.length
    ) {
      return Response.json(
        { error: "Invalid number selection" },
        { status: 400 }
      );
    }

    const user = await verifyTelegram(
      initData,
      env.TELEGRAM_BOT_TOKEN
    );

    const fullName = [
      user.first_name,
      user.last_name
    ].filter(Boolean).join(" ");

    const response = await fetch(
      `${env.SUPABASE_URL}/rest/v1/rpc/reserve_numbers`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": env.SUPABASE_KEY,
          "Authorization": `Bearer ${env.SUPABASE_KEY}`
        },
        body: JSON.stringify({
          p_game_id: "cd20422e-5b57-40ab-a318-1c8738b3d76d",
          p_telegram_user_id: String(user.id),
          p_full_name: fullName,
          p_numbers: numbers
        })
      }
    );

    const result = await response.json();

    if (!response.ok) {
      return Response.json(
        { error: result.message || result.details || "Reservation failed" },
        { status: response.status }
      );
    }

    return Response.json({
      success: true,
      reservation_id: result,
      numbers,
      total: numbers.length * 20,
      message: "Numbers reserved successfully"
    });

  } catch (error) {
    return Response.json(
      { error: error.message || "Server error" },
      { status: 400 }
    );
  }
}
