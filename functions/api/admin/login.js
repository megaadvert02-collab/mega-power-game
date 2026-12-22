
// MEGA POWER - Secure Telegram Administrator Login
// Distinguishes normal customers from suspended/revoked administrators.

import {
  verifyTelegram,
  supabaseRequest,
  createAdminSessionToken,
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_MAX_AGE
} from "./_auth.js";

function jsonResponse(data, status = 200, headers = {}) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      ...headers
    }
  });
}

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json();

    // Verify the Telegram Mini App identity.
    const user = await verifyTelegram(
      body.initData,
      env.MEGA_POWER_ADMIN_BOT_TOKEN
    );

    const telegramUserId = String(user.id);

    // Check Platform Owner independently.
    const owners = await supabaseRequest(
      env,
      "mega_power_platform_owners?select=telegram_user_id&singleton=eq.true&limit=1"
    );

    const isPlatformOwner =
      owners.length > 0 &&
      String(owners[0].telegram_user_id) === telegramUserId;

    // Load ALL assignments so inactive administrators can be identified.
    const allAssignments = await supabaseRequest(
      env,
      `mega_power_admin_assignments?select=role_id,status&telegram_user_id=eq.${telegramUserId}`
    );

    const activeAssignments = allAssignments.filter(
      item => item.status === "active"
    );

    // An assigned administrator without any active assignment
    // must not be treated as an ordinary customer.
    if (
      !isPlatformOwner &&
      allAssignments.length > 0 &&
      activeAssignments.length === 0
    ) {
      return jsonResponse(
        {
          success: false,
          error: "Administrator access is suspended or revoked."
        },
        403
      );
    }

    // A user with no administrator assignment is a normal customer.
    if (!isPlatformOwner && activeAssignments.length === 0) {
      return jsonResponse(
        {
          success: false,
          error: "You do not have administrator access."
        },
        403
      );
    }

    const roleIds = [
      ...new Set(activeAssignments.map(item => item.role_id))
    ];

    let roles = [];

    if (roleIds.length) {
      roles = await supabaseRequest(
        env,
        `mega_power_admin_roles?select=id,role_key,role_name&id=in.(${roleIds.join(",")})`
      );
    }

    // Give the Platform Owner a clear identity.
    if (
      isPlatformOwner &&
      !roles.some(role => role.role_key === "super_admin")
    ) {
      roles.unshift({
        id: null,
        role_key: "super_admin",
        role_name: "Super Administrator"
      });
    }

    // Create a secure administrator session.
    const { token, tokenHash } = await createAdminSessionToken(env);

    const expiresAt = new Date(
      Date.now() + ADMIN_SESSION_MAX_AGE * 1000
    ).toISOString();

    await supabaseRequest(
      env,
      "mega_power_admin_sessions",
      {
        method: "POST",
        headers: {
          Prefer: "return=minimal"
        },
        body: JSON.stringify({
          token_hash: tokenHash,
          telegram_user_id: telegramUserId,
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

    return jsonResponse(
      {
        success: true,
        message: "Administrator login successful.",
        administrator: {
          telegram_user_id: telegramUserId,
          first_name: user.first_name || "",
          username: user.username || null,
          is_platform_owner: isPlatformOwner,
          roles
        }
      },
      200,
      {
        "Set-Cookie": cookie
      }
    );

  } catch (error) {
    const message = error.message || "Administrator login failed.";

    const status = message.startsWith("401:")
      ? 401
      : message.startsWith("403:")
        ? 403
        : 400;

    return jsonResponse(
      {
        success: false,
        error: message.replace(/^(401|403): /, "")
      },
      status
    );
  }
}
