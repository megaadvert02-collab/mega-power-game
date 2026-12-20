
// MEGA POWER - Telegram Admin Login

import {
  verifyTelegram,
  supabaseRequest,
  createAdminSessionToken,
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_MAX_AGE
} from "./_auth.js";

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json();

    const user = await verifyTelegram(
      body.initData,
      env.MEGA_POWER_ADMIN_BOT_TOKEN
    );

    // Check whether this Telegram account has an active admin role.
    const assignments = await supabaseRequest(
      env,
      `mega_power_admin_assignments?select=role_id,status&telegram_user_id=eq.${user.id}&status=eq.active`
    );

    if (!assignments || assignments.length === 0) {
      return Response.json(
        {
          success: false,
          error: "You do not have active administrator access."
        },
        { status: 403 }
      );
    }

    // Retrieve the administrator's active roles.
    const roleIds = [
      ...new Set(assignments.map(item => item.role_id))
    ];

    const roles = await supabaseRequest(
      env,
      `mega_power_admin_roles?select=id,role_key,role_name&id=in.(${roleIds.join(",")})`
    );

    if (!roles || roles.length === 0) {
      throw new Error("Administrator role configuration not found");
    }

    // Generate an individual, unpredictable session token.
    const { token, tokenHash } =
      await createAdminSessionToken(env);

    const expiresAt = new Date(
      Date.now() + ADMIN_SESSION_MAX_AGE * 1000
    ).toISOString();

    // Store only the HMAC hash, never the original session token.
    await supabaseRequest(
      env,
      "mega_power_admin_sessions",
      {
        method: "POST",
        headers: {
          Prefer: "return=minimal"
        },
        body: JSON.stringify({
          telegram_user_id: user.id,
          token_hash: tokenHash,
          expires_at: expiresAt
        })
      }
    );

    const cookie = [
      `${ADMIN_SESSION_COOKIE}=${token}`,
      "Path=/",
      "HttpOnly",
      "Secure",
      "SameSite=Lax",
      `Max-Age=${ADMIN_SESSION_MAX_AGE}`
    ].join("; ");

    return Response.json(
      {
        success: true,
        message: "Administrator login successful.",
        administrator: {
          telegram_user_id: user.id,
          first_name: user.first_name || "",
          roles: roles.map(role => ({
            role_key: role.role_key,
            role_name: role.role_name
          }))
        },
        expires_at: expiresAt
      },
      {
        status: 200,
        headers: {
          "Set-Cookie": cookie,
          "Cache-Control": "no-store"
        }
      }
    );

  } catch (error) {
    return Response.json(
      {
        success: false,
        error: error.message || "Admin login failed."
      },
      {
        status: 400,
        headers: {
          "Cache-Control": "no-store"
        }
      }
    );
  }
}

