// MEGA POWER - Self-Service Admin Wallet Deposit API
// Administrators deposit to the Platform Owner's central Telebirr/CBE account.
// Credits are issued only by verified incoming payment SMS; no manual approval.
import { authenticateAdminRequest, supabaseRequest } from "./_auth.js";

function json(data, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}
function errorResponse(error) {
  const message = String(error?.message || error);
  const status = message.startsWith("401:") ? 401 : message.startsWith("403:") ? 403 : 500;
  return json({ success: false, error: message }, status);
}

export async function onRequestGet({ request, env }) {
  try {
    const admin = await authenticateAdminRequest(request, env);
    if (admin.isPlatformOwner) {
      return json({ success: true, wallet_required: false, accounts: [], deposits: [] });
    }
    const owners = await supabaseRequest(env, "mega_power_platform_owners?select=telegram_user_id&singleton=eq.true&limit=1");
    const ownerId = owners[0]?.telegram_user_id;
    if (!ownerId) throw new Error("Platform Owner is not configured.");

    const accounts = await supabaseRequest(env,
      "mega_power_admin_payment_accounts?select=id,payment_method,account_holder_name,account_identifier,account_label&telegram_user_id=eq." +
      encodeURIComponent(ownerId) + "&is_active=eq.true&order=payment_method.asc");
    const deposits = await supabaseRequest(env,
      "mega_power_admin_wallet_deposits?select=id,payment_method,amount,transaction_reference,status,created_at,verified_at&telegram_user_id=eq." +
      encodeURIComponent(admin.telegramUserId) + "&order=created_at.desc&limit=30");
    return json({ success: true, accounts, deposits });
  } catch (error) { return errorResponse(error); }
}

