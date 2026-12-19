
// MEGA POWER - Super Admin Administrator Management API

import {
  supabaseRequest,
  hashAdminSessionToken,
  getAdminSessionCookie
} from "./_auth.js";

async function authenticateAdmin(request, env) {
  const token = getAdminSessionCookie(request);

  if (!token) {
    throw new Error("401: Admin login required.");
  }

  const tokenHash = await hashAdminSessionToken(env, token);

  const sessions = await supabaseRequest(
    env,
    `mega_power_admin_sessions?select=id,telegram_user_id&token_hash=eq.${tokenHash}&revoked_at=is.null&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&limit=1`
  );

  if (!sessions.length) {
    throw new Error("401: Invalid or expired admin session.");
  }

  const telegramUserId = sessions[0].telegram_user_id;

  const assignments = await supabaseRequest(
    env,
    `mega_power_admin_assignments?select=role_id,status&telegram_user_id=eq.${telegramUserId}&status=eq.active`
  );

  if (!assignments.length) {
    throw new Error("403: Administrator access is suspended or revoked.");
  }

  const roleIds = [...new Set(assignments.map(a => a.role_id))];

  const roles = await supabaseRequest(
    env,
    `mega_power_admin_roles?select=id,role_key,role_name&id=in.(${roleIds.join(",")})`
  );

  const rolePermissions = await supabaseRequest(
    env,
    `mega_power_role_permissions?select=permission_id&role_id=in.(${roleIds.join(",")})`
  );

  const permissionIds = [
    ...new Set(rolePermissions.map(p => p.permission_id))
  ];

  let permissions = [];

  if (permissionIds.length) {
    permissions = await supabaseRequest(
      env,
      `mega_power_admin_permissions?select=permission_key& id=in.(${permissionIds.join(",")})`
        .replace("& id=", "&id=")
    );
  }

  const owners = await supabaseRequest(
    env,
    "mega_power_platform_owners?select=telegram_user_id&singleton=eq.true&limit=1"
  );

  const platformOwnerId = owners[0]?.telegram_user_id;
  const isPlatformOwner =
    String(telegramUserId) === String(platformOwnerId);

  const canManageAdmins =
    isPlatformOwner ||
    permissions.some(p => p.permission_key === "admins.manage");

  if (!canManageAdmins) {
    throw new Error("403: You do not have permission to manage administrators.");
  }

  return {
    telegramUserId,
    isPlatformOwner,
    roles
  };
}

function errorResponse(error) {
  const message = error.message || "Administrator management failed.";

  const status = message.startsWith("401:")
    ? 401
    : message.startsWith("403:")
      ? 403
      : 400;

  return Response.json(
    {
      success: false,
      error: message.replace(/^(401|403): /, "")
    },
    {
      status,
      headers: { "Cache-Control": "no-store" }
    }
  );
}

// GET: View all administrators.
export async function onRequestGet({ request, env }) {
  try {
    const currentAdmin = await authenticateAdmin(request, env);

    const assignments = await supabaseRequest(
      env,
      "mega_power_admin_assignments?select=id,telegram_user_id,role_id,status,assigned_by_telegram_user_id,created_at,updated_at&order=created_at.desc"
    );

    const roles = await supabaseRequest(
      env,
      "mega_power_admin_roles?select=id,role_key,role_name"
    );

    const owners = await supabaseRequest(
      env,
      "mega_power_platform_owners?select=telegram_user_id&singleton=eq.true&limit=1"
    );

    const wallets = await supabaseRequest(
      env,
      "mega_power_admin_wallets?select=telegram_user_id,balance,free_trials_remaining"
    );

    const result = assignments.map(assignment => {
      const role = roles.find(
        item => item.id === assignment.role_id
      );

      const wallet = wallets.find(
        item =>
          String(item.telegram_user_id) ===
          String(assignment.telegram_user_id)
      );

      const isOwner =
        String(assignment.telegram_user_id) ===
        String(owners[0]?.telegram_user_id);

      return {
        assignment_id: assignment.id,
        telegram_user_id: assignment.telegram_user_id,
        role_key: role?.role_key || "unknown",
        role_name: role?.role_name || "Unknown role",
        status: assignment.status,
        is_platform_owner: isOwner,
        wallet_balance: wallet?.balance ?? 0,
        free_trials_remaining: wallet?.free_trials_remaining ?? 0,
        assigned_by: assignment.assigned_by_telegram_user_id,
        created_at: assignment.created_at,
        updated_at: assignment.updated_at
      };
    });

    return Response.json(
      {
        success: true,
        current_admin: {
          telegram_user_id: currentAdmin.telegramUserId,
          is_platform_owner: currentAdmin.isPlatformOwner
        },
        administrators: result
      },
      {
        headers: { "Cache-Control": "no-store" }
      }
    );

  } catch (error) {
    return errorResponse(error);
  }
}

