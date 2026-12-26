-- Solo per la prova sul computer: imita quello che Supabase mette già in ogni suo database
-- e che i file di supabase/migrations danno per scontato. Su Supabase questo file NON si usa.

-- i ruoli: chi arriva senza login, chi ha fatto il login, i servizi interni
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;

-- di partenza Supabase dà a questi ruoli tutti i diritti sulle tabelle nuove:
-- a chiudere ci pensano la row level security e i permessi scritti nei nostri file
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;

-- gli account (email e password li gestisce Supabase; qui bastano le colonne che usiamo)
create schema auth;
grant usage on schema auth to anon, authenticated, service_role;

create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text unique,
  email_confirmed_at timestamptz,
  created_at timestamptz not null default now()
);

-- chi sta facendo la richiesta: Supabase lo legge dal login
create function auth.uid() returns uuid
language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
