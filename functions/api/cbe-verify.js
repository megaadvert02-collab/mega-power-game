
export async function onRequestPost({ request, env }) {
  try {
    if (
      !env.SUPABASE_URL ||
      !env.SUPABASE_SERVICE_ROLE_KEY
    ) {
      return json({ success: false, error: "Server configuration missing" }, 500);
    }

    const body = await request.json();

    const requestId = body.requestId;
    const receiptToken = body.receiptToken;

    if (
      typeof requestId !== "string" ||
      typeof receiptToken !== "string" ||
      !/^[A-Za-z0-9_-]{10,100}$/.test(receiptToken)
    ) {
      return json({ success: false, error: "Invalid request" }, 400);
    }

    // Load the pending CBE request from Supabase.
    const pendingResponse = await fetch(
      `${env.SUPABASE_URL}/rest/v1/cbe_deposit_requests?id=eq.${encodeURIComponent(requestId)}&select=id,receipt_token,status`,
      {
        headers: {
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
          Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`
        }
      }
    );

    if (!pendingResponse.ok) {
      return json({ success: false, error: "Could not load CBE request" }, 500);
    }

    const requests = await pendingResponse.json();
    const pending = requests[0];

    if (!pending || pending.status !== "pending") {
      return json({ success: false, error: "Pending CBE request not found" }, 404);
    }

    if (pending.receipt_token !== receiptToken) {
      return json({ success: false, error: "Receipt token mismatch" }, 400);
    }

    // Fetch the receipt directly from CBE.
    const cbeResponse = await fetch(
      `https://mb.cbe.com.et/api/v1/transactions/public/transaction-detail/${encodeURIComponent(receiptToken)}`,
      {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10000)
      }
    );

    if (!cbeResponse.ok) {
      return json({ success: false, error: "CBE receipt could not be verified" }, 400);
    }

    const receipt = await cbeResponse.json();

    if (!receipt || typeof receipt !== "object") {
      return json({ success: false, error: "Invalid CBE response" }, 400);
    }

    // Complete verification and wallet credit in the CBE-only SQL function.
    const completeResponse = await fetch(
      `${env.SUPABASE_URL}/rest/v1/rpc/cbe_complete_deposit`,
      {
        method: "POST",
        headers: {
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
          Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          p_request_id: requestId,
          p_receipt_payload: receipt
        })
      }
    );

    const result = await completeResponse.json();

    if (!completeResponse.ok) {
      return json({ success: false, error: "CBE verification failed" }, 400);
    }

    return json(result, result.success ? 200 : 400);

  } catch (error) {
    return json({ success: false, error: "CBE verification service error" }, 500);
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
