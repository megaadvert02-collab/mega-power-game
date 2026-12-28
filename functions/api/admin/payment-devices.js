
import {
  authenticateAdminRequest,
  supabaseRequest
} from "./_auth.js";

// MEGA POWER: Generate a unique secret for one registered admin phone.
function generateDeviceSecret() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);

  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

// MEGA POWER: Hash device credentials before storing them.
async function hashDeviceSecret(secret) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(secret)
  );

  return [...new Uint8Array(digest)]
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });
}

function errorResponse(error) {
  const message = String(error?.message || error);

  if (message.startsWith("401:")) {
    return json({ success: false, error: message }, 401);
  }

  if (message.startsWith("403:")) {
    return json({ success: false, error: message }, 403);
  }

  return json({
    success: false,
    error: message
  }, 500);
}

// GET /api/admin/payment-devices
// List only devices belonging to the authenticated administrator.
export async function onRequestGet({ request, env }) {
  try {
    const admin = await authenticateAdminRequest(request, env);

    const devices = await supabaseRequest(
      env,
      "mega_power_admin_payment_devices" +
      "?select=id,device_label,is_active,last_seen_at,created_at,revoked_at" +
      `&telegram_user_id=eq.${encodeURIComponent(admin.telegramUserId)}` +
      "&order=created_at.desc"
    );

    return json({
      success: true,
      devices
    });
  } catch (error) {
    return errorResponse(error);
  }
}

// POST /api/admin/payment-devices
// Actions:
// { "action": "register", "deviceLabel": "My Payment Phone" }
// { "action": "revoke", "deviceId": "DEVICE_UUID" }
export async function onRequestPost({ request, env }) {
  try {
    const admin = await authenticateAdminRequest(request, env);

    let body;

    try {
      body = await request.json();
    } catch {
      return json({
        success: false,
        error: "A valid JSON request body is required."
      }, 400);
    }

    // Register a new phone.
    if (body.action === "register") {
      const deviceLabel = String(body.deviceLabel || "").trim();

      if (deviceLabel.length < 2 || deviceLabel.length > 60) {
        return json({
          success: false,
          error: "Device name must be between 2 and 60 characters."
        }, 400);
      }

      const deviceSecret = generateDeviceSecret();
      const deviceSecretHash = await hashDeviceSecret(deviceSecret);

      const created = await supabaseRequest(
        env,
        "mega_power_admin_payment_devices?select=id,device_label,is_active,created_at",
        {
          method: "POST",
          headers: {
            Prefer: "return=representation"
          },
          body: JSON.stringify({
            telegram_user_id: admin.telegramUserId,
            device_label: deviceLabel,
            device_secret_hash: deviceSecretHash,
            is_active: true
          })
        }
      );

      if (!Array.isArray(created) || created.length !== 1) {
        throw new Error("The payment device could not be registered.");
      }

      // The plaintext secret is returned once and is never stored.
      return json({
        success: true,
        message: "Device registered. Copy its secret now; it will not be shown again.",
        device: created[0],
        deviceSecret
      }, 201);
    }

    // Rotate a device secret. The previous secret stops working immediately.
    if (body.action === "rotate") {
      const deviceId = String(body.deviceId || "").trim();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(deviceId)) {
        return json({ success: false, error: "Choose a valid registered phone." }, 400);
      }

      const deviceSecret = generateDeviceSecret();
      const deviceSecretHash = await hashDeviceSecret(deviceSecret);
      const updated = await supabaseRequest(
        env,
        "mega_power_admin_payment_devices" +
        `?id=eq.${encodeURIComponent(deviceId)}` +
        `&telegram_user_id=eq.${encodeURIComponent(admin.telegramUserId)}` +
        "&is_active=eq.true&select=id,device_label,is_active",
        {
          method: "PATCH",
          headers: { Prefer: "return=representation" },
          body: JSON.stringify({ device_secret_hash: deviceSecretHash })
        }
      );

      if (!Array.isArray(updated) || updated.length !== 1) {
        return json({ success: false, error: "Active phone not found. Refresh and try again." }, 404);
      }

      return json({
        success: true,
        message: "A new secret was created. The previous secret is no longer valid.",
        device: updated[0],
        deviceSecret
      });
    }

    // Revoke a phone belonging to this administrator.
    if (body.action === "revoke") {
      const deviceId = String(body.deviceId || "").trim();

      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
          .test(deviceId)
      ) {
        return json({
          success: false,
          error: "A valid device ID is required."
        }, 400);
      }

      const revoked = await supabaseRequest(
        env,
        "mega_power_admin_payment_devices" +
        `?id=eq.${encodeURIComponent(deviceId)}` +
        `&telegram_user_id=eq.${encodeURIComponent(admin.telegramUserId)}` +
        "&is_active=eq.true&select=id,device_label,is_active,revoked_at",
        {
          method: "PATCH",
          headers: {
            Prefer: "return=representation"
          },
          body: JSON.stringify({
            is_active: false,
            revoked_at: new Date().toISOString()
          })
        }
      );

      if (!Array.isArray(revoked) || revoked.length !== 1) {
        return json({
          success: false,
          error: "Active device not found under your administrator account."
        }, 404);
      }

      return json({
        success: true,
        message: "Payment device revoked successfully.",
        device: revoked[0]
      });
    }

    return json({
      success: false,
      error: "Unsupported action. Use register or revoke."
    }, 400);

  } catch (error) {
    return errorResponse(error);
  }
}
