import { notifyMegaPowerWinners } from "./_winner-notifications.js";
// MEGA POWER - LiveKit live draw API (live video only; no recording).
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

function base64Url(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function createLiveKitToken(env, roomName, identity, canPublish) {
  const apiKey = String(env.LIVEKIT_API_KEY || "").trim();
  const apiSecret = String(env.LIVEKIT_API_SECRET || "").trim();
  if (!apiKey || !apiSecret || !env.LIVEKIT_URL) {
    throw new Error("LiveKit is not fully configured. Check LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET in Cloudflare Pages.");
  }

  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64Url(JSON.stringify({
    iss: apiKey,
    sub: identity,
    nbf: now - 5,
    iat: now,
    exp: now + 60 * 60,
    video: {
      roomJoin: true,
      room: roomName,
      canPublish: Boolean(canPublish),
      canSubscribe: true,
      canPublishData: false
    }
  }));
  const unsigned = header + "." + payload;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(apiSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(unsigned));
  return unsigned + "." + base64Url(new Uint8Array(signature));
}

async function getSession(env, gameId) {
  const rows = await supabaseRequest(
    env,
    "mega_power_live_draw_sessions?game_id=eq." + encodeURIComponent(gameId) +
      "&select=id,game_id,admin_telegram_user_id,stream_input_uid,player_url,status,started_at,ended_at&limit=1"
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
  return {
    id: row.id,
    status: row.status,
    room_name: row.stream_input_uid,
    server_url: row.player_url,
    started_at: row.started_at,
    ended_at: row.ended_at
  };
}

// Keep the existing MEGA POWER payment gate: every number must be linked to a confirmed payment.
async function verifyGamePayments(env, game) {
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
}

async function startLiveKitDraw(env, admin, game) {
  await verifyGamePayments(env, game);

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
  const roomName = "mega-power-live-draw-" + game.id;
  const serverUrl = String(env.LIVEKIT_URL || "").trim();
  const existingSessionUsesLiveKit = existingSession &&
    String(existingSession.player_url || "").replace(/\/$/, "") === serverUrl.replace(/\/$/, "") &&
    existingSession.stream_input_uid === roomName;
  if (existingWinners?.length ||
      (existingSessionUsesLiveKit && existingSession.status === "live")) {
    throw new Error("A live draw session is already active or winners have already been confirmed for this game.");
  }

  const identity = "admin-" + crypto.randomUUID();
  const token = await createLiveKitToken(env, roomName, identity, true);
  const startedAt = new Date().toISOString();
  const sessionValues = {
    admin_telegram_user_id: admin.telegramUserId,
    stream_input_uid: roomName,
    player_url: serverUrl,
    status: "live",
    started_at: startedAt,
    ended_at: null,
    recording_video_uid: null,
    recorded_at: null
  };

  if (existingSession) {
    await saveSession(env, game.id, sessionValues);
  } else {
    await supabaseRequest(env, "mega_power_live_draw_sessions", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ game_id: game.id, ...sessionValues })
    });
  }
  await supabaseRequest(env, "mega_power_public_draw_states?on_conflict=game_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({
      game_id: game.id,
      mode: "manual_live",
      status: "live",
      roll_started_at: null,
      roll_seed: null,
      winners: [],
      updated_at: startedAt
    })
  });

  return {
    server_url: serverUrl,
    participant_token: token,
    session: publicSession(await getSession(env, game.id))
  };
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
    return json({ success: true, session: publicSession(await getSession(env, gameId)) });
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

    if (action === "start") {
      return json({ success: true, ...await startLiveKitDraw(env, admin, game) });
    }

    const row = await getSession(env, gameId);
    if (!row || String(row.admin_telegram_user_id) !== String(admin.telegramUserId) && !admin.isPlatformOwner) {
      return json({ success: false, error: "No live draw session was found for this game." }, 404);
    }

    if (action === "finish") {
      if (row.status === "ended_no_recording") {
        return json({ success: true, session: publicSession(row) });
      }
      const endedAt = row.ended_at || new Date().toISOString();
      const updated = await saveSession(env, gameId, {
        status: "ended_no_recording",
        ended_at: endedAt
      });
      await supabaseRequest(env, "mega_power_public_draw_states?on_conflict=game_id", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({
          game_id: gameId,
          mode: "manual_live",
          status: "awaiting_winner",
          roll_started_at: null,
          roll_seed: null,
          updated_at: endedAt
        })
      });
      return json({ success: true, session: publicSession(updated?.[0] || { ...row, status: "ended_no_recording" }) });
    }

    if (action === "claim") {
      if (row.status !== "ended_no_recording") {
        return json({ success: false, error: "End the live stream before confirming winners." }, 400);
      }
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
      const allWinners = await supabaseRequest(env,
        "mega_power_game_draw_results?game_id=eq." + encodeURIComponent(gameId) +
        "&select=place,winning_number,winner_name,prize_amount,draw_mode,created_at&order=place.asc");
      const games = await supabaseRequest(env,
        "games?id=eq." + encodeURIComponent(gameId) + "&select=status&limit=1");
      const publicWinners = (allWinners || []).map(winner => ({
        place: winner.place,
        winning_number: winner.winning_number,
        winner_name: winner.winner_name || "Player",
        prize_amount: winner.prize_amount || 0,
        draw_mode: "manual_live",
        created_at: winner.created_at
      }));
      await supabaseRequest(env, "mega_power_public_draw_states?on_conflict=game_id", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({
          game_id: gameId,
          mode: "manual_live",
          status: String(games?.[0]?.status || "").toLowerCase() === "completed" ? "completed" : "revealing",
          roll_started_at: null,
          roll_seed: null,
          winners: publicWinners,
          updated_at: new Date().toISOString()
        })
      });
      const winnerNotifications = await notifyMegaPowerWinners(env, gameId, result.winner || result.winners || []);
      return json({ success: true, ...result, winner_notifications: winnerNotifications });
    }

    return json({ success: false, error: "Choose a valid live-draw action." }, 400);
  } catch (error) {
    const message = String(error.message || "Live draw request failed.");
    return json({ success: false, error: message.replace(/^(401|403):\s*/, "") }, errorStatus(message));
  }
}
