
export async function onRequestGet({ request, env }) {
  let sms = "";

  try {
    // 1. Authenticate the SMS webhook
    const url = new URL(request.url);
    const secret = url.searchParams.get("secret") || "";

    if (
      !secret ||
      !env.SMS_WEBHOOK_SECRET ||
      secret.trim() !== env.SMS_WEBHOOK_SECRET.trim()
    ) {
      return json({ success: false, error: "Unauthorized" }, 401);
    }

    // 2. Read incoming SMS
    sms = (url.searchParams.get("sms") || "").trim();

    const diagnostics = {
      smsReceived: sms,
      contentLength: sms.length,
      contentType: "URL query parameter",
      paymentMethod: null,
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

    // 3. Detect incoming Telebirr or CBE payment
    let paymentMethod = null;
    let amountMatch = null;
    let reference = null;

    const incomingTelebirr =
      /You have received ETB/i.test(sms) &&
      /Your transaction number is/i.test(sms);

    const incomingCBE =
      /You have received ETB/i.test(sms) &&
      /https:\/\/mbreciept\.cbe\.com\.et\/v2-/i.test(sms);

    if (incomingTelebirr) {
      paymentMethod = "Telebirr";

      amountMatch = sms.match(
        /You have received ETB\s*([\d,]+(?:\.\d{1,2})?)/i
      );

      const referenceMatch = sms.match(
        /Your transaction number is\s*([A-Z0-9]+)/i
      );

      reference = referenceMatch ? referenceMatch[1].trim() : null;

    } else if (incomingCBE) {
      paymentMethod = "CBE";

      amountMatch = sms.match(
        /You have received ETB\s*([\d,]+(?:\.\d{1,2})?)/i
      );

      // Extract the CBE receipt URL, not the feedback URL
      const receiptMatch = sms.match(
        /https:\/\/mbreciept\.cbe\.com\.et\/v2-[^\s<>"']+/i
      );

      reference = receiptMatch
        ? receiptMatch[0].replace(/[),.;!?]+$/, "").trim()
        : null;
    }

    diagnostics.paymentMethod = paymentMethod;
    diagnostics.amountFound = !!amountMatch;
    diagnostics.referenceFound = !!reference;
    diagnostics.extractedAmount = amountMatch ? amountMatch[1] : null;
    diagnostics.extractedReference = reference;

    if (!paymentMethod) {
      return json({
        success: false,
        error: "Not a recognized incoming Telebirr or CBE payment",
        diagnostics
      }, 400);
    }

    if (!amountMatch || !reference) {
      return json({
        success: false,
        error: "Could not extract payment amount or transaction reference",
        diagnostics
      }, 400);
    }

    // 4. Validate amount (database stores whole ETB amounts)
    const amount = Number(amountMatch[1].replace(/,/g, ""));

    if (!Number.isSafeInteger(amount) || amount <= 0) {
      return json({
        success: false,
        error: "Invalid amount. Expected a positive whole ETB amount.",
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

    // 6. Save SMS and automatically match if a pending deposit exists
    const response = await fetch(
      `${env.SUPABASE_URL}/rest/v1/rpc/receive_payment_sms`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": supabaseKey,
          "Authorization": `Bearer ${supabaseKey}`
        },
        body: JSON.stringify({
          p_payment_method: paymentMethod,
          p_transaction_reference: reference,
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
        stage: "Supabase payment SMS processing",
        transactionReference: reference,
        diagnostics
      }, 500);
    }

    // 7. Return matching result
    return json({
      ...result,
      paymentMethod,
      transactionReference: reference,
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
