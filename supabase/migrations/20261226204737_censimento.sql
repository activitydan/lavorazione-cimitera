-- CimiTera · database del censimento (primo blocco)
--
-- PostgreSQL standard: gira su Supabase e su ogni altro PostgreSQL (15 o più recente).
-- I nomi sono quelli dell'app (src/data/types.ts) e del glossario, in minuscolo.
--
-- Contiene:  cimitero e sue parti, utenti, schede, defunti, file, documenti, storico,
--            manutenzioni, verifiche, campi della Scheda Pro, registro delle modifiche,
--            numerazione automatica.
-- Non contiene ancora: concessioni, illuminazione votiva, operazioni, pagamenti, agenzie.
--
-- Accessi: ogni tabella nasce chiusa (row level security accesa, nessun permesso).
-- Chi può leggere e scrivere che cosa si decide nel file successivo, insieme al login.
--
-- Prova: `npm run db:prova` crea un database sul computer, ci carica i dati
-- dimostrativi e controlla che tornino indietro uguali.

-- ---------------------------------------------------------------------------
-- Utenti
-- ---------------------------------------------------------------------------

create table utenti (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (btrim(nome) <> ''),
  ruolo text not null default 'operatore' check (ruolo in ('operatore', 'amministratore')),
  email text not null check (email like '%_@_%'),
  telefono text,
  colore text,
  attivo boolean not null default true,
  creato_il timestamptz not null default now()
);
create unique index utenti_email_unica on utenti (lower(email));

comment on table utenti is 'Chi entra in CimiTera. Un utente non si cancella: si disattiva. Con il login, id diventa quello dell''account.';
comment on column utenti.ruolo is 'operatore: lavora sul campo. amministratore: gestisce anche utenti, regole e Impostazioni.';

-- ---------------------------------------------------------------------------
-- Il cimitero e le sue parti
-- Le forme (perimetri, poligoni, tracciati) sono elenchi di punti [latitudine, longitudine],
-- uguali a quelli che usa la mappa dell'app.
-- ---------------------------------------------------------------------------

create table cimiteri (
  id text primary key,
  nome text not null,
  breve text not null,
  codice text not null unique check (codice ~ '^[A-Z0-9]{2,6}$'),
  comune text not null,
  perimetro jsonb not null check (jsonb_typeof(perimetro) = 'array'),
  centro_lat double precision not null check (centro_lat between -90 and 90),
  centro_lng double precision not null check (centro_lng between -180 and 180),
  zoom smallint not null default 18 check (zoom between 1 and 22),
  partenza_lat double precision not null check (partenza_lat between -90 and 90),
  partenza_lng double precision not null check (partenza_lng between -180 and 180),
  fonte_geometria text,
  censimento_stato text not null default 'da_avviare' check (censimento_stato in ('da_avviare', 'in_corso', 'completato')),
  censimento_inizio date
);

comment on table cimiteri is 'I cimiteri del Comune.';
comment on column cimiteri.codice is 'La sigla dentro il codice delle schede: CIM-<codice>-000001.';
comment on column cimiteri.partenza_lat is 'Da dove parte il censimento.';

create table quadranti (
  id text primary key default gen_random_uuid()::text,
  cimitero_id text not null references cimiteri (id),
  codice text not null,
  nome text not null,
  colore text not null,
  poligono jsonb not null check (jsonb_typeof(poligono) = 'array'),
  operatore_id uuid references utenti (id),
  stato text not null default 'da_avviare' check (stato in ('da_avviare', 'in_corso', 'completato')),
  stima_manufatti integer not null default 0 check (stima_manufatti >= 0),
  unique (cimitero_id, codice)
);

comment on table quadranti is 'Le zone in cui si divide il censimento. Ognuna ha il suo operatore.';

create table viali (
  id text primary key default gen_random_uuid()::text,
  cimitero_id text not null references cimiteri (id),
  nome text not null,
  tracciato jsonb not null check (jsonb_typeof(tracciato) = 'array'),
  unique (cimitero_id, nome)
);

create table aree (
  id text primary key default gen_random_uuid()::text,
  cimitero_id text not null references cimiteri (id),
  nome text not null,
  tipo text not null check (tipo in ('campo', 'prato')),
  poligono jsonb not null check (jsonb_typeof(poligono) = 'array')
);

comment on table aree is 'Campi e prati disegnati sulla mappa.';

