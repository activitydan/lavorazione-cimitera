-- CimiTera: l'app salva anche manutenzioni e verifiche
--
--   salva_manutenzione(dati, nuova, chiave)   una manutenzione con i suoi operatori, tutta insieme o niente
--   salva_verifica(dati, nuova, chiave)       una verifica
--
-- Funzionano come salva_scheda: lavorano con i permessi di chi le chiama, il codice di una riga nuova
-- lo dà il database (quello proposto dall'app non conta), e la chiave dell'app evita il doppione
-- quando la rete cade a metà e l'app riprova. Ogni riga cambiata finisce nel registro automatico.

alter table manutenzioni add column chiave_app uuid unique;
alter table verifiche add column chiave_app uuid unique;
comment on column manutenzioni.chiave_app is 'Chiave che l''app dà a una manutenzione nuova: un salvataggio ripetuto non crea un doppione';
comment on column verifiche.chiave_app is 'Chiave che l''app dà a una verifica nuova: un salvataggio ripetuto non crea un doppione';

-- ---------------------------------------------------------------------------
-- Attrezzi
-- ---------------------------------------------------------------------------

-- il codice di un file, se è scritto bene; altrimenti niente
create function privato.codice_file(t text) returns uuid
language sql immutable set search_path = '' as $$
  select case when t ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then t::uuid end;
$$;

-- Dal database all'app
create function privato.manutenzione_app(m public.manutenzioni) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', m.id, 'schedaId', coalesce(m.scheda_id, ''), 'luogo', m.luogo, 'cimiteroId', m.cimitero_id,
    'categoria', m.categoria, 'priorita', m.priorita, 'stato', m.stato, 'descrizione', m.descrizione,
    'segnalataDa', coalesce(m.segnalata_da::text, 'ufficio'), 'segnalataIl', m.segnalata_il::text,
    'operatoriIds', (select jsonb_agg(o.utente_id order by o.utente_id) from public.manutenzioni_operatori o where o.manutenzione_id = m.id),
    'dataProgrammata', m.data_programmata::text, 'risoltaIl', m.risolta_il::text, 'noteRisoluzione', m.note_risoluzione,
    'fotoProblemaId', m.foto_problema_id,
    'fotoRisoluzione', (select case when f.percorso like 'demo/%' then 'demo' else f.id::text end from public.file_caricati f where f.id = m.foto_risoluzione_id),
    'annullataIl', m.annullata_il::text, 'motivoAnnullamento', m.motivo_annullamento
  ));
$$;

create function privato.verifica_app(x public.verifiche) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', x.id, 'schedaId', x.scheda_id, 'operatoreId', x.operatore_id, 'motivo', x.motivo,
    'assegnataIl', x.assegnata_il::text, 'scadenza', x.scadenza::text, 'stato', x.stato,
    'completataIl', x.completata_il::text, 'esito', x.esito, 'noteEsito', x.note_esito, 'note', x.note
  ));
$$;

-- ---------------------------------------------------------------------------
-- Una manutenzione, come la manda l'app
-- ---------------------------------------------------------------------------

create function salva_manutenzione(dati jsonb, nuova boolean default false, chiave uuid default null) returns jsonb
language plpgsql set search_path = '' as $$
declare
  io uuid := privato.utente_corrente();
  riga public.manutenzioni;
  codice text := nullif(dati ->> 'id', '');
  gia text;
  operatori jsonb := privato.lista(dati, 'operatoriIds');
