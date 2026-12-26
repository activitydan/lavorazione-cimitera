-- CimiTera: come l'app legge e scrive il censimento
--
-- Tre funzioni, chiamate dall'app dopo il login:
--   leggi_censimento()            tutto il censimento, già nella forma che usa l'app
--   salva_scheda(dati, nuova, chiave)  una scheda con i suoi defunti, documenti e storico, tutta insieme o niente
--   importa_censimento(dati)      carica un censimento già fatto (solo l'amministratore), a pacchetti
-- e l'archivio dei file, dove stanno le foto e i documenti.
--
-- Le funzioni lavorano con i permessi di chi le chiama: valgono le stesse regole delle tabelle,
-- e ogni riga cambiata finisce nel registro automatico.
--
-- Le date con l'ora viaggiano come le scrive l'app: "2026-06-03T08:04", ora italiana.

-- Una scheda nuova arriva con una chiave scelta dall'app. Se la rete cade a metà e l'app riprova,
-- il database riconosce la chiave e non crea un doppione.
alter table schede add column chiave_app uuid unique;
comment on column schede.chiave_app is 'Chiave che l''app dà a una scheda nuova: un salvataggio ripetuto non crea un doppione';

-- ---------------------------------------------------------------------------
-- Attrezzi
-- ---------------------------------------------------------------------------

create function privato.ora_app(t timestamptz) returns text
language sql stable set search_path = '' as $$
  select to_char(t at time zone 'Europe/Rome', 'YYYY-MM-DD"T"HH24:MI');
$$;

create function privato.da_ora_app(t text) returns timestamptz
language sql stable set search_path = '' as $$
  select nullif(t, '')::timestamp at time zone 'Europe/Rome';
$$;

-- un elenco dentro i dati dell'app: se manca, è un elenco vuoto
create function privato.lista(j jsonb, chiave text) returns jsonb
language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(j -> chiave) = 'array' then j -> chiave else '[]'::jsonb end;
$$;

-- ---------------------------------------------------------------------------
-- Una scheda: dal database all'app
-- ---------------------------------------------------------------------------

create function privato.scheda_app(s public.schede) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', s.id,
    'cimiteroId', s.cimitero_id,
    'tipologia', s.tipologia,
    'stato', s.stato,
    'lat', s.lat,
    'lng', s.lng,
    'viale', coalesce((select v.nome from public.viali v where v.id = s.viale_id), ''),
    'quadranteId', s.quadrante_id,
    'defunti', coalesce((
      select jsonb_agg(jsonb_build_object(
        'nome', d.nome, 'cognome', d.cognome, 'sesso', d.sesso,
        'dataNascita', d.data_nascita::text, 'dataMorte', d.data_morte::text,
        'provvisorio', case when d.provvisorio_dal is not null
          then jsonb_build_object('dal', d.provvisorio_dal::text, 'fino', d.provvisorio_fino::text) end
      ) order by d.ordine, d.id)
      from public.defunti d where d.scheda_id = s.id), '[]'::jsonb),
    'campi', s.campi,
    -- chi l'ha rilevata: l'id della persona, oppure "ufficio" quando non si sa
    'rilevatoDa', coalesce(s.rilevato_da::text, 'ufficio'),
    'rilevatoIl', privato.ora_app(s.rilevato_il),
    'aggiornatoIl', privato.ora_app(s.aggiornato_il),
    'note', s.note,
    'area', s.area,
    'numeroPosto', s.numero_posto,
    'nomeManufatto', s.nome_manufatto,
    'strutturaId', (select t.id from public.strutture t where t.scheda_id = s.id),
    'posizione', case when s.posto_struttura_id is not null then jsonb_build_object(
      'strutturaId', s.posto_struttura_id, 'faccia', s.posto_faccia, 'fila', s.posto_fila,
      'colonna', s.posto_colonna, 'spazi', s.posto_spazi) end,
    'fotoId', s.foto_id,
    'visibilePubblico', case when s.visibile_pubblico then null else false end,
    'lampadaAccesa', s.lampada_accesa,
    'lampadaVistaIl', s.lampada_vista_il::text,
    'epigrafe', s.epigrafe,
    'documenti', (
      select jsonb_agg(jsonb_build_object(
        'id', d.id, 'nome', d.nome, 'categoria', d.categoria, 'defunto', d.defunto,
        -- i documenti dei dati dimostrativi non hanno un file vero
        'fileId', case when f.percorso like 'demo/%' then 'demo' else f.id::text end,
        'mime', f.mime, 'dimensione', f.dimensione,
        'caricatoIl', privato.ora_app(f.caricato_il),
        'caricatoDa', coalesce((select u.nome from public.utenti u where u.id = f.caricato_da), 'Ufficio Cimiteri')
      ) order by d.id)
      from public.documenti_scheda d join public.file_caricati f on f.id = d.file_id
      where d.scheda_id = s.id),
    'storico', (
      select jsonb_agg(jsonb_build_object('data', privato.ora_app(e.data), 'utente', e.utente, 'azione', e.azione) order by e.id)
      from public.storico_schede e where e.scheda_id = s.id)
  ));
