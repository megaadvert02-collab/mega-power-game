
// MEGA POWER - Dynamic Game Numbers, Settings and Admin Payment Accounts

function jsonError(message, status = 400) {
  return Response.json(
    { success: false, error: message },
    { status, headers: { "Cache-Control": "no-store" } }
  );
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

    // 1. Load the selected game and its settings.
    const gameResponse = await fetch(
      `${supabaseUrl}/rest/v1/games?select=id,name,total_numbers,group_size,entry_fee,status,admin_telegram_user_id&id=eq.${gameId}&limit=1`,
      { headers }
    );

    const games = await gameResponse.json();

    if (!gameResponse.ok) {
      throw new Error(
        games?.message || "Could not load game details."
      );
    }

    if (!Array.isArray(games) || games.length === 0) {
      return jsonError("Game not found.", 404);
    }

    const game = games[0];

    // 2. Load this game's number slots.
    const slotsResponse = await fetch(
      `${supabaseUrl}/rest/v1/number_slots?select=number,status,participant_id&game_id=eq.${gameId}&order=number.asc`,
      { headers }
    );

    const slots = await slotsResponse.json();

    if (!slotsResponse.ok) {
      throw new Error(
        slots?.message || "Could not load number statuses."
      );
    }

    // 3. Load the player-selected names linked to those slots.
    const participantIds = [
      ...new Set(
        slots
          .map(slot => slot.participant_id)
          .filter(Boolean)
      )
    ];

    let participants = [];

    if (participantIds.length > 0) {
      const ids = participantIds.join(",");

      const participantsResponse = await fetch(
        `${supabaseUrl}/rest/v1/participants?select=id,full_name&id=in.(${ids})`,
        { headers }
      );

      participants = await participantsResponse.json();

      if (!participantsResponse.ok) {
        throw new Error(
          participants?.message || "Could not load player names."
        );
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

    // 4. Load only this game's admin's active payment accounts.
    let paymentAccounts = [];

    if (game.admin_telegram_user_id) {
      const accountsResponse = await fetch(
        `${supabaseUrl}/rest/v1/mega_power_admin_payment_accounts?select=payment_method,account_holder_name,account_identifier,account_label&telegram_user_id=eq.${game.admin_telegram_user_id}&is_active=eq.true&order=payment_method.asc`,
        { headers }
      );

      paymentAccounts = await accountsResponse.json();

      if (!accountsResponse.ok) {
        throw new Error(
          paymentAccounts?.message ||
          "Could not load game payment accounts."
        );
      }
    }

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
        paymentAccounts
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
