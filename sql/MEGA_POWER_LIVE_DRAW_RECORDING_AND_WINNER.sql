-- MEGA POWER LIVE DRAW RECORDING AND WINNER CONFIRMATION
-- Apply this SQL to Supabase before enabling Manual 2 – Live Draw.

create table if not exists public.mega_power_live_draw_sessions (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null unique references public.games(id) on delete cascade,
  admin_telegram_user_id bigint not null,
  stream_input_uid text not null unique,
  player_url text not null,
  recording_video_uid text,
  status text not null default 'created'
    check (status in ('created','live','ending','recording','recorded','failed','ended_no_recording')),
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  recorded_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.mega_power_live_draw_sessions enable row level security;
revoke all on public.mega_power_live_draw_sessions from anon, authenticated;
grant all on public.mega_power_live_draw_sessions to service_role;

-- Allow the separately audited Manual 2 draw mode.
alter table public.mega_power_game_draw_results
  drop constraint if exists mega_power_game_draw_results_draw_mode_check;
alter table public.mega_power_game_draw_results
  add constraint mega_power_game_draw_results_draw_mode_check
  check (draw_mode = any (array['automatic'::text, 'manual'::text, 'manual_live'::text]));

create or replace function public.mega_power_record_live_draw_winner(
  p_game_id uuid,
  p_admin_telegram_user_id bigint,
  p_winning_number integer
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_game public.games%rowtype;
  v_is_platform_owner boolean := false;
  v_prize record;
  v_slot record;
  v_winner_count integer := 0;
  v_existing_count integer := 0;
  v_complete boolean := false;
begin
  if p_game_id is null or p_admin_telegram_user_id is null
     or p_admin_telegram_user_id <= 0 or p_winning_number is null or p_winning_number < 1 then
    raise exception 'A valid game, administrator, and winning number are required.';
  end if;

  select exists (
    select 1 from public.mega_power_platform_owners
    where singleton = true and telegram_user_id = p_admin_telegram_user_id
  ) into v_is_platform_owner;

  if not v_is_platform_owner and not exists (
    select 1 from public.mega_power_admin_assignments
    where telegram_user_id = p_admin_telegram_user_id and status = 'active'
  ) then
    raise exception 'Active administrator access required.';
  end if;

  select * into v_game from public.games where id = p_game_id for update;
  if not found then raise exception 'Game not found.'; end if;
  if v_game.admin_telegram_user_id is distinct from p_admin_telegram_user_id
     and not v_is_platform_owner then
    raise exception 'You cannot manage this game.';
  end if;
  if v_game.status not in ('open','closed') then
    raise exception 'This game is not available for a live draw.';
  end if;

  if not exists (
    select 1 from public.mega_power_live_draw_sessions
    where game_id = p_game_id
      and admin_telegram_user_id = p_admin_telegram_user_id
      and status = 'recorded'
  ) then
    raise exception 'The live recording must be saved before confirming a winner.';
  end if;

  if exists (
    select 1 from public.mega_power_game_draw_results
    where game_id = p_game_id and draw_mode <> 'manual_live'
  ) then
    raise exception 'This game has already started with another draw mode.';
  end if;

  select count(*) into v_winner_count
  from public.game_prizes where game_id = p_game_id and prize_type = 'winner';
  if v_winner_count < 1 then raise exception 'No winner prizes are configured.'; end if;

  select count(*) into v_existing_count
  from public.mega_power_game_draw_results where game_id = p_game_id;
  if v_existing_count >= v_winner_count then
    raise exception 'All configured winners have already been confirmed.';
  end if;

  if (select count(*) from public.number_slots where game_id = p_game_id) <> v_game.total_numbers
     or (select count(*) from public.number_slots where game_id = p_game_id and status in ('reserved','paid')) <> v_game.total_numbers then
    raise exception 'The live draw is locked until every number is reserved or paid.';
  end if;

  if exists (
    select 1 from public.number_slots ns
    where ns.game_id = p_game_id
      and not exists (
        select 1 from public.payment_slots ps
        join public.payments p on p.id = ps.payment_id
        where ps.slot_id = ns.id
          and p.game_id = p_game_id
          and p.participant_id = ns.participant_id
          and p.status = 'confirmed'
      )
  ) then
    raise exception 'Every number must have a confirmed payment before the live draw.';
  end if;

  select gp.place, gp.prize_amount into v_prize
  from public.game_prizes gp
  where gp.game_id = p_game_id and gp.prize_type = 'winner'
    and not exists (
      select 1 from public.mega_power_game_draw_results dr
      where dr.game_id = p_game_id and dr.place = gp.place
    )
  order by gp.place limit 1;
  if not found then raise exception 'No remaining winner place is configured.'; end if;

  select ns.id as slot_id, ns.number, ns.participant_id,
         pt.telegram_user_id, coalesce(pt.full_name, 'Player') as winner_name
  into v_slot
  from public.number_slots ns
  join public.participants pt on pt.id = ns.participant_id and pt.game_id = ns.game_id
  where ns.game_id = p_game_id and ns.number = p_winning_number
    and ns.status in ('reserved','paid')
    and not exists (
      select 1 from public.mega_power_game_draw_results dr
      where dr.game_id = p_game_id and dr.slot_id = ns.id
    )
  for update of ns;
  if not found then
    raise exception 'That number is not an eligible reserved number, or it has already won.';
  end if;

  insert into public.mega_power_game_draw_results (
    game_id, place, slot_id, participant_id, winning_number,
    winner_name, player_telegram_user_id, prize_amount, draw_mode,
    drawn_by_telegram_user_id
  ) values (
    p_game_id, v_prize.place, v_slot.slot_id, v_slot.participant_id,
    v_slot.number, v_slot.winner_name, v_slot.telegram_user_id,
    v_prize.prize_amount, 'manual_live', p_admin_telegram_user_id
  );

  insert into public.mega_power_admin_audit_logs (
    admin_telegram_user_id, admin_role, game_id, participant_id,
    action_type, description, new_data
  ) values (
    p_admin_telegram_user_id,
    case when v_is_platform_owner then 'super_admin' else 'admin' end,
    p_game_id, v_slot.participant_id, 'winner_drawn',
    'MEGA POWER winner confirmed after the recorded live draw.',
    jsonb_build_object(
      'place', v_prize.place, 'number', v_slot.number,
      'prize_amount', v_prize.prize_amount, 'draw_mode', 'manual_live'
    )
  );

  select count(*) into v_existing_count
  from public.mega_power_game_draw_results where game_id = p_game_id;
  v_complete := v_existing_count >= v_winner_count;
  if v_complete then
    update public.games set status = 'completed' where id = p_game_id;
  end if;

  return jsonb_build_object(
    'success', true,
    'complete', v_complete,
    'winner', jsonb_build_object(
      'place', v_prize.place, 'winning_number', v_slot.number,
      'winner_name', v_slot.winner_name, 'prize_amount', v_prize.prize_amount,
      'participant_id', v_slot.participant_id, 'slot_id', v_slot.slot_id
    )
  );
end;
$function$;

revoke all on function public.mega_power_record_live_draw_winner(uuid,bigint,integer) from public, anon, authenticated;
grant execute on function public.mega_power_record_live_draw_winner(uuid,bigint,integer) to service_role;
