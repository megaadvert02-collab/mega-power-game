
export async function onRequestGet({ request, env }) {
  let sms = "";

  try {
    // 1. Read secret and SMS from URL query parameters
    const url = new URL(request.url);
    const secret = url.searchParams.get("secret") || "";

    if (
      !secret ||
      !env.SMS_WEBHOOK_SECRET ||
      secret.trim() !== env.SMS_WEBHOOK_SECRET.trim()
    ) {
      return json({ success: false, error: "Unauthorized" }, 401);
    }

    // 2. Read actual incoming SMS
    sms = (url.searchParams.get("sms") || "").trim();

    const diagnostics = {
      smsReceived: sms,
      contentLength: sms.length,
      contentType: "URL query parameter",
      incomingTelebirr: false,
      amountFound: false,
      referenceFound: false
    };

    if (!sms) {
      return json({
        success: false,
        error: "SMS message is missing",
        diagnostics
      }, 400);
    }

    // 3. Recognize incoming Telebirr payments
    const incomingTelebirr =
      /You have received ETB/i.test(sms) &&
      /Your transaction number is/i.test(sms);

    diagnostics.incomingTelebirr = incomingTelebirr;

    if (!incomingTelebirr) {
      return json({
        success: false,
        error: "Not a recognized incoming Telebirr payment",
        diagnostics
      }, 400);
    }

    // 4. Extract amount and transaction reference
    const amountMatch = sms.match(
      /You have received ETB\s*([\d,]+(?:\.\d{1,2})?)/i
    );

    const referenceMatch = sms.match(
      /Your transaction number is\s*([A-Z0-9]+)/i
    );

    diagnostics.amountFound = !!amountMatch;
    diagnostics.referenceFound = !!referenceMatch;

    diagnostics.extractedAmount = amountMatch
      ? amountMatch[1]
      : null;

    diagnostics.extractedReference = referenceMatch
      ? referenceMatch[1]
      : null;

    if (!amountMatch || !referenceMatch) {
      return json({
        success: false,
        error: "Could not extract amount or transaction number",
        diagnostics
      }, 400);
    }

    const amount = Number(amountMatch[1].replace(/,/g, ""));
    const transactionReference = referenceMatch[1].trim();

    if (!Number.isFinite(amount) || amount <= 0) {
      return json({
        success: false,
        error: "Invalid amount",
        diagnostics
      }, 400);
    }

    // 5. Connect to Supabase
    const supabaseKey =
      env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_KEY;

    if (!env.SUPABASE_URL || !supabaseKey) {
      return json({
        success: false,
        error: "Supabase configuration is missing",
        diagnostics
      }, 500);
    }

    // 6. Verify deposit and credit wallet atomically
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
      throw new Error(
        "Supabase returned an invalid response: " + resultText
      );
    }

    if (!response.ok) {
      return json({
        success: false,
        error: result.message || resultText,
        stage: "Supabase verification",
        transactionReference,
        diagnostics
      }, 500);
    }

    // 7. Successful response
    return json({
      ...result,
      transactionReference,
      sender: "",
      diagnostics
    });

  } catch (error) {
    return json({
      success: false,
      error: String(error),
      stage: "Webhook processing",
      diagnostics: {
        smsReceived: sms,
        contentLength: sms.length
      }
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
