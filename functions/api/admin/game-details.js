// MEGA POWER - Secure Admin Game Details and Reservation API
// GET loads an administrator's game details.
// POST securely reserves player numbers using wallet or verified direct payment.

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

async function authenticateGameDetailsAdmin(request, env) {
  const admin = await authenticateAdminRequest(request, env);

  const canManageGames =
    admin.isPlatformOwner === true ||
    admin.permissions?.some(
      permission => permission.permission_key === "games.manage"
    );

  if (!canManageGames) {
    throw new Error("403: You do not have permission to manage games.");
  }

  return admin;
}

function errorStatus(message) {
  if (message.startsWith("401:")) return 401;
  if (message.startsWith("403:")) return 403;
  return 400;
}

export async function onRequestGet({ request, env }) {
  try {
    const admin = await authenticateGameDetailsAdmin(request, env);

    const url = new URL(request.url);
    const gameId = url.searchParams.get("game_id");

    if (!gameId) {
      return json({
        success: false,
        error: "Missing game_id."
      }, 400);
    }

    const uuidPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (!uuidPattern.test(gameId)) {
      return json({
        success: false,
        error: "Invalid game ID."
      }, 400);
    }

    // Platform Owner can inspect any game. Other managers can inspect
    // only games assigned to their Telegram account.
    let gameQuery =
      "games?id=eq." + encodeURIComponent(gameId);

    if (!admin.isPlatformOwner) {
      gameQuery +=
        "&admin_telegram_user_id=eq." +
        encodeURIComponent(admin.telegramUserId);
    }

    gameQuery +=
      "&deleted_at=is.null&select=id,name,total_numbers,group_size,entry_fee,currency,reservation_policy,status,created_at&limit=1";

    const games = await supabaseRequest(env, gameQuery);

    if (!games || !games.length) {
      return json({
        success: false,
        error: "Game not found or you do not have permission to manage it."
      }, 404);
    }

    const encodedGameId = encodeURIComponent(gameId);

    const [slots, participants, payments, winners, winnerPrizes] = await Promise.all([
      supabaseRequest(
        env,
        "number_slots?game_id=eq." + encodedGameId +
        "&select=id,game_id,number,group_number,status,participant_id,reserved_at,created_at&order=number.asc"
      ),
      supabaseRequest(
        env,
        "participants?game_id=eq." + encodedGameId +
        "&select=id,game_id,telegram_user_id,telegram_username,full_name,created_at&order=created_at.desc"
      ),
      supabaseRequest(
        env,
        "payments?game_id=eq." + encodedGameId +
        "&select=id,game_id,participant_id,amount,payment_method,transaction_reference,status,confirmed_at,created_at&order=created_at.desc"
      ),
      supabaseRequest(
        env,
        "mega_power_game_draw_results?game_id=eq." + encodedGameId +
        "&select=id,game_id,place,slot_id,participant_id,winning_number,winner_name,player_telegram_user_id,prize_amount,draw_mode,drawn_by_telegram_user_id,created_at&order=place.asc"
      ),
      supabaseRequest(
        env,
        "game_prizes?game_id=eq." + encodedGameId +
        "&prize_type=eq.winner&select=place,prize_amount&order=place.asc"
      )
    ]);

    return json({
      success: true,
      game: { ...games[0], winner_count: (winnerPrizes || []).length },
      slots: slots || [],
      participants: participants || [],
      payments: payments || [],
      winners: winners || [],
      winnerPrizes: winnerPrizes || []
    });

  } catch (error) {
    const message = String(error.message || "Unable to load game details.");
    const status = errorStatus(message);

    return json({
      success: false,
      error: message.replace(/^(401|403):\s*/, "")
    }, status);
  }
}