create table strutture (
  id text primary key default gen_random_uuid()::text,
  cimitero_id text not null references cimiteri (id),
  tipo text not null check (tipo in ('colombaio', 'cappella', 'ossario', 'cinerario')),
  nome text not null,
  -- la scheda della struttura stessa; il legame con "schede" si aggiunge più sotto
  scheda_id text not null unique,
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  angolo double precision not null default 0,
  lunghezza_m double precision not null check (lunghezza_m > 0),
  larghezza_m double precision not null check (larghezza_m > 0),
  impronta jsonb not null check (jsonb_typeof(impronta) = 'array'),
  facce jsonb not null check (jsonb_typeof(facce) = 'array'),
  viale_id text not null references viali (id),
  quadrante_id text not null references quadranti (id)
);

comment on table strutture is 'Le costruzioni con più posti a parete: colombaio, cappella, ossario, cinerario.';
comment on column strutture.facce is 'Le pareti, ognuna con nome, righe e colonne: [{"nome", "righe", "colonne"}].';

-- ---------------------------------------------------------------------------
-- File caricati: foto dei rilievi, foto delle manutenzioni, documenti.
-- Il file vero sta nell'archivio dei file; qui c'è solo dove trovarlo.
-- ---------------------------------------------------------------------------

create table file_caricati (
  id uuid primary key default gen_random_uuid(),
  percorso text not null unique check (btrim(percorso) <> ''),
  mime text not null,
  dimensione bigint not null check (dimensione >= 0),
  caricato_da uuid references utenti (id),
  caricato_il timestamptz not null default now()
);

comment on table file_caricati is 'Foto e documenti caricati. Il file sta nell''archivio dei file, qui c''è il suo percorso.';

-- ---------------------------------------------------------------------------
-- Schede e defunti
-- ---------------------------------------------------------------------------

create table schede (
  -- il codice della scheda, quello dell'etichetta QR: lo assegna il database
  id text primary key,
  cimitero_id text not null references cimiteri (id),
  tipologia text not null check (tipologia in ('loculo', 'tomba_famiglia', 'celletta_ossario', 'nicchia_cineraria', 'fossa', 'struttura')),
  stato text not null default 'libero' check (stato in ('occupato', 'libero', 'da_verificare', 'da_manutenzionare', 'inaccessibile')),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  viale_id text references viali (id),
  quadrante_id text references quadranti (id),
  area text,
  numero_posto text,
  nome_manufatto text,
  -- solo per i posti dentro una struttura: quale parete, quale fila (1 = la più bassa), quale colonna (1 = da sinistra)
  posto_struttura_id text references strutture (id),
  posto_faccia smallint check (posto_faccia >= 0),
  posto_fila smallint check (posto_fila >= 1),
  posto_colonna smallint check (posto_colonna >= 1),
  posto_spazi smallint check (posto_spazi >= 1),
  -- i valori dei campi della Scheda Pro: {"id del campo": valore}
  campi jsonb not null default '{}' check (jsonb_typeof(campi) = 'object'),
  note text,
  epigrafe text,
  visibile_pubblico boolean not null default true,
  lampada_accesa boolean,
  lampada_vista_il date,
  foto_id uuid references file_caricati (id),
  rilevato_da uuid references utenti (id),
  rilevato_il timestamptz not null default now(),
  aggiornato_il timestamptz not null default now(),
  constraint schede_posto_completo check (
    (posto_struttura_id is null and posto_faccia is null and posto_fila is null and posto_colonna is null and posto_spazi is null)
    or (posto_struttura_id is not null and posto_faccia is not null and posto_fila is not null and posto_colonna is not null)
  ),
  constraint schede_lampada check ((lampada_accesa is null) = (lampada_vista_il is null))
);

comment on table schede is 'Una scheda per ogni postazione rilevata (e una per ogni struttura).';
comment on column schede.id is 'Codice della scheda, per esempio CIM-RAG-000001. Se manca lo assegna il database.';
comment on column schede.campi is 'Valori dei campi aggiunti da Impostazioni (tabella campi_scheda).';
comment on column schede.posto_spazi is 'Loculi doppi e tripli: quanti spazi della fila occupa. Vuoto = 1.';
comment on column schede.visibile_pubblico is 'Spento su richiesta della famiglia: il Cittadino non trova i defunti di questa scheda.';
comment on column schede.area is 'Nome del campo o del filare, scritto a mano: non sempre è un''area disegnata.';

-- in una struttura, un posto della griglia ha una scheda sola
create unique index schede_posto_unico on schede (posto_struttura_id, posto_faccia, posto_fila, posto_colonna)
  where posto_struttura_id is not null;
create index schede_cimitero on schede (cimitero_id);
create index schede_quadrante on schede (quadrante_id);
create index schede_viale on schede (viale_id);
create index schede_stato on schede (stato);

