-- CimiTera: l'app salva anche i quadranti e le strutture nuove
--
--   salva_quadranti(dati, tolti, spostate)   i quadranti nuovi, cambiati ed eliminati, insieme alle schede
--                                            che per questo cambiano quadrante: tutto insieme o niente
--   crea_struttura(dati, nuove, chiave)      un colombario, una cappella, un ossario o un cinerario con la
--                                            sua scheda e le schede dei suoi posti: tutto insieme o niente
--
-- I quadranti li cambia solo l'amministratore. Una struttura la crea chiunque lavori al censimento.
-- Ogni riga cambiata finisce nel registro automatico.

-- Una struttura nuova porta la chiave dell'app: se il salvataggio va ripetuto non nasce un doppione.
alter table strutture add column chiave_app uuid unique;
comment on column strutture.chiave_app is 'Chiave che l''app dà a una struttura nuova: un salvataggio ripetuto non crea un doppione';

-- Come una scheda, una struttura può non avere ancora un viale o un quadrante
-- (rilevata fuori dai quadranti disegnati, oppure il suo quadrante è stato eliminato).
alter table strutture alter column viale_id drop not null, alter column quadrante_id drop not null;

-- ---------------------------------------------------------------------------
-- Dal database all'app: la stessa forma per la lettura e per la risposta a un salvataggio
-- ---------------------------------------------------------------------------

create function privato.quadranti_app() returns jsonb
language sql stable set search_path = '' as $$
  select coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', q.id, 'cimiteroId', q.cimitero_id, 'codice', q.codice, 'nome', q.nome, 'colore', q.colore, 'poligono', q.poligono,
      'operatoreId', q.operatore_id, 'stato', q.stato, 'stimaManufatti', q.stima_manufatti
    ) order by q.cimitero_id, q.codice)
    from public.quadranti q), '[]'::jsonb);
$$;

create function privato.struttura_app(t public.strutture) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', t.id, 'cimiteroId', t.cimitero_id, 'tipo', t.tipo, 'nome', t.nome, 'schedaId', t.scheda_id,
    'lat', t.lat, 'lng', t.lng, 'angolo', t.angolo, 'lunghezzaM', t.lunghezza_m, 'larghezzaM', t.larghezza_m,
    'impronta', t.impronta, 'facce', t.facce,
    'viale', coalesce((select v.nome from public.viali v where v.id = t.viale_id), ''),
    -- per l'app una struttura senza quadrante ha il quadrante vuoto
    'quadranteId', coalesce(t.quadrante_id, '')
  );
$$;

-- una struttura con la sua scheda e le schede dei suoi posti
create function privato.struttura_con_schede(t public.strutture) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'struttura', privato.struttura_app(t),
    'schede', coalesce((
      select jsonb_agg(privato.scheda_app(s) order by s.id)
      from public.schede s where s.id = t.scheda_id or s.posto_struttura_id = t.id), '[]'::jsonb)
  );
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
-- Dall'app al database: i quadranti
-- ---------------------------------------------------------------------------

-- "dati": i quadranti nuovi e quelli cambiati, come devono diventare. "tolti": i codici dei quadranti da eliminare.
-- "spostate": per ogni scheda che cambia quadrante, il quadrante nuovo (o niente). Dove sta una scheda lo decide
-- l'app, che conosce i disegni e le precedenze; il database controlla solo che il quadrante sia del suo cimitero.
-- Si elimina solo ciò che è scritto in "tolti": un quadrante che l'app non conosce resta dov'è.
create function salva_quadranti(dati jsonb, tolti jsonb default '[]', spostate jsonb default '{}') returns jsonb
language plpgsql set search_path = '' as $$
declare
  toccate text[] := '{}';
  pezzi text[];
