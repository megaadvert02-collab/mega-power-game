
// MEGA POWER - Secure Admin Game Management API

import {
  authenticateAdminRequest,
  supabaseRequest
} from "./_auth.js";

function jsonResponse(data, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store"
    }
  });
}

function getErrorStatus(error) {
  const match = String(error.message || "").match(/^(\d{3}):/);
  return match ? Number(match[1]) : 400;
}

function errorResponse(error) {
  return jsonResponse(
    {
      success: false,
      error: String(error.message || "Game management failed.")
        .replace(/^(401|403): /, "")
    },
    getErrorStatus(error)
  );
}

// Authenticate the current Telegram account and check game permissions.
async function authenticateGameAdmin(request, env) {
  const admin = await authenticateAdminRequest(request, env);

  const canManageGames =
    admin.isPlatformOwner ||
    admin.permissions.some(
      permission => permission.permission_key === "games.manage"
    );

  if (!canManageGames) {
    throw new Error("403: You do not have permission to manage games.");
  }

  return admin.telegramUserId;
}

// GET: List games owned by the authenticated administrator.
export async function onRequestGet({ request, env }) {
  try {
    const adminId = await authenticateGameAdmin(request, env);

    const games = await supabaseRequest(
      env,
      `games?admin_telegram_user_id=eq.${encodeURIComponent(adminId)}&deleted_at=is.null&select=*&order=created_at.desc`
    );

    return jsonResponse({
      success: true,
      games
    });

  } catch (error) {
    return errorResponse(error);
  }
}

// POST: Create a game for the authenticated administrator.
export async function onRequestPost({ request, env }) {
  try {
    const adminId = await authenticateGameAdmin(request, env);

    let body;

    try {
      body = await request.json();
    } catch {
      return jsonResponse({
        success: false,
        error: "Invalid JSON request."
      }, 400);
    }

    const {
      name,
      total_numbers,
      group_size,
      entry_fee,
      prize_1,
      prize_2,
      prize_3,
      winner_prizes,
      qualifiers = 0
    } = body;

    const winnerPrizes = Array.isArray(winner_prizes)
      ? winner_prizes
      : [prize_1, prize_2, prize_3];

    if (
      typeof name !== "string" ||
      !name.trim() ||
      !Number.isInteger(total_numbers) ||
      !Number.isInteger(group_size) ||
      !Number.isInteger(entry_fee) ||
      !Array.isArray(winnerPrizes) ||
      winnerPrizes.length < 1 ||
      winnerPrizes.length > 100 ||
      winnerPrizes.some(amount => !Number.isSafeInteger(amount) || amount < 0) ||
      !Number.isInteger(qualifiers)
    ) {
      return jsonResponse({
        success: false,
        error: "Please provide valid game details."
      }, 400);
    }

    const created = await supabaseRequest(
      env,
      "rpc/mega_power_create_admin_game_v2",
      {
        method: "POST",
        body: JSON.stringify({
          p_admin_telegram_user_id: adminId,
          p_name: name.trim(),
          p_total_numbers: total_numbers,
          p_group_size: group_size,
          p_entry_fee: entry_fee,
          p_winner_prizes: winnerPrizes,
          p_qualifiers: qualifiers
        })
      }
    );

    return jsonResponse({
      success: true,
      message: "Game created successfully.",
      game_id: created
    }, 201);

  } catch (error) {
    return errorResponse(error);
  }
}

// PATCH: Start a game and apply its free trial or commission.
export async function onRequestPatch({ request, env }) {
  try {
    const adminId = await authenticateGameAdmin(request, env);

    let body;

    try {
      body = await request.json();
    } catch {
      return jsonResponse({
        success: false,
        error: "Invalid JSON request."
      }, 400);
    }

    if (body.action === "rename") {
      const gameId = String(body.game_id || "").trim();
      const name = String(body.name || "").trim();
      const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!uuidPattern.test(gameId)) {
        return jsonResponse({ success: false, error: "A valid game ID is required." }, 400);
      }
      if (name.length < 2 || name.length > 100 || /[<>]/.test(name)) {
        return jsonResponse({ success: false, error: "Game name must be 2–100 characters." }, 400);
      }
      const updated = await supabaseRequest(
        env,
        "games?id=eq." + encodeURIComponent(gameId) +
          "&admin_telegram_user_id=eq." + encodeURIComponent(adminId) +
          "&deleted_at=is.null",
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({ name })
        }
      );
      if (!updated?.length) {
        return jsonResponse({ success: false, error: "Game not found or you do not own it." }, 404);
      }
      return jsonResponse({ success: true, message: "Game name updated.", name: updated[0].name });
    }

    if (body.action !== "start" || !body.game_id) {
      return jsonResponse({
        success: false,
        error: "A valid game_id and start action are required."
      }, 400);
    }

    const result = await supabaseRequest(
      env,
      "rpc/mega_power_start_admin_game",
      {
        method: "POST",
        body: JSON.stringify({
          p_game_id: body.game_id,
          p_admin_telegram_user_id: adminId
        })
      }
    );

    return jsonResponse({
      success: true,
      message: "Game started successfully.",
      charge_id: result
    });

  } catch (error) {
    return errorResponse(error);
  }
}


// MEGA POWER: Soft-delete only draft or finished games. Preserve all financial history.
export async function onRequestDelete({ request, env }) {
  try {
    const adminId = await authenticateGameAdmin(request, env);
    let body;
    try { body = await request.json(); }
    catch { return jsonResponse({ success: false, error: "Invalid JSON request." }, 400); }

    const gameId = String(body?.game_id || "").trim();
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidPattern.test(gameId)) {
      return jsonResponse({ success: false, error: "A valid game ID is required." }, 400);
    }

    const owned = await supabaseRequest(
      env,
      "games?id=eq." + encodeURIComponent(gameId) +
        "&admin_telegram_user_id=eq." + encodeURIComponent(adminId) +
        "&deleted_at=is.null&select=id,status&limit=1"
    );
    if (!owned?.length) {
      return jsonResponse({ success: false, error: "Game not found, already removed, or you do not own it." }, 404);
    }

    const status = String(owned[0].status || "").toLowerCase();
    if (!["draft", "closed", "completed"].includes(status)) {
      return jsonResponse({ success: false, error: "Only a newly created draft or a closed/completed game can be deleted. Active games cannot be removed." }, 409);
    }

    const updated = await supabaseRequest(
      env,
      "games?id=eq." + encodeURIComponent(gameId) +
        "&admin_telegram_user_id=eq." + encodeURIComponent(adminId) +
        "&deleted_at=is.null",
      {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          deleted_at: new Date().toISOString(),
          deleted_by_telegram_user_id: adminId
        })
      }
    );
    if (!updated?.length) {
      return jsonResponse({ success: false, error: "The game could not be removed. Refresh and try again." }, 409);
    }
    return jsonResponse({ success: true, message: "Game removed. Financial and audit history preserved." });
  } catch (error) {
    return errorResponse(error);
  }
}
