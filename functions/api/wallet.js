
 // MEGA POWER - Player Shared Wallet Balance API
 // Supports Telegram authentication from both MEGA POWER bots.
 // Uses the shared Telegram authentication utility.

import {
  verifyMegaPowerTelegramUser
} from "../_lib/mega-power-telegram-auth.js";

async function megaPowerFetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await megaPowerFetchWithTimeout(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json();
    const initData = body.initData;

    if (!initData || typeof initData !== "string") {
      return Response.json(
        {
          success: false,
          error: "Telegram authentication data is required."
        },
        { status: 400 }
      );
    }

    const supabaseUrl = env.SUPABASE_URL;
    const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !supabaseKey) {
      throw new Error("Server configuration is missing.");
    }

    // Accepts either the original bot or the Admin bot.
    const user = await verifyMegaPowerTelegramUser(
      initData,
      env
    );

    const gameId = String(body.game_id || body.gameId || "").trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(gameId)) {
      return Response.json({ success: false, error: "A valid game ID is required." }, { status: 400 });
    }

    // Resolve the wallet owner from the selected game; never trust a client-supplied admin ID.
    const gameResponse = await megaPowerFetchWithTimeout(
      `${supabaseUrl}/rest/v1/games?select=id,admin_telegram_user_id&id=eq.${encodeURIComponent(gameId)}&limit=1`,
      { headers: { apikey: supabaseKey, Authorization: `Bearer ${supabaseKey}` } }
    );
    const games = await gameResponse.json();
    if (!gameResponse.ok) throw new Error(games?.message || "Could not load game.");
    if (!Array.isArray(games) || !games[0]?.admin_telegram_user_id) {
      return Response.json({ success: false, error: "Game or administrator wallet owner not found." }, { status: 404 });
    }

    const walletParams = new URLSearchParams({
      select: "balance,currency",
      admin_telegram_user_id: "eq." + String(games[0].admin_telegram_user_id),
      telegram_user_id: "eq." + String(user.id),
      currency: "eq.ETB",
      limit: "1"
    });
    const response = await megaPowerFetchWithTimeout(
      `${supabaseUrl}/rest/v1/mega_power_player_wallets?${walletParams}`,
      { method: "GET", headers: { apikey: supabaseKey, Authorization: `Bearer ${supabaseKey}`, "Content-Type": "application/json" } }
    );
    const result = await response.json();

    if (!response.ok) {
      throw new Error(
        result?.message ||
        result?.details ||
        "Could not load wallet balance."
      );
    }

    if (!Array.isArray(result) || result.length === 0) {
      return Response.json(
        {
          success: true,
          balance: 0,
          currency: "ETB"
        },
        {
          headers: {
            "Cache-Control": "no-store"
          }
        }
      );
    }

    return Response.json(
      {
        success: true,
        balance: Number(result[0].balance) || 0,
        currency: result[0].currency || "ETB"
      },
      {
        headers: {
          "Cache-Control": "no-store"
        }
      }
    );

  } catch (error) {
    const message =
      error.message || "Unable to load wallet balance.";

    const isAuthError =
      message.includes("Telegram") ||
      message.includes("authentication") ||
      message.includes("Authentication");

    return Response.json(
      {
        success: false,
        error: message
      },
      {
        status: isAuthError ? 401 : 500,
        headers: {
          "Cache-Control": "no-store"
        }
      }
    );
  }
}
