// Prova del database di CimiTera, tutta sul computer: niente rete, niente Supabase.
//
//   npm run db:prova        (dalla cartella del progetto)
//
// 1. crea un PostgreSQL in memoria, ci mette quello che Supabase ha già di suo (supabase-finto.sql)
//    e ci applica i file di supabase/migrations
// 2. ci carica i dati dimostrativi del censimento (public/demo/salmup-demo.json)
// 3. li rilegge, li rimette nella forma che usa l'app e controlla che siano uguali
// 4. controlla le regole: codici automatici, valori non ammessi, registro che non si tocca
// 5. controlla gli accessi: chi non ha fatto il login, chi non è abilitato, operatore, amministratore
// 6. controlla il registro automatico: ogni modifica lascia la sua riga, a nome di chi l'ha fatta
//
// Le due funzioni "carica" e "rileggi" dicono come ogni dato dell'app diventa una riga
// del database e ritorno: sono la traccia per collegare l'app.

import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const qui = dirname(fileURLToPath(import.meta.url));
const radice = join(qui, '..', '..');
const cartellaMigrazioni = join(qui, '..', 'migrations');

const { CONFIG_DEFAULT } = await import(pathToFileURL(join(radice, 'src', 'config', 'defaults.ts')).href);
const demo = JSON.parse(readFileSync(join(radice, 'public', 'demo', 'salmup-demo.json'), 'utf8'));

const UFFICIO = 'Ufficio Cimiteri';
const ROMA = 'Europe/Rome';

// ---------------------------------------------------------------------------
// Attrezzi
// ---------------------------------------------------------------------------

/** Data e ora scritte come nell'app ("2026-06-03T08:04", ora italiana): le converte il database. */
const ora = (v) => (v ? { espressione: (n) => `($${n}::text::timestamp at time zone '${ROMA}')`, valore: v } : null);
const oraLocale = (colonna) => `to_char(${colonna} at time zone '${ROMA}', 'YYYY-MM-DD"T"HH24:MI')`;

function inserisci(db, tabella, riga) {
  const colonne = Object.keys(riga);
  const valori = [];
  const segnaposti = colonne.map((c) => {
    const v = riga[c];
    if (v && typeof v === 'object' && typeof v.espressione === 'function') {
      valori.push(v.valore);
      return v.espressione(valori.length);
    }
    valori.push(v === undefined ? null : v);
    return `$${valori.length}`;
  });
  return db.query(`insert into ${tabella} (${colonne.join(', ')}) values (${segnaposti.join(', ')}) returning *`, valori);
}

/** Toglie le chiavi vuote (null o assenti): per l'app "non c'è" e "vuoto" sono la stessa cosa. */
function pulisci(v) {
  if (Array.isArray(v)) return v.map(pulisci);
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) if (x !== null && x !== undefined) o[k] = pulisci(x);
    return o;
  }
  return v;
}

const perId = (lista) => new Map(lista.map((x) => [x.id, x]));
const ordinati = (lista) => [...lista].sort((a, b) => String(a.id).localeCompare(String(b.id)));

let controlli = 0;
function ok(testo) {
  controlli += 1;
  console.log(`  ok  ${testo}`);
}

/** L'azione deve essere rifiutata, e proprio dalla regola indicata (non per un altro motivo). */
async function rifiuta(testo, regola, azione) {
  let errore = null;
  try {
    await azione();
  } catch (e) {
    errore = e;
  }
  assert.ok(errore, `Doveva essere rifiutato: ${testo}`);
  assert.ok(errore.constraint === regola || String(errore.message).includes(regola), `${testo}: rifiutato per un altro motivo (${errore.constraint ?? errore.message})`);
  ok(`rifiutato: ${testo}`);
}

// ---------------------------------------------------------------------------
// Dall'app al database
// ---------------------------------------------------------------------------

