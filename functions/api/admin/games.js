

// MEGA POWER - Admin Game Management API

import {
  supabaseRequest,
  hashAdminSessionToken,
  getAdminSessionCookie
} from "./_auth.js";

async function authenticateGameAdmin(request, env) {
  const token = getAdminSessionCookie(request);

  if (!token) {
    throw new Error("401: Admin login required.");
  }

  const tokenHash = await hashAdminSessionToken(env, token);

  const sessions = await supabaseRequest(
    env,
    `mega_power_admin_sessions?token_hash=eq.${encodeURIComponent(tokenHash)}&revoked_at=is.null&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&select=telegram_user_id&limit=1`
  );

  if (!sessions.length) {
    throw new Error("401: Admin session expired or invalid.");
  }

  const telegramUserId = sessions[0].telegram_user_id;

  const owners = await supabaseRequest(
    env,
    `mega_power_platform_owners?telegram_user_id=eq.${telegramUserId}&select=telegram_user_id&limit=1`
  );

  const assignments = await supabaseRequest(
    env,
    `mega_power_admin_assignments?telegram_user_id=eq.${telegramUserId}&status=eq.active&select=role_id`
  );

  if (!owners.length && !assignments.length) {
    throw new Error("403: Active administrator access required.");
  }

  let canManageGames = owners.length > 0;

  if (!canManageGames) {
    const roleIds = [...new Set(assignments.map(row => row.role_id))];

    for (const roleId of roleIds) {
      const rolePermissions = await supabaseRequest(
        env,
        `mega_power_role_permissions?role_id=eq.${roleId}&select=permission_id`
      );

      if (!rolePermissions.length) continue;

      const permissionIds = rolePermissions
        .map(row => row.permission_id)
        .filter(Boolean);

      if (!permissionIds.length) continue;

      const permissions = await supabaseRequest(
        env,
        `mega_power_admin_permissions?id=in.(${permissionIds.join(",")})&select=permission_key`
      );

      if (permissions.some(row => row.permission_key === "games.manage")) {
        canManageGames = true;
        break;
      }
    }
  }

  if (!canManageGames) {
    throw new Error("403: You do not have permission to manage games.");
  }

  return telegramUserId;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });
}

function getErrorStatus(error) {
  const match = String(error.message || "").match(/^(\d{3}):/);
  return match ? Number(match[1]) : 400;
}

// GET: List games owned by the logged-in administrator.
export async function onRequestGet({ request, env }) {
  try {
    const adminId = await authenticateGameAdmin(request, env);

    const games = await supabaseRequest(
      env,
      `games?admin_telegram_user_id=eq.${adminId}&select=*&order=created_at.desc`
    );

    return jsonResponse({ success: true, games });
  } catch (error) {
    return jsonResponse(
      { success: false, error: error.message },
      getErrorStatus(error)
    );
  }
}

// POST: Create a new game for the logged-in administrator.
export async function onRequestPost({ request, env }) {
  try {
    const adminId = await authenticateGameAdmin(request, env);

    let body;

    try {
      body = await request.json();
    } catch {
      return jsonResponse(
        { success: false, error: "Invalid JSON request." },
        400
      );
    }

    const {
      name,
      total_numbers,
      group_size,
      entry_fee,
      prize_1,
      prize_2,
      prize_3,
      qualifiers = 3
    } = body;

    if (
      typeof name !== "string" ||
      !name.trim() ||
      !Number.isInteger(total_numbers) ||
      !Number.isInteger(group_size) ||
      !Number.isInteger(entry_fee) ||
      !Number.isInteger(prize_1) ||
      !Number.isInteger(prize_2) ||
      !Number.isInteger(prize_3) ||
      !Number.isInteger(qualifiers)
    ) {
      return jsonResponse(
        { success: false, error: "Please provide valid game details." },
        400
      );
    }

    const created = await supabaseRequest(
      env,
      "rpc/mega_power_create_admin_game",
      {
        method: "POST",
        body: JSON.stringify({
          p_admin_telegram_user_id: adminId,
          p_name: name.trim(),
          p_total_numbers: total_numbers,
          p_group_size: group_size,
          p_entry_fee: entry_fee,
          p_prize_1: prize_1,
          p_prize_2: prize_2,
          p_prize_3: prize_3,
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
    return jsonResponse(
      { success: false, error: error.message },
      getErrorStatus(error)
    );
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
      return jsonResponse(
        { success: false, error: "Invalid JSON request." },
        400
      );
    }

    if (body.action !== "start" || !body.game_id) {
      return jsonResponse(
        { success: false, error: "A valid game_id and start action are required." },
        400
      );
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
    return jsonResponse(
      { success: false, error: error.message },
      getErrorStatus(error)
    );
  }
}