$$;

-- ---------------------------------------------------------------------------
-- Una scheda: dall'app al database
-- ---------------------------------------------------------------------------

-- i campi della scheda, da come li manda l'app a come stanno nella tabella
create function privato.riga_scheda(p jsonb) returns public.schede
language plpgsql stable set search_path = '' as $$
declare
  riga public.schede;
  posto jsonb := p -> 'posizione';
begin
  riga.id := nullif(p ->> 'id', '');
  riga.cimitero_id := p ->> 'cimiteroId';
  riga.tipologia := p ->> 'tipologia';
  riga.stato := coalesce(p ->> 'stato', 'libero');
  riga.lat := (p ->> 'lat')::double precision;
  riga.lng := (p ->> 'lng')::double precision;
  -- l'app conosce il viale per nome
  if nullif(p ->> 'viale', '') is not null then
    select v.id into riga.viale_id from public.viali v
    where v.cimitero_id = riga.cimitero_id and v.nome = p ->> 'viale';
  end if;
  riga.quadrante_id := nullif(p ->> 'quadranteId', '');
  riga.area := p ->> 'area';
  riga.numero_posto := p ->> 'numeroPosto';
  riga.nome_manufatto := p ->> 'nomeManufatto';
  if jsonb_typeof(posto) = 'object' then
    riga.posto_struttura_id := posto ->> 'strutturaId';
    riga.posto_faccia := (posto ->> 'faccia')::smallint;
    riga.posto_fila := (posto ->> 'fila')::smallint;
    riga.posto_colonna := (posto ->> 'colonna')::smallint;
    riga.posto_spazi := (posto ->> 'spazi')::smallint;
  end if;
  riga.campi := case when jsonb_typeof(p -> 'campi') = 'object' then p -> 'campi' else '{}'::jsonb end;
  riga.note := p ->> 'note';
  riga.epigrafe := p ->> 'epigrafe';
  riga.visibile_pubblico := coalesce((p ->> 'visibilePubblico')::boolean, true);
  riga.lampada_accesa := (p ->> 'lampadaAccesa')::boolean;
  riga.lampada_vista_il := nullif(p ->> 'lampadaVistaIl', '')::date;
  -- le foto scattate prima di collegarsi al database hanno un codice che qui non vale
  if p ->> 'fotoId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    riga.foto_id := (p ->> 'fotoId')::uuid;
  end if;
  riga.rilevato_il := coalesce(privato.da_ora_app(p ->> 'rilevatoIl'), now());
  riga.aggiornato_il := coalesce(privato.da_ora_app(p ->> 'aggiornatoIl'), riga.rilevato_il);
  return riga;
end $$;

-- defunti, documenti e storico di una scheda già scritta
create function privato.scrivi_parti_scheda(codice text, p jsonb, io uuid, importa boolean) returns void
language plpgsql set search_path = '' as $$
declare
  el jsonb;
  i integer;
  quanti integer := 0;
  esistente uuid;
  doc_file uuid;
  docs jsonb := privato.lista(p, 'documenti');
  nome_mio text;
