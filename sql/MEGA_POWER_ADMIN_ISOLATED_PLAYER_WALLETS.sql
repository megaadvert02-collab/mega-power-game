-- MEGA POWER: Administrator-Isolated Player Wallets
-- Purpose:
--   A player's balance is shared across games owned by the same administrator,
--   but never shared with another administrator.
--   Existing public.wallets and public.wallet_transactions remain untouched as
--   legacy history; do not transfer their pooled balances automatically.

create table if not exists public.mega_power_player_wallets (
  id uuid primary key default gen_random_uuid(),
  admin_telegram_user_id bigint not null,
  telegram_user_id bigint not null,
  balance bigint not null default 0 check (balance >= 0),
  currency text not null default 'ETB',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint mega_power_player_wallets_admin_player_currency_key
    unique (admin_telegram_user_id, telegram_user_id, currency)
);

create table if not exists public.mega_power_player_wallet_transactions (
  id uuid primary key default gen_random_uuid(),
  wallet_id uuid not null references public.mega_power_player_wallets(id),
  admin_telegram_user_id bigint not null,
  telegram_user_id bigint not null,
  game_id uuid references public.games(id),
  transaction_type text not null,
  direction text not null check (direction in ('credit','debit')),
  amount bigint not null check (amount > 0),
  balance_after bigint not null check (balance_after >= 0),
  reference_type text,
  reference_id uuid,
  idempotency_key text not null unique,
  description text,
  created_at timestamptz not null default now()
);

create index if not exists mega_power_player_wallet_transactions_wallet_created_idx
  on public.mega_power_player_wallet_transactions(wallet_id, created_at desc);
create index if not exists mega_power_player_wallet_transactions_admin_player_idx
  on public.mega_power_player_wallet_transactions(admin_telegram_user_id, telegram_user_id, created_at desc);

alter table public.mega_power_player_wallets enable row level security;
alter table public.mega_power_player_wallet_transactions enable row level security;
revoke all on public.mega_power_player_wallets from anon, authenticated;
revoke all on public.mega_power_player_wallet_transactions from anon, authenticated;
grant all on public.mega_power_player_wallets to service_role;
grant all on public.mega_power_player_wallet_transactions to service_role;

alter table public.mega_power_manual_wallet_credits
  add column if not exists mega_power_wallet_transaction_id uuid
  references public.mega_power_player_wallet_transactions(id);

