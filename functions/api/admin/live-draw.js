// MEGA POWER - Secure Cloudflare live draw and recording API.
// Admin-only actions: start, finish, status, and confirm a recorded live-draw winner.
import { authenticateAdminRequest, supabaseRequest } from "./_auth.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
  });
}

function errorStatus(message) {
  if (message.startsWith("401:")) return 401;
  if (message.startsWith("403:")) return 403;
  return 400;
}

async function getAdmin(request, env) {
  const admin = await authenticateAdminRequest(request, env);
  const allowed = admin.isPlatformOwner === true ||
    admin.permissions?.some(item => item.permission_key === "games.manage");
  if (!allowed) throw new Error("403: You do not have permission to manage this game.");
  return admin;
}

async function getOwnedGame(env, admin, gameId) {
  let query = "games?id=eq." + encodeURIComponent(gameId);
  if (!admin.isPlatformOwner) {
    query += "&admin_telegram_user_id=eq." + encodeURIComponent(admin.telegramUserId);
  }
  query += "&deleted_at=is.null&select=id,name,total_numbers,status&limit=1";
  const games = await supabaseRequest(env, query);
  if (!games?.length) throw new Error("403: Game not found or you cannot manage it.");
  return games[0];
}

async function cloudflareRequest(env, path, options = {}) {
  if (!env.CLOUDFLARE_STREAM_ACCOUNT_ID || !env.CLOUDFLARE_STREAM_API_TOKEN) {
    throw new Error("Cloudflare Stream is not configured yet. Add the Stream Account ID and API Token to Cloudflare Pages environment variables.");
  }
  const accountId = String(env.CLOUDFLARE_STREAM_ACCOUNT_ID || "").trim();
  const apiToken = String(env.CLOUDFLARE_STREAM_API_TOKEN || "").trim();
  const response = await fetch(
    "https://api.cloudflare.com/client/v4/accounts/" +
      encodeURIComponent(accountId) + "/stream" + path,
    {
      ...options,
      headers: {
        Authorization: "Bearer " + apiToken,
        "Content-Type": "application/json",
        ...(options.headers || {})
      }
    }
  );
  let payload;
  try { payload = await response.json(); }
  catch { throw new Error("Cloudflare Stream returned an invalid response."); }
  if (!response.ok || payload?.success !== true) {
    const errors = Array.isArray(payload?.errors) ? payload.errors : [];
    const detail = errors.map(item => {
      const code = item?.code !== undefined && item?.code !== null
        ? " [Cloudflare error " + item.code + "]"
        : "";
      return (item?.message || "Unknown Cloudflare API error") + code;
    }).join("; ");
    // Log only upstream status and error details. Never log API tokens,
    // Account IDs, publish URLs, or request authorization headers.
    console.error("MEGA_POWER Cloudflare Stream API request failed", {
      path,
      httpStatus: response.status,
      errors: errors.map(item => ({
        code: item?.code ?? null,
        message: item?.message || null
      }))
    });
    throw new Error(
      "Cloudflare Stream request failed (HTTP " + response.status + "): " +
      (detail || "Cloudflare returned no error details.")
    );
  }
  return payload.result;
}