async function carica(db) {
  const utenti = new Map(); // id dell'app ('op-1', 'ufficio') -> id del database
  const perNome = new Map();

  const ufficio = (await inserisci(db, 'utenti', { nome: UFFICIO, ruolo: 'amministratore', email: 'ufficio@esempio.it' })).rows[0];
  utenti.set('ufficio', ufficio.id);
  perNome.set(UFFICIO, ufficio.id);
  for (const o of demo.operatori) {
    const r = (await inserisci(db, 'utenti', {
      nome: o.nome, ruolo: o.ruolo.toLowerCase(), email: o.email, telefono: o.telefono, colore: o.colore, attivo: o.attivo,
    })).rows[0];
    utenti.set(o.id, r.id);
    perNome.set(o.nome, r.id);
  }

  for (const c of demo.cimiteri) {
    await inserisci(db, 'cimiteri', {
      id: c.id, nome: c.nome, breve: c.breve, codice: c.codice, comune: c.comune, perimetro: c.perimetro,
      centro_lat: c.centro[0], centro_lng: c.centro[1], zoom: c.zoom,
      partenza_lat: c.puntoPartenza[0], partenza_lng: c.puntoPartenza[1], fonte_geometria: c.fonteGeometria,
      censimento_stato: c.censimento.stato, censimento_inizio: c.censimento.inizio ?? null,
    });
  }
  for (const q of demo.quadranti) {
    await inserisci(db, 'quadranti', {
      id: q.id, cimitero_id: q.cimiteroId, codice: q.codice, nome: q.nome, colore: q.colore, poligono: q.poligono,
      operatore_id: q.operatoreId ? utenti.get(q.operatoreId) : null, stato: q.stato, stima_manufatti: q.stimaManufatti,
    });
  }
  const viali = new Map(); // "cimitero|nome" -> id
  for (const v of demo.viali) {
    await inserisci(db, 'viali', { id: v.id, cimitero_id: v.cimiteroId, nome: v.nome, tracciato: v.tracciato });
    viali.set(`${v.cimiteroId}|${v.nome}`, v.id);
  }
  for (const a of demo.aree) {
    await inserisci(db, 'aree', { id: a.id, cimitero_id: a.cimiteroId, nome: a.nome, tipo: a.tipo, poligono: a.poligono });
  }

  // Scheda Pro
  for (const [i, s] of CONFIG_DEFAULT.sezioni.entries()) await inserisci(db, 'sezioni_scheda', { id: s.id, nome: s.label, ordine: i });
  for (const [i, c] of CONFIG_DEFAULT.campi.entries()) {
    await inserisci(db, 'campi_scheda', {
      id: c.id, nome: c.label, tipo: c.tipo, sezione_id: c.sezione, opzioni: c.opzioni ?? null, obbligatorio: c.obbligatorio ?? false,
      in_filtri: c.inFiltri, in_tabella: c.inTabella, in_export: c.inExport, in_popup: c.inPopup, in_app: c.inApp,
      applica_a: c.applicaA ?? null, archiviato: c.archiviato ?? false, aiuto: c.aiuto ?? null, unita: c.unita ?? null, icona: c.icona ?? null, ordine: i,
    });
  }
  for (const [i, c] of CONFIG_DEFAULT.categorieManutenzione.entries()) {
    await inserisci(db, 'categorie_manutenzione', { id: c.id, nome: c.label, colore: c.colore ?? null, archiviata: c.archiviata ?? false, ordine: i });
  }
  for (const [i, m] of CONFIG_DEFAULT.motiviVerifica.entries()) {
    await inserisci(db, 'motivi_verifica', { id: m.id, nome: m.label, colore: m.colore ?? null, archiviata: m.archiviata ?? false, ordine: i });
  }

  /** I file dei dati dimostrativi non esistono: resta solo la riga, con un percorso che comincia per "demo/". */
  const fileDemo = async (tx, percorso, mime, dimensione, da, il) =>
    (await inserisci(tx, 'file_caricati', { percorso: `demo/${percorso}`, mime, dimensione, caricato_da: da ?? null, ...(il ? { caricato_il: ora(il) } : {}) })).rows[0].id;

  // strutture e schede insieme: il legame tra una struttura e la sua scheda si controlla alla fine
  await db.transaction(async (tx) => {
    for (const s of demo.strutture) {
      await inserisci(tx, 'strutture', {
        id: s.id, cimitero_id: s.cimiteroId, tipo: s.tipo, nome: s.nome, scheda_id: s.schedaId, lat: s.lat, lng: s.lng, angolo: s.angolo,
        lunghezza_m: s.lunghezzaM, larghezza_m: s.larghezzaM, impronta: s.impronta, facce: s.facce,
        viale_id: viali.get(`${s.cimiteroId}|${s.viale}`), quadrante_id: s.quadranteId,
      });
    }
    for (const s of demo.schede) {
      const p = s.posizione;
      await inserisci(tx, 'schede', {
        id: s.id, cimitero_id: s.cimiteroId, tipologia: s.tipologia, stato: s.stato, lat: s.lat, lng: s.lng,
        viale_id: s.viale ? viali.get(`${s.cimiteroId}|${s.viale}`) ?? null : null, quadrante_id: s.quadranteId ?? null,
        area: s.area ?? null, numero_posto: s.numeroPosto ?? null, nome_manufatto: s.nomeManufatto ?? null,
        posto_struttura_id: p?.strutturaId ?? null, posto_faccia: p?.faccia ?? null, posto_fila: p?.fila ?? null,
        posto_colonna: p?.colonna ?? null, posto_spazi: p?.spazi ?? null,
        campi: s.campi ?? {}, note: s.note ?? null, epigrafe: s.epigrafe ?? null, visibile_pubblico: s.visibilePubblico ?? true,
        lampada_accesa: s.lampadaAccesa ?? null, lampada_vista_il: s.lampadaVistaIl ?? null,
        rilevato_da: utenti.get(s.rilevatoDa) ?? null, rilevato_il: ora(s.rilevatoIl), aggiornato_il: ora(s.aggiornatoIl),
      });
      for (const [i, d] of (s.defunti ?? []).entries()) {
        await inserisci(tx, 'defunti', {
          scheda_id: s.id, ordine: i, nome: d.nome, cognome: d.cognome, sesso: d.sesso ?? null,
          data_nascita: d.dataNascita ?? null, data_morte: d.dataMorte ?? null,
          provvisorio_dal: d.provvisorio?.dal ?? null, provvisorio_fino: d.provvisorio?.fino ?? null,
        });
      }
      for (const d of s.documenti ?? []) {
        const file = await fileDemo(tx, d.id, d.mime, d.dimensione, perNome.get(d.caricatoDa), d.caricatoIl);
        await inserisci(tx, 'documenti_scheda', { id: d.id, scheda_id: s.id, nome: d.nome, categoria: d.categoria, defunto: d.defunto ?? null, file_id: file });
      }
      for (const e of s.storico ?? []) {
        await inserisci(tx, 'storico_schede', { scheda_id: s.id, data: ora(e.data), utente_id: perNome.get(e.utente) ?? null, utente: e.utente, azione: e.azione });
      }
    }
    for (const m of demo.manutenzioni) {
      await inserisci(tx, 'manutenzioni', {
        id: m.id, cimitero_id: m.cimiteroId, scheda_id: m.schedaId || null, luogo: m.luogo ?? null, categoria: m.categoria,
        priorita: m.priorita, stato: m.stato, descrizione: m.descrizione, segnalata_da: utenti.get(m.segnalataDa) ?? null,
        segnalata_il: m.segnalataIl, data_programmata: m.dataProgrammata ?? null, risolta_il: m.risoltaIl ?? null,
        note_risoluzione: m.noteRisoluzione ?? null,
        foto_risoluzione_id: m.fotoRisoluzione === 'demo' ? await fileDemo(tx, `${m.id}-risolta.jpg`, 'image/jpeg', 0) : null,
        annullata_il: m.annullataIl ?? null, motivo_annullamento: m.motivoAnnullamento ?? null,
      });
      for (const o of m.operatoriIds ?? []) await inserisci(tx, 'manutenzioni_operatori', { manutenzione_id: m.id, utente_id: utenti.get(o) });
    }
    for (const v of demo.verifiche) {
      await inserisci(tx, 'verifiche', {
        id: v.id, scheda_id: v.schedaId, operatore_id: utenti.get(v.operatoreId), motivo: v.motivo, assegnata_il: v.assegnataIl, scadenza: v.scadenza,
        stato: v.stato, completata_il: v.completataIl ?? null, esito: v.esito ?? null, note_esito: v.noteEsito ?? null, note: v.note ?? null,
      });
    }
  });

  return { utenti };
}