create or replace function public.mega_power_admin_manual_verified_wallet_credit(
  p_game_id uuid,
  p_admin_telegram_user_id bigint,
  p_player_telegram_user_id bigint,
  p_amount bigint,
  p_note text default null,
  p_is_platform_owner boolean default false
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_game_admin_id bigint;
  v_wallet_id uuid;
  v_balance bigint;
  v_new_balance bigint;
  v_credit_id uuid;
  v_transaction_id uuid;
begin
  if p_game_id is null or p_admin_telegram_user_id is null or p_admin_telegram_user_id <= 0
     or p_player_telegram_user_id is null or p_player_telegram_user_id <= 0 then
    raise exception 'Invalid game, manager, or player identity';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount > 1000000000 then
    raise exception 'Enter a valid amount greater than zero (maximum 1,000,000,000 ETB)';
  end if;

  select admin_telegram_user_id into v_game_admin_id
  from public.games where id = p_game_id for update;
  if not found then raise exception 'Game not found'; end if;
  if not coalesce(p_is_platform_owner, false) and v_game_admin_id is distinct from p_admin_telegram_user_id then
    raise exception 'You can only credit players in your own games';
  end if;
  if v_game_admin_id is null then raise exception 'Game has no administrator wallet owner'; end if;

  insert into public.mega_power_player_wallets(admin_telegram_user_id, telegram_user_id, balance, currency)
  values (v_game_admin_id, p_player_telegram_user_id, 0, 'ETB')
  on conflict (admin_telegram_user_id, telegram_user_id, currency) do nothing;

  select id, balance into v_wallet_id, v_balance
  from public.mega_power_player_wallets
  where admin_telegram_user_id = v_game_admin_id
    and telegram_user_id = p_player_telegram_user_id and currency = 'ETB'
  for update;
  if not found then raise exception 'Administrator-specific player wallet could not be created'; end if;

  insert into public.mega_power_manual_wallet_credits(
    game_id, manager_telegram_user_id, player_telegram_user_id, amount, note
  ) values (
    p_game_id, p_admin_telegram_user_id, p_player_telegram_user_id, p_amount,
    nullif(trim(coalesce(p_note, '')), '')
  ) returning id into v_credit_id;

  update public.mega_power_player_wallets
  set balance = balance + p_amount, updated_at = now()
  where id = v_wallet_id returning balance into v_new_balance;

  insert into public.mega_power_player_wallet_transactions(
    wallet_id, admin_telegram_user_id, telegram_user_id, game_id,
    transaction_type, direction, amount, balance_after,
    reference_type, reference_id, idempotency_key, description
  ) values (
    v_wallet_id, v_game_admin_id, p_player_telegram_user_id, p_game_id,
    'manual_credit', 'credit', p_amount, v_new_balance,
    'mega_power_manual_credit', v_credit_id,
    'mega_power_manual_credit:' || v_credit_id::text,
    'Manually verified wallet credit by manager ' || p_admin_telegram_user_id::text ||
      case when nullif(trim(coalesce(p_note, '')), '') is null then '' else ' — ' || trim(p_note) end
  ) returning id into v_transaction_id;

  update public.mega_power_manual_wallet_credits
  set mega_power_wallet_transaction_id = v_transaction_id
  where id = v_credit_id;

  return jsonb_build_object(
    'success', true, 'credit_id', v_credit_id,
    'wallet_transaction_id', v_transaction_id,
    'player_telegram_user_id', p_player_telegram_user_id,
    'admin_telegram_user_id', v_game_admin_id,
    'credited', p_amount, 'balance', v_new_balance
  );
end;
$function$;

create or replace function public.mega_power_match_admin_payment_deposit(p_deposit_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  v_deposit record;
  v_sms record;
  v_game_admin_id bigint;
  v_wallet_id uuid;
  v_balance bigint;
  v_idempotency_key text;
begin
  select * into v_deposit from public.deposits where id = p_deposit_id for update;
  if not found then return jsonb_build_object('success',false,'message','Deposit not found'); end if;
  if v_deposit.status = 'verified' then
    return jsonb_build_object('success',true,'already_verified',true,'message','Deposit already verified');
  end if;
  if v_deposit.status <> 'pending' then return jsonb_build_object('success',false,'message','Deposit is not pending'); end if;
  if v_deposit.admin_telegram_user_id is null or v_deposit.payment_account_id is null or v_deposit.game_id is null then
    return jsonb_build_object('success',false,'message','Deposit is not linked to an administrator, game, and payment account');
  end if;

  select admin_telegram_user_id into v_game_admin_id
  from public.games where id = v_deposit.game_id for update;
  if not found or v_game_admin_id is distinct from v_deposit.admin_telegram_user_id then
    return jsonb_build_object('success',false,'message','Deposit game ownership does not match its administrator');
  end if;

  select * into v_sms
  from public.incoming_payment_sms
  where admin_telegram_user_id = v_deposit.admin_telegram_user_id
    and payment_account_id = v_deposit.payment_account_id
    and payment_method = v_deposit.payment_method
    and transaction_reference = trim(v_deposit.transaction_reference)
    and amount = v_deposit.amount and status = 'unmatched'
  for update;
  if not found then
    return jsonb_build_object('success',true,'matched',false,'status','pending','message','Waiting for matching payment SMS');
  end if;
  if v_deposit.payment_method = 'CBE' and v_sms.receipt_verified_at is null then
    return jsonb_build_object('success',true,'matched',false,'status','pending','message','CBE receipt verification is required before wallet credit');
  end if;
  if not exists (
    select 1 from public.mega_power_admin_payment_accounts a
    where a.id = v_deposit.payment_account_id
      and a.telegram_user_id = v_deposit.admin_telegram_user_id
      and a.payment_method = v_deposit.payment_method and a.is_active = true
  ) then
    return jsonb_build_object('success',false,'message','Payment account ownership could not be verified');
  end if;

  insert into public.mega_power_player_wallets(admin_telegram_user_id,telegram_user_id,balance,currency)
  values (v_deposit.admin_telegram_user_id,v_deposit.telegram_user_id,0,'ETB')
  on conflict (admin_telegram_user_id,telegram_user_id,currency) do nothing;

  select id,balance into v_wallet_id,v_balance
  from public.mega_power_player_wallets
  where admin_telegram_user_id = v_deposit.admin_telegram_user_id
    and telegram_user_id = v_deposit.telegram_user_id and currency = 'ETB'
  for update;
  if not found then raise exception 'Administrator-specific player wallet not found'; end if;

  v_idempotency_key := 'MEGA_POWER_' || upper(replace(v_deposit.payment_method,' ','')) || '_DEPOSIT_' || v_deposit.id::text;
  update public.deposits
  set status='verified',sms_message=v_sms.sms_message,verified_at=now()
  where id=v_deposit.id and status='pending';
  if not found then raise exception 'Deposit verification state changed'; end if;

  update public.mega_power_player_wallets
  set balance=balance+v_deposit.amount,updated_at=now()
  where id=v_wallet_id returning balance into v_balance;

  insert into public.mega_power_player_wallet_transactions(
    wallet_id,admin_telegram_user_id,telegram_user_id,game_id,
    transaction_type,direction,amount,balance_after,
    reference_type,reference_id,idempotency_key,description
  ) values (
    v_wallet_id,v_deposit.admin_telegram_user_id,v_deposit.telegram_user_id,v_deposit.game_id,
    'deposit','credit',v_deposit.amount,v_balance,
    'deposit',v_deposit.id,v_idempotency_key,v_deposit.payment_method || ' deposit'
  );

  update public.incoming_payment_sms
  set status='matched',matched_deposit_id=v_deposit.id,matched_at=now()
  where id=v_sms.id and status='unmatched';
  if not found then raise exception 'SMS matching state changed'; end if;

  return jsonb_build_object(
    'success',true,'matched',true,'message','Admin-specific player wallet credited',
    'amount',v_deposit.amount,'telegram_user_id',v_deposit.telegram_user_id,
    'admin_telegram_user_id',v_deposit.admin_telegram_user_id,
    'payment_method',v_deposit.payment_method,'new_balance',v_balance,
    'transaction_reference',v_deposit.transaction_reference
  );
end;
$function$;

create or replace function public.reserve_numbers(
  p_game_id uuid,
  p_telegram_user_id bigint,
  p_full_name text,
  p_numbers integer[]
) returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_fee bigint;
  v_status text;
  v_admin_telegram_user_id bigint;
  v_participant_id uuid;
  v_payment_id uuid;
  v_wallet_id uuid;
  v_count integer;
  v_updated integer;
  v_total bigint;
  v_balance bigint;
  v_new_balance bigint;
begin
  if p_telegram_user_id is null or p_telegram_user_id <= 0 then raise exception 'Invalid Telegram user'; end if;
  if p_full_name is null or trim(p_full_name) = '' then raise exception 'Name is required'; end if;
  if p_numbers is null or cardinality(p_numbers)=0 then raise exception 'Select at least one number'; end if;
  if cardinality(p_numbers) <> (select count(distinct x) from unnest(p_numbers) x) then
    raise exception 'Duplicate numbers selected';
  end if;

  select entry_fee,status,admin_telegram_user_id
  into v_fee,v_status,v_admin_telegram_user_id
  from public.games where id=p_game_id for update;
  if not found then raise exception 'Game not found'; end if;
  if v_status <> 'open' then raise exception 'Game is not open'; end if;
  if v_fee is null or v_fee <= 0 then raise exception 'Invalid game entry fee'; end if;
  if v_admin_telegram_user_id is null then raise exception 'Game has no administrator wallet owner'; end if;

  v_count:=cardinality(p_numbers);
  v_total:=v_fee*v_count;

  insert into public.participants(game_id,telegram_user_id,full_name)
  values(p_game_id,p_telegram_user_id,trim(p_full_name))
  on conflict(game_id,telegram_user_id) do update set full_name=excluded.full_name
  returning id into v_participant_id;

  insert into public.mega_power_player_wallets(admin_telegram_user_id,telegram_user_id,balance,currency)
  values(v_admin_telegram_user_id,p_telegram_user_id,0,'ETB')
  on conflict(admin_telegram_user_id,telegram_user_id,currency) do nothing;

  select id,balance into v_wallet_id,v_balance
  from public.mega_power_player_wallets
  where admin_telegram_user_id=v_admin_telegram_user_id
    and telegram_user_id=p_telegram_user_id and currency='ETB'
  for update;
  if not found then raise exception 'Administrator-specific player wallet not found'; end if;

  if v_balance<v_total then
    raise exception 'Insufficient wallet balance. Required: % ETB. Available: % ETB.',v_total,v_balance;
  end if;

  update public.number_slots
  set status='reserved',participant_id=v_participant_id,reserved_at=now()
  where game_id=p_game_id and number=any(p_numbers) and status='available';
  get diagnostics v_updated=row_count;
  if v_updated<>v_count then raise exception 'One or more numbers are unavailable. Please refresh the board.'; end if;

  insert into public.payments(game_id,participant_id,amount,payment_method,status,confirmed_at)
  values(p_game_id,v_participant_id,v_total,'Wallet','confirmed',now())
  returning id into v_payment_id;

  insert into public.payment_slots(payment_id,slot_id)
  select v_payment_id,id from public.number_slots
  where game_id=p_game_id and number=any(p_numbers);

  update public.mega_power_player_wallets
  set balance=balance-v_total,updated_at=now()
  where id=v_wallet_id returning balance into v_new_balance;

  insert into public.mega_power_player_wallet_transactions(
    wallet_id,admin_telegram_user_id,telegram_user_id,game_id,
    transaction_type,direction,amount,balance_after,
    reference_type,reference_id,idempotency_key,description
  ) values (
    v_wallet_id,v_admin_telegram_user_id,p_telegram_user_id,p_game_id,
    'number_purchase','debit',v_total,v_new_balance,
    'payment',v_payment_id,'purchase:'||v_payment_id::text,'Number purchase'
  );

  return v_payment_id;
end;
$function$;

-- Prevent application roles from invoking legacy pooled-wallet functions.
revoke all on function public.credit_wallet_from_deposit(uuid) from public, anon, authenticated, service_role;
revoke all on function public.credit_wallet_from_payment(uuid) from public, anon, authenticated, service_role;
revoke all on function public.match_deposit_with_saved_payment(uuid) from public, anon, authenticated, service_role;
revoke all on function public.verify_telebirr_deposit(text,numeric,text) from public, anon, authenticated, service_role;
revoke all on function public.cbe_complete_deposit(uuid,jsonb) from public, anon, authenticated, service_role;
revoke all on function public.test_wallet_credit(bigint,text,bigint) from public, anon, authenticated, service_role;
revoke all on function public.mega_power_admin_reserve_player_numbers(bigint,text,uuid,bigint,text,integer[],text,bigint,text,text) from public, anon, authenticated, service_role;

revoke all on function public.mega_power_admin_manual_verified_wallet_credit(uuid,bigint,bigint,bigint,text,boolean) from public, anon, authenticated;
grant execute on function public.mega_power_admin_manual_verified_wallet_credit(uuid,bigint,bigint,bigint,text,boolean) to service_role;
revoke all on function public.mega_power_match_admin_payment_deposit(uuid) from public, anon, authenticated;
grant execute on function public.mega_power_match_admin_payment_deposit(uuid) to service_role;
revoke all on function public.reserve_numbers(uuid,bigint,text,integer[]) from public, anon, authenticated;
grant execute on function public.reserve_numbers(uuid,bigint,text,integer[]) to service_role;
