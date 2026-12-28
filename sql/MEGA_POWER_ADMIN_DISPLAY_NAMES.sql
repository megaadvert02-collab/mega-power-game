-- ============================================================
-- MEGA POWER ADMIN DISPLAY NAMES
-- Every administrator gets a chosen welcome name.
-- ============================================================
CREATE TABLE IF NOT EXISTS public.mega_power_admin_profiles (
  telegram_user_id bigint PRIMARY KEY,
  display_name text NOT NULL
    CHECK (char_length(btrim(display_name)) BETWEEN 2 AND 40),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.mega_power_admin_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mega_power_admin_profiles FROM anon, authenticated;
GRANT ALL ON TABLE public.mega_power_admin_profiles TO service_role;