-- struttura e sua scheda si creano insieme: il controllo si fa alla fine dell'operazione
alter table strutture
  add constraint strutture_scheda_fk foreign key (scheda_id) references schede (id) deferrable initially deferred;

create table defunti (
  id uuid primary key default gen_random_uuid(),
  scheda_id text not null references schede (id),
  ordine smallint not null default 0,
  nome text not null,
  cognome text not null,
  sesso text check (sesso in ('M', 'F')),
  data_nascita date,
  data_morte date,
  -- sepoltura provvisoria: sta qui finché non si libera il posto definitivo
  provvisorio_dal date,
  provvisorio_fino date,
  constraint defunti_provvisorio check (provvisorio_fino is null or provvisorio_dal is not null)
);

comment on table defunti is 'I defunti di una scheda, nell''ordine in cui si leggono sulla lapide.';

create index defunti_scheda on defunti (scheda_id, ordine);
create index defunti_nome on defunti (lower(cognome), lower(nome));
create index defunti_morte on defunti (data_morte);

create table documenti_scheda (
  id text primary key default gen_random_uuid()::text,
  scheda_id text not null references schede (id),
  nome text not null,
  categoria text not null,
  defunto text,
  file_id uuid not null references file_caricati (id)
);

comment on table documenti_scheda is 'Certificati e autorizzazioni caricati in una scheda.';
comment on column documenti_scheda.defunto is 'A quale defunto si riferisce, quando la scheda ne ha più di uno.';

create index documenti_scheda_scheda on documenti_scheda (scheda_id);

create table storico_schede (
  id bigint generated always as identity primary key,
  scheda_id text not null references schede (id),
  data timestamptz not null default now(),
  utente_id uuid references utenti (id),
  utente text not null,
  azione text not null
);

comment on table storico_schede is 'Le cose successe a una scheda, in parole: quello che si legge nello storico.';
comment on column storico_schede.utente is 'Il nome di chi l''ha fatto, com''era quel giorno.';

create index storico_schede_scheda on storico_schede (scheda_id, data);

-- ---------------------------------------------------------------------------
-- Scheda Pro: i campi e gli elenchi che si cambiano da Impostazioni.
-- Stati e tipologie delle schede sono fissi e stanno nei controlli qui sopra.
-- ---------------------------------------------------------------------------

create table sezioni_scheda (
  id text primary key,
  nome text not null,
  ordine integer not null default 0
);

create table campi_scheda (
  -- chiave stabile dentro schede.campi: rinominare cambia solo "nome"
  id text primary key check (id ~ '^[a-z0-9_]+$'),
  nome text not null,
  tipo text not null check (tipo in ('flag', 'select', 'multiselect', 'testo', 'testo_lungo', 'numero', 'importo', 'data')),
  sezione_id text not null references sezioni_scheda (id),
  opzioni jsonb check (opzioni is null or jsonb_typeof(opzioni) = 'array'),
  obbligatorio boolean not null default false,
  in_filtri boolean not null default false,
  in_tabella boolean not null default false,
  in_export boolean not null default true,
  in_popup boolean not null default false,
  in_app boolean not null default true,
  applica_a text[],
  archiviato boolean not null default false,
  aiuto text,
  unita text,
  icona text,
  ordine integer not null default 0
);

comment on table campi_scheda is 'I campi aggiunti alla scheda da Impostazioni: flag, menu a tendina, testi, numeri, date.';
comment on column campi_scheda.opzioni is 'Per i menu: [{"id", "label", "colore", "archiviata"}].';
comment on column campi_scheda.applica_a is 'Le tipologie a cui il campo si applica. Vuoto = tutte.';

create table categorie_manutenzione (
  id text primary key,
  nome text not null,
  colore text,
  archiviata boolean not null default false,
  ordine integer not null default 0
);

create table motivi_verifica (
  id text primary key,
  nome text not null,
  colore text,
  archiviata boolean not null default false,
  ordine integer not null default 0
);

-- ---------------------------------------------------------------------------
-- Manutenzioni e verifiche
-- ---------------------------------------------------------------------------

