
// MEGA POWER - Secure Current Administrator Identity API

import {
  authenticateAdminRequest,
  supabaseRequest
} from "./_auth.js";

function errorResponse(error) {
  const message = error.message || "Unable to verify administrator.";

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
      headers: {
        "Cache-Control": "no-store"
      }
    }
  );
}

export async function onRequestGet({ request, env }) {
  try {
    const admin = await authenticateAdminRequest(request, env);

    const roleIds = [
      ...new Set(admin.assignments.map(item => item.role_id))
    ];

    let permissions = admin.permissions || [];
    let roles = admin.roles || [];

    const permissionKeys = [
      ...new Set(permissions.map(item => item.permission_key))
    ];

    // The Platform Owner always has full administrator management
    // and game-management permissions.
    if (admin.isPlatformOwner) {
      for (const key of [
        "admins.manage",
        "games.manage"
      ]) {
        if (!permissionKeys.includes(key)) {
          permissions.push({ permission_key: key });
        }
      }

      if (!roles.some(role => role.role_key === "super_admin")) {
        roles.unshift({
          id: null,
          role_key: "super_admin",
          role_name: "Super Administrator"
        });
      }
    }

    // Update session activity.
    await supabaseRequest(
      env,
      `mega_power_admin_sessions?id=eq.${admin.sessionId}`,
      {
        method: "PATCH",
        headers: {
          Prefer: "return=minimal"
        },
        body: JSON.stringify({
          last_seen_at: new Date().toISOString()
        })
      }
    );

    return Response.json(
      {
        success: true,
        administrator: {
          telegram_user_id: admin.telegramUserId,
          first_name: admin.telegramUser?.first_name || "",
          username: admin.telegramUser?.username || null,
          is_platform_owner: admin.isPlatformOwner,
          roles,
          permissions,
          role_ids: roleIds
        }
      },
      {
        headers: {
          "Cache-Control": "no-store"
        }
      }
    );

  } catch (error) {
    return errorResponse(error);
  }
}
