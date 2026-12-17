
export async function onRequestPost({ request, env }) {
  try {
    // Authenticate the request from MacroDroid.
   const secret = request.headers.get("Authorization") || "";

if (!secret.startsWith("Bearer ") || !env.SMS_WEBHOOK_SECRET) {
  return json({
    success: false,
    error: "Authorization header or Cloudflare secret is missing"
  }, 401);
}

if (secret.slice(7) !== env.SMS_WEBHOOK_SECRET.trim()) {
  return json({
    success: false,
    error: "Secret does not match"
  }, 401);
}

    const body = await request.json();
    const sms = String(body.sms || "").trim();
    const sender = String(body.sender || "").trim();

    if (!sms) {
      return json({ success: false, error: "SMS message is missing" }, 400);
    }

    // Only accept successful CBE transfer messages.
    if (
      !/successfully transferred/i.test(sms) ||
      !/\bCBE\b/i.test(sms)
    ) {
      return json({
        success: false,
        error: "This is not a recognized CBE transfer SMS"
      }, 400);
    }

    // Extract the transfer amount.
    const amountMatch = sms.match(
      /total of ETB\s*([\d,]+(?:\.\d{1,2})?)/i
    );

    // Extract the receiving account suffix.
    const accountMatch = sms.match(
      /to account\s+\d+\*+(\d{4})/i
    );

    // Extract the CBE receipt URL reference, if present.
    const receiptMatch = sms.match(
      /https?:\/\/[^\s]+/i
    );

    const amount = amountMatch
      ? Number(amountMatch[1].replace(/,/g, ""))
      : null;

    const receivingAccountSuffix = accountMatch
      ? accountMatch[1]
      : null;

    const receiptUrl = receiptMatch
      ? receiptMatch[0].replace(/[),]+$/, "")
      : null;

    const receiptReference = receiptUrl
      ? receiptUrl.split("/").pop()
      : null;

    if (!amount || amount <= 0 || !receivingAccountSuffix) {
      return json({
        success: false,
        error: "Could not extract payment amount or receiving account",
        sender
      }, 400);
    }

    return json({
      success: true,
      message: "CBE SMS received and parsed. No wallet credited yet.",
      amount,
      receivingAccountSuffix,
      receiptReference,
      receiptUrl,
      sender
    });

  } catch (error) {
  return json({
    success: false,
    error: String(error),
    details: error.stack || null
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

