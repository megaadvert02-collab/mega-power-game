
// MEGA POWER - Secure Game Numbers, Settings and Admin Payment Accounts API

function jsonError(message, status = 400) {
  return Response.json(
    { success: false, error: message },
    {
      status,
      headers: { "Cache-Control": "no-store" }
    }
  );
}

async function readSupabaseResponse(response, fallbackMessage) {
  const data = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(
      data?.message ||
      data?.details ||
      fallbackMessage
    );
  }

  return data;
}

export async function onRequestGet({ request, env }) {
  try {
    const supabaseUrl = env.SUPABASE_URL;
    const serviceKey =
      env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_KEY;

    if (!supabaseUrl || !serviceKey) {
      throw new Error("Database configuration is missing.");
    }

    const url = new URL(request.url);
    const gameId = url.searchParams.get("game_id");

    if (
      !gameId ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(gameId)
    ) {
      return jsonError("A valid game_id is required.", 400);
    }

    const headers = {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`
    };

    // 1. Load the selected game and its administrator identity.
    const gameParams = new URLSearchParams({
      select: "id,name,total_numbers,group_size,entry_fee,status,admin_telegram_user_id",
      id: `eq.${gameId}`,
      limit: "1"
    });

    const gameResponse = await fetch(
      `${supabaseUrl}/rest/v1/games?${gameParams}`,
      { headers }
    );

    const games = await readSupabaseResponse(
      gameResponse,
      "Could not load game details."
    );

    if (!Array.isArray(games) || games.length === 0) {
      return jsonError("Game not found.", 404);
    }

    const game = games[0];

    // 2. Load this game's number slots.
    const slotParams = new URLSearchParams({
      select: "number,status,participant_id",
      game_id: `eq.${game.id}`,
      order: "number.asc"
    });

    const slotsResponse = await fetch(
      `${supabaseUrl}/rest/v1/number_slots?${slotParams}`,
      { headers }
    );

    const slots = await readSupabaseResponse(
      slotsResponse,
      "Could not load number statuses."
    );

    if (!Array.isArray(slots)) {
      throw new Error("Invalid number-slot response.");
    }

    // 3. Load player-selected names linked to these slots.
    const participantIds = [
      ...new Set(
        slots
          .map(slot => slot.participant_id)
          .filter(Boolean)
      )
    ];

    let participants = [];

    if (participantIds.length > 0) {
      const participantParams = new URLSearchParams({
        select: "id,full_name",
        id: `in.(${participantIds.join(",")})`
      });

      const participantsResponse = await fetch(
        `${supabaseUrl}/rest/v1/participants?${participantParams}`,
        { headers }
      );

      participants = await readSupabaseResponse(
        participantsResponse,
        "Could not load player names."
      );

      if (!Array.isArray(participants)) {
        throw new Error("Invalid participant response.");
      }
    }

    const participantNames = new Map(
      participants.map(player => [
        player.id,
        player.full_name
      ])
    );

    const numbers = slots.map(slot => ({
      ...slot,
      player_name: slot.participant_id
        ? participantNames.get(slot.participant_id) || ""
        : ""
    }));

    // 4. Load only active receiving accounts belonging to this game's admin.
    let paymentAccounts = [];

    const adminTelegramId = game.admin_telegram_user_id;

    if (
      adminTelegramId !== null &&
      adminTelegramId !== undefined &&
      String(adminTelegramId).trim() !== ""
    ) {
      const accountParams = new URLSearchParams({
        select: "payment_method,account_holder_name,account_identifier,account_label",
        telegram_user_id: `eq.${String(adminTelegramId)}`,
        is_active: "eq.true",
        order: "payment_method.asc"
      });

      const accountsResponse = await fetch(
        `${supabaseUrl}/rest/v1/mega_power_admin_payment_accounts?${accountParams}`,
        { headers }
      );

      paymentAccounts = await readSupabaseResponse(
        accountsResponse,
        "Could not load game payment accounts."
      );

      if (!Array.isArray(paymentAccounts)) {
        throw new Error("Invalid payment-account response.");
      }
    }

    // 5. Load public winner announcement data without exposing Telegram IDs.
    const winnerParams = new URLSearchParams({
      select: "place,winning_number,winner_name,prize_amount,draw_mode,created_at",
      game_id: `eq.${game.id}`,
      order: "place.asc"
    });
    const winnerResponse = await fetch(
      `${supabaseUrl}/rest/v1/mega_power_game_draw_results?${winnerParams}`,
      { headers }
    );
    const winners = await readSupabaseResponse(
      winnerResponse,
      "Could not load winner announcements."
    );

    // 6. Load the configured winner prize amounts for the customer prize preview.
    const prizeParams = new URLSearchParams({
      select: "place,prize_amount",
      game_id: `eq.${game.id}`,
      prize_type: "eq.winner",
      order: "place.asc"
    });
    const prizeResponse = await fetch(
      `${supabaseUrl}/rest/v1/game_prizes?${prizeParams}`,
      { headers }
    );
    const winnerPrizes = await readSupabaseResponse(
      prizeResponse,
      "Could not load game prize settings."
    );

    // 7. Load the safe shared draw state for live player-side display.
    const drawStateParams = new URLSearchParams({
      select: "mode,status,roll_started_at,roll_seed,winners,updated_at",
      game_id: `eq.${game.id}`,
      limit: "1"
    });
    const drawStateResponse = await fetch(
      `${supabaseUrl}/rest/v1/mega_power_public_draw_states?${drawStateParams}`,
      { headers }
    );
    const drawStateRows = await readSupabaseResponse(
      drawStateResponse,
      "Could not load the public draw state."
    );
    const drawState = Array.isArray(drawStateRows) ? drawStateRows[0] || null : null;

    // 8. Return the game, number board, active accounts, winners, prize plan and shared draw state.
    return Response.json(
      {
        success: true,
        game: {
          id: game.id,
          name: game.name,
          total_numbers: game.total_numbers,
          group_size: game.group_size,
          entry_fee: game.entry_fee,
          status: game.status
        },
        numbers,
        paymentAccounts,
        winners: Array.isArray(winners) ? winners : [],
        winnerPrizes: Array.isArray(winnerPrizes) ? winnerPrizes : [],
        drawState
      },
      {
        headers: {
          "Cache-Control": "no-store"
        }
      }
    );

  } catch (error) {
    return jsonError(
      error.message || "Could not load game information.",
      500
    );
  }
}