begin
  -- Defunti, nell'ordine della lapide. Chi non è cambiato non viene toccato: nel registro resta solo ciò che è cambiato davvero.
  for el, i in
    select e.value, (e.ordinality - 1)::integer from jsonb_array_elements(privato.lista(p, 'defunti')) with ordinality e order by e.ordinality
  loop
    select d.id into esistente from public.defunti d where d.scheda_id = codice and d.ordine = i order by d.id limit 1;
    if found then
      update public.defunti d set
        nome = el ->> 'nome', cognome = el ->> 'cognome', sesso = el ->> 'sesso',
        data_nascita = nullif(el ->> 'dataNascita', '')::date, data_morte = nullif(el ->> 'dataMorte', '')::date,
        provvisorio_dal = nullif(el #>> '{provvisorio,dal}', '')::date, provvisorio_fino = nullif(el #>> '{provvisorio,fino}', '')::date
      where d.id = esistente;
    else
      insert into public.defunti (scheda_id, ordine, nome, cognome, sesso, data_nascita, data_morte, provvisorio_dal, provvisorio_fino)
      values (
        codice, i, el ->> 'nome', el ->> 'cognome', el ->> 'sesso',
        nullif(el ->> 'dataNascita', '')::date, nullif(el ->> 'dataMorte', '')::date,
        nullif(el #>> '{provvisorio,dal}', '')::date, nullif(el #>> '{provvisorio,fino}', '')::date
      );
    end if;
    quanti := i + 1;
  end loop;
  delete from public.defunti d where d.scheda_id = codice and d.ordine >= quanti;

  -- Documenti: quelli tolti dall'app si tolgono, quelli nuovi si aggiungono. Il file deve essere già stato caricato.
  delete from public.documenti_scheda d
  where d.scheda_id = codice and not exists (select 1 from jsonb_array_elements(docs) e where e.value ->> 'id' = d.id);
  for el in select e.value from jsonb_array_elements(docs) e loop
    if exists (select 1 from public.documenti_scheda d where d.id = el ->> 'id') then
      update public.documenti_scheda d set nome = el ->> 'nome', categoria = el ->> 'categoria', defunto = el ->> 'defunto'
      where d.id = el ->> 'id' and d.scheda_id = codice;
    else
      if importa and el ->> 'fileId' = 'demo' then
        insert into public.file_caricati (percorso, mime, dimensione, caricato_da, caricato_il)
        values ('demo/' || (el ->> 'id'), el ->> 'mime', coalesce((el ->> 'dimensione')::bigint, 0), io, coalesce(privato.da_ora_app(el ->> 'caricatoIl'), now()))
        returning id into doc_file;
      else
        doc_file := (el ->> 'fileId')::uuid;
      end if;
      insert into public.documenti_scheda (id, scheda_id, nome, categoria, defunto, file_id)
      values (el ->> 'id', codice, el ->> 'nome', el ->> 'categoria', el ->> 'defunto', doc_file);
    end if;
  end loop;

  -- Storico: si aggiungono solo le voci nuove, in fondo. Il nome è quello di chi ha fatto il login
  -- (in un'importazione resta quello scritto nei dati).
  select u.nome into nome_mio from public.utenti u where u.id = io;
  select count(*) into quanti from public.storico_schede e where e.scheda_id = codice;
  insert into public.storico_schede (scheda_id, data, utente_id, utente, azione)
  select codice, coalesce(privato.da_ora_app(e.value ->> 'data'), now()), io,
         case when importa then coalesce(e.value ->> 'utente', nome_mio) else nome_mio end,
         e.value ->> 'azione'
  from jsonb_array_elements(privato.lista(p, 'storico')) with ordinality e
  where e.ordinality > quanti and nullif(e.value ->> 'azione', '') is not null
  order by e.ordinality;
end $$;

-- Salva una scheda come la manda l'app. "nuova": il codice lo dà il database (quello proposto dall'app non conta).
-- "chiave": la chiave dell'app per una scheda nuova; se è già arrivata, il salvataggio continua come una modifica.
create function salva_scheda(dati jsonb, nuova boolean default false, chiave uuid default null) returns jsonb
language plpgsql set search_path = '' as $$
declare
  io uuid := privato.utente_corrente();
  riga public.schede;
  gia text;
begin
  if io is null then
    raise exception 'Questo account non è abilitato a CimiTera' using errcode = '42501';
  end if;
  riga := privato.riga_scheda(dati);
  if nuova and chiave is not null then
    select s.id into gia from public.schede s where s.chiave_app = chiave;
    if found then
      nuova := false;
      riga.id := gia;
    end if;
  end if;
  if nuova then
    riga.id := null;
    riga.chiave_app := chiave;
    riga.rilevato_da := io;
    insert into public.schede values (riga.*) returning * into riga;
  else
    update public.schede s set
      tipologia = riga.tipologia, stato = riga.stato, lat = riga.lat, lng = riga.lng,
      viale_id = riga.viale_id, quadrante_id = riga.quadrante_id,
      area = riga.area, numero_posto = riga.numero_posto, nome_manufatto = riga.nome_manufatto,
      posto_struttura_id = riga.posto_struttura_id, posto_faccia = riga.posto_faccia, posto_fila = riga.posto_fila,
      posto_colonna = riga.posto_colonna, posto_spazi = riga.posto_spazi,
      campi = riga.campi, note = riga.note, epigrafe = riga.epigrafe, visibile_pubblico = riga.visibile_pubblico,
      lampada_accesa = riga.lampada_accesa, lampada_vista_il = riga.lampada_vista_il, foto_id = riga.foto_id
    where s.id = riga.id
    returning s.* into riga;
    if not found then
      raise exception 'La scheda % non c''è nel database', dati ->> 'id' using errcode = 'P0002';
    end if;
  end if;
  perform privato.scrivi_parti_scheda(riga.id, dati, io, false);
  return privato.scheda_app(riga);
end $$;

comment on function salva_scheda(jsonb, boolean, uuid) is 'Salva una scheda con defunti, documenti e storico, tutto insieme. Restituisce la scheda com''è nel database.';

-- ---------------------------------------------------------------------------
-- Tutto il censimento, nella forma che usa l'app
-- ---------------------------------------------------------------------------

create function leggi_censimento() returns jsonb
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
    'manutenzioni', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'id', m.id, 'schedaId', coalesce(m.scheda_id, ''), 'luogo', m.luogo, 'cimiteroId', m.cimitero_id,
        'categoria', m.categoria, 'priorita', m.priorita, 'stato', m.stato, 'descrizione', m.descrizione,
        'segnalataDa', coalesce(m.segnalata_da::text, 'ufficio'), 'segnalataIl', m.segnalata_il::text,
        'operatoriIds', (select jsonb_agg(o.utente_id order by o.utente_id) from public.manutenzioni_operatori o where o.manutenzione_id = m.id),
        'dataProgrammata', m.data_programmata::text, 'risoltaIl', m.risolta_il::text, 'noteRisoluzione', m.note_risoluzione,
        'fotoProblemaId', m.foto_problema_id,
        'fotoRisoluzione', (select case when f.percorso like 'demo/%' then 'demo' else f.id::text end from public.file_caricati f where f.id = m.foto_risoluzione_id),
        'annullataIl', m.annullata_il::text, 'motivoAnnullamento', m.motivo_annullamento
      )) order by m.id)
      from public.manutenzioni m), '[]'::jsonb),
    'verifiche', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'id', x.id, 'schedaId', x.scheda_id, 'operatoreId', x.operatore_id, 'motivo', x.motivo,
        'assegnataIl', x.assegnata_il::text, 'scadenza', x.scadenza::text, 'stato', x.stato,
        'completataIl', x.completata_il::text, 'esito', x.esito, 'noteEsito', x.note_esito, 'note', x.note
      )) order by x.id)
      from public.verifiche x), '[]'::jsonb),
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

