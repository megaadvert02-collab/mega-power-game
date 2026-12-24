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

    // 5. Recognize incoming Telebirr and CBE payment messages.
    // CBE wallet credits require successful official receipt verification.
    const incomingTelebirr =
      /You have received ETB/i.test(sms) &&
      /Your transaction number is/i.test(sms);

    const cbeMessage =
      /mbreciept\.cbe\.com\.et/i.test(sms) ||
      /\bCBE\b/i.test(sms) ||
      /^CBE$/i.test(smsSender);

    if (cbeMessage) {
      // Never save or verify a debit/outgoing CBE SMS as an incoming payment.
      if (/\b(debit transaction|amount has been debited|has been debited|debited from your account)\b/i.test(sms)) {
        return json({
          success: true,
          ignored: true,
          paymentMethod: "CBE",
          direction: "outgoing",
          walletCredited: false,
          message: "Outgoing CBE debit SMS ignored; no wallet credit was attempted."
        }, 200);
      }

      // CBE SMS must contain the incoming-payment wording, a receipt token,
      // the credited amount, and the receiving account suffix.
      const cbeAmountMatch =
        sms.match(/(?:transferred|received)\s+ETB\s*([\d,]+(?:\.\d{1,2})?)/i) ||
        sms.match(/ETB\s*([\d,]+(?:\.\d{1,2})?)/i);
      const cbeUrlMatch = sms.match(/https:\/\/mbreciept\.cbe\.com\.et\/v2-[A-Za-z0-9]{8,100}\/?/i);
      const cbeReceiptUrl = cbeUrlMatch ? cbeUrlMatch[0].replace(/[),.;]+$/, "") : "";
      const cbeTokenMatch = cbeReceiptUrl.match(/\/v2-([A-Za-z0-9]{8,100})\/?$/i);
      const cbeAccountMatch = sms.match(/to your account\s+([0-9*Xx]+)/i);
      const cbeAmountValue = cbeAmountMatch
        ? Number(cbeAmountMatch[1].replace(/,/g, ""))
        : NaN;
      const cbeAccountDigits = cbeAccountMatch
        ? cbeAccountMatch[1].replace(/\D/g, "")
        : "";
      const cbeReceivingLast4 = cbeAccountDigits.slice(-4);

      if (!/you have received ETB/i.test(sms) || !cbeTokenMatch ||
          !Number.isSafeInteger(cbeAmountValue) || cbeAmountValue <= 0 ||
          !/^\d{4}$/.test(cbeReceivingLast4)) {
        return json({
          success: false,
          paymentMethod: "CBE",
          error: "CBE incoming SMS is missing a valid amount, receipt URL, or receiving account",
          diagnostics: {
            incomingPhraseFound: /you have received ETB/i.test(sms),
            amountFound: Boolean(cbeAmountMatch),
            receiptTokenFound: Boolean(cbeTokenMatch),
            receivingAccountFound: Boolean(cbeAccountMatch)
          }
        }, 400);
      }

      // Save through the database function so the SMS is linked to the
      // authenticated device and its active CBE receiving account.
      const saveResponse = await fetch(
        `${env.SUPABASE_URL}/rest/v1/rpc/mega_power_receive_cbe_admin_sms`,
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
            p_receipt_token: cbeTokenMatch[1],
            p_amount: cbeAmountValue,
            p_sms_message: sms,
            p_receiving_account_last4: cbeReceivingLast4
          })
        }
      );
      const saveText = await saveResponse.text();
      let saveResult;
      try { saveResult = saveText ? JSON.parse(saveText) : null; }
      catch { throw new Error("Supabase returned an invalid CBE SMS-saving response"); }

      if (!saveResponse.ok || !saveResult?.success || !saveResult?.saved) {
        return json({
          success: false,
          paymentMethod: "CBE",
          error: saveResult?.message || "CBE SMS could not be saved",
          stage: "CBE authenticated SMS save"
        }, saveResponse.ok ? 409 : 500);
      }
      // Preserve the complete URL on the SMS record; token is not the transaction reference.
      const urlSaveResponse = await fetch(
        `${env.SUPABASE_URL}/rest/v1/incoming_payment_sms?id=eq.${encodeURIComponent(saveResult.sms_id)}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "apikey": supabaseKey,
            "Authorization": `Bearer ${supabaseKey}`,
            "Prefer": "return=minimal"
          },
          body: JSON.stringify({ cbe_receipt_url: cbeReceiptUrl })
        }
      );
      if (!urlSaveResponse.ok) {
        return json({ success: false, paymentMethod: "CBE", saved: true,
          error: "CBE SMS saved, but its full receipt URL could not be stored" }, 500);
      }

      // Look up the saved row, then verify the receipt against CBE's
      // transaction-detail endpoint. A saved SMS alone never credits a wallet.
      const savedResponse = await fetch(
        `${env.SUPABASE_URL}/rest/v1/incoming_payment_sms?id=eq.${encodeURIComponent(saveResult.sms_id)}&payment_method=eq.CBE&select=id,receipt_verified_at&limit=1`,
        { headers: { "apikey": supabaseKey, "Authorization": `Bearer ${supabaseKey}`, "Accept": "application/json" } }
      );
      const savedRows = savedResponse.ok ? await savedResponse.json() : [];
      const savedSms = Array.isArray(savedRows) ? savedRows[0] : null;

      if (!savedSms?.id) {
        return json({
          success: false,
          paymentMethod: "CBE",
          saved: true,
          error: "CBE SMS was accepted but its database record could not be retrieved"
        }, 500);
      }

      if (savedSms.receipt_verified_at) {
        return json({
          success: true,
          paymentMethod: "CBE",
          saved: true,
          duplicate: true,
          receiptVerified: true,
          recordId: savedSms.id,
          amount: cbeAmountValue,
          receiptToken: cbeTokenMatch[1],
          walletCredited: false,
          message: "CBE receipt was already verified; no duplicate credit was issued."
        });
      }

      let receiptVerified = false;
      let verificationResult = null;
      let verificationError = null;
      let receiptHttpStatus = null;
      try {
        const receiptResponse = await fetch(
          `https://mbreciept.cbe.com.et/api/receipt/v2-${encodeURIComponent(cbeTokenMatch[1])}`,
          { method: "GET", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15000) }
        );
        receiptHttpStatus = receiptResponse.status;
        const receiptText = await receiptResponse.text();
        if (!receiptResponse.ok) {
          verificationError = `CBE receipt API returned HTTP ${receiptResponse.status}`;
        } else {
          let receiptPayload;
          try { receiptPayload = JSON.parse(receiptText); }
          catch {
            verificationError = "CBE receipt API response was not valid JSON";
          }
          if (receiptPayload && typeof receiptPayload === "object" && !Array.isArray(receiptPayload)) {
          const verifyResponse = await fetch(
            `${env.SUPABASE_URL}/rest/v1/rpc/mega_power_verify_cbe_admin_sms_receipt`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "apikey": supabaseKey,
                "Authorization": `Bearer ${supabaseKey}`
              },
              body: JSON.stringify({
                p_sms_id: savedSms.id,
                p_receipt_token: cbeTokenMatch[1],
                p_receipt_payload: receiptPayload
              })
            }
          );
          const verifyText = await verifyResponse.text();
          try { verificationResult = verifyText ? JSON.parse(verifyText) : null; }
          catch { verificationError = "CBE verification returned an invalid database response"; }
          if (verifyResponse.ok && verificationResult?.success && verificationResult?.verified) {
            receiptVerified = true;
          } else if (!verificationError) {
            verificationError = verificationResult?.message || "CBE receipt details did not pass verification";
          }
          } // valid JSON receipt payload
        }
      } catch (error) {
        verificationError = error?.name === "TimeoutError"
          ? "CBE receipt API request timed out"
          : `CBE receipt fetch failed: ${String(error?.message || "network error").slice(0,180)}`;
      }

      // Keep status and a short safe diagnostic so the failed stage is visible in the database.
      await fetch(
        `${env.SUPABASE_URL}/rest/v1/incoming_payment_sms?id=eq.${encodeURIComponent(savedSms.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "apikey": supabaseKey,
            "Authorization": `Bearer ${supabaseKey}`, "Prefer": "return=minimal" },
          body: JSON.stringify({
            cbe_receipt_url: cbeReceiptUrl,
            cbe_receipt_fetch_status: receiptHttpStatus,
            cbe_receipt_fetch_error: receiptVerified ? null : verificationError,
            cbe_receipt_fetched_at: receiptHttpStatus !== null ? new Date().toISOString() : null
          })
        }
      ).catch(() => {});

      return json({
        success: true,
        paymentMethod: "CBE",
        saved: true,
        recordId: savedSms.id,
        amount: cbeAmountValue,
        receiptToken: cbeTokenMatch[1],
        receiptUrlSaved: true,
        receiptHttpStatus,
        receiptVerified,
        walletCredited: Boolean(verificationResult?.wallet_credited),
        verificationResult,
        verificationPending: !receiptVerified,
        verificationMessage: verificationError,
        message: receiptVerified
          ? "CBE SMS saved and receipt verified. Matching pending deposit was processed if one exists."
          : "CBE SMS saved, but receipt verification is pending. No wallet was credited."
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