// ---------------------------------------------------------------------------
// Dal database all'app
// ---------------------------------------------------------------------------

async function rileggi(db, utenti) {
  const idApp = new Map([...utenti].map(([app, uuid]) => [uuid, app]));
  const righe = async (sql) => (await db.query(sql)).rows;

  const operatori = (await righe("select * from utenti where ruolo = 'operatore' order by creato_il, nome")).map((u) => ({
    id: idApp.get(u.id), nome: u.nome, ruolo: 'Operatore', telefono: u.telefono, email: u.email, colore: u.colore, attivo: u.attivo,
  }));
  const cimiteri = (await righe('select *, censimento_inizio::text as inizio from cimiteri')).map((c) => ({
    id: c.id, nome: c.nome, breve: c.breve, codice: c.codice, comune: c.comune, perimetro: c.perimetro,
    centro: [c.centro_lat, c.centro_lng], zoom: c.zoom, puntoPartenza: [c.partenza_lat, c.partenza_lng], fonteGeometria: c.fonte_geometria,
    censimento: { inizio: c.inizio, stato: c.censimento_stato },
  }));
  const quadranti = (await righe('select * from quadranti')).map((q) => ({
    id: q.id, cimiteroId: q.cimitero_id, codice: q.codice, nome: q.nome, colore: q.colore, poligono: q.poligono,
    operatoreId: q.operatore_id ? idApp.get(q.operatore_id) : null, stato: q.stato, stimaManufatti: q.stima_manufatti,
  }));
  const righeViali = await righe('select * from viali');
  const nomeViale = new Map(righeViali.map((v) => [v.id, v.nome]));
  const viali = righeViali.map((v) => ({ id: v.id, cimiteroId: v.cimitero_id, nome: v.nome, tracciato: v.tracciato }));
  const aree = (await righe('select * from aree')).map((a) => ({ id: a.id, cimiteroId: a.cimitero_id, nome: a.nome, tipo: a.tipo, poligono: a.poligono }));

  const righeStrutture = await righe('select * from strutture');
  const strutturaDellaScheda = new Map(righeStrutture.map((s) => [s.scheda_id, s.id]));
  const strutture = righeStrutture.map((s) => ({
    id: s.id, cimiteroId: s.cimitero_id, tipo: s.tipo, nome: s.nome, schedaId: s.scheda_id, lat: s.lat, lng: s.lng, angolo: s.angolo,
    lunghezzaM: s.lunghezza_m, larghezzaM: s.larghezza_m, impronta: s.impronta, facce: s.facce, viale: nomeViale.get(s.viale_id), quadranteId: s.quadrante_id,
  }));

  const raggruppa = (lista) => {
    const m = new Map();
    for (const x of lista) m.set(x.scheda_id, [...(m.get(x.scheda_id) ?? []), x]);
    return m;
  };
  const defunti = raggruppa(await righe(
    'select scheda_id, nome, cognome, sesso, data_nascita::text as nascita, data_morte::text as morte, provvisorio_dal::text as dal, provvisorio_fino::text as fino from defunti order by scheda_id, ordine',
  ));
  const documenti = raggruppa(await righe(
    `select d.*, f.percorso, f.mime, f.dimensione, ${oraLocale('f.caricato_il')} as caricato_il, u.nome as caricato_da
     from documenti_scheda d join file_caricati f on f.id = d.file_id left join utenti u on u.id = f.caricato_da order by d.id`,
  ));
  const storico = raggruppa(await righe(`select scheda_id, ${oraLocale('data')} as data, utente, azione from storico_schede order by id`));

  const schede = (await righe(
    `select *, lampada_vista_il::text as lampada_vista, ${oraLocale('rilevato_il')} as rilevato, ${oraLocale('aggiornato_il')} as aggiornato from schede`,
  )).map((s) => ({
    id: s.id, cimiteroId: s.cimitero_id, tipologia: s.tipologia, stato: s.stato, lat: s.lat, lng: s.lng,
    viale: s.viale_id ? nomeViale.get(s.viale_id) : '', quadranteId: s.quadrante_id,
    defunti: (defunti.get(s.id) ?? []).map((d) => ({
      nome: d.nome, cognome: d.cognome, sesso: d.sesso, dataNascita: d.nascita, dataMorte: d.morte,
      provvisorio: d.dal ? { dal: d.dal, fino: d.fino } : null,
    })),
    campi: s.campi, rilevatoDa: idApp.get(s.rilevato_da), rilevatoIl: s.rilevato, aggiornatoIl: s.aggiornato,
    note: s.note, area: s.area, numeroPosto: s.numero_posto, nomeManufatto: s.nome_manufatto,
    strutturaId: strutturaDellaScheda.get(s.id) ?? null,
    posizione: s.posto_struttura_id
      ? { strutturaId: s.posto_struttura_id, faccia: s.posto_faccia, fila: s.posto_fila, colonna: s.posto_colonna, spazi: s.posto_spazi }
      : null,
    visibilePubblico: s.visibile_pubblico ? null : false,
    lampadaAccesa: s.lampada_accesa, lampadaVistaIl: s.lampada_vista, epigrafe: s.epigrafe,
    documenti: documenti.has(s.id)
      ? documenti.get(s.id).map((d) => ({
          id: d.id, nome: d.nome, categoria: d.categoria, defunto: d.defunto, fileId: d.percorso.startsWith('demo/') ? 'demo' : d.file_id,
          mime: d.mime, dimensione: Number(d.dimensione), caricatoIl: d.caricato_il, caricatoDa: d.caricato_da,
        }))
      : null,
    storico: storico.has(s.id) ? storico.get(s.id).map((e) => ({ data: e.data, utente: e.utente, azione: e.azione })) : null,
  }));

  const assegnati = new Map();
  for (const r of await righe('select * from manutenzioni_operatori')) {
    assegnati.set(r.manutenzione_id, [...(assegnati.get(r.manutenzione_id) ?? []), idApp.get(r.utente_id)].sort());
  }
  const manutenzioni = (await righe(
    `select m.*, m.segnalata_il::text as segnalata, m.data_programmata::text as programmata, m.risolta_il::text as risolta, m.annullata_il::text as annullata, f.percorso as foto_risoluzione
     from manutenzioni m left join file_caricati f on f.id = m.foto_risoluzione_id`,
  )).map((m) => ({
    id: m.id, schedaId: m.scheda_id ?? '', luogo: m.luogo, cimiteroId: m.cimitero_id, categoria: m.categoria, priorita: m.priorita, stato: m.stato,
    descrizione: m.descrizione, segnalataDa: idApp.get(m.segnalata_da), segnalataIl: m.segnalata, operatoriIds: assegnati.get(m.id) ?? null,
    dataProgrammata: m.programmata, risoltaIl: m.risolta, noteRisoluzione: m.note_risoluzione,
    fotoRisoluzione: m.foto_risoluzione ? (m.foto_risoluzione.startsWith('demo/') ? 'demo' : m.foto_risoluzione_id) : null,
    annullataIl: m.annullata, motivoAnnullamento: m.motivo_annullamento,
  }));
  const verifiche = (await righe('select *, assegnata_il::text as assegnata, scadenza::text as scade, completata_il::text as completata from verifiche')).map((v) => ({
    id: v.id, schedaId: v.scheda_id, operatoreId: idApp.get(v.operatore_id), motivo: v.motivo, assegnataIl: v.assegnata, scadenza: v.scade,
    stato: v.stato, completataIl: v.completata, esito: v.esito, noteEsito: v.note_esito, note: v.note,
  }));

  return { operatori, cimiteri, quadranti, viali, aree, strutture, schede, manutenzioni, verifiche };
}

