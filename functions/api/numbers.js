
 // MEGA POWER - Load Number Status and Player Display Names

export async function onRequestGet({ env }) {
  try {
    const supabaseKey =
      env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_KEY;

    if (!env.SUPABASE_URL || !supabaseKey) {
      throw new Error("Supabase configuration is missing");
    }

    const gameId = "cd20422e-5b57-40ab-a318-1c8738b3d76d";

    const headers = {
      apikey: supabaseKey,
      Authorization: `Bearer ${supabaseKey}`
    };

    // Load number slots, including their participant links.
    const slotsResponse = await fetch(
      `${env.SUPABASE_URL}/rest/v1/number_slots?select=number,status,participant_id&game_id=eq.${gameId}&order=number.asc`,
      { headers }
    );

    const slots = await slotsResponse.json();

    if (!slotsResponse.ok) {
      throw new Error(
        slots?.message || "Could not load number statuses"
      );
    }

    // Collect participant IDs linked to number slots.
    const participantIds = [
      ...new Set(
        slots
          .map(slot => slot.participant_id)
          .filter(Boolean)
      )
    ];

    let participants = [];

    // Load player-selected names for linked participants.
    if (participantIds.length > 0) {
      const ids = participantIds.join(",");

      const participantsResponse = await fetch(
        `${env.SUPABASE_URL}/rest/v1/participants?select=id,full_name&id=in.(${ids})`,
        { headers }
      );

      participants = await participantsResponse.json();

      if (!participantsResponse.ok) {
        throw new Error(
          participants?.message || "Could not load player names"
        );
      }
    }

    const participantNames = new Map(
      participants.map(player => [
        player.id,
        player.full_name
      ])
    );

    // Attach the participant's chosen name to each number.
    const numbers = slots.map(slot => ({
      ...slot,
      player_name: slot.participant_id
        ? participantNames.get(slot.participant_id) || ""
        : ""
    }));

    return Response.json(
      {
        success: true,
        numbers
      },
      {
        headers: {
          "Cache-Control": "no-store"
        }
      }
    );

  } catch (error) {
    return Response.json(
      {
        success: false,
        error: error.message || "Server error"
      },
      { status: 500 }
    );
  }
}
