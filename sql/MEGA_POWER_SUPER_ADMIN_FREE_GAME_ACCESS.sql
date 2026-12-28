-- ============================================================
-- MEGA POWER SUPER ADMIN FREE GAME ACCESS
-- Super Admin (the registered Platform Owner) has unlimited free
-- game creation and starting. No personal wallet, deposit, trial
-- decrement, commission, or game-charge row is required.
-- Regular administrators retain the existing 1-trial / 2% rules.
-- ============================================================

CREATE OR REPLACE FUNCTION public.mega_power_start_admin_game(
    p_game_id uuid,
    p_admin_telegram_user_id bigint
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_owner bigint;
    v_total_numbers integer;
    v_entry_fee bigint;
    v_game_status text;
    v_wallet_id uuid;
    v_balance numeric;
    v_trials integer;
    v_total_game_value numeric;
    v_commission_rate numeric := 0.0200;
    v_commission_amount numeric;
    v_existing_admin bigint;
    v_free_trial_used boolean := false;
    v_is_platform_owner boolean := false;
BEGIN
    IF p_game_id IS NULL OR p_admin_telegram_user_id IS NULL THEN
        RAISE EXCEPTION 'Game ID and administrator ID are required.';
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM public.mega_power_platform_owners
        WHERE singleton = true
          AND telegram_user_id = p_admin_telegram_user_id
    )
    INTO v_is_platform_owner;

    IF NOT v_is_platform_owner AND NOT EXISTS (
        SELECT 1
        FROM public.mega_power_admin_assignments
        WHERE telegram_user_id = p_admin_telegram_user_id
          AND status = 'active'
    ) THEN
        RAISE EXCEPTION 'Administrator is not active.';
    END IF;

    SELECT admin_telegram_user_id, total_numbers, entry_fee, status
    INTO v_owner, v_total_numbers, v_entry_fee, v_game_status
    FROM public.games
    WHERE id = p_game_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Game not found.';
    END IF;

    IF v_owner IS DISTINCT FROM p_admin_telegram_user_id THEN
        RAISE EXCEPTION 'This game does not belong to this administrator.';
    END IF;

    SELECT telegram_user_id
    INTO v_existing_admin
    FROM public.mega_power_admin_game_charges
    WHERE game_id = p_game_id;

    IF FOUND THEN
        IF v_existing_admin = p_admin_telegram_user_id THEN
            RETURN p_game_id;
        END IF;
        RAISE EXCEPTION 'This game already has a different charge owner.';
    END IF;

    IF v_game_status <> 'draft' THEN
        RAISE EXCEPTION 'Only draft games can be started.';
    END IF;

    IF v_total_numbers IS NULL OR v_total_numbers <= 0
       OR v_entry_fee IS NULL OR v_entry_fee <= 0 THEN
        RAISE EXCEPTION 'Invalid game capacity or entry fee.';
    END IF;

    -- Platform Owner / Super Admin: free start, bypassing all wallet logic.
    IF v_is_platform_owner THEN
        UPDATE public.games
        SET status = 'open'
        WHERE id = p_game_id;
        RETURN p_game_id;
    END IF;

    -- Regular administrators: preserve existing free-trial and 2% rules.
    SELECT id, balance, free_trials_remaining
    INTO v_wallet_id, v_balance, v_trials
    FROM public.mega_power_admin_wallets
    WHERE telegram_user_id = p_admin_telegram_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Administrator wallet not found.';
    END IF;

    v_total_game_value := v_total_numbers::numeric * v_entry_fee::numeric;

    IF v_trials > 0 THEN
        v_free_trial_used := true;
        v_commission_amount := 0;

        UPDATE public.mega_power_admin_wallets
        SET free_trials_remaining = free_trials_remaining - 1,
            updated_at = now()
        WHERE id = v_wallet_id;
    ELSE
        v_commission_amount :=
            round(v_total_game_value * v_commission_rate, 2);

        IF v_balance < v_commission_amount THEN
            RAISE EXCEPTION
                'Insufficient admin wallet balance. Required commission: %',
                v_commission_amount;
        END IF;

        UPDATE public.mega_power_admin_wallets
        SET balance = balance - v_commission_amount,
            updated_at = now()
        WHERE id = v_wallet_id;

        INSERT INTO public.mega_power_admin_wallet_transactions (
            wallet_id, telegram_user_id, transaction_type, amount,
            balance_before, balance_after, reference_id, description
        )
        VALUES (
            v_wallet_id, p_admin_telegram_user_id, 'game_commission',
            v_commission_amount, v_balance, v_balance - v_commission_amount,
            p_game_id, '2% MEGA POWER game-start commission'
        );
    END IF;

    INSERT INTO public.mega_power_admin_game_charges (
        game_id, telegram_user_id, total_game_value, commission_rate,
        commission_amount, free_trial_used, charge_status
    )
    VALUES (
        p_game_id, p_admin_telegram_user_id, v_total_game_value,
        v_commission_rate, v_commission_amount, v_free_trial_used,
        CASE WHEN v_free_trial_used THEN 'waived' ELSE 'charged' END
    );

    UPDATE public.games
    SET status = 'open'
    WHERE id = p_game_id;

    RETURN p_game_id;
END;
$function$;
