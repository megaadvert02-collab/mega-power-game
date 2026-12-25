
// MEGA POWER - Admin-Specific Player Deposit API
// Routes deposits to the receiving account of the game's owner.
// Supports SMS matching for Telebirr, Dashen, Abyssinia and verified CBE receipts.

import {
  verifyMegaPowerTelegramUser
} from "../_lib/mega-power-telegram-auth.js";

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
      !env.SUPABASE_SERVICE_ROLE_KEY
    ) {
      throw new Error("Server configuration is missing");
    }

    const body = await request.json();

    const initData = body?.initData;
    const amount = Number(body?.amount);
    const paymentMethod = String(body?.paymentMethod || "").trim();

    let transactionReference = String(
      body?.transactionReference || ""
    ).trim();
    const cbeReceiptUrl = String(body?.cbeReceiptUrl || "").trim();
    let cbeReceiptToken = null;
    let cbeReceiptPayload = null;
    let cbeReceiptFetchStatus = null;
    let cbeReceiptFetchError = null;
    let cbeReceiptFetchedAt = null;
    let cbeReceiptVerifiedAt = null;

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

    if (paymentMethod === "CBE") {
      const receiptUrlMatch = cbeReceiptUrl.match(
        /^https:\/\/mbreciept\.cbe\.com\.et\/v2-([A-Za-z0-9]{8,100})\/?$/i
      );
      if (!receiptUrlMatch) {
        return jsonResponse({
          success: false,
          error: "Paste the official CBE receipt link beginning https://mbreciept.cbe.com.et/v2-"
        }, 400);
      }
      cbeReceiptToken = receiptUrlMatch[1];
    } else if (transactionReference.length < 4 || transactionReference.length > 120) {
      return jsonResponse({
        success: false,
        error: "Enter a valid transaction reference."
      }, 400);
    }

    // STEP 1: Verify Telegram player identity using either bot.

    const user = await verifyMegaPowerTelegramUser(
      initData,
      env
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

    // STEP 3B: For CBE, retrieve the official receipt now. The player can
    // paste the URL; never trust a reference typed by the player.
    if (paymentMethod === "CBE") {
      const receiptResponse = await fetch(
        `https://mbreciept.cbe.com.et/api/receipt/v2-${encodeURIComponent(cbeReceiptToken)}`,
        { method: "GET", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10000) }
      );
      cbeReceiptFetchStatus = receiptResponse.status;
      cbeReceiptFetchedAt = new Date().toISOString();
      const receiptText = await receiptResponse.text();
      if (!receiptResponse.ok) {
        cbeReceiptFetchError = `CBE receipt API returned HTTP ${receiptResponse.status}`;
        return jsonResponse({
          success: false,
          error: cbeReceiptFetchError,
          receiptHttpStatus: receiptResponse.status,
          receiptUrlAccepted: true
        }, 422);
      }
      try { cbeReceiptPayload = JSON.parse(receiptText); }
      catch {
        cbeReceiptFetchError = "CBE receipt API response was not valid JSON";
        return jsonResponse({
          success: false,
          error: cbeReceiptFetchError,
          receiptHttpStatus: receiptResponse.status,
          receiptUrlAccepted: true
        }, 502);
      }
      const payment = cbeReceiptPayload?.payment || {};
      const officialReference = String(payment.referenceNo || "").trim();
      const payerDigits = String(payment.payerAccount || "").replace(/\D/g, "");
      const receiverDigits = String(payment.receiverAccount || "").replace(/\D/g, "");
      const registeredDigits = String(paymentAccount.account_identifier || "").replace(/\D/g, "");
      const officialAmount = Number(String(payment.amount || "").replace(/[^0-9.]/g, ""));
      const status = String(payment.status || "").toUpperCase();
      const statusDesc = String(payment.statusDesc || "").toUpperCase();

      // The receipt must describe an actual completed transfer to this game's
      // registered CBE account. Keep the payer and receiver distinct.
      if (!officialReference ||
          !/^[-A-Z0-9]{4,80}$/i.test(officialReference) ||
          payerDigits.length < 4 ||
          receiverDigits.length < 4 ||
          payerDigits.slice(-4) === receiverDigits.slice(-4) ||
          !Number.isFinite(officialAmount) ||
          officialAmount !== amount ||
          !["COMPLETED", "SUCCESS"].includes(status) ||
          (statusDesc && !["SUCCESS", "COMPLETED"].includes(statusDesc)) ||
          receiverDigits.slice(-4) !== registeredDigits.slice(-4) ||
          registeredDigits.length < 4) {
        return jsonResponse({
          success: false,
          error: "The CBE receipt JSON is missing a valid reference or payer/receiver account, or its amount, receiving account, or payment status does not match this deposit."
        }, 422);
      }
      transactionReference = officialReference;
      cbeReceiptVerifiedAt = new Date().toISOString();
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
          ...(paymentMethod === "CBE" ? {
            cbe_receipt_url: cbeReceiptUrl,
            cbe_receipt_token: cbeReceiptToken,
            cbe_transaction_id: transactionReference,
            cbe_receipt_fetch_status: cbeReceiptFetchStatus,
            cbe_receipt_fetch_error: cbeReceiptFetchError,
            cbe_receipt_fetched_at: cbeReceiptFetchedAt,
            cbe_receipt_payload: cbeReceiptPayload,
            cbe_receipt_verified_at: cbeReceiptVerifiedAt
          } : {}),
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

    // STEP 6: Match against an incoming payment SMS already received.
    // The SQL matcher refuses to credit CBE unless its official receipt is verified.

    let matching = null;
    let matchingSuccess = false;

    if (["Telebirr", "Dashen", "Abyssinia", "CBE"].includes(paymentMethod)) {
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
      transactionReference,
      cbeReceiptVerified: paymentMethod === "CBE",
      ...(paymentMethod === "CBE" ? {
        cbeReceipt: {
          referenceNo: transactionReference,
          amount,
          payerAccountLast4: String(cbeReceiptPayload?.payment?.payerAccount || "").replace(/\D/g, "").slice(-4),
          receiverAccountLast4: String(cbeReceiptPayload?.payment?.receiverAccount || "").replace(/\D/g, "").slice(-4),
          status: String(cbeReceiptPayload?.payment?.status || "")
        }
      } : {}),
      message: matchingSuccess
        ? "Payment verified and wallet credited."
        : paymentMethod === "CBE"
          ? "Official CBE receipt verified and its reference saved. Waiting for the matching incoming payment record before wallet credit."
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
