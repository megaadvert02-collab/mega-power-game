// MEGA POWER - Authenticated Personal Admin Wallet API
// Returns only the wallet and transaction history for the signed-in admin.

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
  const message = error.message || "Unable to load admin wallet.";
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

export async function onRequestGet({ request, env }) {
  try {
    const admin = await authenticateAdminRequest(request, env);
    const telegramUserId = String(admin.telegramUserId);

    // The Platform Owner has no personal admin wallet or paid-game allowance.
    if (admin.isPlatformOwner) {
      return jsonResponse({
        success: true,
        is_platform_owner: true,
        wallet_required: false,
        unlimited_free_games: true,
        wallet: null,
        transactions: []
      });
    }

    // Filter every query by the authenticated Telegram identity.
    const [wallets, transactions] = await Promise.all([
      supabaseRequest(
        env,
        "mega_power_admin_wallets?select=id,telegram_user_id,balance,free_trials_remaining,updated_at&telegram_user_id=eq." +
          encodeURIComponent(telegramUserId) +
          "&limit=1"
      ),
      supabaseRequest(
        env,
        "mega_power_admin_wallet_transactions?select=id,transaction_type,amount,balance_before,balance_after,description,created_at&telegram_user_id=eq." +
          encodeURIComponent(telegramUserId) +
          "&order=created_at.desc&limit=20"
      )
    ]);

    const wallet = wallets[0] || {
      telegram_user_id: telegramUserId,
      balance: 0,
      free_trials_remaining: 0,
      updated_at: null
    };

    return jsonResponse({
      success: true,
      wallet,
      transactions: Array.isArray(transactions) ? transactions : []
    });
  } catch (error) {
    return errorResponse(error);
  }
}
