
// MEGA POWER - Admin Logout

import {
  supabaseRequest,
  hashAdminSessionToken,
  getAdminSessionCookie,
  clearAdminSessionCookie
} from "./_auth.js";

export async function onRequestPost({ request, env }) {
  try {
    const token = getAdminSessionCookie(request);

    if (token) {
      const tokenHash = await hashAdminSessionToken(env, token);

      // Revoke only the session belonging to this browser.
      await supabaseRequest(
        env,
        `mega_power_admin_sessions?token_hash=eq.${tokenHash}&revoked_at=is.null`,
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
        message: "You have been logged out."
      },
      {
        headers: {
          "Set-Cookie": clearAdminSessionCookie(),
          "Cache-Control": "no-store"
        }
      }
    );

  } catch (error) {
    return Response.json(
      {
        success: false,
        error: error.message || "Logout failed."
      },
      {
        status: 500,
        headers: {
          "Set-Cookie": clearAdminSessionCookie(),
          "Cache-Control": "no-store"
        }
      }
    );
  }
}

