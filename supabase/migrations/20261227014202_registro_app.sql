-- CimiTera: come l'app legge il registro delle modifiche (la pagina Registro di Amministrazione).
--
--   leggi_registro   il registro a pagine, dalla più recente: una voce per ogni azione.
--                    Solo l'amministratore. Non scrive niente.
--
-- Un'azione è tutto ciò che una persona ha cambiato con un salvataggio: le righe del registro scritte
-- dalla stessa persona nello stesso istante ("quando" è l'inizio del salvataggio, uguale per tutte le
-- sue righe). Così una scheda salvata con i suoi defunti e i suoi documenti è una voce sola, e un
-- caricamento di migliaia di righe anche.
-- Il registro resta com'è: una riga per ogni riga cambiata, con i valori di prima e di dopo.

-- Il valore che una colonna aveva in una riga a un certo punto del registro: l'ultimo scritto fino a lì
-- (quando la riga nasce c'è tutto, a ogni modifica ci sono i campi cambiati).
create function privato.valore_nel_registro(tab text, rg text, fino bigint, colonna text) returns text
language sql stable set search_path = '' as $$
  select x.dopo ->> colonna
  from public.registro_modifiche x
  where x.tabella = tab and x.riga = rg and x.id <= fino and x.dopo ? colonna
  order by x.id desc
  limit 1;
$$;

-- Il nome con cui una riga si riconosce, com'era a quel punto del registro. Non ce l'hanno le righe che
-- si riconoscono già dal codice (schede, manutenzioni, verifiche) e quelle che un nome non lo hanno.
create function privato.nome_nel_registro(tab text, rg text, fino bigint) returns text
language sql stable set search_path = '' as $$
  select case
    when tab in ('schede', 'manutenzioni', 'verifiche', 'file_caricati', 'manutenzioni_operatori') then null
    when tab = 'defunti' then nullif(concat_ws(' ',
      privato.valore_nel_registro(tab, rg, fino, 'nome'), privato.valore_nel_registro(tab, rg, fino, 'cognome')), '')
    else privato.valore_nel_registro(tab, rg, fino, 'nome')
  end;
$$;

-- ---------------------------------------------------------------------------
-- Leggere il registro
-- ---------------------------------------------------------------------------

-- "prima_di": per la pagina dopo, l'id dell'ultima azione già letta. "quante": quante azioni (50, al massimo 200).
-- Di ogni azione: chi, quando, quante righe ha toccato e le sue voci, una per tabella e per tipo di modifica.
-- Una voce su una riga sola dice quale (codice e nome) e, se è una modifica, i campi cambiati.
-- "scheda": la scheda a cui la voce appartiene, quando è una sola. "altre": ci sono azioni più vecchie.
create function leggi_registro(prima_di bigint default null, quante integer default null) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  n integer := least(greatest(coalesce(quante, 50), 1), 200);
  esito jsonb;
begin
  if not privato.amministratore() then
    raise exception 'Il registro lo legge solo l''amministratore' using errcode = '42501';
  end if;

  with azioni as (
    -- "ultima" è la riga più recente dell'azione: la riconosce e le mette in ordine
    select g.quando, g.utente_id, g.utente, max(g.id) as ultima, count(*)::int as n_righe
    from public.registro_modifiche g
    group by g.quando, g.utente_id, g.utente
    having prima_di is null or max(g.id) < prima_di
    order by max(g.id) desc
    limit n + 1
  ),
  pagina as (
    select a.quando, a.utente_id, a.utente, a.ultima, a.n_righe from azioni a order by a.ultima desc limit n
  ),
  righe as (
    select p.ultima, g.id, g.tabella, g.riga, g.operazione, g.descrizione,
           case when g.operazione = 'modifica' and g.dopo is not null then array(select jsonb_object_keys(g.dopo)) end as chiavi,
           case
             when g.tabella = 'schede' then g.riga
             when g.tabella in ('defunti', 'documenti_scheda', 'manutenzioni', 'verifiche') then
               case g.operazione
                 when 'inserimento' then g.dopo ->> 'scheda_id'
                 when 'eliminazione' then g.prima ->> 'scheda_id'
                 else privato.valore_nel_registro(g.tabella, g.riga, g.id, 'scheda_id')
               end
           end as scheda
    from pagina p
    join public.registro_modifiche g
      on g.quando = p.quando and g.utente = p.utente and g.utente_id is not distinct from p.utente_id
  ),
  voci as (
    -- le note e le tabelle svuotate restano ognuna per conto suo
    select r.ultima, r.tabella, r.operazione,
           case when r.operazione = 'nota' or r.riga is null then r.id end as sola,
           count(*)::int as conta, min(r.id) as primo, min(r.riga) as riga, min(r.descrizione) as descrizione,
           case when count(distinct r.scheda) = 1 and count(r.scheda) = count(*) then min(r.scheda) end as scheda
    from righe r
    group by r.ultima, r.tabella, r.operazione, case when r.operazione = 'nota' or r.riga is null then r.id end
  ),
  campi as (
    select r.ultima, r.tabella, jsonb_agg(distinct c.colonna order by c.colonna) as campi
    from righe r cross join lateral unnest(r.chiavi) as c(colonna)
    where r.operazione = 'modifica'
    group by r.ultima, r.tabella
  )
  select jsonb_build_object(
    'azioni', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.ultima, 'quando', privato.ora_app(p.quando), 'utente', p.utente, 'righe', p.n_righe,
        'voci', (
          select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
            'tabella', v.tabella, 'operazione', v.operazione, 'quante', v.conta,
            'riga', case when v.conta = 1 then v.riga end,
            'nome', case when v.conta = 1 and v.riga is not null then privato.nome_nel_registro(v.tabella, v.riga, v.primo) end,
            'scheda', v.scheda,
            'campi', case when v.operazione = 'modifica' then (select c.campi from campi c where c.ultima = v.ultima and c.tabella = v.tabella) end,
            'descrizione', case when v.sola is not null then v.descrizione end
          )) order by v.primo)
          from voci v where v.ultima = p.ultima)
      ) order by p.ultima desc)
      from pagina p), '[]'::jsonb),
    'altre', (select count(*) > n from azioni)
  ) into esito;
  return esito;
end $$;

comment on function leggi_registro(bigint, integer) is 'Il registro delle modifiche a pagine, dalla più recente: una voce per ogni azione (le righe scritte dalla stessa persona con lo stesso salvataggio). Solo l''amministratore. Non scrive niente.';

-- Le funzioni nuove, come le altre, le chiama solo chi ha fatto il login.
revoke execute on function leggi_registro(bigint, integer) from public, anon;
grant execute on function leggi_registro(bigint, integer) to authenticated;
revoke execute on function privato.valore_nel_registro(text, text, bigint, text), privato.nome_nel_registro(text, text, bigint) from public;
grant execute on function privato.valore_nel_registro(text, text, bigint, text), privato.nome_nel_registro(text, text, bigint) to authenticated;
