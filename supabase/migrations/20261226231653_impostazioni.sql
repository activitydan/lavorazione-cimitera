-- CimiTera: l'app salva anche le Impostazioni
--
--   salva_impostazioni(dati, tolti)   i campi e le sezioni della scheda, le categorie di manutenzione,
--                                     i motivi di verifica e i nomi dei viali: tutto insieme o niente
--
-- Le cambia solo l'amministratore. "dati" porta gli elenchi come devono diventare; "tolti" porta i codici
-- delle voci da eliminare. Si elimina solo ciò che è scritto in "tolti": una voce che il database ha e che
-- l'app non conosce (l'ha aggiunta un collega) resta dov'è.
-- Ogni riga cambiata finisce nel registro automatico.

-- ---------------------------------------------------------------------------
-- Dal database all'app: gli stessi elenchi per la lettura e per la risposta a un salvataggio
-- ---------------------------------------------------------------------------

create function privato.config_app() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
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
  );
$$;

create function privato.viali_app() returns jsonb
language sql stable set search_path = '' as $$
  select coalesce((
    select jsonb_agg(jsonb_build_object('id', v.id, 'cimiteroId', v.cimitero_id, 'nome', v.nome, 'tracciato', v.tracciato) order by v.cimitero_id, lower(v.nome), v.nome)
    from public.viali v), '[]'::jsonb);
$$;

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
    'viali', privato.viali_app(),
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
    -- quello che si cambia da Impostazioni
    'config', privato.config_app()
  );
$$;

-- ---------------------------------------------------------------------------
-- Le Impostazioni, come le manda l'app
-- ---------------------------------------------------------------------------

create function salva_impostazioni(dati jsonb, tolti jsonb default '{}') returns jsonb
language plpgsql set search_path = '' as $$
declare
  parte text;
  k text;