// MEGA_POWER: Admin-assisted reservation of a player's selected numbers.
// The database RPC enforces game ownership, available slots, wallet balance,
// payment recording, wallet deduction, and administrator audit history.
export async function onRequestPost({ request, env }) {
  try {
    const admin = await authenticateGameDetailsAdmin(request, env);
    const body = await request.json();

    // MEGA POWER: Securely update an existing participant's Telegram username
    // so previously reserved numbers can open the player's Telegram profile.
    if (body?.action === "set_player_username") {
      const usernameGameId = String(body?.game_id || "").trim();
      const usernamePlayerId = String(body?.player_telegram_user_id || "").trim();
      const username = String(body?.player_telegram_username || "").trim().replace(/^@/, "");
      const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

      if (!uuidPattern.test(usernameGameId)) {
        return json({ success: false, error: "A valid game ID is required." }, 400);
      }
      if (!/^[1-9]\\d*$/.test(usernamePlayerId) || !Number.isSafeInteger(Number(usernamePlayerId))) {
        return json({ success: false, error: "A valid player Telegram ID is required." }, 400);
      }
      if (!/^[A-Za-z0-9_]{5,32}$/.test(username)) {
        return json({ success: false, error: "Enter a valid Telegram username (5–32 letters, numbers, or underscores)." }, 400);
      }

      let ownedGameQuery = "games?id=eq." + encodeURIComponent(usernameGameId);
      if (!admin.isPlatformOwner) {
        ownedGameQuery += "&admin_telegram_user_id=eq." + encodeURIComponent(admin.telegramUserId);
      }
      ownedGameQuery += "&select=id&limit=1";
      const ownedGames = await supabaseRequest(env, ownedGameQuery);
      if (!ownedGames || !ownedGames.length) {
        return json({ success: false, error: "Game not found or you do not have permission to manage it." }, 404);
      }

      const updated = await supabaseRequest(
        env,
        "participants?game_id=eq." + encodeURIComponent(usernameGameId) +
        "&telegram_user_id=eq." + encodeURIComponent(usernamePlayerId),
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({ telegram_username: username })
        }
      );
      if (!updated || !updated.length) {
        return json({ success: false, error: "No participant with that Telegram ID was found in this game." }, 404);
      }
      return json({ success: true, telegram_username: username });
    }

    return json({
      success: false,
      error: "Administrators cannot reserve player numbers. Players must reserve their own numbers in the customer game."
    }, 403);

    const gameId = String(body?.game_id || "").trim();
    const playerId = String(body?.player_telegram_user_id || "").trim();
    const playerName = String(body?.player_name || "").trim();
    const playerUsername = String(body?.player_telegram_username || "").trim().replace(/^@/, "");
    const numbers = body?.numbers;
    const paymentMode = String(body?.payment_mode || "").trim().toLowerCase();
    const paymentAmount = Number(body?.payment_amount);
    const paymentMethod = body?.payment_method
      ? String(body.payment_method).trim()
      : null;
    const transactionReference = body?.transaction_reference
      ? String(body.transaction_reference).trim()
      : null;

    const uuidPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (!uuidPattern.test(gameId)) {
      return json({ success: false, error: "A valid game ID is required." }, 400);
    }

    if (!/^[1-9]\d*$/.test(playerId) || !Number.isSafeInteger(Number(playerId))) {
      return json({ success: false, error: "Enter a valid player Telegram ID." }, 400);
    }

    if (playerName.length < 2 || playerName.length > 60 || /[<>]/.test(playerName)) {
      return json({ success: false, error: "Enter a valid player name." }, 400);
    }

    if (
      !Array.isArray(numbers) ||
      numbers.length < 1 ||
      numbers.length > 1000 ||
      numbers.some(number => !Number.isSafeInteger(number) || number < 1) ||
      new Set(numbers).size !== numbers.length
    ) {
      return json({ success: false, error: "Select valid, unique game numbers." }, 400);
    }

    if (!["wallet", "direct"].includes(paymentMode)) {
      return json({ success: false, error: "Choose a valid payment mode." }, 400);
    }

    if (!Number.isSafeInteger(paymentAmount) || paymentAmount < 1) {
      return json({ success: false, error: "The reservation payment amount is invalid." }, 400);
    }

    if (
      paymentMode === "direct" &&
      (!paymentMethod || paymentMethod.length > 80 || paymentMethod.toLowerCase() === "wallet")
    ) {
      return json({ success: false, error: "Enter a valid direct payment method." }, 400);
    }

    if (transactionReference && transactionReference.length > 150) {
      return json({ success: false, error: "Transaction reference is too long." }, 400);
    }

    const adminRole = admin.isPlatformOwner
      ? "super_admin"
      : (admin.roles?.[0]?.role_key || "admin");

    const reservation = await supabaseRequest(
      env,
      "rpc/mega_power_admin_reserve_player_numbers",
      {
        method: "POST",
        body: JSON.stringify({
          p_admin_telegram_user_id: admin.telegramUserId,
          p_admin_role: adminRole,
          p_game_id: gameId,
          p_player_telegram_user_id: playerId,
          p_player_name: playerName,
          p_numbers: numbers,
          p_payment_mode: paymentMode,
          p_payment_amount: paymentAmount,
          p_payment_method: paymentMethod,
          p_transaction_reference: transactionReference
        })
      }
    );

    if (!reservation || reservation.success !== true) {
      return json({
        success: false,
        error: reservation?.error || "The reservation could not be completed."
      }, 400);
    }

    if (playerUsername && /^[A-Za-z0-9_]{5,32}$/.test(playerUsername)) {
      await supabaseRequest(
        env,
        "participants?game_id=eq." + encodeURIComponent(gameId) +
        "&telegram_user_id=eq." + encodeURIComponent(playerId),
        {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ telegram_username: playerUsername })
        }
      );
    }

    return json({
      success: true,
      reservation
    });

  } catch (error) {
    const message = String(error.message || "Unable to complete reservation.");
    const status = errorStatus(message);

    return json({
      success: false,
      error: message.replace(/^(401|403):\s*/, "")
    }, status);
  }
}