begin
  if not privato.amministratore() then
    raise exception 'I quadranti li cambia solo l''amministratore' using errcode = '42501';
  end if;
  if jsonb_typeof(dati) is distinct from 'array' or jsonb_typeof(tolti) is distinct from 'array'
     or jsonb_typeof(spostate) is distinct from 'object' then
    raise exception 'Quadranti incompleti: servono l''elenco, i tolti e le schede spostate' using errcode = '22023';
  end if;
  -- il codice di un quadrante vale in un cimitero solo: non si usa per cambiare un quadrante di un altro
  if exists (select 1 from public.quadranti q join jsonb_array_elements(dati) e on q.id = e ->> 'id'
             where q.cimitero_id is distinct from e ->> 'cimiteroId') then
    raise exception 'Un quadrante non cambia cimitero' using errcode = '22023';
  end if;

  -- 1. I quadranti da eliminare. Le loro schede passano subito al quadrante che le prende, se c'è già;
  --    le altre restano senza quadrante (le sistema il punto 3, se il quadrante che le prende è nuovo).
  --    Le strutture restano senza quadrante.
  with mosse as (
    update public.schede s set quadrante_id = (
      select q.id from public.quadranti q
      where q.id = spostate ->> s.id and q.cimitero_id = s.cimitero_id and not tolti ? q.id)
    where s.quadrante_id in (select jsonb_array_elements_text(tolti))
    returning s.id)
  select coalesce(array_agg(m.id), '{}') into pezzi from mosse m;
  toccate := toccate || pezzi;
  update public.strutture t set quadrante_id = null where t.quadrante_id in (select jsonb_array_elements_text(tolti));
  delete from public.quadranti q where q.id in (select jsonb_array_elements_text(tolti));

  -- 2. I quadranti nuovi e quelli cambiati. Chi non è cambiato non viene toccato: nel registro resta solo ciò che è cambiato davvero.
  insert into public.quadranti as q (id, cimitero_id, codice, nome, colore, poligono, operatore_id, stato, stima_manufatti)
  select coalesce(nullif(e ->> 'id', ''), gen_random_uuid()::text), e ->> 'cimiteroId', e ->> 'codice', e ->> 'nome', e ->> 'colore',
         case when jsonb_typeof(e -> 'poligono') = 'array' then e -> 'poligono' else '[]'::jsonb end,
         nullif(e ->> 'operatoreId', '')::uuid, coalesce(e ->> 'stato', 'da_avviare'),
         coalesce(round((e ->> 'stimaManufatti')::numeric)::integer, 0)
  from jsonb_array_elements(dati) e
  on conflict (id) do update set
    codice = excluded.codice, nome = excluded.nome, colore = excluded.colore, poligono = excluded.poligono,
    operatore_id = excluded.operatore_id, stato = excluded.stato, stima_manufatti = excluded.stima_manufatti
  where (q.codice, q.nome, q.colore, q.poligono, q.operatore_id, q.stato, q.stima_manufatti)
        is distinct from
        (excluded.codice, excluded.nome, excluded.colore, excluded.poligono, excluded.operatore_id, excluded.stato, excluded.stima_manufatti);

  -- 3. Le schede che cambiano quadrante
  if exists (select 1 from jsonb_each_text(spostate) x
             join public.schede s on s.id = x.key join public.quadranti q on q.id = x.value
             where q.cimitero_id <> s.cimitero_id) then
    raise exception 'Una scheda sta in un quadrante del suo cimitero' using errcode = '22023';
  end if;
  with mosse as (
    update public.schede s set quadrante_id = nullif(x.value, '')
    from jsonb_each_text(spostate) x
    where s.id = x.key and s.quadrante_id is distinct from nullif(x.value, '')
    returning s.id)
  select coalesce(array_agg(m.id), '{}') into pezzi from mosse m;
  toccate := toccate || pezzi;

  -- Una scheda spostata prende la data di adesso come ultima modifica: all'app si dice quale, così la tiene uguale.
  return jsonb_build_object(
    'quadranti', privato.quadranti_app(),
    'schede', coalesce((select jsonb_object_agg(s.id, privato.ora_app(s.aggiornato_il)) from public.schede s where s.id = any(toccate)), '{}'::jsonb));
end $$;

comment on function salva_quadranti(jsonb, jsonb, jsonb) is 'Salva i quadranti (nuovi, cambiati, eliminati) e sposta le schede che cambiano quadrante, tutto insieme. Solo l''amministratore. Restituisce i quadranti come sono nel database e, per ogni scheda spostata, la data della sua ultima modifica.';

-- ---------------------------------------------------------------------------
-- Dall'app al database: una struttura nuova
-- ---------------------------------------------------------------------------

-- "dati": la struttura. "nuove": la sua scheda (quella che la struttura indica come propria) e le schede dei
-- suoi posti, ognuna con il posto che occupa. I codici delle schede li dà il database, nell'ordine in cui arrivano.
-- "chiave": la chiave dell'app; se è già arrivata, la struttura c'è già e torna com'è.
create function crea_struttura(dati jsonb, nuove jsonb, chiave uuid default null) returns jsonb
language plpgsql set search_path = '' as $$
declare
  io uuid := privato.utente_corrente();
  t public.strutture;
  riga public.schede;
  sua jsonb;
  el jsonb;
  codice text;