// ---------------------------------------------------------------------------
// La prova
// ---------------------------------------------------------------------------

const inizio = Date.now();
const db = new PGlite();
const versione = (await db.query('select version() as v')).rows[0].v.split(' on ')[0];

console.log(`\nDatabase di prova: ${versione}\n`);
console.log('Tabelle');
await db.exec(readFileSync(join(qui, 'supabase-finto.sql'), 'utf8'));
const file = readdirSync(cartellaMigrazioni).filter((f) => f.endsWith('.sql')).sort();
for (const f of file) await db.exec(readFileSync(join(cartellaMigrazioni, f), 'utf8'));
const tabelle = (await db.query("select c.relname as nome, c.relrowsecurity as chiusa from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1")).rows;
ok(`${file.length} file applicati, ${tabelle.length} tabelle create`);
assert.deepEqual(tabelle.filter((t) => !t.chiusa).map((t) => t.nome), [], 'Ci sono tabelle senza protezione');
ok('tutte le tabelle nascono chiuse (row level security accesa)');

const registroAllaPartenza = (await db.query('select operazione, utente from registro_modifiche')).rows;

console.log('\nDati dimostrativi');
const { utenti } = await carica(db);
const conta = async (t) => (await db.query(`select count(*)::int as n from ${t}`)).rows[0].n;
const schedeNelRegistro = await conta("registro_modifiche where tabella = 'schede' and operazione = 'inserimento'");
const defuntiNelRegistro = await conta("registro_modifiche where tabella = 'defunti' and operazione = 'inserimento'");
const tuttiDefunti = demo.schede.reduce((n, s) => n + (s.defunti?.length ?? 0), 0);
const tuttiDocumenti = demo.schede.reduce((n, s) => n + (s.documenti?.length ?? 0), 0);
assert.equal(await conta('schede'), demo.schede.length);
assert.equal(await conta('defunti'), tuttiDefunti);
assert.equal(await conta('documenti_scheda'), tuttiDocumenti);
ok(`caricati: ${demo.schede.length} schede, ${tuttiDefunti} defunti, ${tuttiDocumenti} documenti, ${demo.strutture.length} strutture, ${demo.manutenzioni.length} manutenzioni, ${demo.verifiche.length} verifiche`);

const letto = await rileggi(db, utenti);
const atteso = {
  ...demo,
  // l'ordine degli operatori assegnati non conta
  manutenzioni: demo.manutenzioni.map((m) => (m.operatoriIds ? { ...m, operatoriIds: [...m.operatoriIds].sort() } : m)),
};
for (const nome of ['operatori', 'cimiteri', 'quadranti', 'viali', 'aree', 'strutture', 'schede', 'manutenzioni', 'verifiche']) {
  const a = perId(pulisci(letto[nome]));
  const b = perId(pulisci(atteso[nome]));
  assert.equal(a.size, b.size, `${nome}: numero diverso`);
  for (const [id, voluto] of b) assert.deepStrictEqual(a.get(id), voluto, `${nome} ${id}: tornato diverso`);
  ok(`${nome}: ${b.size} su ${b.size} tornano uguali`);
}

