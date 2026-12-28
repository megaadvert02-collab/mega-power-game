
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

async function megaPowerFetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await megaPowerFetchWithTimeout(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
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

    const gameResponse = await megaPowerFetchWithTimeout(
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

    const slotsResponse = await megaPowerFetchWithTimeout(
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

      const participantsResponse = await megaPowerFetchWithTimeout(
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

    // 4. Optional customer extras must never prevent the core number board from loading.
    // Missing or temporarily unavailable extras are shown as empty; game and slot errors remain fatal.
    let paymentAccounts = [];
    let winners = [];
    let winnerPrizes = [];
    let drawState = null;

    const adminTelegramId = game.admin_telegram_user_id;

    if (
      adminTelegramId !== null &&
      adminTelegramId !== undefined &&
      String(adminTelegramId).trim() !== ""
    ) {
      try {
        const accountParams = new URLSearchParams({
          select: "payment_method,account_holder_name,account_identifier,account_label",
          telegram_user_id: `eq.${String(adminTelegramId)}`,
          is_active: "eq.true",
          order: "payment_method.asc"
        });
        const accountsResponse = await megaPowerFetchWithTimeout(
          `${supabaseUrl}/rest/v1/mega_power_admin_payment_accounts?${accountParams}`,
          { headers }
        );
        const accountRows = await readSupabaseResponse(accountsResponse, "Could not load game payment accounts.");
        if (Array.isArray(accountRows)) paymentAccounts = accountRows;
      } catch (_) {
        paymentAccounts = [];
      }
    }

    // 5. Optional public winner announcements.
    try {
      const winnerParams = new URLSearchParams({
        select: "place,winning_number,winner_name,prize_amount,draw_mode,created_at",
        game_id: `eq.${game.id}`,
        order: "place.asc"
      });
      const winnerResponse = await megaPowerFetchWithTimeout(
        `${supabaseUrl}/rest/v1/mega_power_game_draw_results?${winnerParams}`,
        { headers }
      );
      const rows = await readSupabaseResponse(winnerResponse, "Could not load winner announcements.");
      if (Array.isArray(rows)) winners = rows;
    } catch (_) {
      winners = [];
    }

    // 6. Optional prize preview.
    try {
      const prizeParams = new URLSearchParams({
        select: "place,prize_amount",
        game_id: `eq.${game.id}`,
        prize_type: "eq.winner",
        order: "place.asc"
      });
      const prizeResponse = await megaPowerFetchWithTimeout(
        `${supabaseUrl}/rest/v1/game_prizes?${prizeParams}`,
        { headers }
      );
      const rows = await readSupabaseResponse(prizeResponse, "Could not load game prize settings.");
      if (Array.isArray(rows)) winnerPrizes = rows;
    } catch (_) {
      winnerPrizes = [];
    }

    // 7. Optional public draw state.
    try {
      const drawStateParams = new URLSearchParams({
        select: "mode,status,roll_started_at,roll_seed,winners,updated_at",
        game_id: `eq.${game.id}`,
        limit: "1"
      });
      const drawStateResponse = await megaPowerFetchWithTimeout(
        `${supabaseUrl}/rest/v1/mega_power_public_draw_states?${drawStateParams}`,
        { headers }
      );
      const rows = await readSupabaseResponse(drawStateResponse, "Could not load the public draw state.");
      drawState = Array.isArray(rows) ? rows[0] || null : null;
    } catch (_) {
      drawState = null;
    }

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
