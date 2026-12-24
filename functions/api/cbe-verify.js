// MEGA POWER CBE: Verify a saved incoming CBE SMS against the official receipt API.
// This endpoint never credits a wallet from SMS text alone.
export async function onRequestPost({ request, env }) {
  try {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
      return json({ success: false, error: "Server configuration missing" }, 500);
    }

    const body = await request.json();
    const smsId = String(body.smsId || "").trim();
    const receiptToken = String(body.receiptToken || "").trim();

    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(smsId) ||
        !/^[A-Za-z0-9]{8,100}$/.test(receiptToken)) {
      return json({ success: false, error: "A valid saved SMS ID and CBE receipt token are required" }, 400);
    }

    const key = env.SUPABASE_SERVICE_ROLE_KEY;
    const smsResponse = await fetch(
      `${env.SUPABASE_URL}/rest/v1/incoming_payment_sms?id=eq.${encodeURIComponent(smsId)}&payment_method=eq.CBE&select=id,transaction_reference,receipt_verified_at&limit=1`,
      { headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" } }
    );
    if (!smsResponse.ok) {
      return json({ success: false, error: "Could not load saved CBE SMS" }, 500);
    }

    const rows = await smsResponse.json();
    const sms = rows[0];
    if (!sms || sms.transaction_reference !== receiptToken) {
      return json({ success: false, error: "Saved CBE SMS and receipt token do not match" }, 404);
    }
    if (sms.receipt_verified_at) {
      return json({ success: true, alreadyVerified: true, smsId, message: "CBE receipt was already verified" });
    }

    const receiptResponse = await fetch(
      `https://mb.cbe.com.et/api/v1/transactions/public/transaction-detail/${encodeURIComponent(receiptToken)}`,
      { method: "GET", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10000) }
    );
    if (!receiptResponse.ok) {
      return json({ success: false, error: "CBE receipt could not be verified; the saved SMS remains pending" }, 409);
    }

    const receiptPayload = await receiptResponse.json();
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
      return json({ success: false, error: result?.message || "CBE receipt verification failed" }, 409);
    }
    return json(result, 200);
  } catch (error) {
    return json({
      success: false,
      error: "CBE verification service error",
      detail: String(error?.message || error)
    }, 500);
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
  });
}