// MEGA POWER: Diagnose Cloudflare Stream token validity and account-level Stream access without exposing secrets.
async function diagnoseCloudflareStream(env) {
  if (!env.CLOUDFLARE_STREAM_API_TOKEN || !env.CLOUDFLARE_STREAM_ACCOUNT_ID) {
    return {
      configured: false,
      token: { checked: false, status: "missing configuration" },
      streamAccess: { checked: false, status: "missing configuration" }
    };
  }

  // Normalize accidental whitespace in Pages secrets before building Cloudflare requests.
  const accountId = String(env.CLOUDFLARE_STREAM_ACCOUNT_ID || "").trim();
  const apiToken = String(env.CLOUDFLARE_STREAM_API_TOKEN || "").trim();
  const rawAccountId = String(env.CLOUDFLARE_STREAM_ACCOUNT_ID || "");
  const rawApiToken = String(env.CLOUDFLARE_STREAM_API_TOKEN || "");
  const headers = {
    Authorization: "Bearer " + apiToken,
    Accept: "application/json"
  };
  // Account-owned tokens (cfat_) must use the account-scoped verification
  // endpoint. The user-scoped endpoint only verifies user tokens (cfut_).
  const isAccountToken = apiToken.startsWith("cfat_");
  const tokenApiBase = isAccountToken
    ? "https://api.cloudflare.com/client/v4/accounts/" + encodeURIComponent(accountId) + "/tokens"
    : "https://api.cloudflare.com/client/v4/user/tokens";

  let tokenResult;
  try {
    const verifyUrl = isAccountToken
      ? tokenApiBase + "/verify"
      : tokenApiBase + "/verify";
    const response = await fetch(verifyUrl, {
      method: "GET",
      headers,
      cache: "no-store"
    });
    const payload = await response.json();
    tokenResult = {
      checked: true,
      httpStatus: response.status,
      success: response.ok && payload?.success === true,
      status: payload?.result?.status || "unknown",
      tokenId: payload?.result?.id || null,
      errors: (payload?.errors || []).map(item => ({
        code: item?.code ?? null,
        message: item?.message || "Cloudflare token verification failed"
      }))
    };
  } catch {
    tokenResult = { checked: true, success: false, status: "request failed" };
  }

  // If this token has API Tokens Read permission, retrieve its configured policy scopes.
  // This is optional: Stream-only tokens may correctly receive 403 from this metadata endpoint.
  let tokenPolicyResult = { checked: false, status: "token verification did not return an ID" };
  if (tokenResult?.success && tokenResult?.tokenId) {
    try {
      const response = await fetch(
        tokenApiBase + "/" + encodeURIComponent(tokenResult.tokenId),
        { method: "GET", headers, cache: "no-store" }
      );
      const payload = await response.json();
      tokenPolicyResult = {
        checked: true,
        httpStatus: response.status,
        success: response.ok && payload?.success === true,
        name: payload?.result?.name || null,
        tokenPrefix: payload?.result?.token_prefix || null,
        tokenSuffix: payload?.result?.token_suffix || null,
        status: payload?.result?.status || null,
        policies: Array.isArray(payload?.result?.policies)
          ? payload.result.policies.map(policy => ({
              effect: policy?.effect || null,
              permissionGroups: Array.isArray(policy?.permission_groups)
                ? policy.permission_groups.map(group => group?.name || group?.meta?.label || group?.id)
                : [],
              resources: policy?.resources || {}
            }))
          : [],
        errors: (payload?.errors || []).map(item => ({
          code: item?.code ?? null,
          message: item?.message || "Cloudflare token policy lookup failed"
        }))
      };
    } catch {
      tokenPolicyResult = { checked: true, success: false, status: "request failed" };
    }
  }

  let streamResult;
  try {
    const response = await fetch(
      "https://api.cloudflare.com/client/v4/accounts/" +
        encodeURIComponent(accountId) + "/stream/live_inputs",
      { method: "GET", headers, cache: "no-store" }
    );
    const payload = await response.json();
    streamResult = {
      checked: true,
      httpStatus: response.status,
      success: response.ok && payload?.success === true,
      liveInputCount: Array.isArray(payload?.result?.liveInputs)
        ? payload.result.liveInputs.length
        : null,
      errors: (payload?.errors || []).map(item => ({
        code: item?.code ?? null,
        message: item?.message || "Cloudflare Stream access check failed"
      }))
    };
  } catch {
    streamResult = { checked: true, success: false, status: "request failed" };
  }

  return {
    configured: true,
    credentialDiagnostics: {
      tokenPrefix: apiToken.slice(0, 5),
      tokenLength: apiToken.length,
      tokenHasWhitespace: /\s/.test(rawApiToken),
      accountIdLength: accountId.length,
      accountIdFormatValid: /^[a-f0-9]{32}$/i.test(accountId),
      accountIdSuffix: accountId.slice(-4),
      accountIdHasWhitespace: /\s/.test(rawAccountId)
    },
    token: tokenResult,
    tokenPolicies: tokenPolicyResult,
    streamAccess: streamResult
  };
}

async function getSession(env, gameId) {
  const rows = await supabaseRequest(
    env,
    "mega_power_live_draw_sessions?game_id=eq." + encodeURIComponent(gameId) +
      "&select=id,game_id,admin_telegram_user_id,stream_input_uid,player_url,recording_video_uid,status,started_at,ended_at,recorded_at&limit=1"
  );
  return rows?.[0] || null;
}

async function saveSession(env, gameId, patch) {
  return await supabaseRequest(
    env,
    "mega_power_live_draw_sessions?game_id=eq." + encodeURIComponent(gameId),
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(patch)
    }
  );
}

