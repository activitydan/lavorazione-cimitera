-- CimiTera · accessi e permessi (secondo blocco)
--
-- Chi entra. Una persona ha un account (email e password: li custodisce Supabase) e una riga
-- nella tabella "utenti", che la crea un amministratore con nome, email e ruolo.
-- Quando esiste un account con la stessa email, e l'email è confermata, le due cose si collegano da sole.
-- Un account senza riga in "utenti", o con la riga disattivata, non vede e non tocca niente.
--
-- Due ruoli.
--   operatore       legge tutto il censimento e ci lavora: schede, defunti, documenti, strutture,
--                   manutenzioni, verifiche
--   amministratore  in più: utenti, Impostazioni (campi ed elenchi), cimiteri e loro parti,
--                   registro delle modifiche, eliminazioni
--
-- Chi non ha fatto il login non ha nessun diritto.
--
-- Questo file usa i nomi di Supabase (auth.users, auth.uid(), i ruoli anon e authenticated).
-- Su un altro PostgreSQL si riscrive solo questo file: le tabelle restano uguali.

-- ---------------------------------------------------------------------------
-- Il legame tra la persona e il suo account
-- ---------------------------------------------------------------------------

alter table utenti add column account_id uuid unique references auth.users (id) on delete set null;

comment on column utenti.account_id is 'L''account con cui questa persona entra. Lo scrive solo il database, quando l''email coincide ed è confermata.';

-- ---------------------------------------------------------------------------
-- Funzioni di servizio. Stanno in uno schema a parte, che da fuori non si raggiunge.
-- ---------------------------------------------------------------------------

create schema privato;
revoke all on schema privato from public;
grant usage on schema privato to authenticated;

-- la riga di "utenti" di chi sta facendo la richiesta (niente se non è abilitato)
create function privato.utente_corrente() returns uuid
language sql stable security definer set search_path = '' as $$
  select u.id from public.utenti u where u.account_id = (select auth.uid()) and u.attivo;
$$;

create function privato.abilitato() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.utenti u where u.account_id = (select auth.uid()) and u.attivo);
$$;

create function privato.amministratore() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.utenti u
    where u.account_id = (select auth.uid()) and u.attivo and u.ruolo = 'amministratore'
  );
$$;

-- Un account appena creato o appena confermato: se un amministratore aveva già scritto
-- quella email in "utenti", si collega. Un account si collega una volta sola.
create function privato.collega_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.email is not null and new.email_confirmed_at is not null
     and not exists (select 1 from public.utenti u where u.account_id = new.id) then
    update public.utenti u set account_id = new.id
     where u.account_id is null and lower(u.email) = lower(new.email);
  end if;
  return new;
end $$;

create trigger cimitera_collega_account
  after insert or update of email, email_confirmed_at on auth.users
  for each row execute function privato.collega_account();

-- Il caso contrario: l'amministratore scrive l'email di una persona che l'account ce l'ha già.
create function privato.collega_utente() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.account_id is null then
    new.account_id := (
      select a.id from auth.users a
      where lower(a.email) = lower(new.email) and a.email_confirmed_at is not null
        and not exists (select 1 from public.utenti u where u.account_id = a.id)
      limit 1
    );
  end if;
  return new;
end $$;

create trigger utenti_collega
  before insert or update of email on utenti
  for each row execute function privato.collega_utente();

-- Nessuno può chiudersi fuori: deve restare almeno un amministratore attivo che può entrare.
create function privato.resta_un_amministratore() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.ruolo = 'amministratore' and old.attivo and old.account_id is not null
     and not exists (
       select 1 from public.utenti u
       where u.ruolo = 'amministratore' and u.attivo and u.account_id is not null
     ) then
    raise exception 'Deve restare almeno un amministratore attivo';
  end if;
  return null;
end $$;

create trigger utenti_resta_un_amministratore
  after update or delete on utenti
  for each row execute function privato.resta_un_amministratore();

revoke execute on all functions in schema privato from public;
grant execute on function privato.utente_corrente(), privato.abilitato(), privato.amministratore() to authenticated;