begin
  if io is null then
    raise exception 'Questo account non è abilitato a CimiTera' using errcode = '42501';
  end if;
  if chiave is not null then
    select * into t from public.strutture x where x.chiave_app = chiave;
    if found then
      return privato.struttura_con_schede(t);
    end if;
  end if;

  if jsonb_typeof(dati) is distinct from 'object' or jsonb_typeof(nuove) is distinct from 'array'
     or jsonb_typeof(dati -> 'facce') is distinct from 'array' then
    raise exception 'Struttura incompleta: servono la struttura, le sue pareti e le sue schede' using errcode = '22023';
  end if;
  -- la scheda della struttura: una sola, senza posto
  select e.value into sua from jsonb_array_elements(nuove) e where e.value ->> 'id' = dati ->> 'schedaId';
  if sua is null or jsonb_typeof(sua -> 'posizione') = 'object'
     or (select count(*) from jsonb_array_elements(nuove) e where e.value ->> 'id' = dati ->> 'schedaId') <> 1 then
    raise exception 'Struttura incompleta: manca la sua scheda' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(nuove) e where e.value ->> 'cimiteroId' is distinct from dati ->> 'cimiteroId') then
    raise exception 'Le schede di una struttura stanno nel suo cimitero' using errcode = '22023';
  end if;
  -- ogni altro è un posto, e sta dentro una parete
  if exists (
    select 1 from jsonb_array_elements(nuove) e
    where e.value ->> 'id' is distinct from dati ->> 'schedaId' and (
      jsonb_typeof(e.value -> 'posizione') is distinct from 'object'
      or not exists (
        select 1 from jsonb_array_elements(dati -> 'facce') with ordinality f
        where f.ordinality - 1 = (e.value #>> '{posizione,faccia}')::integer
          and (e.value #>> '{posizione,fila}')::integer between 1 and (f.value ->> 'righe')::integer
          and (e.value #>> '{posizione,colonna}')::integer between 1 and (f.value ->> 'colonne')::integer))
  ) then
    raise exception 'Un posto sta fuori dalle pareti della struttura' using errcode = '22023';
  end if;

  -- 1. La scheda della struttura
  riga := privato.riga_scheda(sua);
  riga.id := null;
  riga.rilevato_da := io;
  insert into public.schede values (riga.*) returning * into riga;
  perform privato.scrivi_parti_scheda(riga.id, sua, io, false);

  -- 2. La struttura. Il codice è quello dell'app; se è già di un'altra struttura, ne riceve uno nuovo.
  codice := nullif(dati ->> 'id', '');
  if codice is null or exists (select 1 from public.strutture x where x.id = codice) then
    codice := gen_random_uuid()::text;
  end if;
  insert into public.strutture (id, cimitero_id, tipo, nome, scheda_id, lat, lng, angolo, lunghezza_m, larghezza_m, impronta, facce, viale_id, quadrante_id, chiave_app)
  values (
    codice, dati ->> 'cimiteroId', dati ->> 'tipo', dati ->> 'nome', riga.id,
    (dati ->> 'lat')::double precision, (dati ->> 'lng')::double precision, coalesce((dati ->> 'angolo')::double precision, 0),
    (dati ->> 'lunghezzaM')::double precision, (dati ->> 'larghezzaM')::double precision,
    case when jsonb_typeof(dati -> 'impronta') = 'array' then dati -> 'impronta' else '[]'::jsonb end, dati -> 'facce',
    -- l'app conosce il viale per nome
    (select v.id from public.viali v where v.cimitero_id = dati ->> 'cimiteroId' and v.nome = dati ->> 'viale'),
    nullif(dati ->> 'quadranteId', ''), chiave
  ) returning * into t;

  -- 3. Le schede dei posti, nell'ordine in cui arrivano
  for el in
    select e.value from jsonb_array_elements(nuove) with ordinality e
    where e.value ->> 'id' is distinct from dati ->> 'schedaId' order by e.ordinality
  loop
    riga := privato.riga_scheda(el);
    riga.id := null;
    riga.rilevato_da := io;
    riga.posto_struttura_id := t.id;
    insert into public.schede values (riga.*) returning * into riga;
    perform privato.scrivi_parti_scheda(riga.id, el, io, false);
  end loop;

  return privato.struttura_con_schede(t);
end $$;

comment on function crea_struttura(jsonb, jsonb, uuid) is 'Crea una struttura con la sua scheda e le schede dei suoi posti, tutto insieme. Restituisce la struttura e le schede come sono nel database.';

-- Le funzioni nuove, come le altre, le chiama solo chi ha fatto il login.
revoke execute on function salva_quadranti(jsonb, jsonb, jsonb), crea_struttura(jsonb, jsonb, uuid) from public, anon;
grant execute on function salva_quadranti(jsonb, jsonb, jsonb), crea_struttura(jsonb, jsonb, uuid) to authenticated;
revoke execute on function privato.quadranti_app(), privato.struttura_app(public.strutture), privato.struttura_con_schede(public.strutture) from public;
grant execute on function privato.quadranti_app(), privato.struttura_app(public.strutture), privato.struttura_con_schede(public.strutture) to authenticated;