comment on function leggi_censimento() is 'Tutto il censimento nella forma che usa l''app. Chi non è abilitato riceve elenchi vuoti.';

-- ---------------------------------------------------------------------------
-- Importazione di un censimento già fatto (i dati dimostrativi, o un backup dell'app).
-- Arriva a pacchetti; quello che c'è già non viene toccato, così un pacchetto si può rimandare.
-- Le strutture viaggiano nello stesso pacchetto delle loro schede.
-- ---------------------------------------------------------------------------

create function importa_censimento(dati jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  io uuid := privato.utente_corrente();
  persone jsonb := '{}';
  el jsonb;
  trovato uuid;
  riga public.schede;
  codice text;
  file_foto uuid;
  n integer;
  fatti jsonb := '{}';
begin
  if not privato.amministratore() then
    raise exception 'Solo un amministratore può importare i dati' using errcode = '42501';
  end if;

  -- Le persone servono in ogni pacchetto: dicono chi ha fatto cosa. Si riconoscono dall'email.
  n := 0;
  for el in select e.value from jsonb_array_elements(privato.lista(dati, 'operatori')) e loop
    select u.id into trovato from public.utenti u where lower(u.email) = lower(el ->> 'email');
    if not found then
      insert into public.utenti (nome, ruolo, email, telefono, colore, attivo)
      values (el ->> 'nome', lower(coalesce(el ->> 'ruolo', 'operatore')), el ->> 'email', nullif(el ->> 'telefono', ''),
              el ->> 'colore', coalesce((el ->> 'attivo')::boolean, true))
      returning id into trovato;
      n := n + 1;
    end if;
    persone := persone || jsonb_build_object(el ->> 'id', trovato);
  end loop;
  fatti := fatti || jsonb_build_object('persone', n);

  insert into public.cimiteri (id, nome, breve, codice, comune, perimetro, centro_lat, centro_lng, zoom,
                               partenza_lat, partenza_lng, fonte_geometria, censimento_stato, censimento_inizio)
  select c ->> 'id', c ->> 'nome', c ->> 'breve', c ->> 'codice', c ->> 'comune', c -> 'perimetro',
         (c #>> '{centro,0}')::double precision, (c #>> '{centro,1}')::double precision,
         coalesce(round((c ->> 'zoom')::numeric)::smallint, 18),
         (c #>> '{puntoPartenza,0}')::double precision, (c #>> '{puntoPartenza,1}')::double precision,
         c ->> 'fonteGeometria', coalesce(c #>> '{censimento,stato}', 'da_avviare'), nullif(c #>> '{censimento,inizio}', '')::date
  from jsonb_array_elements(privato.lista(dati, 'cimiteri')) c
  on conflict do nothing;
  get diagnostics n = row_count;
  fatti := fatti || jsonb_build_object('cimiteri', n);

  insert into public.quadranti (id, cimitero_id, codice, nome, colore, poligono, operatore_id, stato, stima_manufatti)
  select q ->> 'id', q ->> 'cimiteroId', q ->> 'codice', q ->> 'nome', q ->> 'colore', q -> 'poligono',
         (persone ->> (q ->> 'operatoreId'))::uuid, coalesce(q ->> 'stato', 'da_avviare'), coalesce((q ->> 'stimaManufatti')::integer, 0)
  from jsonb_array_elements(privato.lista(dati, 'quadranti')) q
  on conflict do nothing;

  insert into public.viali (id, cimitero_id, nome, tracciato)
  select v ->> 'id', v ->> 'cimiteroId', v ->> 'nome', v -> 'tracciato'
  from jsonb_array_elements(privato.lista(dati, 'viali')) v
  on conflict do nothing;

  insert into public.aree (id, cimitero_id, nome, tipo, poligono)
  select a ->> 'id', a ->> 'cimiteroId', a ->> 'nome', a ->> 'tipo', a -> 'poligono'
  from jsonb_array_elements(privato.lista(dati, 'aree')) a
  on conflict do nothing;

  -- Scheda Pro
  insert into public.sezioni_scheda (id, nome, ordine)
  select z.value ->> 'id', z.value ->> 'label', (z.ordinality - 1)::integer
  from jsonb_array_elements(privato.lista(dati -> 'config', 'sezioni')) with ordinality z
  on conflict do nothing;

  insert into public.campi_scheda (id, nome, tipo, sezione_id, opzioni, obbligatorio, in_filtri, in_tabella, in_export, in_popup, in_app,
                                   applica_a, archiviato, aiuto, unita, icona, ordine)
  select k.value ->> 'id', k.value ->> 'label', k.value ->> 'tipo', k.value ->> 'sezione',
         case when jsonb_typeof(k.value -> 'opzioni') = 'array' then k.value -> 'opzioni' end,
         coalesce((k.value ->> 'obbligatorio')::boolean, false),
         coalesce((k.value ->> 'inFiltri')::boolean, false), coalesce((k.value ->> 'inTabella')::boolean, false),
         coalesce((k.value ->> 'inExport')::boolean, true), coalesce((k.value ->> 'inPopup')::boolean, false),
         coalesce((k.value ->> 'inApp')::boolean, true),
         case when jsonb_typeof(k.value -> 'applicaA') = 'array' then array(select jsonb_array_elements_text(k.value -> 'applicaA')) end,
         coalesce((k.value ->> 'archiviato')::boolean, false), k.value ->> 'aiuto', k.value ->> 'unita', k.value ->> 'icona',
         (k.ordinality - 1)::integer
  from jsonb_array_elements(privato.lista(dati -> 'config', 'campi')) with ordinality k
  on conflict do nothing;

  insert into public.categorie_manutenzione (id, nome, colore, archiviata, ordine)
  select g.value ->> 'id', g.value ->> 'label', g.value ->> 'colore', coalesce((g.value ->> 'archiviata')::boolean, false), (g.ordinality - 1)::integer
  from jsonb_array_elements(privato.lista(dati -> 'config', 'categorieManutenzione')) with ordinality g
  on conflict do nothing;

  insert into public.motivi_verifica (id, nome, colore, archiviata, ordine)
  select g.value ->> 'id', g.value ->> 'label', g.value ->> 'colore', coalesce((g.value ->> 'archiviata')::boolean, false), (g.ordinality - 1)::integer
  from jsonb_array_elements(privato.lista(dati -> 'config', 'motiviVerifica')) with ordinality g
  on conflict do nothing;

  -- Strutture e schede: il legame tra una struttura e la sua scheda si controlla alla fine del pacchetto
  insert into public.strutture (id, cimitero_id, tipo, nome, scheda_id, lat, lng, angolo, lunghezza_m, larghezza_m, impronta, facce, viale_id, quadrante_id)
  select t ->> 'id', t ->> 'cimiteroId', t ->> 'tipo', t ->> 'nome', t ->> 'schedaId',
         (t ->> 'lat')::double precision, (t ->> 'lng')::double precision, coalesce((t ->> 'angolo')::double precision, 0),
         (t ->> 'lunghezzaM')::double precision, (t ->> 'larghezzaM')::double precision, t -> 'impronta', t -> 'facce',
         (select v.id from public.viali v where v.cimitero_id = t ->> 'cimiteroId' and v.nome = t ->> 'viale'), t ->> 'quadranteId'
  from jsonb_array_elements(privato.lista(dati, 'strutture')) t
  on conflict do nothing;
  get diagnostics n = row_count;
  fatti := fatti || jsonb_build_object('strutture', n);

  n := 0;
  for el in select e.value from jsonb_array_elements(privato.lista(dati, 'schede')) e loop
    if not exists (select 1 from public.schede s where s.id = el ->> 'id') then
      riga := privato.riga_scheda(el);
      riga.rilevato_da := (persone ->> (el ->> 'rilevatoDa'))::uuid;
      insert into public.schede values (riga.*) returning id into codice;
      perform privato.scrivi_parti_scheda(codice, el, io, true);
      n := n + 1;
    end if;
  end loop;
  fatti := fatti || jsonb_build_object('schede', n);

  n := 0;
  for el in select e.value from jsonb_array_elements(privato.lista(dati, 'manutenzioni')) e loop
    if not exists (select 1 from public.manutenzioni m where m.id = el ->> 'id') then
      file_foto := null;
      if el ->> 'fotoRisoluzione' = 'demo' then
        insert into public.file_caricati (percorso, mime, dimensione, caricato_da)
        values ('demo/' || (el ->> 'id') || '-risolta.jpg', 'image/jpeg', 0, io)
        returning id into file_foto;
      end if;
      insert into public.manutenzioni (id, cimitero_id, scheda_id, luogo, categoria, priorita, stato, descrizione, segnalata_da, segnalata_il,
                                       data_programmata, risolta_il, note_risoluzione, foto_risoluzione_id, annullata_il, motivo_annullamento)
      values (
        el ->> 'id', el ->> 'cimiteroId', nullif(el ->> 'schedaId', ''), el ->> 'luogo', el ->> 'categoria',
        coalesce(el ->> 'priorita', 'media'), coalesce(el ->> 'stato', 'aperta'), el ->> 'descrizione',
        (persone ->> (el ->> 'segnalataDa'))::uuid,
        coalesce(nullif(el ->> 'segnalataIl', '')::date, (now() at time zone 'Europe/Rome')::date),
        nullif(el ->> 'dataProgrammata', '')::date, nullif(el ->> 'risoltaIl', '')::date, el ->> 'noteRisoluzione', file_foto,
        nullif(el ->> 'annullataIl', '')::date, el ->> 'motivoAnnullamento'
      );
      insert into public.manutenzioni_operatori (manutenzione_id, utente_id)
      select el ->> 'id', (persone ->> o.value)::uuid
      from jsonb_array_elements_text(privato.lista(el, 'operatoriIds')) o
      where persone ? o.value;
      n := n + 1;
    end if;
  end loop;
  fatti := fatti || jsonb_build_object('manutenzioni', n);

  insert into public.verifiche (id, scheda_id, operatore_id, motivo, assegnata_il, scadenza, stato, completata_il, esito, note_esito, note)
  select x ->> 'id', x ->> 'schedaId', (persone ->> (x ->> 'operatoreId'))::uuid, x ->> 'motivo',
         coalesce(nullif(x ->> 'assegnataIl', '')::date, (now() at time zone 'Europe/Rome')::date), (x ->> 'scadenza')::date,
         coalesce(x ->> 'stato', 'aperta'), nullif(x ->> 'completataIl', '')::date, x ->> 'esito', x ->> 'noteEsito', x ->> 'note'
  from jsonb_array_elements(privato.lista(dati, 'verifiche')) x
  on conflict do nothing;
  get diagnostics n = row_count;
  fatti := fatti || jsonb_build_object('verifiche', n);

  return fatti;
end $$;

comment on function importa_censimento(jsonb) is 'Carica un censimento già fatto, a pacchetti. Solo l''amministratore. Quello che c''è già non viene toccato.';

-- Chi può chiamarle: solo chi ha fatto il login. Dentro valgono i permessi delle tabelle.
revoke execute on function leggi_censimento(), salva_scheda(jsonb, boolean, uuid), importa_censimento(jsonb) from public, anon;
grant execute on function leggi_censimento(), salva_scheda(jsonb, boolean, uuid), importa_censimento(jsonb) to authenticated;
revoke execute on function
  privato.ora_app(timestamptz), privato.da_ora_app(text), privato.lista(jsonb, text), privato.scheda_app(public.schede),
  privato.riga_scheda(jsonb), privato.scrivi_parti_scheda(text, jsonb, uuid, boolean)
from public;
grant execute on function
  privato.ora_app(timestamptz), privato.da_ora_app(text), privato.lista(jsonb, text), privato.scheda_app(public.schede),
  privato.riga_scheda(jsonb), privato.scrivi_parti_scheda(text, jsonb, uuid, boolean)
to authenticated;

-- ---------------------------------------------------------------------------
-- L'archivio dei file: foto dei rilievi e documenti.
-- È chiuso: legge e carica solo chi è abilitato. Un file caricato non si cambia e non si cancella.
-- Ogni file sta in "file/<codice>", lo stesso codice della sua riga in file_caricati.
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('archivio', 'archivio', false, 15728640, array['image/*', 'application/pdf'])
on conflict (id) do nothing;

create policy cimitera_archivio_lettura on storage.objects for select to authenticated
  using (bucket_id = 'archivio' and (select privato.abilitato()));

create policy cimitera_archivio_caricamento on storage.objects for insert to authenticated
  with check (
    bucket_id = 'archivio'
    and name ~ '^file/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and (select privato.abilitato())
  );
