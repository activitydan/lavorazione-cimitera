-- CimiTera: come l'app salva le persone (la pagina Operatori di Amministrazione).
--
--   salva_utente   aggiunge una persona o la cambia: nome, ruolo, email, telefono, colore, attiva o no.
--                  Solo l'amministratore. Una persona non si elimina: si disattiva.
--
-- L'email è quella con cui la persona entra: l'account si collega da solo quando l'email coincide ed è
-- confermata (file "accessi"). Qui non si creano account e non si scrivono password.

-- L'id di una persona nuova lo sceglie l'app (un uuid): se il salvataggio va ripetuto perché la risposta
-- si è persa, la seconda volta la persona c'è già e non nasce un doppione.
-- L'account e la data di creazione continua a scriverli solo il database.
grant insert (id) on utenti to authenticated;

-- Una persona come la vuole l'app. "account": ha già un account con cui entrare.
create function privato.utente_app(u public.utenti) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', u.id, 'nome', u.nome, 'ruolo', initcap(u.ruolo), 'telefono', coalesce(u.telefono, ''),
    'email', u.email, 'colore', coalesce(u.colore, '#0A2F55'), 'attivo', u.attivo,
    'account', u.account_id is not null
  );
$$;

-- Il censimento come lo legge l'app: uguale a prima, ma di ogni persona dice anche se ha già un account.
create or replace function leggi_censimento() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    -- le persone: per l'app sono tutte "operatori", con il loro ruolo
    'operatori', coalesce((select jsonb_agg(privato.utente_app(u) order by u.creato_il, u.nome) from public.utenti u), '[]'::jsonb),
    'cimiteri', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'nome', c.nome, 'breve', c.breve, 'codice', c.codice, 'comune', c.comune, 'perimetro', c.perimetro,
        'centro', jsonb_build_array(c.centro_lat, c.centro_lng), 'zoom', c.zoom,
        'puntoPartenza', jsonb_build_array(c.partenza_lat, c.partenza_lng),
        'fonteGeometria', coalesce(c.fonte_geometria, ''),
        'censimento', jsonb_strip_nulls(jsonb_build_object('inizio', c.censimento_inizio::text, 'stato', c.censimento_stato))
      ) order by c.id)
      from public.cimiteri c), '[]'::jsonb),
    'quadranti', privato.quadranti_app(),
    'viali', privato.viali_app(),
    'aree', coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'cimiteroId', a.cimitero_id, 'nome', a.nome, 'tipo', a.tipo, 'poligono', a.poligono) order by a.cimitero_id, a.nome)
      from public.aree a), '[]'::jsonb),
    'strutture', coalesce((select jsonb_agg(privato.struttura_app(t) order by t.id) from public.strutture t), '[]'::jsonb),
    'schede', coalesce((select jsonb_agg(privato.scheda_app(s) order by s.id) from public.schede s), '[]'::jsonb),
    'manutenzioni', coalesce((select jsonb_agg(privato.manutenzione_app(m) order by m.id) from public.manutenzioni m), '[]'::jsonb),
    'verifiche', coalesce((select jsonb_agg(privato.verifica_app(x) order by x.id) from public.verifiche x), '[]'::jsonb),
    -- quello che si cambia da Impostazioni
    'config', privato.config_app()
  );
$$;

-- ---------------------------------------------------------------------------
-- Salvare una persona
-- ---------------------------------------------------------------------------

-- "dati": la persona come deve diventare. Se il suo id non c'è ancora, è una persona nuova.
-- Restituisce la persona come è nel database.
create function salva_utente(dati jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  io uuid := privato.utente_corrente();
  chi uuid;
  u public.utenti;
  v_nome text;
  v_ruolo text;
  v_email text;
  v_telefono text;
  v_colore text;
  v_attivo boolean;
begin
  if not privato.amministratore() then
    raise exception 'Le persone le cambia solo l''amministratore' using errcode = '42501';
  end if;
  if jsonb_typeof(dati) is distinct from 'object'
     or coalesce(dati ->> 'id', '') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
     or btrim(coalesce(dati ->> 'nome', '')) = ''
     or btrim(coalesce(dati ->> 'email', '')) !~ '^[^@[:space:]]+@[^@[:space:]]+$'
     or lower(coalesce(dati ->> 'ruolo', '')) not in ('operatore', 'amministratore')
     or jsonb_typeof(dati -> 'attivo') is distinct from 'boolean' then
    raise exception 'Persona incompleta: servono il nome, un''email valida, il ruolo e se è attiva' using errcode = '22023';
  end if;
  chi := (dati ->> 'id')::uuid;
  v_nome := btrim(dati ->> 'nome');
  v_ruolo := lower(dati ->> 'ruolo');
  v_email := btrim(dati ->> 'email');
  v_telefono := nullif(btrim(coalesce(dati ->> 'telefono', '')), '');
  v_colore := nullif(btrim(coalesce(dati ->> 'colore', '')), '');
  v_attivo := (dati ->> 'attivo')::boolean;

  select * into u from public.utenti x where x.id = chi;
  if not found then
    insert into public.utenti (id, nome, ruolo, email, telefono, colore, attivo)
    values (chi, v_nome, v_ruolo, v_email, v_telefono, v_colore, v_attivo)
    returning * into u;
    return privato.utente_app(u);
  end if;

  -- nessuno si chiude fuori da solo: il ruolo e l'attivazione di chi sta lavorando li cambia un altro amministratore
  if u.id = io and (v_ruolo <> 'amministratore' or not v_attivo) then
    raise exception 'Non puoi disattivarti né toglierti il ruolo di amministratore: lo fa un altro amministratore'
      using errcode = 'P0001', hint = 'se_stesso';
  end if;
  -- l'email è quella con cui la persona entra: quando ha già l'account non si cambia da qui
  if u.account_id is not null and lower(u.email) <> lower(v_email) then
    raise exception 'Questa persona ha già un account con la sua email: non si cambia'
      using errcode = 'P0001', hint = 'email_con_account';
  end if;

  -- Telefono e colore vuoti l'app li vede come '' e come il colore di base: se tornano così non sono una modifica.
  if coalesce(u.telefono, '') = coalesce(v_telefono, '') then v_telefono := u.telefono; end if;
  if coalesce(u.colore, '#0A2F55') = coalesce(v_colore, '#0A2F55') then v_colore := u.colore; end if;
  if (u.nome, u.ruolo, u.email, u.telefono, u.colore, u.attivo)
     is distinct from (v_nome, v_ruolo, v_email, v_telefono, v_colore, v_attivo) then
    update public.utenti x
       set nome = v_nome, ruolo = v_ruolo, email = v_email, telefono = v_telefono, colore = v_colore, attivo = v_attivo
     where x.id = chi
    returning * into u;
  end if;
  return privato.utente_app(u);
end $$;

comment on function salva_utente(jsonb) is 'Aggiunge una persona o la cambia (nome, ruolo, email, telefono, colore, attiva o no). Solo l''amministratore. Restituisce la persona come è nel database.';

-- La funzione nuova, come le altre, la chiama solo chi ha fatto il login.
revoke execute on function salva_utente(jsonb) from public, anon;
grant execute on function salva_utente(jsonb) to authenticated;
revoke execute on function privato.utente_app(public.utenti) from public;
grant execute on function privato.utente_app(public.utenti) to authenticated;