create table manutenzioni (
  -- MAN-<anno>-0001: lo assegna il database
  id text primary key,
  cimitero_id text not null references cimiteri (id),
  scheda_id text references schede (id),
  luogo text,
  categoria text not null references categorie_manutenzione (id),
  priorita text not null default 'media' check (priorita in ('bassa', 'media', 'alta', 'urgente')),
  stato text not null default 'aperta' check (stato in ('aperta', 'programmata', 'risolta', 'annullata')),
  descrizione text not null,
  segnalata_da uuid references utenti (id),
  segnalata_il date not null default ((now() at time zone 'Europe/Rome')::date),
  data_programmata date,
  risolta_il date,
  note_risoluzione text,
  foto_problema_id uuid references file_caricati (id),
  foto_risoluzione_id uuid references file_caricati (id),
  annullata_il date,
  motivo_annullamento text,
  constraint manutenzioni_dove check (scheda_id is not null or btrim(coalesce(luogo, '')) <> ''),
  constraint manutenzioni_programmata check (stato <> 'programmata' or data_programmata is not null),
  constraint manutenzioni_risolta check ((stato = 'risolta') = (risolta_il is not null)),
  constraint manutenzioni_annullata check ((stato = 'annullata') = (annullata_il is not null))
);

comment on table manutenzioni is 'I problemi segnalati, su una scheda oppure su una parte comune del cimitero.';
comment on column manutenzioni.luogo is 'Per le parti comuni: un viale, un campo, una struttura.';

create index manutenzioni_scheda on manutenzioni (scheda_id);
create index manutenzioni_stato on manutenzioni (cimitero_id, stato);

create table manutenzioni_operatori (
  manutenzione_id text not null references manutenzioni (id) on delete cascade,
  utente_id uuid not null references utenti (id),
  primary key (manutenzione_id, utente_id)
);

comment on table manutenzioni_operatori is 'Gli operatori a cui è assegnata una manutenzione programmata.';

create table verifiche (
  -- VER-0001: lo assegna il database
  id text primary key,
  scheda_id text not null references schede (id),
  operatore_id uuid not null references utenti (id),
  motivo text not null references motivi_verifica (id),
  assegnata_il date not null default ((now() at time zone 'Europe/Rome')::date),
  scadenza date not null,
  stato text not null default 'aperta' check (stato in ('aperta', 'completata')),
  completata_il date,
  esito text check (esito in ('confermata', 'corretta', 'non_verificabile')),
  note_esito text,
  note text,
  constraint verifiche_completata check (
    (stato = 'completata' and completata_il is not null and esito is not null)
    or (stato = 'aperta' and completata_il is null and esito is null)
  )
);

comment on table verifiche is 'I controlli sul campo assegnati a un operatore.';

create index verifiche_scheda on verifiche (scheda_id);
create index verifiche_operatore on verifiche (operatore_id, stato);

-- ---------------------------------------------------------------------------
-- Registro delle modifiche: chi ha cambiato cosa e quando.
-- Si può solo aggiungere: una riga scritta non si cambia e non si cancella.
-- Le righe automatiche (una per ogni modifica ai dati) arrivano insieme al login.
-- ---------------------------------------------------------------------------

create table registro_modifiche (
  id bigint generated always as identity primary key,
  quando timestamptz not null default now(),
  utente_id uuid references utenti (id),
  utente text not null,
  tabella text,
  riga text,
  operazione text not null check (operazione in ('inserimento', 'modifica', 'eliminazione', 'nota')),
  descrizione text,
  prima jsonb,
  dopo jsonb
);

comment on table registro_modifiche is 'Registro di chi ha cambiato cosa e quando. Si può solo aggiungere.';
comment on column registro_modifiche.operazione is 'nota = una riga scritta a parole, come quelle delle Impostazioni.';

create index registro_modifiche_riga on registro_modifiche (tabella, riga);
create index registro_modifiche_quando on registro_modifiche (quando);

create function registro_non_si_tocca() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'Il registro delle modifiche non si cambia e non si cancella';
end $$;

create trigger registro_modifiche_fisso
  before update or delete on registro_modifiche
  for each row execute function registro_non_si_tocca();

create trigger registro_modifiche_non_si_svuota
  before truncate on registro_modifiche
  for each statement execute function registro_non_si_tocca();

-- ---------------------------------------------------------------------------
-- Numerazione automatica.
-- I codici li dà il database, uno alla volta: due persone che salvano
-- nello stesso momento non possono ricevere lo stesso codice.
-- ---------------------------------------------------------------------------

create table contatori (
  chiave text primary key,
  ultimo integer not null default 0 check (ultimo >= 0)
);

comment on table contatori is 'L''ultimo numero usato per i codici di schede, manutenzioni e verifiche.';

create function prossimo_numero(p_chiave text) returns integer
language sql security definer set search_path = public as $$
  insert into contatori (chiave, ultimo) values (p_chiave, 1)
  on conflict (chiave) do update set ultimo = contatori.ultimo + 1
  returning ultimo;
