
// MEGA POWER - Admin-Specific Player Deposit API
// Routes deposits to the receiving account of the game's owner.
// Supports SMS matching for Telebirr, Dashen and Abyssinia.
// CBE deposits remain pending for separate receipt verification.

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

  if (!Number.isSafeInteger(user?.id)) {
    throw new Error("Telegram user not found");
  }

  return user;
}

function jsonResponse(data, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store"
    }
  });
}

async function supabaseFetch(env, path, options = {}) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY;

  const response = await fetch(
    `${env.SUPABASE_URL}/rest/v1/${path}`,
    {
      ...options,
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        ...options.headers
      }
    }
  );

  const responseText = await response.text();

  if (!response.ok) {
    throw new Error(
      `Supabase request failed (${response.status}): ${responseText}`
    );
  }

  if (!responseText) return null;

  try {
    return JSON.parse(responseText);
  } catch {
    return responseText;
  }
}

export async function onRequestPost({ request, env }) {
  try {
    if (
      !env.SUPABASE_URL ||
      !env.SUPABASE_SERVICE_ROLE_KEY ||
      !env.TELEGRAM_BOT_TOKEN
    ) {
      throw new Error("Server configuration is missing");
    }

    const body = await request.json();

    const initData = body?.initData;
    const amount = Number(body?.amount);
    const paymentMethod = String(body?.paymentMethod || "").trim();

    const transactionReference = String(
      body?.transactionReference || ""
    ).trim();

    const url = new URL(request.url);

    const gameId = String(
      body?.gameId ||
      body?.game_id ||
      url.searchParams.get("game_id") ||
      ""
    ).trim();

    if (!initData) {
      return jsonResponse({
        success: false,
        error: "Telegram authentication is required"
      }, 401);
    }

    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
        .test(gameId)
    ) {
      return jsonResponse({
        success: false,
        error: "A valid game ID is required."
      }, 400);
    }

    if (
      !Number.isSafeInteger(amount) ||
      amount < 1 ||
      amount > 1000000
    ) {
      return jsonResponse({
        success: false,
        error: "Enter a valid deposit amount."
      }, 400);
    }

    const supportedMethods = [
      "Telebirr",
      "CBE",
      "Dashen",
      "Abyssinia"
    ];

    if (!supportedMethods.includes(paymentMethod)) {
      return jsonResponse({
        success: false,
        error: "Choose a supported payment method."
      }, 400);
    }

    if (
      transactionReference.length < 4 ||
      transactionReference.length > 120
    ) {
      return jsonResponse({
        success: false,
        error: "Enter a valid transaction reference."
      }, 400);
    }

    // STEP 1: Verify Telegram player identity.

    const user = await verifyTelegram(
      initData,
      env.TELEGRAM_BOT_TOKEN
    );

    const telegramUserId = user.id;

    // STEP 2: Retrieve the selected game.
    // Never trust an admin ID supplied by the player.

    const games = await supabaseFetch(
      env,
      `games?id=eq.${encodeURIComponent(gameId)}&select=id,admin_telegram_user_id,status&limit=1`
    );

    const game = games?.[0];

    if (!game) {
      return jsonResponse({
        success: false,
        error: "Game not found."
      }, 404);
    }

    if (!game.admin_telegram_user_id) {
      return jsonResponse({
        success: false,
        error: "This game has no assigned administrator yet."
      }, 409);
    }

    if (game.status !== "open") {
      return jsonResponse({
        success: false,
        error: "This game is not accepting deposits."
      }, 409);
    }

    const adminTelegramUserId = game.admin_telegram_user_id;

    // STEP 3: Find the receiving account belonging to this game's admin.

    const accounts = await supabaseFetch(
      env,
      `mega_power_admin_payment_accounts?telegram_user_id=eq.${encodeURIComponent(adminTelegramUserId)}&payment_method=eq.${encodeURIComponent(paymentMethod)}&is_active=eq.true&select=id,account_holder_name,account_identifier,account_label&limit=1`
    );

    const paymentAccount = accounts?.[0];

    if (!paymentAccount) {
      return jsonResponse({
        success: false,
        error: `This game's administrator has not configured an active ${paymentMethod} account.`
      }, 409);
    }

    // STEP 4: Create the player's shared wallet if necessary.

    await supabaseFetch(
      env,
      "wallets?on_conflict=telegram_user_id",
      {
        method: "POST",
        headers: {
          Prefer: "resolution=ignore-duplicates,return=minimal"
        },
        body: JSON.stringify({
          telegram_user_id: telegramUserId,
          currency: "ETB"
        })
      }
    );

    // STEP 5: Save the deposit with its game, admin and account links.

    const deposits = await supabaseFetch(
      env,
      "deposits",
      {
        method: "POST",
        headers: {
          Prefer: "return=representation"
        },
        body: JSON.stringify({
          telegram_user_id: telegramUserId,
          game_id: gameId,
          admin_telegram_user_id: adminTelegramUserId,
          payment_account_id: paymentAccount.id,
          amount,
          payment_method: paymentMethod,
          transaction_reference: transactionReference,
          status: "pending"
        })
      }
    );

    const deposit = deposits?.[0];

    if (!deposit?.id) {
      throw new Error(
        "Deposit was saved but its ID could not be retrieved."
      );
    }

    // STEP 6: Match against an SMS already received.
    // CBE remains excluded until its separate receipt verification
    // process is enabled.

    let matching = null;
    let matchingSuccess = false;

    if (["Telebirr", "Dashen", "Abyssinia"].includes(paymentMethod)) {
      try {
        matching = await supabaseFetch(
          env,
          "rpc/mega_power_match_admin_payment_deposit",
          {
            method: "POST",
            body: JSON.stringify({
              p_deposit_id: deposit.id
            })
          }
        );

        matchingSuccess =
          matching?.matched === true ||
          matching?.status === "verified";

      } catch (error) {
        console.error(
          "Admin-specific deposit matching failed:",
          error.message
        );
      }
    }

    // STEP 7: Return the result and only this admin's selected
    // receiving account details.

    return jsonResponse({
      success: true,
      depositId: deposit.id,
      gameId,
      paymentMethod,
      status: matchingSuccess ? "verified" : "pending",
      walletCreationSuccess: true,
      matchingSuccess,
      matching,
      paymentAccount: {
        accountHolderName: paymentAccount.account_holder_name,
        accountIdentifier: paymentAccount.account_identifier,
        accountLabel: paymentAccount.account_label
      },
      message: matchingSuccess
        ? "Payment verified and wallet credited."
        : paymentMethod === "CBE"
          ? "Deposit saved. CBE receipt verification is handled separately."
          : "Deposit saved. Waiting for payment verification."
    });

  } catch (error) {
    console.error("MEGA POWER deposit error:", error);

    const message = String(error.message || "");

    if (
      /duplicate key|unique constraint|already exists/i.test(message)
    ) {
      return jsonResponse({
        success: false,
        error: "This transaction reference has already been submitted."
      }, 409);
    }

    return jsonResponse({
      success: false,
      error: message || "Server error"
    }, 400);
  }
}