console.log('\nCodici automatici');
const ultimo = (prefisso) => Math.max(0, ...ordinati(demo.schede.concat(demo.manutenzioni, demo.verifiche)).filter((x) => x.id.startsWith(prefisso)).map((x) => Number(x.id.slice(prefisso.length))));
const codice = (prefisso, n, cifre) => prefisso + String(n).padStart(cifre, '0');
const base = { tipologia: 'loculo', lat: 36.934, lng: 14.718 };
const nuova1 = (await inserisci(db, 'schede', { ...base, cimitero_id: 'ragusa-centro' })).rows[0];
const nuova2 = (await inserisci(db, 'schede', { ...base, cimitero_id: 'ragusa-centro' })).rows[0];
assert.equal(nuova1.id, codice('CIM-RAG-', ultimo('CIM-RAG-') + 1, 6));
assert.equal(nuova2.id, codice('CIM-RAG-', ultimo('CIM-RAG-') + 2, 6));
ok(`le nuove schede continuano la numerazione: ${nuova1.id}, ${nuova2.id}`);
const ibla = (await inserisci(db, 'schede', { ...base, cimitero_id: 'ragusa-ibla' })).rows[0];
assert.equal(ibla.id, 'CIM-IBL-000001');
ok(`ogni cimitero ha la sua numerazione: ${ibla.id}`);
const man = (await inserisci(db, 'manutenzioni', { cimitero_id: 'ragusa-centro', scheda_id: nuova1.id, categoria: 'pulizia', descrizione: 'Prova', segnalata_il: '2026-12-01' })).rows[0];
assert.equal(man.id, codice('MAN-2026-', ultimo('MAN-2026-') + 1, 4));
const man27 = (await inserisci(db, 'manutenzioni', { cimitero_id: 'ragusa-centro', luogo: 'Ingresso', categoria: 'pulizia', descrizione: 'Prova', segnalata_il: '2027-01-02' })).rows[0];
assert.equal(man27.id, 'MAN-2027-0001');
ok(`manutenzioni: ${man.id}, e con l'anno nuovo si riparte: ${man27.id}`);
const ver = (await inserisci(db, 'verifiche', { scheda_id: nuova1.id, operatore_id: utenti.get('op-1'), motivo: 'dati_incompleti', scadenza: '2027-01-15' })).rows[0];
assert.equal(ver.id, codice('VER-', ultimo('VER-') + 1, 4));
ok(`verifiche: ${ver.id}`);

const importata = (await inserisci(db, 'schede', { ...base, id: 'CIM-IBL-000040', cimitero_id: 'ragusa-ibla' })).rows[0];
const dopoImport = (await inserisci(db, 'schede', { ...base, cimitero_id: 'ragusa-ibla' })).rows[0];
assert.equal(importata.id, 'CIM-IBL-000040');
assert.equal(dopoImport.id, 'CIM-IBL-000041');
ok(`dopo una scheda arrivata con il suo codice (${importata.id}) si continua da lì: ${dopoImport.id}`);

console.log('\nRegole');
await rifiuta('una scheda con uno stato che non esiste', 'schede_stato_check', () => inserisci(db, 'schede', { ...base, cimitero_id: 'ragusa-centro', stato: 'boh' }));
await rifiuta('una scheda con una tipologia che non esiste', 'schede_tipologia_check', () => inserisci(db, 'schede', { ...base, cimitero_id: 'ragusa-centro', tipologia: 'piramide' }));
await rifiuta('una scheda fuori dal mondo (latitudine 136)', 'schede_lat_check', () => inserisci(db, 'schede', { ...base, cimitero_id: 'ragusa-centro', lat: 136 }));
const conPosto = demo.schede.find((s) => s.posizione).posizione;
await rifiuta('due schede nello stesso posto di una struttura', 'schede_posto_unico', () => inserisci(db, 'schede', {
  ...base, cimitero_id: 'ragusa-centro', posto_struttura_id: conPosto.strutturaId, posto_faccia: conPosto.faccia, posto_fila: conPosto.fila, posto_colonna: conPosto.colonna,
}));
await rifiuta('un posto in una struttura senza fila e colonna', 'schede_posto_completo', () => inserisci(db, 'schede', { ...base, cimitero_id: 'ragusa-centro', posto_struttura_id: conPosto.strutturaId, posto_faccia: 0 }));
await rifiuta('una struttura la cui scheda non esiste', 'strutture_scheda_fk', () => db.transaction((tx) => inserisci(tx, 'strutture', {
  cimitero_id: 'ragusa-centro', tipo: 'colombaio', nome: 'Prova', scheda_id: 'CIM-RAG-999999', lat: 36.934, lng: 14.718, lunghezza_m: 5, larghezza_m: 1,
  impronta: [], facce: [], viale_id: demo.viali[0].id, quadrante_id: demo.quadranti[0].id,
})));
const conDefunti = demo.schede.find((s) => s.defunti?.length && !demo.manutenzioni.some((m) => m.schedaId === s.id) && !demo.verifiche.some((v) => v.schedaId === s.id) && !s.documenti?.length);
await rifiuta('cancellare una scheda che ha dei defunti', 'defunti_scheda_id_fkey', () => db.query('delete from schede where id = $1', [conDefunti.id]));
await rifiuta('una manutenzione senza scheda e senza luogo', 'manutenzioni_dove', () => inserisci(db, 'manutenzioni', { cimitero_id: 'ragusa-centro', categoria: 'pulizia', descrizione: 'Prova' }));
await rifiuta('una manutenzione risolta senza la data', 'manutenzioni_risolta', () => inserisci(db, 'manutenzioni', { cimitero_id: 'ragusa-centro', luogo: 'Ingresso', categoria: 'pulizia', descrizione: 'Prova', stato: 'risolta' }));
await rifiuta('una manutenzione con una categoria che non esiste', 'manutenzioni_categoria_fkey', () => inserisci(db, 'manutenzioni', { cimitero_id: 'ragusa-centro', luogo: 'Ingresso', categoria: 'ufo', descrizione: 'Prova' }));
await rifiuta('una verifica completata senza esito', 'verifiche_completata', () => db.query("update verifiche set stato = 'completata', completata_il = '2027-01-10' where id = $1", [ver.id]));
await rifiuta('due utenti con la stessa email (anche con maiuscole diverse)', 'utenti_email_unica', () => inserisci(db, 'utenti', { nome: 'Doppione', email: 'UFFICIO@esempio.it' }));
await rifiuta('un utente con un ruolo che non esiste', 'utenti_ruolo_check', () => inserisci(db, 'utenti', { nome: 'Prova', email: 'prova@esempio.it', ruolo: 'capo' }));

