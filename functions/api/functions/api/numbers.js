
export async function onRequestGet({ env }) {
  try {
    const supabaseKey =
      env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_KEY;

    if (!env.SUPABASE_URL || !supabaseKey) {
      throw new Error("Supabase configuration is missing");
    }

    const gameId = "cd20422e-5b57-40ab-a318-1c8738b3d76d";

    const response = await fetch(
      `${env.SUPABASE_URL}/rest/v1/number_slots?select=number,status&game_id=eq.${gameId}&order=number.asc`,
      {
        headers: {
          apikey: supabaseKey,
          Authorization: `Bearer ${supabaseKey}`
        }
      }
    );

    const data = await response.json();

    if (!response.ok) {
      throw new Error(
        data?.message || "Could not load number statuses"
      );
    }

    return Response.json(
      {
        success: true,
        numbers: data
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
