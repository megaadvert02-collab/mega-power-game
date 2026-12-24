// MEGA POWER CBE: Verify a saved incoming CBE SMS against the official receipt API.
// This endpoint never credits a wallet from SMS text alone.
export async function onRequestPost({ request, env }) {
  try {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
      return json({ success: false, error: "Server configuration missing" }, 500);
    }

    const body = await request.json();
    const smsId = String(body.smsId || "").trim();
    const receiptUrlInput = String(body.receiptUrl || "").trim();
    const receiptTokenInput = String(body.receiptToken || "").trim();
    const inputMatch = receiptUrlInput.match(/^https:\/\/mbreciept\.cbe\.com\.et\/v2-([A-Za-z0-9]{8,100})\/?$/i);
    const receiptToken = inputMatch ? inputMatch[1] : receiptTokenInput;
    const suppliedUrl = inputMatch ? receiptUrlInput : "";

    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(smsId) ||
        !/^[A-Za-z0-9]{8,100}$/.test(receiptToken)) {
      return json({ success: false, error: "A valid saved SMS ID and CBE receipt token are required" }, 400);
    }

    const key = env.SUPABASE_SERVICE_ROLE_KEY;
    const smsResponse = await fetch(
      `${env.SUPABASE_URL}/rest/v1/incoming_payment_sms?id=eq.${encodeURIComponent(smsId)}&payment_method=eq.CBE&select=id,transaction_reference,cbe_receipt_token,cbe_receipt_url,receipt_verified_at&limit=1`,
      { headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" } }
    );
    if (!smsResponse.ok) {
      return json({ success: false, error: "Could not load saved CBE SMS" }, 500);
    }

    const rows = await smsResponse.json();
    const sms = rows[0];
    if (!sms || sms.cbe_receipt_token !== receiptToken) {
      return json({ success: false, error: "Saved CBE SMS and receipt token do not match" }, 404);
    }
    if (sms.receipt_verified_at) {
      return json({ success: true, alreadyVerified: true, smsId, message: "CBE receipt was already verified" });
    }

    const receiptUrl = suppliedUrl || sms.cbe_receipt_url ||
      `https://mbreciept.cbe.com.et/v2-${receiptToken}`;
    const receiptResponse = await fetch(
      `https://mbreciept.cbe.com.et/api/receipt/v2-${encodeURIComponent(receiptToken)}`,
      { method: "GET", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15000) }
    );
    const receiptText = await receiptResponse.text();
    if (!receiptResponse.ok) {
      const detail = `CBE receipt API returned HTTP ${receiptResponse.status}`;
      await patchSmsDiagnostics(env, key, smsId, receiptUrl, receiptResponse.status, detail);
      return json({ success: false, smsId, receiptHttpStatus: receiptResponse.status,
        error: detail, walletCredited: false }, 409);
    }

    let receiptPayload;
    try { receiptPayload = JSON.parse(receiptText); }
    catch {
      const detail = "CBE receipt API response was not valid JSON";
      await patchSmsDiagnostics(env, key, smsId, receiptUrl, receiptResponse.status, detail);
      return json({ success: false, smsId, receiptHttpStatus: receiptResponse.status,
        error: detail, walletCredited: false }, 502);
    }
    if (!receiptPayload || typeof receiptPayload !== "object" || Array.isArray(receiptPayload)) {
      return json({ success: false, error: "CBE returned an invalid receipt response" }, 502);
    }

    const verifyResponse = await fetch(
      `${env.SUPABASE_URL}/rest/v1/rpc/mega_power_verify_cbe_admin_sms_receipt`,
      {
        method: "POST",
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          p_sms_id: smsId,
          p_receipt_token: receiptToken,
          p_receipt_payload: receiptPayload
        })
      }
    );
    const resultText = await verifyResponse.text();
    let result;
    try { result = resultText ? JSON.parse(resultText) : null; }
    catch { return json({ success: false, error: "CBE verification returned an invalid database response" }, 502); }

    if (!verifyResponse.ok || !result?.success) {
      const detail = result?.message || "CBE receipt verification failed";
      await patchSmsDiagnostics(env, key, smsId, receiptUrl, receiptResponse.status, detail);
      return json({ success: false, smsId, receiptHttpStatus: receiptResponse.status,
        error: detail, walletCredited: false }, 409);
    }
    await patchSmsDiagnostics(env, key, smsId, receiptUrl, receiptResponse.status, null);
    return json(result, 200);
  } catch (error) {
    return json({
      success: false,
      error: "CBE verification service error",
      detail: String(error?.message || error).slice(0,180),
      walletCredited: false
    }, 500);
  }
}

async function patchSmsDiagnostics(env, key, smsId, receiptUrl, httpStatus, error) {
  await fetch(`${env.SUPABASE_URL}/rest/v1/incoming_payment_sms?id=eq.${encodeURIComponent(smsId)}`, {
    method: "PATCH",
    headers: { apikey: key, Authorization: `Bearer ${key}`,
      "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify({
      cbe_receipt_url: receiptUrl,
      cbe_receipt_fetch_status: httpStatus,
      cbe_receipt_fetch_error: error,
      cbe_receipt_fetched_at: new Date().toISOString()
    })
  });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
  });
}
