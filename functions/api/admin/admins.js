
// MEGA POWER - Secure Super Admin Administrator Management API

import {
  authenticateAdminRequest,
  supabaseRequest
} from "./_auth.js";

function jsonResponse(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store" }
  });
}

function errorResponse(error) {
  const message = error.message || "Administrator management failed.";

  const status = message.startsWith("401:")
    ? 401
    : message.startsWith("403:")
      ? 403
      : 400;

  return jsonResponse({
    success: false,
    error: message.replace(/^(401|403): /, "")
  }, status);
}

async function requireAdminManager(request, env) {
  const admin = await authenticateAdminRequest(request, env);

  const canManage =
    admin.isPlatformOwner ||
    admin.permissions.some(
      permission => permission.permission_key === "admins.manage"
    );

  if (!canManage) {
    throw new Error("403: You do not have permission to manage administrators.");
  }

  return admin;
}

async function getPlatformOwnerId(env) {
  const owners = await supabaseRequest(
    env,
    "mega_power_platform_owners?select=telegram_user_id&singleton=eq.true&limit=1"
  );

  if (!owners.length) {
    throw new Error("Platform Owner record was not found.");
  }

  return String(owners[0].telegram_user_id);
}

async function getTargetAssignments(env, telegramUserId) {
  return await supabaseRequest(
    env,
    `mega_power_admin_assignments?select=id,role_id,status,telegram_user_id&telegram_user_id=eq.${encodeURIComponent(telegramUserId)}`
  );
}

async function isTargetSuperAdmin(env, assignments) {
  const roleIds = [
    ...new Set(assignments.map(item => item.role_id))
  ];

  if (!roleIds.length) return false;

  const roles = await supabaseRequest(
    env,
    `mega_power_admin_roles?select=id,role_key&id=in.(${roleIds.join(",")})`
  );

  return roles.some(role => role.role_key === "super_admin");
}

async function revokeTargetSessions(env, telegramUserId) {
  await supabaseRequest(
    env,
    `mega_power_admin_sessions?telegram_user_id=eq.${encodeURIComponent(telegramUserId)}&revoked_at=is.null`,
    {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        revoked_at: new Date().toISOString()
      })
    }
  );
}

// GET: View all registered administrators.
export async function onRequestGet({ request, env }) {
  try {
    const currentAdmin = await requireAdminManager(request, env);

    const [
      assignments,
      roles,
      owners,
      wallets,
      profiles
    ] = await Promise.all([
      supabaseRequest(
        env,
        "mega_power_admin_assignments?select=id,telegram_user_id,role_id,status,assigned_by_telegram_user_id,created_at,updated_at&order=created_at.desc"
      ),
      supabaseRequest(
        env,
        "mega_power_admin_roles?select=id,role_key,role_name"
      ),
      supabaseRequest(
        env,
        "mega_power_platform_owners?select=telegram_user_id&singleton=eq.true&limit=1"
      ),
      supabaseRequest(
        env,
        "mega_power_admin_wallets?select=telegram_user_id,balance,free_trials_remaining"
      ),
      supabaseRequest(
        env,
        "mega_power_admin_profiles?select=telegram_user_id,display_name"
      )
    ]);

    const ownerId = String(owners[0]?.telegram_user_id || "");

    const administrators = assignments.map(assignment => {
      const role = roles.find(
        item => item.id === assignment.role_id
      );

      const wallet = wallets.find(
        item => String(item.telegram_user_id) ===
          String(assignment.telegram_user_id)
      );

      const isOwner =
        String(assignment.telegram_user_id) === ownerId;

      return {
        assignment_id: assignment.id,
        telegram_user_id: assignment.telegram_user_id,
        display_name: profiles.find(item => String(item.telegram_user_id) === String(assignment.telegram_user_id))?.display_name || "Administrator " + assignment.telegram_user_id,
        role_key: role?.role_key || "unknown",
        role_name: role?.role_name || "Unknown role",
        status: assignment.status,
        is_platform_owner: isOwner,
        wallet_balance: isOwner ? null : (wallet?.balance ?? 0),
        free_trials_remaining: isOwner ? null : (wallet?.free_trials_remaining ?? 0),
        assigned_by: assignment.assigned_by_telegram_user_id,
        created_at: assignment.created_at,
        updated_at: assignment.updated_at
      };
    });

    // Include the Platform Owner even if there is no assignment row.
    if (ownerId && !administrators.some(
      item => String(item.telegram_user_id) === ownerId
    )) {
      const wallet = wallets.find(
        item => String(item.telegram_user_id) === ownerId
      );

      administrators.unshift({
        assignment_id: null,
        telegram_user_id: ownerId,
        display_name: profiles.find(item => String(item.telegram_user_id) === ownerId)?.display_name || "Super Admin",
        role_key: "super_admin",
        role_name: "Super Administrator",
        status: "active",
        is_platform_owner: true,
        wallet_balance: null,
        free_trials_remaining: null,
        assigned_by: null,
        created_at: null,
        updated_at: null
      });
    }

    return jsonResponse({
      success: true,
      current_admin: {
        telegram_user_id: currentAdmin.telegramUserId,
        is_platform_owner: currentAdmin.isPlatformOwner
      },
      administrators
    });

  } catch (error) {
    return errorResponse(error);
  }
}

