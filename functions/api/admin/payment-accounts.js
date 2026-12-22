
import {
  authenticateAdminRequest,
  supabaseRequest
} from "./_auth.js";

// MEGA POWER: Admin-owned payment receiving account management.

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

function validUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    .test(String(value || ""));
}

function validateAccount(body) {
  const paymentMethod = String(body.payment_method || "").trim();
  const accountHolderName = String(body.account_holder_name || "").trim();
  const accountIdentifier = String(body.account_identifier || "").trim();
  const accountLabel = String(body.account_label || "").trim();

  if (!["Telebirr", "CBE"].includes(paymentMethod)) {
    throw new Error("400: Select Telebirr or CBE.");
  }

  if (accountHolderName.length < 2 || accountHolderName.length > 100) {
    throw new Error("400: Account holder name must be 2–100 characters.");
  }

  if (accountIdentifier.length < 3 || accountIdentifier.length > 100) {
    throw new Error("400: Account number or identifier must be 3–100 characters.");
  }

  if (accountLabel.length > 60) {
    throw new Error("400: Account label cannot exceed 60 characters.");
  }

  return {
    payment_method: paymentMethod,
    account_holder_name: accountHolderName,
    account_identifier: accountIdentifier,
    account_label: accountLabel || null
  };
}

// GET /api/admin/payment-accounts
// Returns only the authenticated administrator's accounts.
export async function onRequestGet({ request, env }) {
  try {
    const admin = await authenticateAdminRequest(request, env);

    const accounts = await supabaseRequest(
      env,
      "mega_power_admin_payment_accounts" +
      "?select=id,payment_method,account_holder_name,account_identifier,account_label,is_active,created_at,updated_at" +
      `&telegram_user_id=eq.${encodeURIComponent(admin.telegramUserId)}` +
      "&order=created_at.desc"
    );

    return json({
      success: true,
      accounts
    });
  } catch (error) {
    return errorResponse(error);
  }
}

// POST /api/admin/payment-accounts
// Actions: add, update, toggle.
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

    // Add a new receiving account.
    if (body.action === "add") {
      const account = validateAccount(body);

      const created = await supabaseRequest(
        env,
        "mega_power_admin_payment_accounts" +
        "?select=id,payment_method,account_holder_name,account_identifier,account_label,is_active,created_at",
        {
          method: "POST",
          headers: {
            Prefer: "return=representation"
          },
          body: JSON.stringify({
            ...account,
            telegram_user_id: admin.telegramUserId,
            is_active: true
          })
        }
      );

      if (!Array.isArray(created) || created.length !== 1) {
        throw new Error("The payment account could not be saved.");
      }

      return json({
        success: true,
        message: "Payment account added successfully.",
        account: created[0]
      }, 201);
    }

    // Update an account belonging to this administrator.
    if (body.action === "update") {
      const accountId = String(body.account_id || "").trim();

      if (!validUuid(accountId)) {
        return json({
          success: false,
          error: "A valid payment account ID is required."
        }, 400);
      }

      const account = validateAccount(body);

      const updated = await supabaseRequest(
        env,
        "mega_power_admin_payment_accounts" +
        `?id=eq.${encodeURIComponent(accountId)}` +
        `&telegram_user_id=eq.${encodeURIComponent(admin.telegramUserId)}` +
        "&select=id,payment_method,account_holder_name,account_identifier,account_label,is_active,updated_at",
        {
          method: "PATCH",
          headers: {
            Prefer: "return=representation"
          },
          body: JSON.stringify({
            ...account,
            updated_at: new Date().toISOString()
          })
        }
      );

      if (!Array.isArray(updated) || updated.length !== 1) {
        return json({
          success: false,
          error: "Payment account not found under your administrator account."
        }, 404);
      }

      return json({
        success: true,
        message: "Payment account updated successfully.",
        account: updated[0]
      });
    }

    // Activate or deactivate an account belonging to this administrator.
    if (body.action === "toggle") {
      const accountId = String(body.account_id || "").trim();

      if (!validUuid(accountId)) {
        return json({
          success: false,
          error: "A valid payment account ID is required."
        }, 400);
      }

      if (typeof body.is_active !== "boolean") {
        return json({
          success: false,
          error: "A valid active status is required."
        }, 400);
      }

      const updated = await supabaseRequest(
        env,
        "mega_power_admin_payment_accounts" +
        `?id=eq.${encodeURIComponent(accountId)}` +
        `&telegram_user_id=eq.${encodeURIComponent(admin.telegramUserId)}` +
        "&select=id,payment_method,is_active",
        {
          method: "PATCH",
          headers: {
            Prefer: "return=representation"
          },
          body: JSON.stringify({
            is_active: body.is_active,
            updated_at: new Date().toISOString()
          })
        }
      );

      if (!Array.isArray(updated) || updated.length !== 1) {
        return json({
          success: false,
          error: "Payment account not found under your administrator account."
        }, 404);
      }

      return json({
        success: true,
        message: body.is_active
          ? "Payment account activated."
          : "Payment account deactivated.",
        account: updated[0]
      });
    }

    return json({
      success: false,
      error: "Unsupported action. Use add, update or toggle."
    }, 400);

  } catch (error) {
    const message = String(error?.message || error);

    if (message.startsWith("400:")) {
      return json({
        success: false,
        error: message.replace(/^400:\s*/, "")
      }, 400);
    }

    return errorResponse(error);
  }
}