// POST: Add an administrator.
export async function onRequestPost({ request, env }) {
  try {
    const currentAdmin = await authenticateAdmin(request, env);
    const body = await request.json();

    const telegramUserId = Number(body.telegram_user_id);
    const roleKey = String(body.role_key || "").trim();

    if (!Number.isSafeInteger(telegramUserId) || telegramUserId <= 0) {
      return Response.json(
        { success: false, error: "A valid Telegram user ID is required." },
        { status: 400 }
      );
    }

    if (!roleKey) {
      return Response.json(
        { success: false, error: "Administrator role is required." },
        { status: 400 }
      );
    }

    const owners = await supabaseRequest(
      env,
      "mega_power_platform_owners?select=telegram_user_id&singleton=eq.true&limit=1"
    );

    const ownerId = owners[0]?.telegram_user_id;

    if (String(telegramUserId) === String(ownerId)) {
      return Response.json(
        { success: false, error: "The Platform Owner is already registered." },
        { status: 409 }
      );
    }

    // Only the Platform Owner can appoint another Super Admin.
    if (roleKey === "super_admin" && !currentAdmin.isPlatformOwner) {
      return Response.json(
        { success: false, error: "Only the Platform Owner can assign the Super Admin role." },
        { status: 403 }
      );
    }

    const roles = await supabaseRequest(
      env,
      `mega_power_admin_roles?select=id,role_key,role_name&role_key=eq.${encodeURIComponent(roleKey)}&limit=1`
    );

    if (!roles.length) {
      return Response.json(
        { success: false, error: "The requested administrator role does not exist." },
        { status: 404 }
      );
    }

    const role = roles[0];

    // Create or reactivate this administrator's role assignment.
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

    // Initialize a wallet for the new administrator.
    // Existing wallet balances and trial counts are preserved.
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

    return Response.json(
      {
        success: true,
        message: "Administrator added successfully.",
        administrator: {
          telegram_user_id: telegramUserId,
          role_key: role.role_key,
          role_name: role.role_name,
          status: "active"
        }
      },
      {
        status: 201,
        headers: { "Cache-Control": "no-store" }
      }
    );

  } catch (error) {
    return errorResponse(error);
  }
}

// PATCH: Suspend, restore, or revoke an administrator.
export async function onRequestPatch({ request, env }) {
  try {
    const currentAdmin = await authenticateAdmin(request, env);
    const body = await request.json();

    const targetId = Number(body.telegram_user_id);
    const action = String(body.action || "").trim();

    if (!Number.isSafeInteger(targetId) || targetId <= 0) {
      return Response.json(
        { success: false, error: "A valid administrator Telegram ID is required." },
        { status: 400 }
      );
    }

    if (!["suspend", "restore", "revoke"].includes(action)) {
      return Response.json(
        { success: false, error: "Action must be suspend, restore, or revoke." },
        { status: 400 }
      );
    }

    const owners = await supabaseRequest(
      env,
      "mega_power_platform_owners?select=telegram_user_id&singleton=eq.true&limit=1"
    );

    const ownerId = owners[0]?.telegram_user_id;

    // Nobody, including another Super Admin, can modify the Platform Owner.
    if (String(targetId) === String(ownerId)) {
      return Response.json(
        { success: false, error: "The Platform Owner account is protected." },
        { status: 403 }
      );
    }

    const targetAssignments = await supabaseRequest(
      env,
      `mega_power_admin_assignments?select=id,role_id,status&telegram_user_id=eq.${targetId}`
    );

    if (!targetAssignments.length) {
      return Response.json(
        { success: false, error: "Administrator not found." },
        { status: 404 }
      );
    }

    const targetRoleIds = [
      ...new Set(targetAssignments.map(a => a.role_id))
    ];

    const targetRoles = await supabaseRequest(
      env,
      `mega_power_admin_roles?select=id,role_key& id=in.(${targetRoleIds.join(",")})`
        .replace("& id=", "&id=")
    );

    const targetIsSuperAdmin = targetRoles.some(
      role => role.role_key === "super_admin"
    );

    // Only the Platform Owner can change another Super Admin's access.
    if (targetIsSuperAdmin && !currentAdmin.isPlatformOwner) {
      return Response.json(
        { success: false, error: "Only the Platform Owner can change another Super Admin's access." },
        { status: 403 }
      );
    }

    let oldStatuses;
    let newStatus;

    if (action === "suspend") {
      oldStatuses = "active";
      newStatus = "suspended";
    } else if (action === "restore") {
      oldStatuses = "suspended,revoked";
      newStatus = "active";
    } else {
      oldStatuses = "active,suspended";
      newStatus = "revoked";
    }

    const statusFilter = oldStatuses.includes(",")
      ? `in.(${oldStatuses})`
      : `eq.${oldStatuses}`;

    await supabaseRequest(
      env,
      `mega_power_admin_assignments?telegram_user_id=eq.${targetId}&status=${statusFilter}`,
      {
        method: "PATCH",
        headers: {
          Prefer: "return=minimal"
        },
        body: JSON.stringify({
          status: newStatus,
          updated_at: new Date().toISOString()
        })
      }
    );

    // Revoke every existing browser session for immediate access removal.
    if (action === "suspend" || action === "revoke") {
      await supabaseRequest(
        env,
        `mega_power_admin_sessions?telegram_user_id=eq.${targetId}&revoked_at=is.null`,
        {
          method: "PATCH",
          headers: {
            Prefer: "return=minimal"
          },
          body: JSON.stringify({
            revoked_at: new Date().toISOString()
          })
        }
      );
    }

    return Response.json(
      {
        success: true,
        message: `Administrator access ${action === "restore" ? "restored" : action === "suspend" ? "suspended" : "revoked"} successfully.`,
        telegram_user_id: targetId,
        status: newStatus
      },
      {
        headers: { "Cache-Control": "no-store" }
      }
    );

  } catch (error) {
    return errorResponse(error);
  }
}