// POST: Add or reactivate an administrator.
export async function onRequestPost({ request, env }) {
  try {
    const currentAdmin = await requireAdminManager(request, env);
    const body = await request.json();

    const telegramUserId = Number(body.telegram_user_id);
    const roleKey = String(body.role_key || "").trim();
    const displayName = String(body.display_name || "").trim();

    if (displayName.length < 2 || displayName.length > 40) {
      return jsonResponse({
        success: false,
        error: "Administrator name must be between 2 and 40 characters."
      }, 400);
    }

    if (!Number.isSafeInteger(telegramUserId) || telegramUserId <= 0) {
      return jsonResponse({
        success: false,
        error: "A valid Telegram user ID is required."
      }, 400);
    }

    if (!roleKey) {
      return jsonResponse({
        success: false,
        error: "Administrator role is required."
      }, 400);
    }

    const ownerId = await getPlatformOwnerId(env);

    if (String(telegramUserId) === ownerId) {
      return jsonResponse({
        success: false,
        error: "The Platform Owner is already registered."
      }, 409);
    }

    if (
      roleKey === "super_admin" &&
      !currentAdmin.isPlatformOwner
    ) {
      return jsonResponse({
        success: false,
        error: "Only the Platform Owner can assign the Super Admin role."
      }, 403);
    }

    const matchingRoles = await supabaseRequest(
      env,
      `mega_power_admin_roles?select=id,role_key,role_name&role_key=eq.${encodeURIComponent(roleKey)}&limit=1`
    );

    if (!matchingRoles.length) {
      return jsonResponse({
        success: false,
        error: "The requested administrator role does not exist."
      }, 404);
    }

    const role = matchingRoles[0];

    await supabaseRequest(
      env,
      "mega_power_admin_assignments?on_conflict=telegram_user_id,role_id",
      {
        method: "POST",
        headers: {
          Prefer: "resolution=merge-duplicates,return=minimal"
        },
        body: JSON.stringify({
          telegram_user_id: telegramUserId,
          role_id: role.id,
          status: "active",
          assigned_by_telegram_user_id: currentAdmin.telegramUserId,
          updated_at: new Date().toISOString()
        })
      }
    );

    // Save the administrator's chosen welcome name.
    await supabaseRequest(
      env,
      "mega_power_admin_profiles?on_conflict=telegram_user_id",
      {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({
          telegram_user_id: telegramUserId,
          display_name: displayName,
          updated_at: new Date().toISOString()
        })
      }
    );

    // Initialize wallet only if one does not already exist.
    // Existing balance and free trial count are preserved.
    await supabaseRequest(
      env,
      "mega_power_admin_wallets?on_conflict=telegram_user_id",
      {
        method: "POST",
        headers: {
          Prefer: "resolution=ignore-duplicates,return=minimal"
        },
        body: JSON.stringify({
          telegram_user_id: telegramUserId,
          balance: 0,
          free_trials_remaining: 1
        })
      }
    );

    return jsonResponse({
      success: true,
      message: "Administrator added successfully.",
      administrator: {
        telegram_user_id: telegramUserId,
        display_name: displayName,
        role_key: role.role_key,
        role_name: role.role_name,
        status: "active"
      }
    }, 201);

  } catch (error) {
    return errorResponse(error);
  }
}