export async function onRequestPost({ request, env }) {
  try {
    const admin = await authenticateAdminRequest(request, env);
    if (admin.isPlatformOwner) {
      return json({ success: false, error: "The Platform Owner does not use an admin wallet or wallet deposits." }, 403);
    }
    const body = await request.json();
    const amount = Number(body.amount);
    const paymentMethod = String(body.payment_method || "").trim();
    const submittedReference = String(body.transaction_reference || "").trim();
    let transactionReference = submittedReference;
    let cbeReceiptUrl = null;
    let cbeReceiptToken = null;
    let cbeReceiverLast4 = null;

    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 1000000000)
      return json({ success: false, error: "Enter a valid whole ETB amount." }, 400);
    if (!["Telebirr", "CBE"].includes(paymentMethod))
      return json({ success: false, error: "Choose Telebirr or CBE." }, 400);

    if (paymentMethod === "CBE") {
      const urlMatch = submittedReference.match(/^https:\/\/mbreciept\.cbe\.com\.et\/v2-([A-Za-z0-9]{8,100})\/?$/i);
      if (!urlMatch)
        return json({ success: false, error: "Paste the complete official CBE receipt URL." }, 400);
      cbeReceiptUrl = submittedReference;
      cbeReceiptToken = urlMatch[1];

      const receiptResponse = await fetch(
        "https://mbreciept.cbe.com.et/api/receipt/v2-" + encodeURIComponent(cbeReceiptToken),
        { method: "GET", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15000) }
      );
      if (!receiptResponse.ok)
        return json({ success: false, error: "CBE receipt API returned HTTP " + receiptResponse.status + ".", receiptHttpStatus: receiptResponse.status }, 422);

      let receiptPayload;
      try { receiptPayload = await receiptResponse.json(); }
      catch { return json({ success: false, error: "CBE receipt API did not return valid JSON." }, 502); }

      const payment = receiptPayload?.payment || {};
      const officialReference = String(payment.referenceNo || "").trim();
      const payerDigits = String(payment.payerAccount || "").replace(/\D/g, "");
      const receiverDigits = String(payment.receiverAccount || "").replace(/\D/g, "");
      const receiptAmount = Number(String(payment.amount || "").replace(/[^0-9.]/g, ""));
      const receiptStatus = String(payment.status || "").toUpperCase();
      const statusDesc = String(payment.statusDesc || "").toUpperCase();

      if (!/^[A-Z0-9-]{4,80}$/i.test(officialReference) ||
          payerDigits.length < 4 || receiverDigits.length < 4 ||
          payerDigits.slice(-4) === receiverDigits.slice(-4) ||
          receiptAmount !== amount ||
          !["COMPLETED", "SUCCESS"].includes(receiptStatus) ||
          (statusDesc && !["COMPLETED", "SUCCESS"].includes(statusDesc))) {
        return json({ success: false, error: "CBE receipt reference, amount, payer/receiver or payment status is invalid." }, 422);
      }
      transactionReference = officialReference;
      cbeReceiverLast4 = receiverDigits.slice(-4);
    } else if (submittedReference.length < 4 || submittedReference.length > 120) {
      return json({ success: false, error: "Enter the transaction reference from your payment receipt." }, 400);
    }
    const owners = await supabaseRequest(env, "mega_power_platform_owners?select=telegram_user_id&singleton=eq.true&limit=1");
    const ownerId = owners[0]?.telegram_user_id;
    if (!ownerId) throw new Error("Platform Owner is not configured.");

    const accounts = await supabaseRequest(env,
      "mega_power_admin_payment_accounts?select=id,payment_method,account_holder_name,account_identifier,account_label&telegram_user_id=eq." +
      encodeURIComponent(ownerId) + "&payment_method=eq." + encodeURIComponent(paymentMethod) +
      "&is_active=eq.true&limit=1");
    const account = accounts[0];
    if (!account)
      return json({ success: false, error: "The Platform Owner has not configured an active central " + paymentMethod + " account yet." }, 409);

    if (paymentMethod === "CBE") {
      const registeredDigits = String(account.account_identifier || "").replace(/\D/g, "");
      if (registeredDigits.length < 4 || registeredDigits.slice(-4) !== cbeReceiverLast4)
        return json({ success: false, error: "The CBE receipt was not paid to the Platform Owner's registered receiving account." }, 422);
    }

    const created = await supabaseRequest(env,
      "mega_power_admin_wallet_deposits?select=id,payment_method,amount,transaction_reference,status,created_at",
      { method: "POST", headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          telegram_user_id: admin.telegramUserId, payment_method: paymentMethod,
          payment_account_id: account.id, amount, transaction_reference: transactionReference, status: "pending",
          ...(paymentMethod === "CBE" ? { cbe_receipt_url: cbeReceiptUrl, cbe_receipt_token: cbeReceiptToken } : {})
        }) });
    const deposit = created?.[0];
    if (!deposit?.id) throw new Error("Deposit request could not be saved.");

    let matching = null;
    if (paymentMethod === "Telebirr" || paymentMethod === "CBE") {
      const verifiedFilter = paymentMethod === "CBE"
        ? "&receipt_verified_at=not.is.null"
        : "";
      const savedSms = await supabaseRequest(env,
        "incoming_payment_sms?select=id&admin_telegram_user_id=eq." + encodeURIComponent(ownerId) +
        "&payment_account_id=eq." + encodeURIComponent(account.id) +
        "&payment_method=eq." + encodeURIComponent(paymentMethod) +
        "&transaction_reference=eq." + encodeURIComponent(transactionReference) +
        "&amount=eq." + amount + "&status=eq.unmatched" + verifiedFilter + "&limit=1");
      if (savedSms.length) {
        matching = await supabaseRequest(env,
          "rpc/mega_power_match_admin_wallet_deposit",
          { method: "POST", body: JSON.stringify({ p_deposit_id: deposit.id }) });
      }
    }

    return json({
      success: true,
      deposit: matching?.status === "verified" ? { ...deposit, status: "verified" } : deposit,
      paymentAccount: {
        account_holder_name: account.account_holder_name,
        account_identifier: account.account_identifier,
        account_label: account.account_label,
        payment_method: account.payment_method
      },
      matching,
      message: matching?.status === "verified"
        ? "Payment verified and your admin wallet has been credited."
        : paymentMethod === "CBE"
          ? "CBE receipt verified. The official bank reference was saved; waiting for the matching incoming SMS before wallet credit."
          : "Request saved. Waiting for the Platform Owner's payment phone to verify the Telebirr SMS."
    }, 201);
  } catch (error) {
    const message = String(error?.message || error);
    if (/duplicate key|unique constraint/i.test(message))
      return json({ success: false, error: "This transaction reference has already been submitted." }, 409);
    return errorResponse(error);
  }
}
