// MEGA POWER - Public, subscribe-only LiveKit token for the active game stream.
import { supabaseRequest } from "./admin/_auth.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
  });
}

function base64Url(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function createViewerToken(env, roomName, identity) {
  const apiKey = String(env.LIVEKIT_API_KEY || "").trim();
  const apiSecret = String(env.LIVEKIT_API_SECRET || "").trim();
  if (!apiKey || !apiSecret || !env.LIVEKIT_URL) {
    throw new Error("Live video is temporarily unavailable.");
  }
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64Url(JSON.stringify({
    iss: apiKey,
    sub: identity,
    nbf: now - 5,
    iat: now,
    exp: now + 10 * 60,
    video: {
      roomJoin: true,
      room: roomName,
      canPublish: false,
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

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json();
    const gameId = String(body?.game_id || "").trim();
    const identity = String(body?.identity || "").trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(gameId) ||
        !/^[A-Za-z0-9_-]{12,80}$/.test(identity)) {
      return json({ success: false, error: "Invalid game or viewer identity." }, 400);
    }

    const games = await supabaseRequest(
      env,
      "games?id=eq." + encodeURIComponent(gameId) + "&deleted_at=is.null&select=id&limit=1"
    );
    if (!games?.length) return json({ success: false, error: "Game not found." }, 404);

    const sessions = await supabaseRequest(
      env,
      "mega_power_live_draw_sessions?game_id=eq." + encodeURIComponent(gameId) +
        "&status=eq.live&select=stream_input_uid&limit=1"
    );
    if (!sessions?.length || !sessions[0].stream_input_uid) {
      return json({ success: false, error: "The administrator has not started the live draw yet." }, 404);
    }

    const participantToken = await createViewerToken(env, sessions[0].stream_input_uid, identity);
    return json({
      success: true,
      server_url: String(env.LIVEKIT_URL).trim(),
      participant_token: participantToken
    });
  } catch (error) {
    console.error("MEGA_POWER LiveKit viewer token request failed:", error?.message || "unknown error");
    return json({ success: false, error: error.message || "Unable to join the live stream." }, 400);
  }
}
