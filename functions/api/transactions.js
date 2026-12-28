// MEGA POWER - Customer Wallet Transaction History API
// Returns only the authenticated player's deposits for the selected game.
import { verifyMegaPowerTelegramUser } from "../_lib/mega-power-telegram-auth.js";

export async function onRequestPost({ request, env }) {
  try {
    const body = await request.json();
    if (!body?.initData || typeof body.initData !== "string") {
      return Response.json({success:false,error:"Telegram authentication is required."},{status:401});
    }
    const gameId=String(body.game_id||body.gameId||"").trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(gameId)) {
      return Response.json({success:false,error:"A valid game ID is required."},{status:400});
    }
    const user=await verifyMegaPowerTelegramUser(body.initData,env);
    const key=env.SUPABASE_SERVICE_ROLE_KEY;
    if(!env.SUPABASE_URL||!key) throw new Error("Server configuration is missing.");
    const params=new URLSearchParams({
      select:"id,amount,payment_method,transaction_reference,status,created_at",
      telegram_user_id:"eq."+String(user.id),
      game_id:"eq."+gameId,
      order:"created_at.desc",
      limit:"100"
    });
    const response=await fetch(env.SUPABASE_URL+"/rest/v1/deposits?"+params.toString(),{
      headers:{apikey:key,Authorization:"Bearer "+key,Accept:"application/json"}
    });
    const rows=await response.json();
    if(!response.ok) throw new Error(rows?.message||"Could not load transaction history.");
    return Response.json({success:true,transactions:Array.isArray(rows)?rows:[]},{headers:{"Cache-Control":"no-store"}});
  } catch(error) {
    const message=error.message||"Unable to load transactions.";
    const auth=/Telegram|authentication/i.test(message);
    return Response.json({success:false,error:message},{status:auth?401:500,headers:{"Cache-Control":"no-store"}});
  }
}
