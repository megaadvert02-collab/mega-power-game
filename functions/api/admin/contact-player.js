// MEGA POWER - Telegram-ID Based Private Player Contact API
// Allows an authorized game manager to message a participant through the customer bot.
// No phone number or Telegram username is required.

import {
  authenticateAdminRequest,
  supabaseRequest
} from "./_auth.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });
}

function errorStatus(message) {
  if (message.startsWith("401:")) return 401;
  if (message.startsWith("403:")) return 403;
  return 400;
}

export async function onRequestPost({ request, env }) {
  try {
    const admin = await authenticateAdminRequest(request, env);
    const canManageGames =
      admin.isPlatformOwner === true ||
      admin.permissions?.some(
        permission => permission.permission_key === "games.manage"
      );

    if (!canManageGames) {
      return json({ success: false, error: "You do not have permission to manage games." }, 403);
    }

    const body = await request.json();
    const gameId = String(body?.game_id || "").trim();
    const playerId = String(body?.player_telegram_user_id || "").trim();
    const message = String(body?.message || "").trim();
    const number = Number(body?.number);

    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidPattern.test(gameId)) {
      return json({ success: false, error: "A valid game ID is required." }, 400);
    }
    if (!/^[1-9]\d{0,19}$/.test(playerId)) {
      return json({ success: false, error: "A valid player Telegram ID is required." }, 400);
    }
    if (!Number.isSafeInteger(number) || number < 1) {
      return json({ success: false, error: "A valid reserved number is required." }, 400);
    }
    if (!message || message.length > 1000) {
      return json({ success: false, error: "Message must contain between 1 and 1000 characters." }, 400);
    }

    // Confirm that the caller owns or is authorized to manage this game.
    let gameQuery = "games?id=eq." + encodeURIComponent(gameId);
    if (!admin.isPlatformOwner) {
      gameQuery += "&admin_telegram_user_id=eq." + encodeURIComponent(admin.telegramUserId);
    }
    gameQuery += "&select=id,name&limit=1";
    const games = await supabaseRequest(env, gameQuery);
    if (!games?.length) {
      return json({ success: false, error: "Game not found or you do not have permission to manage it." }, 404);
    }

    // Confirm the Telegram ID is a participant in this game and owns the selected slot.
    const participants = await supabaseRequest(
      env,
      "participants?game_id=eq." + encodeURIComponent(gameId) +
      "&telegram_user_id=eq." + encodeURIComponent(playerId) +
      "&select=id,telegram_user_id,full_name&limit=1"
    );
    if (!participants?.length) {
      return json({ success: false, error: "This Telegram account is not a participant in the selected game." }, 404);
    }

    const participant = participants[0];
    const slots = await supabaseRequest(
      env,
      "number_slots?game_id=eq." + encodeURIComponent(gameId) +
      "&number=eq." + encodeURIComponent(number) +
      "&participant_id=eq." + encodeURIComponent(participant.id) +
      "&status=in.(reserved,paid)&select=id,number&limit=1"
    );
    if (!slots?.length) {
      return json({ success: false, error: "The selected number is not currently reserved by this player." }, 409);
    }

    // Use the customer-facing bot: players open the Mini App through this bot.
    const botToken = String(env.TELEGRAM_BOT_TOKEN || "").trim();
    if (!botToken) {
      return json({ success: false, error: "The MEGA POWER customer bot token is not configured on the server." }, 500);
    }

    const gameName = String(games[0].name || "MEGA POWER Game").slice(0, 80);
    const safeName = String(participant.full_name || "Player").slice(0, 60);
    const text = [
      "👋 Hello " + safeName + "!",
      "",
      "You have a new message from your MEGA POWER game admin.",
      "",
      "🎮 Game: " + gameName,
      "🔢 Your number: " + number,
      "",
      "💬 Message:",
      message,
      "",
      "— MEGA POWER"
    ].join("\n");

    const telegramResponse = await fetch(
      "https://api.telegram.org/bot" + botToken + "/sendMessage",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: playerId,
          text,
          disable_web_page_preview: true
        })
      }
    );

    let telegramResult;
    try {
      telegramResult = await telegramResponse.json();
    } catch {
      throw new Error("Telegram returned an invalid response.");
    }

    if (!telegramResponse.ok || telegramResult?.ok !== true) {
      const description = String(telegramResult?.description || "");
      if (/chat not found|bot can't initiate conversation|user is deactivated/i.test(description)) {
        return json({
          success: false,
          error: "Telegram could not deliver this message. The player must open the MEGA POWER bot and press Start before an admin can message them."
        }, 409);
      }
      return json({
        success: false,
        error: description || "Telegram could not deliver the message."
      }, 502);
    }

    return json({
      success: true,
      delivered: true,
      telegram_message_id: telegramResult.result?.message_id || null
    });
  } catch (error) {
    const message = String(error?.message || "Unable to send player message.");
    return json({
      success: false,
      error: message.replace(/^(401|403):\s*/, "")
    }, errorStatus(message));
  }
}
