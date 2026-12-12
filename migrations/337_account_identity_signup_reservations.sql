CREATE TABLE IF NOT EXISTS public.account_identity_signup_reservations (
    email text PRIMARY KEY,
    owner text NOT NULL,
    expires_at timestamptz NOT NULL
);
REVOKE ALL ON public.account_identity_signup_reservations FROM PUBLIC;