function publicSession(row) {
  if (!row) return null;
  const origin = new URL(row.player_url).origin;
  return {
    id: row.id,
    status: row.status,
    player_url: row.player_url,
    recording_url: row.recording_video_uid
      ? origin + "/" + encodeURIComponent(row.recording_video_uid) + "/iframe"
      : null,
    started_at: row.started_at,
    ended_at: row.ended_at,
    recorded_at: row.recorded_at
  };
}

async function updateRecordingStatus(env, row) {
  if (!row || ["recorded", "failed", "ended_no_recording"].includes(row.status)) return row;
  const origin = new URL(row.player_url).origin;
  const lifecycleResponse = await fetch(
    origin + "/" + encodeURIComponent(row.stream_input_uid) + "/lifecycle",
    { headers: { Accept: "application/json" }, cache: "no-store" }
  );
  if (!lifecycleResponse.ok) return row;
  const lifecycle = await lifecycleResponse.json();

  if (lifecycle?.live === true) {
    if (row.status !== "live") {
      const updated = await saveSession(env, row.game_id, { status: "live" });
      row = updated?.[0] || { ...row, status: "live" };
    }
    return row;
  }

  const videoUid = lifecycle?.videoUID || row.recording_video_uid;
  if (!videoUid) return row;

  if (row.status !== "recording" || row.recording_video_uid !== videoUid) {
    const updated = await saveSession(env, row.game_id, {
      status: "recording",
      recording_video_uid: videoUid
    });
    row = updated?.[0] || { ...row, status: "recording", recording_video_uid: videoUid };
  }

  const video = await cloudflareRequest(
    env,
    "/" + encodeURIComponent(videoUid),
    { method: "GET" }
  );
  if (video?.readyToStream === true || video?.status?.state === "ready") {
    const updated = await saveSession(env, row.game_id, {
      status: "recorded",
      recording_video_uid: videoUid,
      recorded_at: new Date().toISOString()
    });
    row = updated?.[0] || {
      ...row,
      status: "recorded",
      recording_video_uid: videoUid,
      recorded_at: new Date().toISOString()
    };
  }
  return row;
}

async function startLiveInput(env, admin, game) {
  const slots = await supabaseRequest(
    env,
    "number_slots?game_id=eq." + encodeURIComponent(game.id) +
      "&select=id,status,participant_id"
  );
  if (!slots || slots.length !== Number(game.total_numbers) ||
      slots.some(slot => !["reserved", "paid"].includes(String(slot.status || "").toLowerCase()))) {
    throw new Error("The live draw is locked until every game number is reserved or paid.");
  }

  const slotIds = slots.map(slot => slot.id);
  const links = await supabaseRequest(
    env,
    "payment_slots?slot_id=in.(" + slotIds.map(encodeURIComponent).join(",") + ")&select=slot_id,payment_id"
  );
  const paymentIds = [...new Set((links || []).map(link => link.payment_id).filter(Boolean))];
  if (!paymentIds.length) {
    throw new Error("Every game number must have a confirmed payment before the live draw.");
  }
  const payments = await supabaseRequest(
    env,
    "payments?id=in.(" + paymentIds.map(encodeURIComponent).join(",") + ")" +
      "&game_id=eq." + encodeURIComponent(game.id) +
      "&select=id,status,participant_id"
  );
  const paymentById = new Map((payments || []).map(payment => [String(payment.id), payment]));
  const slotById = new Map(slots.map(slot => [String(slot.id), slot]));
  const paidSlots = new Set();
  for (const link of links || []) {
    const payment = paymentById.get(String(link.payment_id));
    const slot = slotById.get(String(link.slot_id));
    if (payment?.status === "confirmed" && slot &&
        String(payment.participant_id) === String(slot.participant_id)) {
      paidSlots.add(String(link.slot_id));
    }
  }
  if (slots.some(slot => !paidSlots.has(String(slot.id)))) {
    throw new Error("Every game number must have a confirmed payment before the live draw.");
  }

  const existingWinners = await supabaseRequest(
    env,
    "mega_power_game_draw_results?game_id=eq." + encodeURIComponent(game.id) +
      "&select=id,draw_mode&limit=100"
  );
  if (existingWinners?.length && existingWinners.some(item => item.draw_mode !== "manual_live")) {
    throw new Error("This game has already started with another draw mode.");
  }
  if (String(game.status).toLowerCase() === "completed") {
    throw new Error("This game has already been completed.");
  }

  const existingSession = await getSession(env, game.id);
  if (existingSession) {
    throw new Error("Manual 2 has already been started for this game. Use the saved session on this page.");
  }

  const input = await cloudflareRequest(env, "/live_inputs", {
    method: "POST",
    headers: { "Idempotency-Key": crypto.randomUUID() },
    body: JSON.stringify({
      enabled: true,
      meta: { name: "MEGA POWER live draw " + game.id, game_id: game.id },
      preferLowLatency: true,
      recording: {
        mode: "automatic",
        requireSignedURLs: false,
        hideLiveViewerCount: false,
        timeoutSeconds: 0
      }
    })
  });

  const publishUrl = input?.webRTC?.url;
  const playbackWhepUrl = input?.webRTCPlayback?.url;
  const inputUid = input?.uid;
  if (!publishUrl || !playbackWhepUrl || !inputUid) {
    throw new Error("Cloudflare did not return the browser live-stream details. Check that WebRTC Live is enabled for Stream.");
  }

  const playerUrl = new URL(playbackWhepUrl).origin + "/" +
    encodeURIComponent(inputUid) + "/iframe";

  try {
    await supabaseRequest(env, "mega_power_live_draw_sessions", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        game_id: game.id,
        admin_telegram_user_id: admin.telegramUserId,
        stream_input_uid: inputUid,
        player_url: playerUrl,
        status: "created"
      })
    });
  } catch (error) {
    try {
      await cloudflareRequest(env, "/live_inputs/" + encodeURIComponent(inputUid), { method: "DELETE" });
    } catch {}
    throw error;
  }

  // The WHIP publish URL contains the stream secret. It is returned only to the
  // authenticated admin who starts this stream and is never stored in Supabase.
  return { publish_url: publishUrl, session: publicSession(await getSession(env, game.id)) };
}

