
async function verifyTelegram(initData, botToken) {
  if (!botToken) throw new Error("Telegram bot token is not configured");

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
    difference |= calculatedHash.charCodeAt(i) ^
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

export async function onRequestPost({ request, env }) {
  try {
    const key = env.SUPABASE_SERVICE_ROLE_KEY;

    if (!env.SUPABASE_URL || !key || !env.TELEGRAM_BOT_TOKEN) {
      throw new Error("Server configuration is missing");
    }

    const body = await request.json();

    const initData = body?.initData;
    const amount = Number(body?.amount);
    const paymentMethod = body?.paymentMethod;

    const transactionReference =
      String(body?.transactionReference || "").trim();

    if (!initData) {
      return Response.json(
        { success: false, error: "Telegram authentication is required" },
        { status: 401 }
      );
    }

    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000000) {
      return Response.json(
        { success: false, error: "Enter a valid deposit amount" },
        { status: 400 }
      );
    }

    if (!["Telebirr", "CBE"].includes(paymentMethod)) {
      return Response.json(
        { success: false, error: "Choose Telebirr or CBE" },
        { status: 400 }
      );
    }

    if (
      transactionReference.length < 4 ||
      transactionReference.length > 120
    ) {
      return Response.json(
        { success: false, error: "Enter a valid transaction reference" },
        { status: 400 }
      );
    }

    const user = await verifyTelegram(
      initData,
      env.TELEGRAM_BOT_TOKEN
    );

    const telegramUserId = user.id;

    const fullName = [
      user.first_name,
      user.last_name
    ].filter(Boolean).join(" ") || user.username || "Telegram User";

    const gameId = "cd20422e-5b57-40ab-a318-1c8738b3d76d";

    const headers = {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Prefer: "resolution=ignore-duplicates,return=minimal"
    };

    // STEP 1: Create wallet if it does not exist

    const walletResponse = await fetch(
      `${env.SUPABASE_URL}/rest/v1/wallets?on_conflict=telegram_user_id`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          telegram_user_id: telegramUserId,
          currency: "ETB"
        })
      }
    );

    if (!walletResponse.ok) {
      const error = await walletResponse.text();
      throw new Error("Wallet creation failed: " + error);
    }

    // STEP 2: Create participant if not already registered

    const participantResponse = await fetch(
      `${env.SUPABASE_URL}/rest/v1/participants?on_conflict=game_id,telegram_user_id`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          game_id: gameId,
          telegram_user_id: telegramUserId,
          full_name: fullName
        })
      }
    );

    if (!participantResponse.ok) {
      const error = await participantResponse.text();
      throw new Error("Participant creation failed: " + error);
    }

    // STEP 3: Save pending deposit

    const depositResponse = await fetch(
      `${env.SUPABASE_URL}/rest/v1/deposits`,
      {
        method: "POST",
        headers: {
          ...headers,
          Prefer: "return=representation"
        },
        body: JSON.stringify({
          telegram_user_id: telegramUserId,
          amount,
          payment_method: paymentMethod,
          transaction_reference: transactionReference,
          status: "pending"
        })
      }
    );

    if (!depositResponse.ok) {
      const error = await depositResponse.text();

      if (
        depositResponse.status === 409 ||
        /duplicate|unique/i.test(error)
      ) {
        return Response.json(
          {
            success: false,
            error: "This transaction reference has already been submitted."
          },
          { status: 409 }
        );
      }

      throw new Error("Could not save deposit: " + error);
    }

    const deposits = await depositResponse.json();
    const deposit = deposits?.[0];

    if (!deposit?.id) {
      throw new Error("Deposit saved but its ID could not be retrieved.");
    }

    // STEP 4: Match deposit with saved SMS

    const matchResponse = await fetch(
      `${env.SUPABASE_URL}/rest/v1/rpc/match_deposit_with_saved_payment`,
      {
        method: "POST",
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          p_deposit_id: deposit.id
        })
      }
    );

    if (!matchResponse.ok) {
      const error = await matchResponse.text();

      console.error("Deposit matching failed:", error);

      return Response.json({
        success: true,
        depositId: deposit.id,
        status: "pending",
        walletCreationSuccess: true,
        participantCreationSuccess: true,
        matchingSuccess: false,
        message: "Deposit saved. Waiting for payment verification."
      });
    }

    const matchResult = await matchResponse.json();

    return Response.json({
      success: true,
      depositId: deposit.id,
      status: matchResult?.status || "pending",
      walletCreationSuccess: true,
      participantCreationSuccess: true,
      matchingSuccess: matchResult?.matched === true,
      matching: matchResult,
      message: matchResult?.message || "Deposit submitted successfully."
    });

  } catch (error) {
    console.error("Deposit error:", error);

    return Response.json(
      {
        success: false,
        error: error.message || "Server error"
      },
      { status: 400 }
    );
  }
}