$$;

-- Quando una riga arriva con il codice già scritto (un import, i dati dimostrativi),
-- il contatore si porta almeno a quel numero: i codici successivi non si ripetono.
create function segna_numero(p_chiave text, p_numero integer) returns void
language sql security definer set search_path = public as $$
  insert into contatori (chiave, ultimo) values (p_chiave, p_numero)
  on conflict (chiave) do update set ultimo = greatest(contatori.ultimo, excluded.ultimo);
$$;

create function numera_scheda() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_prefisso text;
begin
  select 'CIM-' || codice || '-' into strict v_prefisso from cimiteri where id = new.cimitero_id;
  if coalesce(new.id, '') = '' then
    new.id := v_prefisso || lpad(prossimo_numero('scheda:' || new.cimitero_id)::text, 6, '0');
  elsif left(new.id, length(v_prefisso)) = v_prefisso and substring(new.id from length(v_prefisso) + 1) ~ '^\d{1,9}$' then
    perform segna_numero('scheda:' || new.cimitero_id, substring(new.id from length(v_prefisso) + 1)::integer);
  end if;
  return new;
end $$;

create function numera_manutenzione() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_anno text := to_char(new.segnalata_il, 'YYYY');
begin
  if coalesce(new.id, '') = '' then
    new.id := 'MAN-' || v_anno || '-' || lpad(prossimo_numero('manutenzione:' || v_anno)::text, 4, '0');
  elsif new.id ~ '^MAN-\d{4}-\d{1,9}$' then
    perform segna_numero('manutenzione:' || substring(new.id from 5 for 4), substring(new.id from 10)::integer);
  end if;
  return new;
end $$;

create function numera_verifica() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.id, '') = '' then
    new.id := 'VER-' || lpad(prossimo_numero('verifica')::text, 4, '0');
  elsif new.id ~ '^VER-\d{1,9}$' then
    perform segna_numero('verifica', substring(new.id from 5)::integer);
  end if;
  return new;
end $$;

create trigger schede_numera before insert on schede for each row execute function numera_scheda();
create trigger manutenzioni_numera before insert on manutenzioni for each row execute function numera_manutenzione();
create trigger verifiche_numera before insert on verifiche for each row execute function numera_verifica();


-- ---------------------------------------------------------------------------
-- "Aggiornato il" della scheda: si aggiorna da solo a ogni modifica,
-- a meno che la data non arrivi già scritta (rilievi fatti senza rete e inviati dopo).
-- ---------------------------------------------------------------------------

create function tocca_aggiornato_il() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.aggiornato_il is not distinct from old.aggiornato_il then
    new.aggiornato_il := now();
  end if;
  return new;
end $$;

create trigger schede_aggiornato_il before update on schede for each row execute function tocca_aggiornato_il();

-- ---------------------------------------------------------------------------
-- Le funzioni qui sopra lavorano da sole, dentro il database: da fuori non si possono chiamare.
-- (Su Supabase esistono anche i ruoli "anon" e "authenticated", che ricevono i permessi per conto loro.)
-- ---------------------------------------------------------------------------

do $$
declare
  f text;
  r text;
begin
  foreach f in array array[
    'prossimo_numero(text)', 'segna_numero(text, integer)',
    'numera_scheda()', 'numera_manutenzione()', 'numera_verifica()',
    'registro_non_si_tocca()', 'tocca_aggiornato_il()'
  ] loop
    execute format('revoke execute on function %s from public', f);
    foreach r in array array['anon', 'authenticated'] loop
      if exists (select 1 from pg_roles where rolname = r) then
        execute format('revoke execute on function %s from %I', f, r);
      end if;
    end loop;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Tutte le tabelle nascono chiuse: senza un permesso scritto, da fuori non si legge e non si scrive.
-- ---------------------------------------------------------------------------

alter table utenti enable row level security;
alter table cimiteri enable row level security;
alter table quadranti enable row level security;
alter table viali enable row level security;
alter table aree enable row level security;
alter table strutture enable row level security;
alter table file_caricati enable row level security;
alter table schede enable row level security;
alter table defunti enable row level security;
alter table documenti_scheda enable row level security;
alter table storico_schede enable row level security;
alter table sezioni_scheda enable row level security;
alter table campi_scheda enable row level security;
alter table categorie_manutenzione enable row level security;
alter table motivi_verifica enable row level security;
alter table manutenzioni enable row level security;
alter table manutenzioni_operatori enable row level security;
alter table verifiche enable row level security;
alter table registro_modifiche enable row level security;
alter table contatori enable row level security;
