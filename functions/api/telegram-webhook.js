export async function onRequestGet({ request, env }) {
  let sms = "";

  try {
    // 1. Read the individual device credential.
    // "secret" is accepted as an alias so the MacroDroid parameter
    // name can remain unchanged, but its value must now be unique
    // to this registered device.
    const url = new URL(request.url);
    const deviceSecret =
      url.searchParams.get("device_secret") ||
      url.searchParams.get("secret") ||
      "";

    sms = (url.searchParams.get("sms") || "").trim();
    const smsSender = (url.searchParams.get("sender") || "").trim();

    if (!deviceSecret.trim()) {
      return json({ success: false, error: "Device authentication required" }, 401);
    }

    if (!sms) {
      return json({ success: false, error: "SMS message is missing" }, 400);
    }

    // 2. Validate server configuration.
    const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;

    if (!env.SUPABASE_URL || !supabaseKey) {
      return json({
        success: false,
        error: "Supabase configuration is missing"
      }, 500);
    }

    // 3. Hash the device secret using SHA-256.
    // Only the hash is stored in mega_power_admin_payment_devices.
    const secretBytes = new TextEncoder().encode(deviceSecret.trim());
    const secretHashBuffer = await crypto.subtle.digest(
      "SHA-256",
      secretBytes
    );

    const deviceSecretHash = Array.from(
      new Uint8Array(secretHashBuffer)
    )
      .map(byte => byte.toString(16).padStart(2, "0"))
      .join("");

    // 4. Find the active registered device.
    const deviceQuery = new URLSearchParams({
      select: "id,telegram_user_id",
      device_secret_hash: `eq.${deviceSecretHash}`,
      is_active: "eq.true",
      limit: "2"
    });

    const deviceResponse = await fetch(
      `${env.SUPABASE_URL}/rest/v1/mega_power_admin_payment_devices?${deviceQuery}`,
      {
        method: "GET",
        headers: {
          "apikey": supabaseKey,
          "Authorization": `Bearer ${supabaseKey}`,
          "Accept": "application/json"
        }
      }
    );

    const deviceText = await deviceResponse.text();

    if (!deviceResponse.ok) {
      return json({
        success: false,
        error: "Could not authenticate the registered payment device",
        stage: "Device lookup"
      }, 500);
    }

    let devices;

    try {
      devices = JSON.parse(deviceText);
    } catch {
      throw new Error("Invalid response during device authentication");
    }

    if (!Array.isArray(devices) || devices.length !== 1) {
      return json({
        success: false,
        error: "Device is not registered, is inactive, or has an invalid credential"
      }, 401);
    }

    const device = devices[0];

    // 5. Recognize confirmed incoming Telebirr payments only.
    // CBE verification remains separate and paused.
    const incomingTelebirr =
      /You have received ETB/i.test(sms) &&
      /Your transaction number is/i.test(sms);

    const cbeMessage =
      /mbreciept\.cbe\.com\.et/i.test(sms) ||
      /\bCBE\b/i.test(sms) ||
      /^CBE$/i.test(smsSender);

    if (cbeMessage) {
      // CBE stage 1: persist the authenticated raw SMS immediately.
      // Parsing/enrichment and receipt verification are deliberately separate.
      const cbeAmountMatch = sms.match(/(?:transferred|received)\\s+ETB\\s*([\\d,]+(?:\\.\\d{1,2})?)/i)
        || sms.match(/ETB\\s*([\\d,]+(?:\\.\\d{1,2})?)/i);
      const cbeTokenMatch = sms.match(/mbreciept\\.cbe\\.com\\.et\\/v2-([A-Za-z0-9]+)/i);
      const cbeAmountNumber = cbeAmountMatch
        ? Math.round(Number(cbeAmountMatch[1].replace(/,/g, "")))
        : 0;
      const cbeReference = cbeTokenMatch
        ? cbeTokenMatch[1]
        : "RAW-" + Array.from(new Uint8Array(await crypto.subtle.digest(
            "SHA-256", new TextEncoder().encode(sms)
          ))).map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 32);

      if (!Number.isSafeInteger(cbeAmountNumber) || cbeAmountNumber < 0) {
        return json({
          success: false,
          paymentMethod: "CBE",
          error: "CBE amount could not be safely stored"
        }, 400);
      }

      // Avoid duplicate raw rows when MacroDroid retries the same receipt.
      const existingQuery = new URLSearchParams({
        select: "id,transaction_reference,amount,status",
        payment_method: "eq.CBE",
        transaction_reference: `eq.${cbeReference}`,
        admin_telegram_user_id: `eq.${device.telegram_user_id}`,
        device_id: `eq.${device.id}`,
        limit: "1"
      });
      const existingResponse = await fetch(
        `${env.SUPABASE_URL}/rest/v1/incoming_payment_sms?${existingQuery}`,
        {
          headers: {
            "apikey": supabaseKey,
            "Authorization": `Bearer ${supabaseKey}`,
            "Accept": "application/json"
          }
        }
      );
      if (!existingResponse.ok) {
        return json({
          success: false,
          paymentMethod: "CBE",
          error: "Could not check for an existing CBE SMS",
          stage: "CBE raw SMS lookup"
        }, 500);
      }
      const existingRows = await existingResponse.json();
      if (Array.isArray(existingRows) && existingRows.length > 0) {
        return json({
          success: true,
          paymentMethod: "CBE",
          saved: true,
          duplicate: true,
          recordId: existingRows[0].id,
          walletCredited: false,
          message: "CBE SMS was already saved. Receipt verification is still required."
        });
      }

      const rawSaveResponse = await fetch(
        `${env.SUPABASE_URL}/rest/v1/incoming_payment_sms`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "apikey": supabaseKey,
            "Authorization": `Bearer ${supabaseKey}`,
            "Prefer": "return=representation"
          },
          body: JSON.stringify({
            payment_method: "CBE",
            transaction_reference: cbeReference,
            amount: cbeAmountNumber,
            sms_message: sms,
            status: "unmatched",
            admin_telegram_user_id: device.telegram_user_id,
            device_id: device.id
          })
        }
      );
      const rawSaveText = await rawSaveResponse.text();
      let rawSaveRows = null;
      try {
        rawSaveRows = rawSaveText ? JSON.parse(rawSaveText) : null;
      } catch {
        throw new Error("Supabase returned an invalid raw CBE SMS-saving response");
      }
      if (!rawSaveResponse.ok) {
        return json({
          success: false,
          paymentMethod: "CBE",
          error: rawSaveRows?.message || rawSaveRows?.hint || "CBE raw SMS could not be saved",
          stage: "CBE raw SMS database save"
        }, 500);
      }

      return json({
        success: true,
        paymentMethod: "CBE",
        saved: true,
        recordId: Array.isArray(rawSaveRows) ? rawSaveRows[0]?.id : null,
        amount: cbeAmountNumber,
        receiptToken: cbeTokenMatch?.[1] || null,
        parsedReceivingAccount: false,
        walletCredited: false,
        message: "Raw CBE SMS saved. Extraction and receipt verification will happen afterward."
      });
    }

    // These phrases identify outgoing transfers, not incoming credits.
    const outgoingTransfer =
      /successfully transferred/i.test(sms) ||
      /\bwas debited\b/i.test(sms) ||
      /\bhas been debited\b/i.test(sms) ||
      /\bdebited with ETB\b/i.test(sms) ||
      /\btransferred ETB\b/i.test(sms);

    if (outgoingTransfer) {
      return json({
        success: false,
        ignored: true,
        error: "Outgoing payment SMS cannot credit a player wallet"
      }, 202);
    }

    if (!incomingTelebirr) {
      return json({
        success: false,
        ignored: true,
        error: "SMS is not a recognized incoming payment format"
      }, 202);
    }

    const amountMatch = sms.match(
      /You have received ETB\s*([\d,]+(?:\.\d{1,2})?)/i
    );

    const referenceMatch = sms.match(
      /Your transaction number is\s*([A-Z0-9]+)/i
    );

    const reference = referenceMatch
      ? referenceMatch[1].trim()
      : null;

    if (!amountMatch || !reference) {
      return json({
        success: false,
        error: "Could not extract the incoming payment amount or transaction reference",
        diagnostics: {
          amountFound: Boolean(amountMatch),
          referenceFound: Boolean(referenceMatch)
        }
      }, 400);
    }

    const amountValue = Number(amountMatch[1].replace(/,/g, ""));

    // The current database payment functions use whole ETB amounts.
    if (!Number.isSafeInteger(amountValue) || amountValue <= 0) {
      return json({
        success: false,
        error: "Invalid amount. Expected a positive whole ETB amount."
      }, 400);
    }

    // 6. Send the SMS to the admin-specific database function.
    // The SQL function checks device ownership, admin assignment,
    // receiving account, and matching deposit details.
    const rpcResponse = await fetch(
      `${env.SUPABASE_URL}/rest/v1/rpc/mega_power_receive_admin_payment_sms`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": supabaseKey,
          "Authorization": `Bearer ${supabaseKey}`
        },
        body: JSON.stringify({
          p_device_id: device.id,
          p_admin_telegram_user_id: device.telegram_user_id,
          p_payment_method: "Telebirr",
          p_transaction_reference: reference,
          p_amount: amountValue,
          p_sms_message: sms
        })
      }
    );

    const rpcText = await rpcResponse.text();

    let rpcResult;

    try {
      rpcResult = rpcText ? JSON.parse(rpcText) : null;
    } catch {
      throw new Error("Supabase returned an invalid payment-processing response");
    }

    if (!rpcResponse.ok) {
      return json({
        success: false,
        error:
          rpcResult?.message ||
          rpcResult?.error ||
          "Admin-specific payment SMS processing failed",
        stage: "Admin payment SMS processing",
        transactionReference: reference
      }, 500);
    }

    // 6B. First try matching a self-service administrator wallet deposit.
    // The Platform Owner's registered payment phone receives central-account SMS.
    // A matching admin deposit is credited automatically and atomically.
    let adminWalletDepositMatch = null;
    if (incomingTelebirr) {
      const pendingWalletDeposits = await fetch(
        `${env.SUPABASE_URL}/rest/v1/mega_power_admin_wallet_deposits?select=id&telegram_user_id=not.is.null&payment_method=eq.Telebirr&transaction_reference=eq.${encodeURIComponent(reference)}&amount=eq.${amountValue}&status=eq.pending&limit=2`,
        {
          headers: {
            "apikey": supabaseKey,
            "Authorization": `Bearer ${supabaseKey}`,
            "Accept": "application/json"
          }
        }
      );
      if (pendingWalletDeposits.ok) {
        const pendingRows = await pendingWalletDeposits.json();
        if (Array.isArray(pendingRows) && pendingRows.length === 1) {
          const matchResponse = await fetch(
            `${env.SUPABASE_URL}/rest/v1/rpc/mega_power_match_admin_wallet_deposit`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "apikey": supabaseKey,
                "Authorization": `Bearer ${supabaseKey}`
              },
              body: JSON.stringify({ p_deposit_id: pendingRows[0].id })
            }
          );
          const matchText = await matchResponse.text();
          if (matchResponse.ok) {
            try { adminWalletDepositMatch = matchText ? JSON.parse(matchText) : null; } catch {}
          }
        }
      }
    }

    // 7. Update the device's last-seen timestamp.
    // This is informational and does not affect payment matching.
    try {
      await fetch(
        `${env.SUPABASE_URL}/rest/v1/mega_power_admin_payment_devices?id=eq.${encodeURIComponent(device.id)}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "apikey": supabaseKey,
            "Authorization": `Bearer ${supabaseKey}`,
            "Prefer": "return=minimal"
          },
          body: JSON.stringify({
            last_seen_at: new Date().toISOString()
          })
        }
      );
    } catch {
      // A last-seen update failure must not undo payment processing.
    }

    return json({
      success: true,
      paymentMethod: "Telebirr",
      transactionReference: reference,
      amount: amountValue,
      processingResult: rpcResult
    });

  } catch (error) {
    return json({
      success: false,
      error: String(error),
      stage: "Webhook processing"
    }, 500);
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });
}