-- ---------------------------------------------------------------------------
-- Diritti di partenza.
-- Senza login: niente. Con il login: leggere, aggiungere, modificare, eliminare,
-- ma solo dove un permesso qui sotto lo consente.
-- ---------------------------------------------------------------------------

revoke all on all tables in schema public from anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;

-- i contatori dei codici li tocca solo il database
revoke all on contatori from authenticated;

-- il registro si legge e si allunga, niente altro
revoke update, delete on registro_modifiche from authenticated;

-- "utenti": id, account e data di creazione li scrive solo il database
revoke insert, update on utenti from authenticated;
grant insert (nome, ruolo, email, telefono, colore, attivo),
      update (nome, ruolo, email, telefono, colore, attivo)
  on utenti to authenticated;

-- ---------------------------------------------------------------------------
-- Permessi
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
  abilitato constant text := '((select privato.abilitato()))';
  amministratore constant text := '((select privato.amministratore()))';
begin
  -- Leggere: chi è abilitato legge tutto il censimento
  foreach t in array array[
    'utenti', 'cimiteri', 'quadranti', 'viali', 'aree', 'strutture', 'file_caricati',
    'schede', 'defunti', 'documenti_scheda', 'storico_schede',
    'sezioni_scheda', 'campi_scheda', 'categorie_manutenzione', 'motivi_verifica',
    'manutenzioni', 'manutenzioni_operatori', 'verifiche'
  ] loop
    execute format('create policy lettura on %I for select to authenticated using %s', t, abilitato);
  end loop;

  -- Il lavoro di tutti i giorni: aggiungere e modificare
  foreach t in array array['strutture', 'schede', 'defunti', 'documenti_scheda', 'manutenzioni', 'verifiche'] loop
    execute format('create policy inserimento on %I for insert to authenticated with check %s', t, abilitato);
    execute format('create policy modifica on %I for update to authenticated using %s with check %s', t, abilitato, abilitato);
  end loop;

  -- Togliere un defunto o un documento da una scheda, togliere un operatore da una manutenzione
  foreach t in array array['defunti', 'documenti_scheda', 'manutenzioni_operatori'] loop
    execute format('create policy eliminazione on %I for delete to authenticated using %s', t, abilitato);
  end loop;
  execute format('create policy inserimento on manutenzioni_operatori for insert to authenticated with check %s', abilitato);

  -- Eliminare schede, strutture, manutenzioni e verifiche: solo l'amministratore
  foreach t in array array['strutture', 'schede', 'manutenzioni', 'verifiche'] loop
    execute format('create policy eliminazione on %I for delete to authenticated using %s', t, amministratore);
  end loop;

  -- Utenti, Impostazioni, cimiteri e loro parti: li cambia solo l'amministratore
  foreach t in array array[
    'utenti', 'cimiteri', 'quadranti', 'viali', 'aree',
    'sezioni_scheda', 'campi_scheda', 'categorie_manutenzione', 'motivi_verifica'
  ] loop
    execute format('create policy inserimento on %I for insert to authenticated with check %s', t, amministratore);
    execute format('create policy modifica on %I for update to authenticated using %s with check %s', t, amministratore, amministratore);
    execute format('create policy eliminazione on %I for delete to authenticated using %s', t, amministratore);
  end loop;
end $$;

-- File: ognuno carica a proprio nome; toglie i suoi, l'amministratore tutti
create policy inserimento on file_caricati for insert to authenticated
  with check (caricato_da = (select privato.utente_corrente()));
create policy eliminazione on file_caricati for delete to authenticated
  using ((select privato.amministratore()) or caricato_da = (select privato.utente_corrente()));

-- Storico di una scheda: si aggiunge a proprio nome, non si cambia e non si cancella
create policy inserimento on storico_schede for insert to authenticated
  with check (utente_id = (select privato.utente_corrente()));

-- Registro delle modifiche: lo legge l'amministratore, che può aggiungere una nota a proprio nome.
-- Le righe automatiche a ogni modifica arrivano con il prossimo file.
create policy lettura on registro_modifiche for select to authenticated
  using ((select privato.amministratore()));
create policy inserimento on registro_modifiche for insert to authenticated
  with check ((select privato.amministratore()) and operazione = 'nota' and utente_id = (select privato.utente_corrente()));