const prima = (await db.query('select aggiornato_il from schede where id = $1', [nuova1.id])).rows[0].aggiornato_il;
await new Promise((r) => setTimeout(r, 20));
await db.query("update schede set note = 'Prova' where id = $1", [nuova1.id]);
const dopo = (await db.query('select aggiornato_il from schede where id = $1', [nuova1.id])).rows[0].aggiornato_il;
assert.ok(new Date(dopo) > new Date(prima));
ok('"aggiornato il" della scheda si aggiorna da solo');

console.log('\nRegistro delle modifiche');
assert.deepEqual(registroAllaPartenza, [{ operazione: 'nota', utente: 'Sistema' }]);
ok('in un database nuovo il registro parte con la sola nota di accensione');
assert.equal(schedeNelRegistro, demo.schede.length);
assert.equal(defuntiNelRegistro, tuttiDefunti);
ok(`caricando i dati dimostrativi ogni riga ha lasciato la sua: ${schedeNelRegistro} schede, ${defuntiNelRegistro} defunti`);
const voce = (await inserisci(db, 'registro_modifiche', { utente_id: utenti.get('ufficio'), utente: UFFICIO, operazione: 'nota', descrizione: 'Aggiunto il campo "Materiale lapide"' })).rows[0];
ok('una riga si può aggiungere');
await rifiuta('cambiare una riga del registro', 'Il registro delle modifiche non si cambia', () => db.query("update registro_modifiche set descrizione = 'Altro' where id = $1", [voce.id]));
await rifiuta('cancellare una riga del registro', 'Il registro delle modifiche non si cambia', () => db.query('delete from registro_modifiche where id = $1', [voce.id]));
await rifiuta('svuotare il registro', 'Il registro delle modifiche non si cambia', () => db.query('truncate registro_modifiche'));

console.log('\nAccessi');
// Un account come lo crea Supabase (qui senza password: la prova non ne ha bisogno).
const account = async (email, confermato = true) =>
  (await db.query('insert into auth.users (email, email_confirmed_at) values ($1, $2) returning id', [email, confermato ? new Date().toISOString() : null])).rows[0].id;
// Da qui in poi le richieste arrivano come: undefined = il database stesso, null = senza login, un id = quell'account.
async function come(id) {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claims', $1, false)", [id ? JSON.stringify({ sub: id, role: 'authenticated' }) : '']);
  if (id !== undefined) await db.exec(id === null ? 'set role anon' : 'set role authenticated');
}
const vede = async (t) => (await db.query(`select count(*)::int as n from ${t}`)).rows[0].n;
const collegato = async (email) => (await db.query('select account_id from utenti where email = $1', [email])).rows[0].account_id;

