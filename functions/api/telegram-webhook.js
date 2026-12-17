
export async function onRequestPost({ request, env }) {
  try {
    // 1. Authenticate MacroDroid.
    const secret = request.headers.get("Authorization") || "";

    if (
      !secret.startsWith("Bearer ") ||
      !env.SMS_WEBHOOK_SECRET ||
      secret.slice(7).trim() !== env.SMS_WEBHOOK_SECRET.trim()
    ) {
      return json({ success: false, error: "Unauthorized" }, 401);
    }

    // 2. Read incoming SMS.
    const body = await request.json();
    const sms = String(body.sms || "").trim();
    const sender = String(body.sender || "").trim();

    if (!sms) {
      return json({ success: false, error: "SMS message is missing" }, 400);
    }

    // 3. Recognize incoming Telebirr payments only.
    const incomingTelebirr =
      /You have received ETB/i.test(sms) &&
      /Your transaction number is/i.test(sms);

    if (!incomingTelebirr) {
      return json({
        success: false,
        error: "Not a recognized incoming Telebirr payment"
      }, 400);
    }

    // 4. Extract amount and transaction reference.
    const amountMatch = sms.match(
      /You have received ETB\s*([\d,]+(?:\.\d{1,2})?)/i
    );

    const referenceMatch = sms.match(
      /Your transaction number is\s*([A-Z0-9]+)/i
    );

    if (!amountMatch || !referenceMatch) {
      return json({
        success: false,
        error: "Could not extract amount or transaction number"
      }, 400);
    }

    const amount = Number(amountMatch[1].replace(/,/g, ""));
    const transactionReference = referenceMatch[1].trim();

    if (!Number.isFinite(amount) || amount <= 0) {
      return json({ success: false, error: "Invalid amount" }, 400);
    }

    // 5. Connect to Supabase.
    const supabaseKey =
      env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_KEY;

    if (!env.SUPABASE_URL || !supabaseKey) {
      return json({
        success: false,
        error: "Supabase configuration is missing"
      }, 500);
    }

    // 6. Verify deposit and credit wallet atomically.
    const response = await fetch(
      `${env.SUPABASE_URL}/rest/v1/rpc/verify_telebirr_deposit`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": supabaseKey,
          "Authorization": `Bearer ${supabaseKey}`
        },
        body: JSON.stringify({
          p_transaction_reference: transactionReference,
          p_amount: amount,
          p_sms_message: sms
        })
      }
    );

    const resultText = await response.text();
    let result;

    try {
      result = JSON.parse(resultText);
    } catch {
      throw new Error("Supabase returned an invalid response: " + resultText);
    }

    if (!response.ok) {
      throw new Error(result.message || resultText);
    }

    return json({
      ...result,
      transactionReference,
      sender
    });

  } catch (error) {
    return json({
      success: false,
      error: String(error)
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