begin
  if io is null then
    raise exception 'Questo account non è abilitato a CimiTera' using errcode = '42501';
  end if;
  if nuova and chiave is not null then
    select m.id into gia from public.manutenzioni m where m.chiave_app = chiave;
    if found then
      nuova := false;
      codice := gia;
    end if;
  end if;
  if nuova then
    -- il codice lo dà il database; chi l'ha segnalata è chi ha fatto il login
    insert into public.manutenzioni (
      cimitero_id, scheda_id, luogo, categoria, priorita, stato, descrizione, segnalata_da, segnalata_il,
      data_programmata, risolta_il, note_risoluzione, foto_problema_id, foto_risoluzione_id,
      annullata_il, motivo_annullamento, chiave_app)
    values (
      dati ->> 'cimiteroId', nullif(dati ->> 'schedaId', ''), nullif(btrim(dati ->> 'luogo'), ''), dati ->> 'categoria',
      coalesce(dati ->> 'priorita', 'media'), coalesce(dati ->> 'stato', 'aperta'), dati ->> 'descrizione', io,
      coalesce(nullif(dati ->> 'segnalataIl', '')::date, (now() at time zone 'Europe/Rome')::date),
      nullif(dati ->> 'dataProgrammata', '')::date, nullif(dati ->> 'risoltaIl', '')::date, dati ->> 'noteRisoluzione',
      privato.codice_file(dati ->> 'fotoProblemaId'), privato.codice_file(dati ->> 'fotoRisoluzione'),
      nullif(dati ->> 'annullataIl', '')::date, dati ->> 'motivoAnnullamento', chiave)
    returning * into riga;
  else
    -- la scheda, il cimitero, chi l'ha segnalata e quando non cambiano più
    update public.manutenzioni m set
      luogo = nullif(btrim(dati ->> 'luogo'), ''), categoria = dati ->> 'categoria',
      priorita = coalesce(dati ->> 'priorita', m.priorita), stato = coalesce(dati ->> 'stato', m.stato),
      descrizione = dati ->> 'descrizione',
      data_programmata = nullif(dati ->> 'dataProgrammata', '')::date,
      risolta_il = nullif(dati ->> 'risoltaIl', '')::date, note_risoluzione = dati ->> 'noteRisoluzione',
      foto_problema_id = privato.codice_file(dati ->> 'fotoProblemaId'),
      -- "demo": la foto dei dati dimostrativi, che non ha un file vero, resta quella che è
      foto_risoluzione_id = case when dati ->> 'fotoRisoluzione' = 'demo' then m.foto_risoluzione_id else privato.codice_file(dati ->> 'fotoRisoluzione') end,
      annullata_il = nullif(dati ->> 'annullataIl', '')::date, motivo_annullamento = dati ->> 'motivoAnnullamento'
    where m.id = codice
    returning m.* into riga;
    if not found then
      raise exception 'La manutenzione % non c''è nel database', dati ->> 'id' using errcode = 'P0002';
    end if;
  end if;

  -- Gli operatori assegnati: si toglie chi non c'è più e si aggiunge chi è nuovo, gli altri non si toccano
  delete from public.manutenzioni_operatori o
  where o.manutenzione_id = riga.id
    and not exists (select 1 from jsonb_array_elements_text(operatori) e where e.value = o.utente_id::text);
  insert into public.manutenzioni_operatori (manutenzione_id, utente_id)
  select distinct riga.id, e.value::uuid
  from jsonb_array_elements_text(operatori) e
  where not exists (select 1 from public.manutenzioni_operatori o where o.manutenzione_id = riga.id and o.utente_id::text = e.value);

  return privato.manutenzione_app(riga);
end $$;

comment on function salva_manutenzione(jsonb, boolean, uuid) is 'Salva una manutenzione con i suoi operatori, tutto insieme. Restituisce la manutenzione com''è nel database.';

-- ---------------------------------------------------------------------------
-- Una verifica, come la manda l'app
-- ---------------------------------------------------------------------------

create function salva_verifica(dati jsonb, nuova boolean default false, chiave uuid default null) returns jsonb
language plpgsql set search_path = '' as $$
declare
  io uuid := privato.utente_corrente();
  riga public.verifiche;
  codice text := nullif(dati ->> 'id', '');
  gia text;
begin
  if io is null then
    raise exception 'Questo account non è abilitato a CimiTera' using errcode = '42501';
  end if;
  if nuova and chiave is not null then
    select x.id into gia from public.verifiche x where x.chiave_app = chiave;
    if found then
      nuova := false;
      codice := gia;
    end if;
  end if;
  if nuova then
    insert into public.verifiche (scheda_id, operatore_id, motivo, assegnata_il, scadenza, stato, completata_il, esito, note_esito, note, chiave_app)
    values (
      dati ->> 'schedaId', (dati ->> 'operatoreId')::uuid, dati ->> 'motivo',
      coalesce(nullif(dati ->> 'assegnataIl', '')::date, (now() at time zone 'Europe/Rome')::date), (dati ->> 'scadenza')::date,
      coalesce(dati ->> 'stato', 'aperta'), nullif(dati ->> 'completataIl', '')::date, dati ->> 'esito', dati ->> 'noteEsito', dati ->> 'note', chiave)
    returning * into riga;
  else
    -- la scheda e il giorno in cui è stata assegnata non cambiano più
    update public.verifiche x set
      operatore_id = (dati ->> 'operatoreId')::uuid, motivo = dati ->> 'motivo', scadenza = (dati ->> 'scadenza')::date,
      stato = coalesce(dati ->> 'stato', x.stato), completata_il = nullif(dati ->> 'completataIl', '')::date,
      esito = dati ->> 'esito', note_esito = dati ->> 'noteEsito', note = dati ->> 'note'
    where x.id = codice
    returning x.* into riga;
    if not found then
      raise exception 'La verifica % non c''è nel database', dati ->> 'id' using errcode = 'P0002';
    end if;
  end if;
  return privato.verifica_app(riga);
end $$;

comment on function salva_verifica(jsonb, boolean, uuid) is 'Salva una verifica. Restituisce la verifica com''è nel database.';

-- ---------------------------------------------------------------------------
-- La lettura del censimento usa le stesse funzioni: quello che l'app rilegge è identico a quello
-- che riceve da un salvataggio.
-- ---------------------------------------------------------------------------

