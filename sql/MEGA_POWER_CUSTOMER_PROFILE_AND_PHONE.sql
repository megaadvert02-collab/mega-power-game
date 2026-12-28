-- ============================================================
-- MEGA POWER CUSTOMER PROFILE AND PHONE NUMBER
-- Purpose:
--   1. Store one global player name and phone number per Telegram user.
--   2. Keep existing per-game participant rows synchronized.
--   3. Keep customer profile data private behind server-side APIs.
-- ============================================================

-- Existing per-game participant rows keep a contact-number snapshot.
ALTER TABLE public.participants
ADD COLUMN IF NOT EXISTS phone_number text;

COMMENT ON COLUMN public.participants.phone_number IS
'Player-provided contact phone number for their MEGA POWER customer profile.';

-- Global profile: a customer registers once and reuses the profile across games.
CREATE TABLE IF NOT EXISTS public.mega_power_customer_profiles (
  telegram_user_id bigint PRIMARY KEY CHECK (telegram_user_id > 0),
  display_name text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 2 AND 20),
  phone_number text NOT NULL CHECK (phone_number ~ '^\+?[0-9]{7,15}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.mega_power_customer_profiles ENABLE ROW LEVEL SECURITY;

-- Only trusted Cloudflare server endpoints using service_role can access this table.
REVOKE ALL ON TABLE public.mega_power_customer_profiles FROM anon, authenticated;
GRANT ALL ON TABLE public.mega_power_customer_profiles TO service_role;

COMMENT ON TABLE public.mega_power_customer_profiles IS
'Private global MEGA POWER customer profile, shared across games and accessible only through authenticated server endpoints.';