begin
  if not coalesce(privato.amministratore(), false) then
    raise exception 'Le Impostazioni le cambia solo l''amministratore' using errcode = '42501';
  end if;
  -- gli elenchi ci devono essere tutti: un elenco che manca non è un elenco vuoto
  foreach parte in array array['sezioni', 'campi', 'categorieManutenzione', 'motiviVerifica', 'viali'] loop
    if jsonb_typeof(dati -> parte) is distinct from 'array' then
      raise exception 'Impostazioni incomplete: manca l''elenco "%"', parte using errcode = '22023';
    end if;
  end loop;

  -- Sezioni: prima le nuove e le cambiate, perché i campi ci si appoggiano
  insert into public.sezioni_scheda as z (id, nome, ordine)
  select e.value ->> 'id', e.value ->> 'label', (e.ordinality - 1)::integer
  from jsonb_array_elements(dati -> 'sezioni') with ordinality e
  on conflict (id) do update set nome = excluded.nome, ordine = excluded.ordine
  where (z.nome, z.ordine) is distinct from (excluded.nome, excluded.ordine);

  -- Campi tolti: il loro valore sparisce anche dalle schede che lo avevano
  for k in select jsonb_array_elements_text(privato.lista(tolti, 'campi')) loop
    delete from public.campi_scheda c where c.id = k;
    if found then
      update public.schede s set campi = s.campi - k where s.campi ? k;
    end if;
  end loop;

  insert into public.campi_scheda as c (id, nome, tipo, sezione_id, opzioni, obbligatorio, in_filtri, in_tabella, in_export, in_popup, in_app,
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
  from jsonb_array_elements(dati -> 'campi') with ordinality k
  on conflict (id) do update set
    nome = excluded.nome, tipo = excluded.tipo, sezione_id = excluded.sezione_id, opzioni = excluded.opzioni,
    obbligatorio = excluded.obbligatorio, in_filtri = excluded.in_filtri, in_tabella = excluded.in_tabella,
    in_export = excluded.in_export, in_popup = excluded.in_popup, in_app = excluded.in_app, applica_a = excluded.applica_a,
    archiviato = excluded.archiviato, aiuto = excluded.aiuto, unita = excluded.unita, icona = excluded.icona, ordine = excluded.ordine
  where (c.nome, c.tipo, c.sezione_id, c.opzioni, c.obbligatorio, c.in_filtri, c.in_tabella, c.in_export, c.in_popup, c.in_app,
         c.applica_a, c.archiviato, c.aiuto, c.unita, c.icona, c.ordine)
    is distinct from
        (excluded.nome, excluded.tipo, excluded.sezione_id, excluded.opzioni, excluded.obbligatorio, excluded.in_filtri, excluded.in_tabella,
         excluded.in_export, excluded.in_popup, excluded.in_app, excluded.applica_a, excluded.archiviato, excluded.aiuto, excluded.unita,
         excluded.icona, excluded.ordine);

  -- Sezioni tolte: solo se non hanno più campi (lo controlla il database)
  delete from public.sezioni_scheda z where z.id in (select jsonb_array_elements_text(privato.lista(tolti, 'sezioni')));

  -- Categorie di manutenzione e motivi di verifica: una voce usata non si elimina (lo controlla il database), si archivia
  insert into public.categorie_manutenzione as g (id, nome, colore, archiviata, ordine)
  select e.value ->> 'id', e.value ->> 'label', e.value ->> 'colore', coalesce((e.value ->> 'archiviata')::boolean, false), (e.ordinality - 1)::integer
  from jsonb_array_elements(dati -> 'categorieManutenzione') with ordinality e
  on conflict (id) do update set nome = excluded.nome, colore = excluded.colore, archiviata = excluded.archiviata, ordine = excluded.ordine
  where (g.nome, g.colore, g.archiviata, g.ordine) is distinct from (excluded.nome, excluded.colore, excluded.archiviata, excluded.ordine);
  delete from public.categorie_manutenzione g where g.id in (select jsonb_array_elements_text(privato.lista(tolti, 'categorieManutenzione')));

  insert into public.motivi_verifica as g (id, nome, colore, archiviata, ordine)
  select e.value ->> 'id', e.value ->> 'label', e.value ->> 'colore', coalesce((e.value ->> 'archiviata')::boolean, false), (e.ordinality - 1)::integer
  from jsonb_array_elements(dati -> 'motiviVerifica') with ordinality e
  on conflict (id) do update set nome = excluded.nome, colore = excluded.colore, archiviata = excluded.archiviata, ordine = excluded.ordine
  where (g.nome, g.colore, g.archiviata, g.ordine) is distinct from (excluded.nome, excluded.colore, excluded.archiviata, excluded.ordine);
  delete from public.motivi_verifica g where g.id in (select jsonb_array_elements_text(privato.lista(tolti, 'motiviVerifica')));

  -- Viali: da Impostazioni si aggiungono, si rinominano e si tolgono; il tracciato e il cimitero non cambiano.
  -- Schede e strutture conoscono il viale per codice: il nome nuovo lo vedono da sole.
  -- Prima si toglie, così un nome liberato si può riusare; un viale usato non si elimina (lo controlla il database).
  delete from public.viali v where v.id in (select jsonb_array_elements_text(privato.lista(tolti, 'viali')));
  -- Un viale nuovo arriva senza codice e lo riceve qui. Un codice che c'è già vale solo nel suo cimitero.
  if exists (
    select 1 from public.viali v join jsonb_array_elements(dati -> 'viali') e on v.id = e ->> 'id'
    where v.cimitero_id is distinct from e ->> 'cimiteroId'
  ) then
    raise exception 'Un viale non cambia cimitero' using errcode = '22023';
  end if;
  insert into public.viali as v (id, cimitero_id, nome, tracciato)
  select coalesce(nullif(e ->> 'id', ''), gen_random_uuid()::text), e ->> 'cimiteroId', btrim(e ->> 'nome'),
         case when jsonb_typeof(e -> 'tracciato') = 'array' then e -> 'tracciato' else '[]'::jsonb end
  from jsonb_array_elements(dati -> 'viali') e
  on conflict (id) do update set nome = excluded.nome
  where v.nome is distinct from excluded.nome;

  return jsonb_build_object('config', privato.config_app(), 'viali', privato.viali_app());
end $$;

comment on function salva_impostazioni(jsonb, jsonb) is 'Salva le Impostazioni (campi e sezioni della scheda, categorie, motivi, viali), tutto insieme. Solo l''amministratore. Restituisce gli elenchi come sono nel database.';

-- Chi può chiamarle: solo chi ha fatto il login. Dentro valgono i permessi delle tabelle.
revoke execute on function salva_impostazioni(jsonb, jsonb) from public, anon;
grant execute on function salva_impostazioni(jsonb, jsonb) to authenticated;
revoke execute on function privato.config_app(), privato.viali_app() from public;
grant execute on function privato.config_app(), privato.viali_app() to authenticated;
