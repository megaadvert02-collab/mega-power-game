
// MEGA POWER - Verify Current Admin Session

import {
  supabaseRequest,
  hashAdminSessionToken,
  getAdminSessionCookie
} from "./_auth.js";

export async function onRequestGet({ request, env }) {
  try {
    const token = getAdminSessionCookie(request);

    if (!token) {
      return Response.json(
        { success: false, error: "Admin login required." },
        { status: 401 }
      );
    }

    const tokenHash = await hashAdminSessionToken(env, token);

    // Find this exact active, unexpired session.
    const sessions = await supabaseRequest(
      env,
      `mega_power_admin_sessions?select=id,telegram_user_id,expires_at&token_hash=eq.${tokenHash}&revoked_at=is.null&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&limit=1`
    );

    if (!sessions.length) {
      return Response.json(
        { success: false, error: "Your admin session has expired. Please log in again." },
        { status: 401 }
      );
    }

    const session = sessions[0];
    const telegramUserId = session.telegram_user_id;

    // Recheck current admin assignments on every request.
    const assignments = await supabaseRequest(
      env,
      `mega_power_admin_assignments?select=role_id&telegram_user_id=eq.${telegramUserId}&status=eq.active`
    );

    if (!assignments.length) {
      return Response.json(
        { success: false, error: "Administrator access is suspended or revoked." },
        { status: 403 }
      );
    }

    const roleIds = [
      ...new Set(assignments.map(item => item.role_id))
    ];

    const roles = await supabaseRequest(
      env,
      `mega_power_admin_roles?select=id,role_key,role_name&id=in.(${roleIds.join(",")})`
    );

    const rolePermissions = await supabaseRequest(
      env,
      `mega_power_role_permissions?select=permission_id&role_id=in.(${roleIds.join(",")})`
    );

    const permissionIds = [
      ...new Set(rolePermissions.map(item => item.permission_id))
    ];

    let permissions = [];

    if (permissionIds.length) {
      permissions = await supabaseRequest(
        env,
        `mega_power_admin_permissions?select=permission_key,permission_name& id=in.(${permissionIds.join(",")})`
          .replace("& id=", "&id=")
      );
    }

    // Update session activity.
    await supabaseRequest(
      env,
      `mega_power_admin_sessions?id=eq.${session.id}`,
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
          telegram_user_id: telegramUserId,
          roles: roles.map(role => ({
            role_key: role.role_key,
            role_name: role.role_name
          })),
          permissions: permissions.map(permission => ({
            permission_key: permission.permission_key,
            permission_name: permission.permission_name
          }))
        },
        expires_at: session.expires_at
      },
      {
        headers: {
          "Cache-Control": "no-store"
        }
      }
    );

  } catch (error) {
    return Response.json(
      {
        success: false,
        error: error.message || "Could not verify admin session."
      },
      {
        status: 500,
        headers: {
          "Cache-Control": "no-store"
        }
      }
    );
  }
}

