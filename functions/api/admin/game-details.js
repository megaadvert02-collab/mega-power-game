megaadvert02-collab
mega-power-game
Repository navigation
Code
Issues
Pull requests
Agents
Actions
Projects
Wiki
Security and quality
Insights
Settings
mega-power-game/functions/api/admin
/
game-details.js
in
main

Edit

Preview
Indent mode

Spaces
Indent size

2
Line wrap mode

No wrap
Editing game-details.js file contents
76
77
78
79
80
81
82
83
84
85
86
87
88
89
90
91
92
93
94
95
96
97
98
99
100
101
102
103
104
105
106
107
108
109
110
111
112
113
114
115
116
117
118
119
120
121
122
123
124
125
126
127
128
129
130
131
132
133
134
135
136
137
138
139


    const games = await supabaseRequest(env, gameQuery);

    if (!games || !games.length) {
      return json({
        success: false,
        error: "Game not found or you do not have permission to manage it."
      }, 404);
    }

    const game = games[0];

    // Load related records only after confirming game access.
    const encodedGameId = encodeURIComponent(gameId);

    const [slots, participants, payments] = await Promise.all([
      supabaseRequest(
        env,
        "number_slots" +
          "?game_id=eq." + encodedGameId +
          "&select=id,game_id,number,group_number,status,participant_id,reserved_at,created_at" +
          "&order=number.asc"
      ),

      supabaseRequest(
        env,
        "participants" +
          "?game_id=eq." + encodedGameId +
          "&select=id,game_id,telegram_user_id,full_name,created_at" +
          "&order=created_at.desc"
      ),

      supabaseRequest(
        env,
        "payments" +
          "?game_id=eq." + encodedGameId +
          "&select=id,game_id,participant_id,amount,payment_method,transaction_reference,status,confirmed_at,created_at" +
          "&order=created_at.desc"
      )
    ]);

    return json({
      success: true,
      game,
      slots: slots || [],
      participants: participants || [],
      payments: payments || []
    });

  } catch (error) {
    const message = error.message || "Unable to load game details.";

    let status = 500;

    if (message.startsWith("401:")) status = 401;
    if (message.startsWith("403:")) status = 403;

    return json({
      success: false,
      error: message.replace(/^(401|403):\s*/, "")
    }, status);
  }
}

Use Control + Shift + m to toggle the tab key moving focus. Alternatively, use esc then tab to move to the next interactive element on the page.