// PATCH: Suspend, restore, or revoke administrator access.
export async function onRequestPatch({ request, env }) {
  try {
    const currentAdmin = await requireAdminManager(request, env);
    const body = await request.json();

    const targetId = Number(body.telegram_user_id);
    const action = String(body.action || "").trim();

    if (!Number.isSafeInteger(targetId) || targetId <= 0) {
      return jsonResponse({
        success: false,
        error: "A valid administrator Telegram ID is required."
      }, 400);
    }

    if (!["suspend", "restore", "revoke"].includes(action)) {
      return jsonResponse({
        success: false,
        error: "Action must be suspend, restore, or revoke."
      }, 400);
    }

    const ownerId = await getPlatformOwnerId(env);

    if (String(targetId) === ownerId) {
      return jsonResponse({
        success: false,
        error: "The Platform Owner account is protected."
      }, 403);
    }

    const assignments = await getTargetAssignments(env, targetId);

    if (!assignments.length) {
      return jsonResponse({
        success: false,
        error: "Administrator not found."
      }, 404);
    }

    const targetIsSuperAdmin =
      await isTargetSuperAdmin(env, assignments);

    if (
      targetIsSuperAdmin &&
      !currentAdmin.isPlatformOwner
    ) {
      return jsonResponse({
        success: false,
        error: "Only the Platform Owner can change another Super Admin's access."
      }, 403);
    }

    const statusFilter = action === "suspend"
      ? "eq.active"
      : action === "restore"
        ? "in.(suspended,revoked)"
        : "in.(active,suspended)";

    const newStatus = action === "suspend"
      ? "suspended"
      : action === "restore"
        ? "active"
        : "revoked";

    await supabaseRequest(
      env,
      `mega_power_admin_assignments?telegram_user_id=eq.${targetId}&status=${statusFilter}`,
      {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          status: newStatus,
          updated_at: new Date().toISOString()
        })
      }
    );

    if (action === "suspend" || action === "revoke") {
      await revokeTargetSessions(env, targetId);
    }

    return jsonResponse({
      success: true,
      message: `Administrator access ${action === "restore" ? "restored" : action === "suspend" ? "suspended" : "revoked"} successfully.`,
      telegram_user_id: targetId,
      status: newStatus
    });

  } catch (error) {
    return errorResponse(error);
  }
}

// DELETE: Permanently remove an administrator's registration.
// Wallets, transactions, games, and financial history are not directly deleted.
export async function onRequestDelete({ request, env }) {
  try {
    const currentAdmin = await requireAdminManager(request, env);

    const body = await request.json();
    const targetId = Number(body.telegram_user_id);

    if (!Number.isSafeInteger(targetId) || targetId <= 0) {
      return jsonResponse({
        success: false,
        error: "A valid administrator Telegram ID is required."
      }, 400);
    }

    const ownerId = await getPlatformOwnerId(env);

    if (String(targetId) === ownerId) {
      return jsonResponse({
        success: false,
        error: "The Platform Owner account cannot be deleted."
      }, 403);
    }

    const assignments = await getTargetAssignments(env, targetId);

    if (!assignments.length) {
      return jsonResponse({
        success: false,
        error: "Administrator registration not found."
      }, 404);
    }

    const targetIsSuperAdmin =
      await isTargetSuperAdmin(env, assignments);

    if (
      targetIsSuperAdmin &&
      !currentAdmin.isPlatformOwner
    ) {
      return jsonResponse({
        success: false,
        error: "Only the Platform Owner can delete another Super Admin."
      }, 403);
    }

    // Revoke access before removing registration.
    await revokeTargetSessions(env, targetId);

    // Delete only administrator role-assignment rows.
    // Do not delete wallets, games, payments, or transaction records.
    await supabaseRequest(
      env,
      `mega_power_admin_assignments?telegram_user_id=eq.${targetId}`,
      {
        method: "DELETE",
        headers: {
          Prefer: "return=minimal"
        }
      }
    );

    return jsonResponse({
      success: true,
      message: "Administrator registration removed. Financial and game records were not directly deleted.",
      telegram_user_id: targetId
    });

  } catch (error) {
    return errorResponse(error);
  }
}