try {
  // l'amministratore scrive la persona, poi nasce l'account (anche con maiuscole diverse)
  await inserisci(db, 'utenti', { nome: 'Anna Amministratrice', email: 'anna@esempio.it', ruolo: 'amministratore' });
  const anna = await account('ANNA@esempio.it');
  assert.equal(await collegato('anna@esempio.it'), anna);
  // l'account c'è già, poi l'amministratore scrive la persona
  const omar = await account('omar@esempio.it');
  await inserisci(db, 'utenti', { nome: 'Omar Operatore', email: 'omar@esempio.it' });
  assert.equal(await collegato('omar@esempio.it'), omar);
  ok('persona e account con la stessa email si collegano da soli, in tutti e due gli ordini');
  // finché l'email non è confermata, niente
  await inserisci(db, 'utenti', { nome: 'Nina Nuova', email: 'nina@esempio.it' });
  const nina = await account('nina@esempio.it', false);
  assert.equal(await collegato('nina@esempio.it'), null);
  await db.query('update auth.users set email_confirmed_at = now() where id = $1', [nina]);
  assert.equal(await collegato('nina@esempio.it'), nina);
  ok('un account con l\'email non confermata non si collega; appena la conferma, sì');
  // un account che nessuno ha abilitato
  const ester = await account('ester@esempio.it');
  const tutteLeSchede = await conta('schede');

  await come(null);
  await rifiuta('leggere le schede senza login', 'permission denied', () => vede('schede'));
  await rifiuta('scrivere una scheda senza login', 'permission denied', () => inserisci(db, 'schede', { ...base, cimitero_id: 'ragusa-centro' }));

  await come(ester);
  for (const t of ['schede', 'defunti', 'utenti', 'registro_modifiche']) assert.equal(await vede(t), 0, `${t}: letto da un account non abilitato`);
  ok('un account che nessuno ha abilitato non legge niente');
  await rifiuta('scrivere una scheda con un account non abilitato', 'row-level security', () => inserisci(db, 'schede', { ...base, cimitero_id: 'ragusa-centro' }));

  await come(omar);
  assert.equal(await vede('schede'), tutteLeSchede);
  const sua = (await inserisci(db, 'schede', { ...base, cimitero_id: 'ragusa-centro' })).rows[0];
  assert.match(sua.id, /^CIM-RAG-\d{6}$/);
  assert.equal((await db.query("update schede set stato = 'occupato' where id = $1", [sua.id])).affectedRows, 1);
  await inserisci(db, 'defunti', { scheda_id: sua.id, nome: 'Mario', cognome: 'Prova' });
  assert.equal((await db.query('delete from defunti where scheda_id = $1', [sua.id])).affectedRows, 1);
  const suaManutenzione = (await inserisci(db, 'manutenzioni', { cimitero_id: 'ragusa-centro', scheda_id: sua.id, categoria: 'pulizia', descrizione: 'Prova' })).rows[0];
  assert.match(suaManutenzione.id, /^MAN-\d{4}-\d{4}$/);
  const io = (await db.query('select privato.utente_corrente() as id')).rows[0].id;
  await inserisci(db, 'file_caricati', { percorso: 'prova/foto.jpg', mime: 'image/jpeg', dimensione: 1, caricato_da: io });
  ok(`l'operatore legge tutte le ${tutteLeSchede} schede e lavora: scheda ${sua.id}, defunto, manutenzione, foto`);
  await rifiuta('operatore: caricare un file a nome di un altro', 'row-level security', () => inserisci(db, 'file_caricati', { percorso: 'prova/altro.jpg', mime: 'image/jpeg', dimensione: 1, caricato_da: utenti.get('op-1') }));
  await rifiuta('operatore: aggiungere un campo alla scheda (Impostazioni)', 'row-level security', () => inserisci(db, 'campi_scheda', { id: 'prova', nome: 'Prova', tipo: 'testo', sezione_id: 'manufatto' }));
  await rifiuta('operatore: aggiungere un utente', 'row-level security', () => inserisci(db, 'utenti', { nome: 'Intruso', email: 'intruso@esempio.it', ruolo: 'amministratore' }));
  assert.equal((await db.query("update campi_scheda set nome = 'Cambiato'")).affectedRows, 0);
  assert.equal((await db.query("update utenti set ruolo = 'amministratore' where email = 'omar@esempio.it'")).affectedRows, 0);
  assert.equal((await db.query("update cimiteri set nome = 'Cambiato'")).affectedRows, 0);
  assert.equal((await db.query('delete from schede where id = $1', [sua.id])).affectedRows, 0);
  assert.equal((await db.query('delete from manutenzioni where id = $1', [suaManutenzione.id])).affectedRows, 0);
  assert.equal(await vede('registro_modifiche'), 0);
  ok('l\'operatore non cambia Impostazioni, utenti e cimiteri, non si promuove da solo, non elimina schede, non legge il registro');

  await come(anna);
  await inserisci(db, 'campi_scheda', { id: 'prova', nome: 'Prova', tipo: 'testo', sezione_id: 'manufatto' });
  assert.equal((await db.query("update categorie_manutenzione set nome = 'Pulizia generale' where id = 'pulizia'")).affectedRows, 1);
  await inserisci(db, 'utenti', { nome: 'Piero Nuovo', email: 'piero@esempio.it' });
  assert.equal((await db.query('delete from manutenzioni where id = $1', [suaManutenzione.id])).affectedRows, 1);
  assert.equal((await db.query('delete from schede where id = $1', [sua.id])).affectedRows, 1);
  const me = (await db.query('select privato.utente_corrente() as id')).rows[0].id;
  await inserisci(db, 'registro_modifiche', { utente_id: me, utente: 'Anna Amministratrice', operazione: 'nota', descrizione: 'Aggiunto il campo "Prova"' });
  assert.ok((await vede('registro_modifiche')) >= 1);
  ok('l\'amministratore cambia Impostazioni, aggiunge utenti, elimina, legge il registro e ci scrive una nota');
  await rifiuta('amministratore: scrivere nel registro a nome di un altro', 'row-level security', () => inserisci(db, 'registro_modifiche', { utente_id: utenti.get('op-1'), utente: 'Altro', operazione: 'nota' }));
  await rifiuta('amministratore: collegare a mano un account a una persona', 'permission denied', () => db.query("update utenti set account_id = null where email = 'nina@esempio.it'"));
  await rifiuta('amministratore: toccare i contatori dei codici', 'permission denied', () => vede('contatori'));
  await rifiuta('amministratore: svuotare le schede in un colpo', 'permission denied', () => db.query('truncate schede cascade'));
  await rifiuta('l\'ultimo amministratore che si disattiva da solo', 'Deve restare almeno un amministratore', () => db.query("update utenti set attivo = false where email = 'anna@esempio.it'"));

  console.log('\nRegistro automatico');
  // le righe del registro le legge il database stesso; poi si torna a lavorare come "chi"
  const voci = async (chi, tabella, riga) => {
    await come(undefined);
    const righe = (await db.query('select utente_id, utente, operazione, descrizione, prima, dopo from registro_modifiche where tabella = $1 and riga = $2 order by id', [tabella, String(riga)])).rows;
    await come(chi);
    return righe;
  };
  const righeNelRegistro = async (chi) => {
    await come(undefined);
    const n = await conta('registro_modifiche');
    await come(chi);
    return n;
  };

  await come(omar);
  const seguita = (await inserisci(db, 'schede', { ...base, cimitero_id: 'ragusa-centro' })).rows[0];
  await db.query("update schede set stato = 'occupato', note = 'Prova del registro' where id = $1", [seguita.id]);
  await db.query("update schede set stato = 'occupato' where id = $1", [seguita.id]);
  const dellaScheda = await voci(omar, 'schede', seguita.id);
  assert.deepEqual(dellaScheda.map((v) => v.operazione), ['inserimento', 'modifica']);
  assert.ok(dellaScheda.every((v) => v.utente === 'Omar Operatore' && v.utente_id === io));
  assert.equal(dellaScheda[0].prima, null);
  assert.equal(dellaScheda[0].dopo.id, seguita.id);
  assert.equal(dellaScheda[0].dopo.tipologia, 'loculo');
  ok(`una scheda nuova lascia la sua riga, con tutti i dati e il nome di chi l'ha fatta (${dellaScheda[0].utente})`);
  assert.deepEqual(dellaScheda[1].prima, { note: null, stato: 'libero' });
  assert.deepEqual(dellaScheda[1].dopo, { note: 'Prova del registro', stato: 'occupato' });
  assert.equal(dellaScheda[1].descrizione, 'Cambiati: note, stato');
  ok('una modifica lascia solo i campi cambiati, com\'erano e come sono diventati; salvare senza cambiare niente non lascia righe');
  const defunto = (await inserisci(db, 'defunti', { scheda_id: seguita.id, nome: 'Rosa', cognome: 'Prova' })).rows[0];
  await db.query('delete from defunti where id = $1', [defunto.id]);
  const delDefunto = await voci(omar, 'defunti', defunto.id);
  assert.deepEqual(delDefunto.map((v) => v.operazione), ['inserimento', 'eliminazione']);
  assert.equal(delDefunto[1].prima.cognome, 'Prova');
  assert.equal(delDefunto[1].dopo, null);
  ok('un\'eliminazione lascia la riga com\'era prima di sparire');
  const assegnata = (await inserisci(db, 'manutenzioni', { cimitero_id: 'ragusa-centro', scheda_id: seguita.id, categoria: 'pulizia', descrizione: 'Prova' })).rows[0];
  await inserisci(db, 'manutenzioni_operatori', { manutenzione_id: assegnata.id, utente_id: io });
  assert.equal((await voci(omar, 'manutenzioni_operatori', `${assegnata.id}/${io}`)).length, 1);
  ok('anche l\'assegnazione di un operatore a una manutenzione lascia la sua riga');

  const primaDeiRifiuti = await righeNelRegistro(omar);
  assert.equal((await db.query("update campi_scheda set nome = 'Cambiato'")).affectedRows, 0);
  await assert.rejects(() => inserisci(db, 'schede', { ...base, cimitero_id: 'ragusa-centro', stato: 'boh' }));
  assert.equal(await righeNelRegistro(omar), primaDeiRifiuti);
  ok('una modifica rifiutata non lascia righe');
  await rifiuta('operatore: scrivere a mano una riga nel registro', 'row-level security', () => inserisci(db, 'registro_modifiche', { utente_id: io, utente: 'Omar Operatore', operazione: 'nota', descrizione: 'Scritta a mano' }));

  await come(anna);
  await rifiuta('amministratore: scrivere a mano una riga che sembra automatica', 'row-level security', () => inserisci(db, 'registro_modifiche', { utente_id: me, utente: 'Anna Amministratrice', tabella: 'schede', riga: seguita.id, operazione: 'eliminazione' }));
  assert.equal((await db.query("update categorie_manutenzione set nome = 'Pulizia ordinaria' where id = 'pulizia'")).affectedRows, 1);
  const dellaCategoria = (await voci(anna, 'categorie_manutenzione', 'pulizia')).at(-1);
  assert.equal(dellaCategoria.utente, 'Anna Amministratrice');
  assert.deepEqual([dellaCategoria.prima, dellaCategoria.dopo], [{ nome: 'Pulizia generale' }, { nome: 'Pulizia ordinaria' }]);
  assert.equal((await db.query('select count(*)::int as n from registro_modifiche where tabella = $1 and riga = $2', ['schede', seguita.id])).rows[0].n, 2);
  ok('le modifiche alle Impostazioni portano il nome dell\'amministratore, che le rilegge dal registro');
  const idNina = (await db.query("select id from utenti where email = 'nina@esempio.it'")).rows[0].id;
  const diNina = (await voci(anna, 'utenti', idNina)).at(-1);
  assert.equal(diNina.utente, 'Sistema');
  assert.deepEqual(diNina.dopo, { account_id: nina });
  ok('il collegamento automatico tra persona e account resta scritto, a nome di "Sistema"');

  await come(undefined);
  await db.query("update schede set note = 'Corretta dal pannello' where id = $1", [seguita.id]);
  const dalPannello = (await voci(undefined, 'schede', seguita.id)).at(-1);
  assert.deepEqual([dalPannello.utente, dalPannello.utente_id], ['Sistema', null]);
  ok('chi cambia i dati fuori dall\'app (il pannello di Supabase) lascia la sua riga, a nome di "Sistema"');
  await db.transaction(async (tx) => {
    await tx.query('truncate manutenzioni_operatori');
    const svuotata = (await tx.query("select operazione, descrizione from registro_modifiche where tabella = 'manutenzioni_operatori' order by id desc limit 1")).rows[0];
    assert.deepEqual(svuotata, { operazione: 'eliminazione', descrizione: 'Tabella svuotata in un colpo solo' });
    await tx.rollback();
  });
  ok('una tabella svuotata in un colpo lascia comunque la sua traccia');
  await rifiuta('cambiare una riga scritta dal database', 'Il registro delle modifiche non si cambia', () => db.query("update registro_modifiche set utente = 'Nessuno' where tabella = 'schede' and riga = $1", [seguita.id]));

  console.log('\nAccessi: un utente disattivato');
  await come(anna);
  assert.equal((await db.query("update utenti set attivo = false where email = 'omar@esempio.it'")).affectedRows, 1);
  await come(omar);
  assert.equal(await vede('schede'), 0);
  ok('un utente disattivato dall\'amministratore non legge più niente');
} finally {
  await come(undefined);
}
assert.equal(await conta('defunti'), tuttiDefunti);
ok('i dati sono rimasti tutti al loro posto');

