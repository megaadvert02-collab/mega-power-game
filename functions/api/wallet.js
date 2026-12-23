
 // MEGA POWER - Player Shared Wallet Balance API
 // Supports Telegram authentication from both MEGA POWER bots.
 // Uses the shared Telegram authentication utility.

import {
  verifyMegaPowerTelegramUser
} from "../_lib/mega-power-telegram-auth.js";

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

    const walletUrl =
      `${supabaseUrl}/rest/v1/wallets` +
      `?select=balance,currency` +
      `&telegram_user_id=eq.${user.id}` +
      `&currency=eq.ETB`;

    const response = await fetch(walletUrl, {
      method: "GET",
      headers: {
        apikey: supabaseKey,
        Authorization: `Bearer ${supabaseKey}`,
        "Content-Type": "application/json"
      }
    });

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