create or replace function leggi_censimento() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    -- le persone: per l'app sono tutte "operatori", con il loro ruolo
    'operatori', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', u.id, 'nome', u.nome, 'ruolo', initcap(u.ruolo), 'telefono', coalesce(u.telefono, ''),
        'email', u.email, 'colore', coalesce(u.colore, '#0A2F55'), 'attivo', u.attivo
      ) order by u.creato_il, u.nome)
      from public.utenti u), '[]'::jsonb),
    'cimiteri', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'nome', c.nome, 'breve', c.breve, 'codice', c.codice, 'comune', c.comune, 'perimetro', c.perimetro,
        'centro', jsonb_build_array(c.centro_lat, c.centro_lng), 'zoom', c.zoom,
        'puntoPartenza', jsonb_build_array(c.partenza_lat, c.partenza_lng),
        'fonteGeometria', coalesce(c.fonte_geometria, ''),
        'censimento', jsonb_strip_nulls(jsonb_build_object('inizio', c.censimento_inizio::text, 'stato', c.censimento_stato))
      ) order by c.id)
      from public.cimiteri c), '[]'::jsonb),
    'quadranti', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', q.id, 'cimiteroId', q.cimitero_id, 'codice', q.codice, 'nome', q.nome, 'colore', q.colore, 'poligono', q.poligono,
        'operatoreId', q.operatore_id, 'stato', q.stato, 'stimaManufatti', q.stima_manufatti
      ) order by q.cimitero_id, q.codice)
      from public.quadranti q), '[]'::jsonb),
    'viali', coalesce((
      select jsonb_agg(jsonb_build_object('id', v.id, 'cimiteroId', v.cimitero_id, 'nome', v.nome, 'tracciato', v.tracciato) order by v.cimitero_id, v.nome)
      from public.viali v), '[]'::jsonb),
    'aree', coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'cimiteroId', a.cimitero_id, 'nome', a.nome, 'tipo', a.tipo, 'poligono', a.poligono) order by a.cimitero_id, a.nome)
      from public.aree a), '[]'::jsonb),
    'strutture', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'cimiteroId', t.cimitero_id, 'tipo', t.tipo, 'nome', t.nome, 'schedaId', t.scheda_id,
        'lat', t.lat, 'lng', t.lng, 'angolo', t.angolo, 'lunghezzaM', t.lunghezza_m, 'larghezzaM', t.larghezza_m,
        'impronta', t.impronta, 'facce', t.facce,
        'viale', coalesce((select v.nome from public.viali v where v.id = t.viale_id), ''), 'quadranteId', t.quadrante_id
      ) order by t.id)
      from public.strutture t), '[]'::jsonb),
    'schede', coalesce((select jsonb_agg(privato.scheda_app(s) order by s.id) from public.schede s), '[]'::jsonb),
    'manutenzioni', coalesce((select jsonb_agg(privato.manutenzione_app(m) order by m.id) from public.manutenzioni m), '[]'::jsonb),
    'verifiche', coalesce((select jsonb_agg(privato.verifica_app(x) order by x.id) from public.verifiche x), '[]'::jsonb),
    -- Scheda Pro: quello che si cambia da Impostazioni
    'config', jsonb_build_object(
      'sezioni', coalesce((
        select jsonb_agg(jsonb_build_object('id', z.id, 'label', z.nome) order by z.ordine, z.id) from public.sezioni_scheda z), '[]'::jsonb),
      'campi', coalesce((
        select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'id', k.id, 'label', k.nome, 'tipo', k.tipo, 'sezione', k.sezione_id, 'opzioni', k.opzioni,
          'obbligatorio', case when k.obbligatorio then true end,
          'inFiltri', k.in_filtri, 'inTabella', k.in_tabella, 'inExport', k.in_export, 'inPopup', k.in_popup, 'inApp', k.in_app,
          'applicaA', to_jsonb(k.applica_a), 'archiviato', case when k.archiviato then true end,
          'aiuto', k.aiuto, 'unita', k.unita, 'icona', k.icona
        )) order by k.ordine, k.id)
        from public.campi_scheda k), '[]'::jsonb),
      'categorieManutenzione', coalesce((
        select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'id', g.id, 'label', g.nome, 'colore', g.colore, 'archiviata', case when g.archiviata then true end)) order by g.ordine, g.id)
        from public.categorie_manutenzione g), '[]'::jsonb),
      'motiviVerifica', coalesce((
        select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'id', g.id, 'label', g.nome, 'colore', g.colore, 'archiviata', case when g.archiviata then true end)) order by g.ordine, g.id)
        from public.motivi_verifica g), '[]'::jsonb)
    )
  );
$$;

-- Chi può chiamarle: solo chi ha fatto il login. Dentro valgono i permessi delle tabelle.
revoke execute on function salva_manutenzione(jsonb, boolean, uuid), salva_verifica(jsonb, boolean, uuid) from public, anon;
grant execute on function salva_manutenzione(jsonb, boolean, uuid), salva_verifica(jsonb, boolean, uuid) to authenticated;
revoke execute on function privato.codice_file(text), privato.manutenzione_app(public.manutenzioni), privato.verifica_app(public.verifiche) from public;
grant execute on function privato.codice_file(text), privato.manutenzione_app(public.manutenzioni), privato.verifica_app(public.verifiche) to authenticated;