await db.close();

// Un database che ha già dei dati quando arriva il file del registro (come quello vero, dove c'era già il primo amministratore)
console.log('\nRegistro automatico: un database che ha già dei dati');
const fileDelRegistro = file.find((f) => f.endsWith('_registro_automatico.sql'));
assert.ok(fileDelRegistro, 'Manca il file del registro automatico');
const conDati = new PGlite();
await conDati.exec(readFileSync(join(qui, 'supabase-finto.sql'), 'utf8'));
for (const f of file) {
  if (f === fileDelRegistro) await conDati.query("insert into utenti (nome, email, ruolo) values ('Primo Presente', 'primo@esempio.it', 'amministratore')");
  await conDati.exec(readFileSync(join(cartellaMigrazioni, f), 'utf8'));
}
const partenza = (await conDati.query('select utente, tabella, operazione, dopo from registro_modifiche order by id')).rows;
assert.deepEqual(partenza.map((v) => [v.operazione, v.tabella, v.utente]), [['nota', null, 'Sistema'], ['inserimento', 'utenti', 'Sistema']]);
assert.equal(partenza[1].dopo.nome, 'Primo Presente');
ok('quello che c\'era già quando parte il registro ci entra subito, così la storia è completa');
await conDati.close();
console.log(`\nTutto a posto: ${controlli} controlli in ${((Date.now() - inizio) / 1000).toFixed(1)} secondi.\n`);