export async function onRequestGet({ request, env }) {
  try {
    const admin = await getAdmin(request, env);
    const url = new URL(request.url);
    const gameId = String(url.searchParams.get("game_id") || "").trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(gameId)) {
      return json({ success: false, error: "A valid game ID is required." }, 400);
    }
    await getOwnedGame(env, admin, gameId);
    let row = await getSession(env, gameId);
    if (row) row = await updateRecordingStatus(env, row);
    return json({ success: true, session: publicSession(row) });
  } catch (error) {
    const message = String(error.message || "Unable to load live draw.");
    return json({ success: false, error: message.replace(/^(401|403):\s*/, "") }, errorStatus(message));
  }
}

export async function onRequestPost({ request, env }) {
  try {
    const admin = await getAdmin(request, env);
    const body = await request.json();
    const gameId = String(body?.game_id || "").trim();
    const action = String(body?.action || "").trim().toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(gameId)) {
      return json({ success: false, error: "A valid game ID is required." }, 400);
    }
    const game = await getOwnedGame(env, admin, gameId);

    if (action === "diagnose") {
      return json({ success: true, diagnostic: await diagnoseCloudflareStream(env) });
    }

    if (action === "start") {
      const result = await startLiveInput(env, admin, game);
      return json({ success: true, ...result });
    }

    const row = await getSession(env, gameId);
    if (!row || String(row.admin_telegram_user_id) !== String(admin.telegramUserId) && !admin.isPlatformOwner) {
      return json({ success: false, error: "No live draw session was found for this game." }, 404);
    }

    if (action === "finish") {
      if (row.status === "recorded") {
        return json({ success: true, session: publicSession(row) });
      }
      const updated = await saveSession(env, gameId, {
        status: "ending",
        ended_at: row.ended_at || new Date().toISOString()
      });
      return json({ success: true, session: publicSession(updated?.[0] || { ...row, status: "ending" }) });
    }

    if (action === "claim") {
      const winningNumber = Number(body?.winning_number);
      if (!Number.isSafeInteger(winningNumber) || winningNumber < 1) {
        return json({ success: false, error: "Enter a valid winning number." }, 400);
      }
      const result = await supabaseRequest(env, "rpc/mega_power_record_live_draw_winner", {
        method: "POST",
        body: JSON.stringify({
          p_game_id: gameId,
          p_admin_telegram_user_id: admin.telegramUserId,
          p_winning_number: winningNumber
        })
      });
      if (!result?.success) {
        return json({ success: false, error: "The winning number could not be confirmed." }, 400);
      }
      return json({ success: true, ...result });
    }

    return json({ success: false, error: "Choose a valid live-draw action." }, 400);
  } catch (error) {
    const message = String(error.message || "Live draw request failed.");
    return json({ success: false, error: message.replace(/^(401|403):\s*/, "") }, errorStatus(message));
  }
}
