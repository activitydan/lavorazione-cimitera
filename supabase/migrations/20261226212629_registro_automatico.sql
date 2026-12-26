-- CimiTera: registro automatico delle modifiche
--
-- Da qui ogni aggiunta, modifica o eliminazione nei dati lascia da sola una riga in
-- "registro_modifiche": chi l'ha fatta, quando, su quale riga, e i valori di prima e di dopo.
--
-- La riga la scrive il database, non l'app: non si può saltare e non si può scrivere a mano
-- (a mano l'amministratore aggiunge solo una "nota", vedi il file degli accessi).
-- Il registro resta com'era: si può solo aggiungere, e lo legge solo l'amministratore.
--
-- "Sistema" è chi cambia i dati senza passare dal login dell'app: questi file,
-- il pannello di Supabase, il collegamento automatico tra persona e account.

-- ---------------------------------------------------------------------------
-- Una riga per ogni riga cambiata
-- ---------------------------------------------------------------------------

create function privato.registra() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  riga_nuova jsonb;
  riga_vecchia jsonb;
  vecchi jsonb;
  nuovi jsonb;
  cambiati text[];
  chiave text;
  chi uuid := privato.utente_corrente();
  nome_di_chi text;
  i integer;
begin
  if tg_op = 'INSERT' then
    riga_nuova := to_jsonb(new);
    nuovi := riga_nuova;
  elsif tg_op = 'DELETE' then
    riga_vecchia := to_jsonb(old);
    vecchi := riga_vecchia;
  else
    riga_nuova := to_jsonb(new);
    riga_vecchia := to_jsonb(old);
    -- di una modifica si tengono solo i campi cambiati; "aggiornato_il" si muove da solo e non conta
    select array_agg(n.key order by n.key) into cambiati
    from jsonb_each(riga_nuova) n
    where n.key <> 'aggiornato_il' and n.value is distinct from (riga_vecchia -> n.key);
    if cambiati is null then
      return null; -- salvato senza cambiare niente: nessuna riga
    end if;
    select jsonb_object_agg(c, riga_vecchia -> c), jsonb_object_agg(c, riga_nuova -> c) into vecchi, nuovi
    from unnest(cambiati) c;
  end if;

  -- la riga si riconosce dal suo "id"; le tabelle che non ce l'hanno dicono quali colonne usare
  if tg_nargs = 0 then
    chiave := coalesce(riga_nuova, riga_vecchia) ->> 'id';
  else
    for i in 0 .. tg_nargs - 1 loop
      chiave := concat_ws('/', chiave, coalesce(riga_nuova, riga_vecchia) ->> tg_argv[i]);
    end loop;
  end if;

  if chi is not null then
    select u.nome into nome_di_chi from public.utenti u where u.id = chi;
  end if;

  insert into public.registro_modifiche (utente_id, utente, tabella, riga, operazione, descrizione, prima, dopo)
  values (
    chi,
    coalesce(nome_di_chi, 'Sistema'),
    tg_table_name,
    chiave,
    case tg_op when 'INSERT' then 'inserimento' when 'UPDATE' then 'modifica' else 'eliminazione' end,
    case when tg_op = 'UPDATE' then 'Cambiati: ' || array_to_string(cambiati, ', ') end,
    vecchi,
    nuovi
  );
  return null;
end $$;

-- Una tabella svuotata in un colpo non passa riga per riga: lascia comunque la sua traccia
create function privato.registra_svuotamento() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  chi uuid := privato.utente_corrente();
  nome_di_chi text;
begin
  if chi is not null then
    select u.nome into nome_di_chi from public.utenti u where u.id = chi;
  end if;
  insert into public.registro_modifiche (utente_id, utente, tabella, operazione, descrizione)
  values (chi, coalesce(nome_di_chi, 'Sistema'), tg_table_name, 'eliminazione', 'Tabella svuotata in un colpo solo');
  return null;
end $$;

revoke execute on function privato.registra(), privato.registra_svuotamento() from public;

-- ---------------------------------------------------------------------------
-- Da dove parte il registro
-- ---------------------------------------------------------------------------

insert into registro_modifiche (utente, operazione, descrizione)
values ('Sistema', 'nota', 'Registro automatico acceso: da qui ogni modifica ai dati lascia una riga.');

-- Le tabelle seguite sono tutte quelle dei dati. Restano fuori il registro stesso,
-- i contatori dei codici e lo storico delle schede, che è già un elenco di cose successe.
-- Quello che c'era già nel database entra nel registro adesso, così la storia è completa.
do $$
declare
  t text;
  chiave text;
begin
  foreach t in array array[
    'utenti', 'cimiteri', 'quadranti', 'viali', 'aree', 'strutture', 'file_caricati',
    'schede', 'defunti', 'documenti_scheda', 'sezioni_scheda', 'campi_scheda',
    'categorie_manutenzione', 'motivi_verifica', 'manutenzioni', 'manutenzioni_operatori', 'verifiche'
  ] loop
    if t = 'manutenzioni_operatori' then
      chiave := 'r.manutenzione_id || ''/'' || r.utente_id';
      execute 'create trigger registro_automatico after insert or update or delete on public.manutenzioni_operatori
               for each row execute function privato.registra(''manutenzione_id'', ''utente_id'')';
    else
      chiave := 'r.id::text';
      execute format('create trigger registro_automatico after insert or update or delete on public.%I
                      for each row execute function privato.registra()', t);
    end if;
    execute format('create trigger registro_svuotamento after truncate on public.%I
                    for each statement execute function privato.registra_svuotamento()', t);
    execute format(
      'insert into public.registro_modifiche (utente, tabella, riga, operazione, descrizione, dopo)
       select ''Sistema'', %L, %s, ''inserimento'', ''Era già nel database quando è partito il registro'', to_jsonb(r)
       from public.%I r order by 3', t, chiave, t);
  end loop;
end $$;

comment on table registro_modifiche is 'Registro di chi ha cambiato cosa e quando. Si può solo aggiungere. Le righe le scrive il database a ogni modifica; a mano si aggiunge solo una nota.';
comment on column registro_modifiche.utente is 'Il nome di chi l''ha fatto, com''era quel giorno. "Sistema" = fuori dal login dell''app.';
comment on column registro_modifiche.riga is 'Il codice della riga cambiata (per gli operatori assegnati: manutenzione/utente).';
comment on column registro_modifiche.prima is 'Modifica: i soli campi cambiati, com''erano. Eliminazione: tutta la riga.';
comment on column registro_modifiche.dopo is 'Modifica: i soli campi cambiati, come sono diventati. Inserimento: tutta la riga.';
