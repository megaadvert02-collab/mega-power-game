// MEGA POWER - Platform Owner Administrator Wallet Deposit API
// Only the verified Platform Owner may credit another administrator wallet.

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
  const message = error.message || "Administrator wallet deposit failed.";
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

export async function onRequestPost({ request, env }) {
  try {
    const admin = await authenticateAdminRequest(request, env);

    if (!admin.isPlatformOwner) {
      throw new Error("403: Only the Platform Owner can deposit to administrator wallets.");
    }

    const body = await request.json();
    const targetTelegramUserId = Number(body.telegram_user_id);
    const amount = Number(body.amount);
    const note = String(body.note || "").trim().slice(0, 300);

    if (!Number.isSafeInteger(targetTelegramUserId) || targetTelegramUserId <= 0) {
      return jsonResponse({
        success: false,
        error: "Select a valid administrator."
      }, 400);
    }

    if (String(targetTelegramUserId) === String(admin.telegramUserId)) {
      return jsonResponse({
        success: false,
        error: "The Super Admin does not have an admin wallet to fund."
      }, 403);
    }

    if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000000 ||
        Math.round(amount * 100) !== amount * 100) {
      return jsonResponse({
        success: false,
        error: "Enter an amount greater than zero with no more than 2 decimal places."
      }, 400);
    }

    const result = await supabaseRequest(
      env,
      "rpc/mega_power_platform_owner_deposit_admin_wallet",
      {
        method: "POST",
        body: JSON.stringify({
          p_actor_telegram_user_id: Number(admin.telegramUserId),
          p_target_telegram_user_id: targetTelegramUserId,
          p_amount: amount,
          p_note: note || null
        })
      }
    );

    return jsonResponse({
      success: true,
      message: "Administrator wallet funded successfully.",
      deposit: result
    });
  } catch (error) {
    return errorResponse(error);
  }
}
