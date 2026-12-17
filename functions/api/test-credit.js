
export async function onRequestPost({ request, env }) {
  try {
    // Authenticate MacroDroid
    const auth = request.headers.get("Authorization") || "";

    if (
      !auth.startsWith("Bearer ") ||
      !env.SMS_WEBHOOK_SECRET ||
      auth.slice(7).trim() !== env.SMS_WEBHOOK_SECRET.trim()
    ) {
      return json({ success: false, error: "Unauthorized" }, 401);
    }

    // Read test request
    const body = await request.json();

    if (
      body.telegram_user_id !== 8479565450 &&
      body.telegram_user_id !== "8479565450"
    ) {
      return json({ success: false, error: "Invalid test user" }, 400);
    }

    const supabaseKey =
      env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_KEY;

    if (!env.SUPABASE_URL || !supabaseKey) {
      return json({
        success: false,
        error: "Supabase configuration missing"
      }, 500);
    }

    // Call the restricted, one-time test function
    const response = await fetch(
      `${env.SUPABASE_URL}/rest/v1/rpc/test_wallet_credit`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": supabaseKey,
          "Authorization": `Bearer ${supabaseKey}`
        },
        body: JSON.stringify({
          p_telegram_user_id: 8479565450,
          p_reference: "INC123",
          p_amount: 200
        })
      }
    );

    const resultText = await response.text();

    let result;
    try {
      result = JSON.parse(resultText);
    } catch {
      return json({
        success: false,
        error: "Invalid Supabase response",
        details: resultText
      }, 500);
    }

    return json(result, response.status);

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
