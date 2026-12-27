// Prova del database di CimiTera, tutta sul computer: niente rete, niente Supabase.
//
//   npm run db:prova        (dalla cartella del progetto)
//
// 1. crea un PostgreSQL in memoria, ci mette quello che Supabase ha già di suo (supabase-finto.sql)
//    e ci applica i file di supabase/migrations
// 2. ci carica i dati dimostrativi del censimento (public/demo/salmup-demo.json) con la stessa funzione
//    che usa l'app, da amministratore che ha fatto il login
// 3. li rilegge con la funzione che usa l'app e controlla che tornino uguali
// 4. controlla le regole: codici automatici, valori non ammessi, registro che non si tocca
// 5. controlla gli accessi: chi non ha fatto il login, chi non è abilitato, operatore, amministratore
// 6. controlla il registro automatico: ogni modifica lascia la sua riga, a nome di chi l'ha fatta
//
// 7. controlla come l'app legge e salva una scheda, e l'archivio di foto e documenti
// 8. controlla come l'app salva manutenzioni e verifiche
// 9. controlla come l'app salva le Impostazioni (campi, elenchi e viali)
// 10. controlla come l'app crea una struttura con i suoi posti e come salva i quadranti
// 11. controlla come l'app salva le persone (la pagina Operatori)
// 12. controlla come l'app legge il registro (la pagina Registro): una voce per ogni azione
//
// I pacchetti dell'importazione li prepara lo stesso file che usa l'app (src/data/pacchetti.ts).

import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const qui = dirname(fileURLToPath(import.meta.url));
const radice = join(qui, '..', '..');
const cartellaMigrazioni = join(qui, '..', 'migrations');

const { CONFIG_DEFAULT } = await import(pathToFileURL(join(radice, 'src', 'config', 'defaults.ts')).href);
const { pacchettiCensimento, personeDimostrative } = await import(pathToFileURL(join(radice, 'src', 'data', 'pacchetti.ts')).href);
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
// Chi sta facendo la richiesta
// ---------------------------------------------------------------------------

// Un account come lo crea Supabase (qui senza password: la prova non ne ha bisogno).
const account = async (email, confermato = true) =>
  (await db.query('insert into auth.users (email, email_confirmed_at) values ($1, $2) returning id', [email, confermato ? new Date().toISOString() : null])).rows[0].id;
// Le richieste arrivano come: undefined = il database stesso, null = senza login, un id = quell'account.
async function come(id) {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claims', $1, false)", [id ? JSON.stringify({ sub: id, role: 'authenticated' }) : '']);
  if (id !== undefined) await db.exec(id === null ? 'set role anon' : 'set role authenticated');
}
/** Chiama una funzione del database e ne restituisce il risultato (la colonna "r"). */
const chiama = async (sql, parametri = []) => (await db.query(sql, parametri)).rows[0].r;

// ---------------------------------------------------------------------------
// Dall'app al database e ritorno, con le funzioni che chiama l'app
// ---------------------------------------------------------------------------

/** I dati dimostrativi entrano come li manda l'app: un amministratore che ha fatto il login, un pacchetto alla volta. */
async function carica() {
  const ufficio = (await inserisci(db, 'utenti', { nome: UFFICIO, ruolo: 'amministratore', email: 'ufficio@esempio.it' })).rows[0];
  const accountUfficio = await account('ufficio@esempio.it');
  const pacchetti = pacchettiCensimento({ ...demo, operatori: personeDimostrative(demo.operatori) }, CONFIG_DEFAULT);
  await come(accountUfficio);
  const fatti = [];
  for (const p of pacchetti) fatti.push(await chiama('select importa_censimento($1) as r', [p]));
  // gli stessi pacchetti una seconda volta: se la rete cade a metà si deve poter riprovare
  const rifatti = [];
  for (const p of pacchetti) rifatti.push(await chiama('select importa_censimento($1) as r', [p]));
  await come(undefined);
  return { ufficio, accountUfficio, pacchetti: pacchetti.length, fatti, rifatti };
}

/** Il censimento come lo riceve l'app di chi ha fatto il login. */
async function rileggi(chi) {
  await come(chi);
  const censimento = await chiama('select leggi_censimento() as r');
  await come(undefined);
  return censimento;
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
const caricati = await carica();
const conta = async (t) => (await db.query(`select count(*)::int as n from ${t}`)).rows[0].n;
const schedeNelRegistro = await conta("registro_modifiche where tabella = 'schede' and operazione = 'inserimento'");
const defuntiNelRegistro = await conta("registro_modifiche where tabella = 'defunti' and operazione = 'inserimento'");
const tuttiDefunti = demo.schede.reduce((n, s) => n + (s.defunti?.length ?? 0), 0);
const tuttiDocumenti = demo.schede.reduce((n, s) => n + (s.documenti?.length ?? 0), 0);
assert.equal(await conta('schede'), demo.schede.length);
assert.equal(await conta('defunti'), tuttiDefunti);
assert.equal(await conta('documenti_scheda'), tuttiDocumenti);
ok(`caricati in ${caricati.pacchetti} pacchetti, come li manda l'app: ${demo.schede.length} schede, ${tuttiDefunti} defunti, ${tuttiDocumenti} documenti, ${demo.strutture.length} strutture, ${demo.manutenzioni.length} manutenzioni, ${demo.verifiche.length} verifiche`);
assert.equal(caricati.fatti.reduce((n, f) => n + f.schede, 0), demo.schede.length);
assert.ok(caricati.rifatti.every((f) => Object.values(f).every((n) => n === 0)), 'Un pacchetto rimandato ha scritto qualcosa');
ok('rimandare gli stessi pacchetti non cambia niente');

const letto = await rileggi(caricati.accountUfficio);
// Nel database le persone hanno un altro id: quelle dei dati dimostrativi si riconoscono dall'email.
const utenti = new Map([['ufficio', caricati.ufficio.id]]);
for (const o of letto.operatori) {
  const m = /^(.+)@demo\.invalid$/.exec(o.email);
  if (m) utenti.set(m[1], o.id);
}
const idApp = new Map([...utenti].map(([app, id]) => [id, app]));
const nellApp = (id) => idApp.get(id) ?? id;
const tradotto = {
  ...letto,
  operatori: letto.operatori.filter((o) => o.email.endsWith('@demo.invalid')).map(({ account: _account, ...o }) => ({ ...o, id: nellApp(o.id), email: demo.operatori.find((x) => x.id === nellApp(o.id)).email })),
  quadranti: letto.quadranti.map((q) => ({ ...q, operatoreId: q.operatoreId ? nellApp(q.operatoreId) : null })),
  schede: letto.schede.map((s) => ({ ...s, rilevatoDa: nellApp(s.rilevatoDa) })),
  manutenzioni: letto.manutenzioni.map((m) => ({ ...m, segnalataDa: nellApp(m.segnalataDa), ...(m.operatoriIds ? { operatoriIds: m.operatoriIds.map(nellApp).sort() } : {}) })),
  verifiche: letto.verifiche.map((v) => ({ ...v, operatoreId: nellApp(v.operatoreId) })),
};
const atteso = {
  ...demo,
  // l'ordine degli operatori assegnati non conta
  manutenzioni: demo.manutenzioni.map((m) => (m.operatoriIds ? { ...m, operatoriIds: [...m.operatoriIds].sort() } : m)),
  // i documenti dimostrativi risultano caricati da chi ha fatto l'importazione
  schede: demo.schede.map((s) => (s.documenti ? { ...s, documenti: s.documenti.map((d) => ({ ...d, caricatoDa: UFFICIO })) } : s)),
};
for (const nome of ['operatori', 'cimiteri', 'quadranti', 'viali', 'aree', 'strutture', 'schede', 'manutenzioni', 'verifiche']) {
  const a = perId(pulisci(tradotto[nome]));
  const b = perId(pulisci(atteso[nome]));
  assert.equal(a.size, b.size, `${nome}: numero diverso`);
  for (const [id, voluto] of b) assert.deepStrictEqual(a.get(id), voluto, `${nome} ${id}: tornato diverso`);
  ok(`${nome}: ${b.size} su ${b.size} tornano uguali`);
}
const proAttesa = { sezioni: CONFIG_DEFAULT.sezioni, campi: CONFIG_DEFAULT.campi, categorieManutenzione: CONFIG_DEFAULT.categorieManutenzione, motiviVerifica: CONFIG_DEFAULT.motiviVerifica };
assert.deepStrictEqual(pulisci(letto.config), pulisci(proAttesa));
ok(`Impostazioni della scheda: ${proAttesa.campi.length} campi, ${proAttesa.categorieManutenzione.length} categorie e ${proAttesa.motiviVerifica.length} motivi tornano uguali`);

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
const vede = async (t) => (await db.query(`select count(*)::int as n from ${t}`)).rows[0].n;
const collegato = async (email) => (await db.query('select account_id from utenti where email = $1', [email])).rows[0].account_id;

try {
  // l'amministratore scrive la persona, poi nasce l'account (anche con maiuscole diverse)
  await inserisci(db, 'utenti', { nome: 'Anna Amministratrice', email: 'anna@esempio.it', ruolo: 'amministratore' });
  const anna = await account('ANNA@esempio.it');
  assert.equal(await collegato('anna@esempio.it'), anna);
  // chi ha importato i dati esce di scena: da qui l'unica amministratrice che può entrare è Anna
  await db.query("update utenti set attivo = false where email = 'ufficio@esempio.it'");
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

  console.log('\nCome l\'app legge e salva');
  await come(undefined);
  const idOmar = (await db.query("select id from utenti where email = 'omar@esempio.it'")).rows[0].id;
  const schedePrima = await conta('schede');
  const vialeVero = demo.viali.find((v) => v.cimiteroId === 'ragusa-centro').nome;
  const quadranteVero = demo.quadranti.find((q) => q.cimiteroId === 'ragusa-centro').id;
  const salva = (dati, nuova = false, chiave = null) => chiama('select salva_scheda($1, $2, $3) as r', [dati, nuova, chiave]);
  // una scheda come la manda l'app appena creata: codice provvisorio, firma e nome scritti dall'app
  const dallApp = {
    id: 'CIM-RAG-999999', cimiteroId: 'ragusa-centro', tipologia: 'loculo', stato: 'occupato', lat: 36.9341, lng: 14.7182,
    viale: vialeVero, quadranteId: quadranteVero, campi: { materiale: 'marmo' }, note: 'Scritta dall\'app',
    rilevatoDa: 'op-1', rilevatoIl: '2026-12-26T10:15', aggiornatoIl: '2026-12-26T10:15', fotoId: 'F-locale-1',
    defunti: [
      { nome: 'Maria', cognome: 'Rossi', sesso: 'F', dataNascita: '1931-02-03', dataMorte: '2019-11-20' },
      { nome: 'Carlo', cognome: 'Rossi', sesso: 'M', dataMorte: '2021-01-09', provvisorio: { dal: '2021-01-10', fino: '2023-01-10' } },
    ],
    storico: [{ data: '2026-12-26T10:15', utente: 'Un altro nome', azione: 'Scheda creata' }],
  };
  await come(omar);
  const righePrima = await righeNelRegistro(omar);
  const creata = await salva(dallApp, true);
  assert.match(creata.id, /^CIM-RAG-\d{6}$/);
  assert.notEqual(creata.id, dallApp.id);
  assert.equal(creata.rilevatoDa, idOmar);
  assert.equal(creata.viale, vialeVero);
  assert.deepEqual(creata.defunti, dallApp.defunti);
  assert.deepEqual(creata.storico, [{ data: '2026-12-26T10:15', utente: 'Omar Operatore', azione: 'Scheda creata' }]);
  assert.equal(creata.fotoId, undefined);
  assert.equal(creata.rilevatoIl, '2026-12-26T10:15');
  assert.equal(await righeNelRegistro(omar), righePrima + 3);
  ok(`una scheda nuova riceve il codice dal database (${creata.id}, non quello provvisorio dell'app), la firma e il nome di chi ha fatto il login`);

  // la rete cade dopo che la scheda è arrivata: l'app non lo sa e la rimanda come nuova, con la stessa chiave
  const chiaveApp = '11111111-2222-4333-8444-555555555555';
  const primaVolta = await salva({ ...dallApp, defunti: [], note: 'Mandata due volte' }, true, chiaveApp);
  const secondaVolta = await salva({ ...dallApp, defunti: [], note: 'Mandata due volte' }, true, chiaveApp);
  assert.equal(secondaVolta.id, primaVolta.id);
  assert.equal(await vede('schede'), schedePrima + 2);
  assert.equal(await righeNelRegistro(omar), righePrima + 4);
  ok(`una scheda nuova mandata due volte (rete caduta a metà) resta una sola: ${primaVolta.id}`);

  // salvarla di nuovo uguale: niente nel registro, niente doppioni
  const uguale = await salva(creata);
  assert.deepEqual({ ...uguale, aggiornatoIl: 0 }, { ...creata, aggiornatoIl: 0 });
  assert.equal(await righeNelRegistro(omar), righePrima + 4);
  ok('salvarla di nuovo senza cambiare niente non scrive righe nel registro e non crea doppioni');

  // una modifica vera: stato, un defunto corretto, uno tolto, una voce di storico in più
  const modificata = await salva({
    ...creata, stato: 'da_verificare',
    defunti: [{ ...creata.defunti[0], nome: 'Maria Concetta' }],
    storico: [...creata.storico, { data: '2026-12-26T11:00', utente: 'x', azione: 'Stato cambiato' }],
  });
  assert.equal(modificata.stato, 'da_verificare');
  assert.deepEqual(modificata.defunti.map((d) => d.nome), ['Maria Concetta']);
  assert.deepEqual(modificata.storico.map((e) => [e.utente, e.azione]), [['Omar Operatore', 'Scheda creata'], ['Omar Operatore', 'Stato cambiato']]);
  const cambioScheda = (await voci(omar, 'schede', creata.id)).at(-1);
  assert.deepEqual([cambioScheda.utente, cambioScheda.operazione, cambioScheda.prima, cambioScheda.dopo], ['Omar Operatore', 'modifica', { stato: 'occupato' }, { stato: 'da_verificare' }]);
  assert.equal(await righeNelRegistro(omar), righePrima + 7);
  ok('una modifica cambia solo quello che è cambiato: nel registro una riga per lo stato, una per il defunto corretto, una per quello tolto');

  // foto e documenti: prima si registra il file, poi lo si attacca alla scheda
  const fileFoto = (await inserisci(db, 'file_caricati', { percorso: 'file/prova-foto', mime: 'image/jpeg', dimensione: 1200, caricato_da: idOmar })).rows[0].id;
  const fileDoc = (await inserisci(db, 'file_caricati', { percorso: 'file/prova-documento', mime: 'application/pdf', dimensione: 5300, caricato_da: idOmar })).rows[0].id;
  const conFile = await salva({
    ...modificata, fotoId: fileFoto,
    documenti: [{ id: 'DOC-prova1', nome: 'Concessione.pdf', categoria: 'concessione', fileId: fileDoc, mime: 'application/pdf', dimensione: 5300 }],
  });
  assert.equal(conFile.fotoId, fileFoto);
  assert.equal(conFile.documenti.length, 1);
  assert.deepEqual(
    { ...conFile.documenti[0], caricatoIl: 0 },
    { id: 'DOC-prova1', nome: 'Concessione.pdf', categoria: 'concessione', fileId: fileDoc, mime: 'application/pdf', dimensione: 5300, caricatoIl: 0, caricatoDa: 'Omar Operatore' },
  );
  const senzaDoc = await salva({ ...conFile, documenti: [] });
  assert.equal(senzaDoc.documenti, undefined);
  assert.equal(senzaDoc.fotoId, fileFoto);
  ok('la foto e i documenti si attaccano alla scheda con il loro file; un documento tolto dall\'app sparisce anche dal database');

  // la scheda salvata è quella che rilegge chiunque apra l'app
  const riletta = (await chiama('select leggi_censimento() as r')).schede.find((x) => x.id === creata.id);
  assert.deepEqual(riletta, senzaDoc);
  ok('la scheda riletta dal database è identica a quella restituita dal salvataggio');

  // tutto insieme o niente
  const schedeOra = await vede('schede');
  await rifiuta('una scheda nuova con un defunto sbagliato: non resta scritto niente, nemmeno la scheda', 'defunti_sesso_check',
    () => salva({ ...dallApp, defunti: [dallApp.defunti[0], { nome: 'Senza', cognome: 'Sesso', sesso: 'X' }] }, true));
  assert.equal(await vede('schede'), schedeOra);
  const dopoRifiuto = await salva({ ...dallApp, defunti: [] }, true);
  assert.equal(Number(dopoRifiuto.id.slice(-6)), Number(creata.id.slice(-6)) + 2);
  await rifiuta('salvare una scheda che nel database non c\'è', 'non c\'è nel database', () => salva({ ...dallApp, id: 'CIM-RAG-888888' }));
  await rifiuta('una scheda con un documento il cui file non è mai stato caricato', 'documenti_scheda_file_id_fkey',
    () => salva({ ...senzaDoc, documenti: [{ id: 'DOC-prova2', nome: 'Fantasma.pdf', categoria: 'altro', fileId: '00000000-0000-4000-8000-000000000000' }] }));
  await rifiuta('operatore: importare un censimento', 'Solo un amministratore', () => chiama('select importa_censimento($1) as r', [{ cimiteri: [] }]));

  // chi non è abilitato, e chi non ha fatto il login
  await come(ester);
  const perEster = await chiama('select leggi_censimento() as r');
  assert.ok(['operatori', 'cimiteri', 'schede', 'manutenzioni', 'verifiche'].every((k) => perEster[k].length === 0));
  assert.equal(perEster.config.campi.length, 0);
  ok('un account che nessuno ha abilitato riceve un censimento vuoto');
  await rifiuta('salvare una scheda con un account non abilitato', 'non è abilitato', () => salva(senzaDoc));
  await come(null);
  await rifiuta('leggere il censimento senza login', 'permission denied', () => chiama('select leggi_censimento() as r'));
  await rifiuta('salvare una scheda senza login', 'permission denied', () => salva(senzaDoc));

  console.log('\nArchivio di foto e documenti');
  const nelArchivio = (nome) => db.query("insert into storage.objects (bucket_id, name) values ('archivio', $1)", [nome]);
  await come(undefined);
  assert.deepEqual((await db.query("select public, file_size_limit from storage.buckets where id = 'archivio'")).rows[0], { public: false, file_size_limit: 15728640 });
  await come(omar);
  await nelArchivio(`file/${fileFoto}`);
  assert.equal((await db.query('select count(*)::int as n from storage.objects')).rows[0].n, 1);
  assert.equal((await db.query("update storage.objects set name = 'file/altro'")).affectedRows, 0);
  assert.equal((await db.query('delete from storage.objects')).affectedRows, 0);
  ok('l\'archivio è chiuso al pubblico; l\'operatore carica e rilegge un file, ma non lo può cambiare né cancellare');
  await rifiuta('operatore: caricare un file fuori dalla cartella dei file', 'row-level security', () => nelArchivio('altro/qualcosa.jpg'));
  await come(ester);
  await rifiuta('caricare un file con un account non abilitato', 'row-level security', () => nelArchivio(`file/${fileDoc}`));
  assert.equal((await db.query('select count(*)::int as n from storage.objects')).rows[0].n, 0);
  await come(null);
  await rifiuta('caricare un file senza login', 'row-level security', () => nelArchivio(`file/${fileDoc}`));
  assert.equal((await db.query('select count(*)::int as n from storage.objects')).rows[0].n, 0);
  ok('chi non è abilitato e chi non ha fatto il login non vedono nessun file');

  console.log('\nCome l\'app salva manutenzioni e verifiche');
  await come(undefined);
  const idAnna = (await db.query("select id from utenti where lower(email) = 'anna@esempio.it'")).rows[0].id;
  const manPrima = await conta('manutenzioni');
  const verPrima = await conta('verifiche');
  const demoRisolta = demo.manutenzioni.find((m) => m.fotoRisoluzione === 'demo');
  await come(omar);
  const salvaMan = (dati, nuova = false, chiave = null) => chiama('select salva_manutenzione($1, $2, $3) as r', [dati, nuova, chiave]);
  const salvaVer = (dati, nuova = false, chiave = null) => chiama('select salva_verifica($1, $2, $3) as r', [dati, nuova, chiave]);
  const ultima = async (tabella, riga) => (await voci(omar, tabella, riga)).at(-1);

  // una segnalazione come la manda l'app: codice provvisorio e firma scritti dall'app; la rete cade e l'app la rimanda
  const manApp = {
    id: 'MAN-2026-9999', schedaId: creata.id, cimiteroId: 'ragusa-centro', categoria: 'pulizia', priorita: 'alta', stato: 'aperta',
    descrizione: 'Lapide da pulire', segnalataDa: 'op-1', segnalataIl: '2026-12-26',
  };
  const chiaveMan = '22222222-3333-4444-8555-666666666666';
  const manCreata = await salvaMan(manApp, true, chiaveMan);
  assert.match(manCreata.id, /^MAN-2026-\d{4}$/);
  assert.notEqual(manCreata.id, manApp.id);
  assert.deepEqual(manCreata, { ...manApp, id: manCreata.id, segnalataDa: idOmar });
  assert.equal((await salvaMan(manApp, true, chiaveMan)).id, manCreata.id);
  assert.equal(await vede('manutenzioni'), manPrima + 1);
  assert.deepEqual([(await ultima('manutenzioni', manCreata.id)).utente, (await voci(omar, 'manutenzioni', manCreata.id)).length], ['Omar Operatore', 1]);
  ok(`una manutenzione nuova riceve il codice dal database (${manCreata.id}) e la firma di chi ha fatto il login; mandata due volte resta una sola`);

  // programmata con due operatori, poi uno viene tolto
  const programmata = await salvaMan({ ...manCreata, stato: 'programmata', dataProgrammata: '2027-01-10', operatoriIds: [idOmar, idAnna] });
  assert.deepEqual([programmata.stato, programmata.dataProgrammata, [...programmata.operatoriIds].sort()], ['programmata', '2027-01-10', [idOmar, idAnna].sort()]);
  const cambioMan = await ultima('manutenzioni', manCreata.id);
  assert.deepEqual([cambioMan.operazione, cambioMan.prima, cambioMan.dopo], ['modifica', { stato: 'aperta', data_programmata: null }, { stato: 'programmata', data_programmata: '2027-01-10' }]);
  const righeProgrammata = await righeNelRegistro(omar);
  assert.deepEqual(await salvaMan(programmata), programmata);
  assert.equal(await righeNelRegistro(omar), righeProgrammata);
  const unSolo = await salvaMan({ ...programmata, operatoriIds: [idOmar] });
  assert.deepEqual(unSolo.operatoriIds, [idOmar]);
  assert.equal(await righeNelRegistro(omar), righeProgrammata + 1);
  ok('programmarla scrive la data e gli operatori; salvarla uguale non scrive righe; togliere un operatore ne scrive una sola');

  // risolta con la foto, e riletta
  const risolta = await salvaMan({ ...unSolo, stato: 'risolta', risoltaIl: '2027-01-10', fotoRisoluzione: fileFoto, noteRisoluzione: 'Pulita' });
  assert.deepEqual([risolta.stato, risolta.risoltaIl, risolta.fotoRisoluzione, risolta.noteRisoluzione], ['risolta', '2027-01-10', fileFoto, 'Pulita']);
  assert.deepEqual((await chiama('select leggi_censimento() as r')).manutenzioni.find((x) => x.id === manCreata.id), risolta);
  ok('risolverla attacca la foto; la manutenzione riletta dal database è identica a quella restituita dal salvataggio');

  // una parte comune (senza scheda) e una manutenzione dei dati dimostrativi, con la sua foto finta
  const comune = await salvaMan({ ...manApp, id: 'MAN-2026-9998', schedaId: '', luogo: 'Viale centrale' }, true);
  assert.deepEqual([comune.schedaId, comune.luogo], ['', 'Viale centrale']);
  assert.equal(Number(comune.id.slice(-4)), Number(manCreata.id.slice(-4)) + 1);
  const lettaDemo = (await chiama('select leggi_censimento() as r')).manutenzioni.find((x) => x.id === demoRisolta.id);
  const demoToccata = await salvaMan({ ...lettaDemo, noteRisoluzione: 'Nota corretta' });
  assert.deepEqual([demoToccata.fotoRisoluzione, demoToccata.noteRisoluzione], ['demo', 'Nota corretta']);
  await salvaMan(lettaDemo);
  ok('una manutenzione su una parte comune non ha scheda; quella dei dati dimostrativi tiene la sua foto');

  await rifiuta('una manutenzione risolta senza la data', 'manutenzioni_risolta', () => salvaMan({ ...unSolo, stato: 'risolta' }));
  await rifiuta('una manutenzione con una foto mai caricata', 'manutenzioni_foto_risoluzione_id_fkey',
    () => salvaMan({ ...unSolo, stato: 'risolta', risoltaIl: '2027-01-10', fotoRisoluzione: '00000000-0000-4000-8000-000000000000' }));
  await rifiuta('una manutenzione su una scheda che non esiste', 'manutenzioni_scheda_id_fkey', () => salvaMan({ ...manApp, schedaId: 'CIM-RAG-888888' }, true));
  await rifiuta('una manutenzione con un operatore che non esiste', 'manutenzioni_operatori_utente_id_fkey',
    () => salvaMan({ ...risolta, operatoriIds: ['00000000-0000-4000-8000-000000000000'] }));
  assert.deepEqual((await chiama('select leggi_censimento() as r')).manutenzioni.find((x) => x.id === manCreata.id), risolta);
  await rifiuta('salvare una manutenzione che nel database non c\'è', 'non c\'è nel database', () => salvaMan({ ...manApp, id: 'MAN-2026-8888' }));
  assert.equal(await vede('manutenzioni'), manPrima + 2);

  // verifiche
  const verApp = { id: 'VER-9999', schedaId: creata.id, operatoreId: idOmar, motivo: 'dati_incompleti', assegnataIl: '2026-12-26', scadenza: '2027-01-20', stato: 'aperta', note: 'Controllare le date' };
  const chiaveVer = '33333333-4444-4555-8666-777777777777';
  const verCreata = await salvaVer(verApp, true, chiaveVer);
  assert.match(verCreata.id, /^VER-\d{4}$/);
  assert.notEqual(verCreata.id, verApp.id);
  assert.deepEqual(verCreata, { ...verApp, id: verCreata.id });
  assert.equal((await salvaVer(verApp, true, chiaveVer)).id, verCreata.id);
  assert.equal(await vede('verifiche'), verPrima + 1);
  const completata = await salvaVer({ ...verCreata, stato: 'completata', completataIl: '2027-01-12', esito: 'corretta', noteEsito: 'Date corrette' });
  assert.deepEqual([completata.stato, completata.esito, completata.noteEsito, completata.completataIl], ['completata', 'corretta', 'Date corrette', '2027-01-12']);
  const cambioVer = await ultima('verifiche', verCreata.id);
  assert.deepEqual([cambioVer.utente, cambioVer.operazione, cambioVer.dopo.stato, cambioVer.dopo.esito], ['Omar Operatore', 'modifica', 'completata', 'corretta']);
  const righeVer = await righeNelRegistro(omar);
  assert.deepEqual(await salvaVer(completata), completata);
  assert.equal(await righeNelRegistro(omar), righeVer);
  assert.deepEqual((await chiama('select leggi_censimento() as r')).verifiche.find((x) => x.id === verCreata.id), completata);
  ok(`una verifica nuova riceve il codice dal database (${verCreata.id}), mandata due volte resta una sola, si completa e si rilegge uguale`);
  await rifiuta('una verifica completata senza esito', 'verifiche_completata', () => salvaVer({ ...verCreata, stato: 'completata', completataIl: '2027-01-12' }));
  await rifiuta('una verifica con un motivo che non esiste', 'verifiche_motivo_fkey', () => salvaVer({ ...verApp, motivo: 'inventato' }, true));
  await rifiuta('salvare una verifica che nel database non c\'è', 'non c\'è nel database', () => salvaVer({ ...verApp, id: 'VER-8888' }));
  assert.equal(await vede('verifiche'), verPrima + 1);

  await come(ester);
  await rifiuta('salvare una manutenzione con un account non abilitato', 'non è abilitato', () => salvaMan(risolta));
  await rifiuta('salvare una verifica con un account non abilitato', 'non è abilitato', () => salvaVer(completata));
  await come(null);
  await rifiuta('salvare una manutenzione senza login', 'permission denied', () => salvaMan(risolta));
  await rifiuta('salvare una verifica senza login', 'permission denied', () => salvaVer(completata));

  console.log('\nCome l\'app salva le Impostazioni');
  const salvaImp = (dati, tolti = {}) => chiama('select salva_impostazioni($1, $2) as r', [dati, tolti]);
  // gli elenchi come li tiene l'app: i quattro delle Impostazioni più i viali
  const piatta = (r) => ({ ...r.config, viali: r.viali });
  const leggiImp = async () => piatta(await chiama('select leggi_censimento() as r'));
  const perId = (lista) => Object.fromEntries(lista.map((x) => [x.id, x]));
  const schedaDiProva = async () => (await chiama('select leggi_censimento() as r')).schede.find((x) => x.id === creata.id);
  await come(anna);
  const censPrima = await chiama('select leggi_censimento() as r');
  // un primo salvataggio mette in fila i numeri d'ordine (i controlli di prima hanno lasciato due campi allo stesso posto): gli elenchi non cambiano
  const impPrima = piatta(await salvaImp(piatta(censPrima)));
  assert.deepEqual(impPrima, piatta(censPrima));
  const righeImp = await righeNelRegistro(anna);
  assert.deepEqual(piatta(await salvaImp(impPrima)), impPrima);
  assert.equal(await righeNelRegistro(anna), righeImp);
  ok('salvare le Impostazioni senza cambiare niente restituisce gli stessi elenchi e non scrive nel registro');

  // l'amministratore aggiunge una voce per elenco, sposta un campo e rinomina un viale
  const campoNuovo = {
    id: 'prova_campo', label: 'Campo di prova', tipo: 'select', sezione: 'prova_sez', opzioni: [{ id: 'a', label: 'A', colore: '#2F6FB3' }],
    inFiltri: true, inTabella: false, inExport: true, inPopup: false, inApp: true,
  };
  const vialeVecchio = impPrima.viali.find((v) => v.cimiteroId === 'ragusa-centro' && v.nome === vialeVero);
  const sulViale = (c) => (r) => r.cimiteroId === 'ragusa-centro' && r.viale === c;
  const schedeSulViale = censPrima.schede.filter(sulViale(vialeVero)).length;
  const struttureSulViale = censPrima.strutture.filter(sulViale(vialeVero)).length;
  assert.ok(schedeSulViale > 0 && struttureSulViale > 0);
  const vialeNuovo = { id: 'v-prova', cimiteroId: 'ragusa-centro', nome: 'Viale di Prova' };
  const cambiate = {
    sezioni: [...impPrima.sezioni, { id: 'prova_sez', label: 'Sezione di prova' }],
    campi: [...impPrima.campi.slice(1), impPrima.campi[0], campoNuovo],
    categorieManutenzione: [...impPrima.categorieManutenzione, { id: 'prova_cat', label: 'Categoria di prova', colore: '#79AA4F' }],
    motiviVerifica: [{ id: 'prova_mot', label: 'Motivo di prova' }, ...impPrima.motiviVerifica],
    viali: [...impPrima.viali.map((v) => (v.id === vialeVecchio.id ? { ...v, nome: 'Viale Rinominato' } : v)), vialeNuovo],
  };
  const impDopo = piatta(await salvaImp(cambiate));
  assert.deepEqual({ ...impDopo, viali: perId(impDopo.viali) }, { ...cambiate, viali: perId([...cambiate.viali.slice(0, -1), { ...vialeNuovo, tracciato: [] }]) });
  assert.deepEqual(await leggiImp(), impDopo);
  ok('una voce nuova per elenco, un campo spostato e un viale rinominato: riletti dal database sono come li ha mandati l\'app');
  const censDopo = await chiama('select leggi_censimento() as r');
  assert.deepEqual(
    [censDopo.schede.filter(sulViale('Viale Rinominato')).length, censDopo.schede.filter(sulViale(vialeVero)).length,
      censDopo.strutture.filter(sulViale('Viale Rinominato')).length, censDopo.strutture.filter(sulViale(vialeVero)).length],
    [schedeSulViale, 0, struttureSulViale, 0]);
  assert.deepEqual(perId(impDopo.viali)[vialeVecchio.id].tracciato, vialeVecchio.tracciato);
  ok(`il viale rinominato cambia nome da solo nelle ${schedeSulViale} schede e nelle ${struttureSulViale} strutture che ci stanno; il tracciato resta`);
  const delViale = (await voci(anna, 'viali', vialeVecchio.id)).at(-1);
  assert.deepEqual([delViale.operazione, delViale.utente, delViale.prima, delViale.dopo], ['modifica', 'Anna Amministratrice', { nome: vialeVero }, { nome: 'Viale Rinominato' }]);
  const delCampo = (await voci(anna, 'campi_scheda', 'prova_campo')).at(-1);
  assert.deepEqual([delCampo.operazione, delCampo.utente], ['inserimento', 'Anna Amministratrice']);
  ok('ogni voce cambiata è nel registro con il nome dell\'amministratore');

  // un operatore usa il campo nuovo su una scheda; le Impostazioni non le tocca
  await come(omar);
  const conValore = await salva({ ...(await schedaDiProva()), campi: { ...(await schedaDiProva()).campi, prova_campo: 'a' } });
  assert.equal(conValore.campi.prova_campo, 'a');
  await rifiuta('operatore: cambiare le Impostazioni', 'solo l\'amministratore', () => salvaImp(impPrima));
  await come(ester);
  await rifiuta('cambiare le Impostazioni con un account non abilitato', 'solo l\'amministratore', () => salvaImp(impPrima));
  await come(null);
  await rifiuta('cambiare le Impostazioni senza login', 'permission denied', () => salvaImp(impPrima));

  // un amministratore che ha ancora gli elenchi vecchi salva: le voci aggiunte dal collega restano
  await come(anna);
  const daVecchi = piatta(await salvaImp(impPrima));
  assert.ok(daVecchi.campi.some((c) => c.id === 'prova_campo') && daVecchi.sezioni.some((z) => z.id === 'prova_sez'));
  assert.ok(daVecchi.categorieManutenzione.some((g) => g.id === 'prova_cat') && daVecchi.motiviVerifica.some((g) => g.id === 'prova_mot'));
  assert.ok(perId(daVecchi.viali)['v-prova']);
  assert.equal(perId(daVecchi.viali)[vialeVecchio.id].nome, vialeVero);
  assert.equal((await schedaDiProva()).campi.prova_campo, 'a');
  ok('chi salva con gli elenchi vecchi non elimina le voci aggiunte da un collega: si toglie solo ciò che si chiede di togliere');

  // quello che è usato non si elimina, e un salvataggio rifiutato non lascia niente a metà
  const senza = (chiave, id) => ({ ...daVecchi, [chiave]: daVecchi[chiave].filter((x) => x.id !== id) });
  await rifiuta('eliminare una categoria usata da una manutenzione', 'manutenzioni_categoria_fkey', () => salvaImp(senza('categorieManutenzione', 'pulizia'), { categorieManutenzione: ['pulizia'] }));
  await rifiuta('eliminare un motivo usato da una verifica', 'verifiche_motivo_fkey', () => salvaImp(senza('motiviVerifica', 'dati_incompleti'), { motiviVerifica: ['dati_incompleti'] }));
  await rifiuta('eliminare un viale dove ci sono delle schede', 'viale_id_fkey', () => salvaImp(senza('viali', vialeVecchio.id), { viali: [vialeVecchio.id] }));
  await rifiuta('eliminare una sezione che ha ancora dei campi', 'campi_scheda_sezione_id_fkey', () => salvaImp(senza('sezioni', impPrima.campi[0].sezione), { sezioni: [impPrima.campi[0].sezione] }));
  await rifiuta('un campo con un codice scritto male', 'campi_scheda_id_check', () => salvaImp({ ...daVecchi, campi: [...daVecchi.campi, { ...campoNuovo, id: 'Campo Sbagliato' }] }));
  await rifiuta('due viali con lo stesso nome nello stesso cimitero', 'viali_cimitero_id_nome_key',
    () => salvaImp({ ...daVecchi, viali: [...daVecchi.viali, { id: 'v-doppio', cimiteroId: 'ragusa-centro', nome: vialeVero }] }));
  await rifiuta('un viale mandato con il codice di un viale di un altro cimitero', 'non cambia cimitero',
    () => salvaImp({ ...daVecchi, viali: [...daVecchi.viali.filter((v) => v.id !== vialeVecchio.id), { id: vialeVecchio.id, cimiteroId: 'ragusa-ibla', nome: 'Viale Altrove' }] }));
  await rifiuta('le Impostazioni senza uno degli elenchi', 'Impostazioni incomplete', () => salvaImp({ ...daVecchi, viali: undefined }));
  // un rifiuto arrivato a metà (la categoria nuova è scritta prima del viale doppio) non lascia niente
  await rifiuta('un salvataggio con una voce buona e una sbagliata', 'viali_cimitero_id_nome_key', () => salvaImp({
    ...daVecchi,
    categorieManutenzione: [...daVecchi.categorieManutenzione, { id: 'a_meta', label: 'A metà' }],
    viali: [...daVecchi.viali, { id: 'v-doppio', cimiteroId: 'ragusa-centro', nome: vialeVero }],
  }));
  assert.deepEqual(await leggiImp(), daVecchi);
  ok('dopo i rifiuti gli elenchi sono rimasti com\'erano: tutto insieme o niente');

  // un viale nuovo arriva senza codice: glielo dà il database; lo stesso nome in un altro cimitero va bene
  const conNuovo = piatta(await salvaImp({ ...daVecchi, viali: [...daVecchi.viali, { cimiteroId: 'ragusa-ibla', nome: `  ${vialeVero}  ` }] }));
  const natiOra = conNuovo.viali.filter((v) => !daVecchi.viali.some((x) => x.id === v.id));
  assert.equal(natiOra.length, 1);
  assert.deepEqual([natiOra[0].cimiteroId, natiOra[0].nome, natiOra[0].tracciato], ['ragusa-ibla', vialeVero, []]);
  assert.match(natiOra[0].id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(piatta(await salvaImp(daVecchi, { viali: [natiOra[0].id] })), daVecchi);
  ok('un viale nuovo mandato senza codice lo riceve dal database; tolto, gli elenchi tornano com\'erano');

  // eliminare davvero: il campo sparisce anche dalla scheda che lo usava, e si torna agli elenchi di partenza
  const pulite = piatta(await salvaImp(impPrima, { campi: ['prova_campo', 'mai_esistito'], sezioni: ['prova_sez'], categorieManutenzione: ['prova_cat'], motiviVerifica: ['prova_mot'], viali: ['v-prova'] }));
  assert.deepEqual(pulite, impPrima);
  const senzaValore = await schedaDiProva();
  assert.ok(!('prova_campo' in senzaValore.campi));
  assert.deepEqual(senzaValore.campi, senzaDoc.campi);
  const dellaScheda2 = (await voci(anna, 'schede', creata.id)).at(-1);
  assert.deepEqual([dellaScheda2.operazione, dellaScheda2.utente], ['modifica', 'Anna Amministratrice']);
  assert.deepEqual(await leggiImp(), impPrima);
  ok('eliminare un campo lo toglie anche dalla scheda che lo usava (e resta scritto nel registro); gli elenchi tornano quelli di partenza');

  // si rimette a posto: i defunti di prova se ne vanno con un salvataggio
  await come(omar);
  await salva({ ...senzaDoc, defunti: [] });
  await come(undefined);
  assert.equal(await conta('schede'), schedePrima + 3);

  console.log('\nCome l\'app crea una struttura');
  const creaStr = (dati, nuove, chiave = null) => chiama('select crea_struttura($1, $2, $3) as r', [JSON.stringify(dati), JSON.stringify(nuove), chiave]);
  /** Quante righe ha una tabella: le conta il database stesso; poi si torna a lavorare come "chi". */
  const quante = async (chi, t) => {
    await come(undefined);
    const n = await conta(t);
    await come(chi);
    return n;
  };
  const tipoDellaStruttura = demo.schede.find((x) => x.strutturaId).tipologia;
  const tipoDelPosto = demo.schede.find((x) => x.posizione).tipologia;
  // una struttura come la manda l'app appena creata: codici provvisori, la sua scheda e una scheda per ogni posto
  const strutturaApp = (sid, primo, righe = 2, colonne = 3, altro = {}) => {
    const provvisorio = (n) => `CIM-RAG-${String(primo + n).padStart(6, '0')}`;
    const comune = {
      cimiteroId: 'ragusa-centro', stato: 'libero', lat: 36.9342, lng: 14.7183, viale: vialeVero, quadranteId: quadranteVero, defunti: [], campi: {},
      rilevatoDa: 'ufficio', rilevatoIl: '2026-12-27T09:00', aggiornatoIl: '2026-12-27T09:00', ...altro,
    };
    const voce = (azione) => [{ data: '2026-12-27T09:00', utente: 'Un altro nome', azione }];
    const sua = { ...comune, id: provvisorio(0), tipologia: tipoDellaStruttura, nomeManufatto: 'Colombario di prova', strutturaId: sid, storico: voce(`Struttura creata con ${righe * colonne} posti`) };
    const posti = [];
    for (let fila = 1; fila <= righe; fila++) {
      for (let colonna = 1; colonna <= colonne; colonna++) {
        posti.push({ ...comune, id: provvisorio(posti.length + 1), tipologia: tipoDelPosto, posizione: { strutturaId: sid, faccia: 0, fila, colonna }, storico: voce('Posto generato con la struttura') });
      }
    }
    const dati = {
      id: sid, cimiteroId: 'ragusa-centro', tipo: 'colombaio', nome: 'Colombario di prova', schedaId: sua.id, lat: comune.lat, lng: comune.lng, angolo: 0,
      lunghezzaM: 4, larghezzaM: 1.2, impronta: [[36.93419, 14.71828], [36.93419, 14.71832], [36.93421, 14.71832], [36.93421, 14.71828]],
      facce: [{ nome: 'Fronte', righe, colonne }], viale: comune.viale, quadranteId: comune.quadranteId ?? '',
    };
    return { dati, nuove: [sua, ...posti] };
  };
  const numero = (x) => Number(x.id.slice(-6));
  const dellaStruttura = (sid) => (x) => x.strutturaId === sid || x.posizione?.strutturaId === sid;

  // un operatore crea un colombario con sei posti
  await come(omar);
  const chiaveStr = '11111111-2222-4333-8444-555555555555';
  const app1 = strutturaApp('STR-prova-1', 900000);
  const str1 = await creaStr(app1.dati, app1.nuove, chiaveStr);
  const sua1 = str1.schede.find((x) => x.strutturaId === 'STR-prova-1');
  const posti1 = str1.schede.filter((x) => x.posizione);
  assert.deepEqual({ ...str1.struttura, schedaId: '' }, { ...app1.dati, schedaId: '' });
  assert.match(str1.struttura.schedaId, /^CIM-RAG-\d{6}$/);
  assert.equal(sua1.id, str1.struttura.schedaId);
  assert.deepEqual([str1.schede.length, posti1.length], [7, 6]);
  assert.ok(!str1.schede.some((x) => app1.nuove.some((y) => y.id === x.id)));
  const perPosto = new Map(posti1.map((x) => [`${x.posizione.fila}:${x.posizione.colonna}`, x]));
  assert.deepEqual(app1.nuove.slice(1).map((x) => numero(perPosto.get(`${x.posizione.fila}:${x.posizione.colonna}`))), [1, 2, 3, 4, 5, 6].map((n) => numero(sua1) + n));
  ok('una struttura nuova nasce con la sua scheda e le schede dei posti; i codici li dà il database, nell\'ordine in cui le schede sono arrivate');
  assert.ok(posti1.every((x) => x.posizione.strutturaId === 'STR-prova-1' && x.posizione.faccia === 0 && x.tipologia === tipoDelPosto
    && x.rilevatoDa === idOmar && x.storico.length === 1 && x.storico[0].utente === 'Omar Operatore' && x.storico[0].azione === 'Posto generato con la struttura'));
  assert.deepEqual([sua1.nomeManufatto, sua1.tipologia, sua1.rilevatoDa, sua1.storico[0].utente, sua1.viale, sua1.quadranteId, 'posizione' in sua1],
    ['Colombario di prova', tipoDellaStruttura, idOmar, 'Omar Operatore', vialeVero, quadranteVero, false]);
  const letto1 = await chiama('select leggi_censimento() as r');
  assert.deepEqual(letto1.strutture.find((x) => x.id === 'STR-prova-1'), str1.struttura);
  assert.deepEqual(ordinati(letto1.schede.filter(dellaStruttura('STR-prova-1'))), ordinati(str1.schede));
  const delColombario = (await voci(omar, 'strutture', 'STR-prova-1')).at(-1);
  assert.deepEqual([delColombario.operazione, delColombario.utente], ['inserimento', 'Omar Operatore']);
  const delPosto = (await voci(omar, 'schede', posti1[0].id)).at(-1);
  assert.deepEqual([delPosto.operazione, delPosto.utente], ['inserimento', 'Omar Operatore']);
  ok('riletta dal database è come l\'ha restituita il salvataggio; firma e nome sono di chi ha fatto il login, e tutto è nel registro');

  // lo stesso salvataggio ripetuto, come quando la risposta si perde per strada
  const contiStr = async () => [await quante(omar, 'strutture'), await quante(omar, 'schede'), await righeNelRegistro(omar)];
  const primaDelBis = await contiStr();
  assert.deepEqual(await creaStr(app1.dati, app1.nuove, chiaveStr), str1);
  assert.deepEqual(await contiStr(), primaDelBis);
  ok('lo stesso salvataggio ripetuto restituisce la stessa struttura e non crea niente');

  // due persone creano insieme una struttura con lo stesso codice provvisorio; la seconda non ha viale né quadrante
  const app2 = strutturaApp('STR-prova-1', 900000, 1, 2, { viale: '', quadranteId: null });
  const str2 = await creaStr(app2.dati, app2.nuove, '11111111-2222-4333-8444-666666666666');
  assert.notEqual(str2.struttura.id, 'STR-prova-1');
  assert.deepEqual([str2.struttura.viale, str2.struttura.quadranteId, str2.schede.length], ['', '', 3]);
  assert.equal(str2.schede.find((x) => !x.posizione).strutturaId, str2.struttura.id);
  assert.ok(str2.schede.filter((x) => x.posizione).every((x) => x.posizione.strutturaId === str2.struttura.id));
  assert.deepEqual(await contiStr().then((c) => c.slice(0, 2)), [primaDelBis[0] + 1, primaDelBis[1] + 3]);
  assert.deepEqual(ordinati((await chiama('select leggi_censimento() as r')).schede.filter(dellaStruttura('STR-prova-1'))), ordinati(str1.schede));
  ok('un codice già preso da un\'altra struttura: la seconda ne riceve uno nuovo e la prima non viene toccata; senza viale e senza quadrante si salva lo stesso');

  const primaDeiRifiutiStr = await contiStr();
  const app3 = strutturaApp('STR-prova-3', 910000);
  const conLaTerza = (cambia) => app3.nuove.map((x, i) => (i === 2 ? cambia(x) : x));
  await rifiuta('una struttura senza la sua scheda', 'manca la sua scheda', () => creaStr(app3.dati, app3.nuove.slice(1)));
  for (const [dove, fuori] of [['una fila che non c\'è', { fila: 3 }], ['una colonna che non c\'è', { colonna: 4 }], ['una parete che non c\'è', { faccia: 1 }], ['la fila zero', { fila: 0 }]]) {
    await rifiuta(`un posto fuori dalle pareti: ${dove}`, 'fuori dalle pareti', () => creaStr(app3.dati, conLaTerza((x) => ({ ...x, posizione: { ...x.posizione, ...fuori } }))));
  }
  await rifiuta('due schede sullo stesso posto', 'schede_posto_unico', () => creaStr(app3.dati, conLaTerza((x) => ({ ...x, posizione: app3.nuove[1].posizione }))));
  await rifiuta('una scheda di un altro cimitero dentro la struttura', 'nel suo cimitero', () => creaStr(app3.dati, conLaTerza((x) => ({ ...x, cimiteroId: 'ragusa-ibla' }))));
  await rifiuta('una struttura in un quadrante che non c\'è', 'strutture_quadrante_id_fkey', () => creaStr({ ...app3.dati, quadranteId: 'q-non-esiste' }, app3.nuove));
  await rifiuta('una struttura di un tipo che non esiste', 'strutture_tipo_check', () => creaStr({ ...app3.dati, tipo: 'piramide' }, app3.nuove));
  assert.deepEqual(await contiStr(), primaDeiRifiutiStr);
  ok('dopo i rifiuti non è rimasto niente a metà: né la struttura, né le sue schede, né una riga nel registro');
  await come(ester);
  await rifiuta('creare una struttura con un account non abilitato', 'non è abilitato', () => creaStr(app3.dati, app3.nuove));
  await come(null);
  await rifiuta('creare una struttura senza login', 'permission denied', () => creaStr(app3.dati, app3.nuove));

  console.log('\nCome l\'app salva i quadranti');
  const salvaQuadTutto = (dati, tolti = [], spostate = {}) =>
    chiama('select salva_quadranti($1, $2, $3) as r', [JSON.stringify(dati), JSON.stringify(tolti), JSON.stringify(spostate)]);
  const salvaQuad = (...a) => salvaQuadTutto(...a).then((r) => r.quadranti);
  const dataDi = (c, ids) => Object.fromEntries(c.schede.filter((x) => ids.includes(x.id)).map((x) => [x.id, x.aggiornatoIl]));
  const leggiTutto = () => chiama('select leggi_censimento() as r');
  const quadranteDi = (c) => Object.fromEntries(c.schede.map((x) => [x.id, x.quadranteId ?? null]));
  await come(anna);
  const censQ = await leggiTutto();
  const quadPrima = censQ.quadranti;
  const regQ = await righeNelRegistro(anna);
  assert.deepEqual(await salvaQuad(quadPrima), quadPrima);
  assert.deepEqual(await salvaQuadTutto([]), { quadranti: quadPrima, schede: {} });
  assert.equal(await righeNelRegistro(anna), regQ);
  ok('salvare i quadranti senza cambiare niente restituisce gli stessi quadranti e non scrive nel registro');

  // un quadrante nuovo che prende tre schede di un altro, e un quadrante che cambia nome e stato
  const inG = censQ.schede.filter((x) => x.quadranteId === 'q-G').map((x) => x.id);
  const nuovoQ = {
    id: 'q-prova', cimiteroId: 'ragusa-centro', codice: 'Z', nome: 'Quadrante Z · di prova', colore: '#2F6FB3',
    poligono: [[36.93, 14.71], [36.93, 14.72], [36.94, 14.72]], operatoreId: idOmar, stato: 'da_avviare', stimaManufatti: 3,
  };
  const gCambiato = { ...quadPrima.find((q) => q.id === 'q-G'), nome: 'Quadrante G · rinominato', stato: 'completato' };
  const spostate1 = Object.fromEntries(inG.slice(0, 3).map((id) => [id, 'q-prova']));
  const esitoQ = await salvaQuadTutto([nuovoQ, gCambiato], [], spostate1);
  const quadDopo = esitoQ.quadranti;
  assert.deepEqual(perId(quadDopo), perId([...quadPrima.filter((q) => q.id !== 'q-G'), gCambiato, nuovoQ]));
  const censQ2 = await leggiTutto();
  assert.deepEqual(censQ2.quadranti, quadDopo);
  assert.deepEqual(quadranteDi(censQ2), { ...quadranteDi(censQ), ...spostate1 });
  ok('un quadrante nuovo con tre schede e un quadrante rinominato: riletti dal database sono come li ha mandati l\'app, e le altre schede non si sono mosse');
  assert.equal(await righeNelRegistro(anna), regQ + 5);
  const dellaSpostata = (await voci(anna, 'schede', inG[0])).at(-1);
  assert.deepEqual([dellaSpostata.operazione, dellaSpostata.utente, dellaSpostata.prima, dellaSpostata.dopo],
    ['modifica', 'Anna Amministratrice', { quadrante_id: 'q-G' }, { quadrante_id: 'q-prova' }]);
  const delNuovo = (await voci(anna, 'quadranti', 'q-prova')).at(-1);
  assert.deepEqual([delNuovo.operazione, delNuovo.utente], ['inserimento', 'Anna Amministratrice']);
  ok('nel registro cinque righe, una per ogni riga cambiata davvero, con il nome dell\'amministratore');

  // eliminare un quadrante. Delle sue schede: due passano a un quadrante che c'è già, una a un quadrante nuovo
  // che ne riprende la sigla, le altre restano senza quadrante. Le sue strutture restano senza quadrante.
  const inB = censQ2.schede.filter((x) => x.quadranteId === 'q-B').map((x) => x.id);
  const struttureInB = censQ2.strutture.filter((x) => x.quadranteId === 'q-B').map((x) => x.id);
  assert.ok(inB.length > 3 && struttureInB.length > 0);
  const bRidisegnato = { ...nuovoQ, id: 'q-prova-b', codice: 'B', nome: 'Quadrante B · ridisegnato' };
  const spostate2 = { [inB[0]]: 'q-prova', [inB[1]]: 'q-prova', [inB[2]]: 'q-prova-b' };
  const esitoQ2 = await salvaQuadTutto([bRidisegnato], ['q-B'], spostate2);
  const quadDopo2 = esitoQ2.quadranti;
  assert.deepEqual(perId(quadDopo2), perId([...quadDopo.filter((q) => q.id !== 'q-B'), bRidisegnato]));
  const censQ3 = await leggiTutto();
  assert.deepEqual(quadranteDi(censQ3), { ...quadranteDi(censQ2), ...Object.fromEntries(inB.map((id) => [id, null])), ...spostate2 });
  assert.ok(censQ3.strutture.filter((x) => struttureInB.includes(x.id)).every((x) => x.quadranteId === ''));
  assert.deepEqual(censQ3.strutture.filter((x) => !struttureInB.includes(x.id)), censQ2.strutture.filter((x) => !struttureInB.includes(x.id)));
  const delTolto = (await voci(anna, 'quadranti', 'q-B')).at(-1);
  assert.deepEqual([delTolto.operazione, delTolto.utente], ['eliminazione', 'Anna Amministratrice']);
  ok(`un quadrante eliminato: le sue ${inB.length} schede passano dove dice l'app oppure restano senza quadrante, le sue ${struttureInB.length} strutture restano senza quadrante, e la sigla si può riusare subito`);
  // il database dà alle schede spostate la data di adesso: la dice all'app, che così resta uguale al database
  assert.deepEqual(esitoQ.schede, dataDi(censQ2, inG.slice(0, 3)));
  assert.ok(inG.slice(0, 3).every((id) => esitoQ.schede[id] !== dataDi(censQ, [id])[id]));
  assert.deepEqual(esitoQ2.schede, dataDi(censQ3, inB));
  assert.deepEqual(dataDi(censQ3, inG.slice(3)), dataDi(censQ, inG.slice(3)));
  ok('il database dice all\'app la data di ultima modifica delle schede che ha spostato, e solo di quelle');

  await rifiuta('due quadranti con la stessa sigla nello stesso cimitero', 'quadranti_cimitero_id_codice_key', () => salvaQuad([{ ...nuovoQ, id: 'q-doppio', codice: 'A' }]));
  await rifiuta('un quadrante mandato con il codice di un quadrante di un altro cimitero', 'non cambia cimitero', () => salvaQuad([{ ...nuovoQ, cimiteroId: 'ragusa-ibla' }]));
  await rifiuta('una scheda messa in un quadrante di un altro cimitero', 'del suo cimitero',
    () => salvaQuad([{ ...nuovoQ, id: 'q-ibla', cimiteroId: 'ragusa-ibla', codice: 'A' }], [], { [inG[5]]: 'q-ibla' }));
  await rifiuta('una scheda messa in un quadrante che non c\'è', 'schede_quadrante_id_fkey', () => salvaQuad([], [], { [inG[5]]: 'q-non-esiste' }));
  await rifiuta('un salvataggio con un quadrante buono e uno sbagliato', 'quadranti_stato_check',
    () => salvaQuad([{ ...nuovoQ, id: 'q-buono', codice: 'Y' }, { ...nuovoQ, id: 'q-sbagliato', codice: 'X', stato: 'finito' }]));
  await rifiuta('quadranti senza elenco', 'Quadranti incompleti', () => salvaQuad({}));
  const censQ4 = await leggiTutto();
  assert.deepEqual([censQ4.quadranti, quadranteDi(censQ4)], [quadDopo2, quadranteDi(censQ3)]);
  ok('dopo i rifiuti quadranti e schede sono come prima: di un salvataggio rifiutato non resta niente');
  await come(omar);
  await rifiuta('salvare i quadranti da operatore', 'solo l\'amministratore', () => salvaQuad([gCambiato]));
  await come(ester);
  await rifiuta('salvare i quadranti con un account non abilitato', 'solo l\'amministratore', () => salvaQuad([gCambiato]));
  await come(null);
  await rifiuta('salvare i quadranti senza login', 'permission denied', () => salvaQuad([gCambiato]));

  console.log('\nCome l\'app salva le persone');
  const salvaUt = (dati) => chiama('select salva_utente($1) as r', [JSON.stringify(dati)]);
  const persone = async () => (await leggiTutto()).operatori;
  /** Il rifiuto deve dire all'app anche il perché, con la sua sigla. */
  const rifiutaCon = async (testo, sigla, azione) => {
    let errore = null;
    try {
      await azione();
    } catch (e) {
      errore = e;
    }
    assert.ok(errore, `Doveva essere rifiutato: ${testo}`);
    assert.equal(errore.hint, sigla, `${testo}: rifiutato per un altro motivo (${errore.message})`);
    ok(`rifiutato: ${testo}`);
  };
  await come(anna);
  const personePrima = await persone();
  const regU = await righeNelRegistro(anna);
  const annaApp = personePrima.find((p) => p.id === idAnna);
  const omarApp = personePrima.find((p) => p.id === idOmar);
  assert.deepEqual([annaApp.ruolo, annaApp.account, omarApp.ruolo, omarApp.account], ['Amministratore', true, 'Operatore', true]);
  assert.ok(personePrima.some((p) => p.account === false));
  ok('di ogni persona l\'app sa se ha già un account con cui entrare');
  for (const p of personePrima) assert.deepEqual(await salvaUt(p), p);
  assert.equal(await righeNelRegistro(anna), regU);
  ok(`salvare le ${personePrima.length} persone senza cambiare niente le restituisce uguali e non scrive nel registro`);

  // una persona nuova: l'id lo sceglie l'app
  const lia = { id: '6f1c2b1e-0c0a-4a55-9d53-0b7f1c2d3e4f', nome: '  Lia Nuova ', ruolo: 'Operatore', telefono: ' 0932 000000 ', email: ' Lia@Esempio.it ', colore: '#8E5BB5', attivo: true };
  const liaAttesa = { ...lia, nome: 'Lia Nuova', telefono: '0932 000000', email: 'Lia@Esempio.it', account: false };
  assert.deepEqual(await salvaUt(lia), liaAttesa);
  const personeDopo = await persone();
  assert.deepEqual(personeDopo.at(-1), liaAttesa);
  assert.deepEqual(personeDopo.slice(0, -1), personePrima);
  ok('una persona nuova entra con l\'id scelto dall\'app, senza spazi attorno a nome, email e telefono; le altre non cambiano');
  assert.deepEqual(await salvaUt(lia), liaAttesa);
  assert.equal((await persone()).length, personePrima.length + 1);
  assert.equal(await righeNelRegistro(anna), regU + 1);
  const dellaNuova = (await voci(anna, 'utenti', lia.id)).at(-1);
  assert.deepEqual([dellaNuova.operazione, dellaNuova.utente, dellaNuova.dopo.nome], ['inserimento', 'Anna Amministratrice', 'Lia Nuova']);
  ok('rimandare la stessa persona (risposta persa) non crea un doppione; nel registro una riga sola, a nome dell\'amministratore');

  // la persona non ha ancora un account: quando lo avrà, con quella email, si collega da solo
  await come(undefined);
  const accountLia = await account('lia@esempio.it');
  await come(accountLia);
  assert.equal(await vede('schede'), await conta('schede'));
  await rifiuta('la persona nuova, operatore, che aggiunge un\'altra persona', 'solo l\'amministratore', () => salvaUt({ ...lia, id: '11111111-2222-4333-8444-555555555555', email: 'altra@esempio.it' }));
  await come(anna);
  assert.equal((await persone()).find((p) => p.id === lia.id).account, true);
  ok('quando la persona nuova ha un account con quella email entra da operatore e legge i dati, senza altri passaggi');

  // cambiare una persona: nome, telefono tolto, colore, ruolo
  const liaCambiata = { ...liaAttesa, account: true, nome: 'Lia Nuova Rossi', telefono: '', colore: '#1E8C8C', ruolo: 'Amministratore' };
  assert.deepEqual(await salvaUt(liaCambiata), liaCambiata);
  const dellaCambiata = (await voci(anna, 'utenti', lia.id)).at(-1);
  assert.deepEqual([dellaCambiata.operazione, dellaCambiata.utente, dellaCambiata.prima, dellaCambiata.dopo], ['modifica', 'Anna Amministratrice',
    { nome: 'Lia Nuova', telefono: '0932 000000', colore: '#8E5BB5', ruolo: 'operatore' },
    { nome: 'Lia Nuova Rossi', telefono: null, colore: '#1E8C8C', ruolo: 'amministratore' }]);
  await come(accountLia);
  assert.equal(await chiama('select privato.amministratore() as r'), true);
  await come(anna);
  ok('una persona cambiata torna come l\'ha mandata l\'app; nel registro solo ciò che è cambiato; il ruolo nuovo vale subito');

  // disattivare: la persona resta nell'elenco ma non legge più niente
  assert.deepEqual(await salvaUt({ ...liaCambiata, attivo: false }), { ...liaCambiata, attivo: false });
  await come(accountLia);
  assert.equal(await vede('schede'), 0);
  await come(anna);
  assert.equal((await persone()).find((p) => p.id === lia.id).attivo, false);
  ok('una persona disattivata resta nell\'elenco e non legge più niente');

  // una persona che l'account ce l'ha già quando viene aggiunta
  await come(undefined);
  await account('pino@esempio.it');
  await come(anna);
  const pino = { id: '0b0e4c0a-7a4e-4f0e-8a44-5c1d2e3f4a5b', nome: 'Pino Pronto', ruolo: 'Operatore', telefono: '', email: 'PINO@esempio.it', colore: '#0A2F55', attivo: true };
  assert.deepEqual(await salvaUt(pino), { ...pino, account: true });
  ok('una persona aggiunta con l\'email di un account che c\'è già risulta subito collegata');

  // finché non c'è l'account, l'email si può correggere
  const rita = { id: '3c9d8e7f-6a5b-4c3d-9e2f-1a0b9c8d7e6f', nome: 'Rita Refuso', ruolo: 'Operatore', telefono: '', email: 'rita@esmpio.it', colore: '#C0487A', attivo: true };
  assert.deepEqual(await salvaUt(rita), { ...rita, account: false });
  assert.deepEqual(await salvaUt({ ...rita, email: 'rita@esempio.it' }), { ...rita, email: 'rita@esempio.it', account: false });
  ok('finché una persona non ha l\'account, la sua email si può correggere');

  // l'amministratore cambia anche se stesso, in ciò che non lo chiude fuori
  const annaCambiata = { ...annaApp, telefono: '0932 111111', colore: '#E07B22' };
  assert.deepEqual(await salvaUt(annaCambiata), annaCambiata);
  ok('l\'amministratore cambia il proprio telefono e il proprio colore');

  const personeBuone = await persone();
  const regBuono = await righeNelRegistro(anna);
  const ritaBuona = personeBuone.find((p) => p.id === rita.id);
  await rifiuta('una persona nuova con l\'email di un\'altra', 'utenti_email_unica', () => salvaUt({ ...rita, id: '22222222-3333-4444-8555-666666666666', email: 'OMAR@esempio.it' }));
  await rifiuta('una persona cambiata con l\'email di un\'altra', 'utenti_email_unica', () => salvaUt({ ...ritaBuona, email: 'omar@esempio.it' }));
  await rifiutaCon('cambiare l\'email a chi ha già l\'account', 'email_con_account', () => salvaUt({ ...omarApp, email: 'omar.nuovo@esempio.it' }));
  await rifiutaCon('un amministratore che si disattiva da solo', 'se_stesso', () => salvaUt({ ...annaCambiata, attivo: false }));
  await rifiutaCon('un amministratore che si toglie il ruolo da solo', 'se_stesso', () => salvaUt({ ...annaCambiata, ruolo: 'Operatore' }));
  for (const [cosa, sbagliata] of [
    ['senza nome', { ...ritaBuona, nome: '  ' }],
    ['senza email', { ...ritaBuona, email: '' }],
    ['con un\'email che non è un\'email', { ...ritaBuona, email: 'rita esempio.it' }],
    ['con un\'email con due chiocciole', { ...ritaBuona, email: 'rita@esempio@it' }],
    ['con un id che non è quello di una persona', { ...ritaBuona, id: 'op-abc123' }],
    ['con un ruolo che non esiste', { ...ritaBuona, ruolo: 'Capo' }],
    ['senza dire se è attiva', { ...ritaBuona, attivo: undefined }],
    ['che non è una persona', [ritaBuona]],
  ]) await rifiuta(`una persona ${cosa}`, 'Persona incompleta', () => salvaUt(sbagliata));
  await rifiuta('amministratore: scrivere a mano l\'account di una persona nuova', 'permission denied',
    () => db.query('insert into utenti (id, nome, email, account_id) values ($1, $2, $3, $4)', ['33333333-4444-4555-8666-777777777777', 'Finta', 'finta@esempio.it', accountLia]));
  assert.deepEqual(await persone(), personeBuone);
  assert.equal(await righeNelRegistro(anna), regBuono);
  ok('dopo i rifiuti le persone sono come prima e nel registro non c\'è niente di nuovo');
  await come(omar);
  await rifiuta('salvare una persona da operatore', 'solo l\'amministratore', () => salvaUt(rita));
  await come(ester);
  await rifiuta('salvare una persona con un account non abilitato', 'solo l\'amministratore', () => salvaUt(rita));
  await come(null);
  await rifiuta('salvare una persona senza login', 'permission denied', () => salvaUt(rita));

  console.log('\nCome l\'app legge il registro');
  const leggiReg = (primaDi = null, quante = null) => chiama('select leggi_registro($1, $2) as r', [primaDi, quante]);
  // l'orologio del database di prova va a millisecondi: due salvataggi nello stesso millisecondo sarebbero un'azione sola
  const pausa = () => new Promise((fatto) => setTimeout(fatto, 5));
  const tuttoIlRegistro = async (aPagine) => {
    const lette = [];
    let cursore = null;
    for (;;) {
      const pagina = await leggiReg(cursore, aPagine);
      assert.ok(pagina.azioni.length <= aPagine);
      // ogni pagina è più vecchia di quella prima: niente righe ripetute, niente giri a vuoto
      assert.ok(cursore === null || pagina.azioni.every((a) => a.id < cursore), 'Una pagina del registro ripete azioni già lette');
      lette.push(...pagina.azioni);
      if (!pagina.altre) return lette;
      assert.equal(pagina.azioni.length, aPagine);
      cursore = pagina.azioni.at(-1).id;
    }
  };
  const ultimaAzione = async () => (await leggiReg(null, 1)).azioni[0];
  const senzaRiga = (v) => ({ ...v, riga: undefined });
  await come(anna);
  const regLettura = await righeNelRegistro(anna);
  const tutte = await tuttoIlRegistro(200);
  assert.ok(tutte.every((a, i) => i === 0 || a.id < tutte[i - 1].id));
  assert.ok(tutte.every((a) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(a.quando) && a.utente && a.voci.length > 0));
  assert.ok(tutte.every((a) => a.voci.reduce((n, v) => n + v.quante, 0) === a.righe));
  assert.ok(tutte.every((a) => a.voci.every((v) => v.quante === 1 || (v.riga === undefined && v.nome === undefined))));
  assert.equal(tutte.reduce((n, a) => n + a.righe, 0), regLettura);
  ok(`il registro si legge tutto, dalla più recente: ${tutte.length} azioni per ${regLettura} righe, nessuna riga persa e nessuna contata due volte`);
  await come(undefined);
  const perTipoVero = (await db.query("select coalesce(tabella, '') || '/' || operazione as k, count(*)::int as n from registro_modifiche group by 1 order by 1")).rows.map((r) => [r.k, r.n]);
  await come(anna);
  const perTipo = new Map();
  for (const a of tutte) for (const v of a.voci) perTipo.set(`${v.tabella ?? ''}/${v.operazione}`, (perTipo.get(`${v.tabella ?? ''}/${v.operazione}`) ?? 0) + v.quante);
  assert.deepEqual([...perTipo].sort((a, b) => a[0].localeCompare(b[0])), [...perTipoVero].sort((a, b) => a[0].localeCompare(b[0])));
  ok('per ogni tabella e tipo di modifica le voci contano le stesse righe che ci sono nel registro');
  assert.deepEqual(await tuttoIlRegistro(7), tutte);
  assert.equal((await leggiReg()).azioni.length, Math.min(50, tutte.length));
  assert.equal((await leggiReg(null, 0)).azioni.length, 1);
  assert.equal((await leggiReg(null, 5000)).azioni.length, Math.min(200, tutte.length));
  assert.deepEqual(await leggiReg(tutte.at(-1).id), { azioni: [], altre: false });
  ok('a pagine di 7 si legge lo stesso registro; senza dire quante ne arrivano 50, mai più di 200; dopo l\'ultima non c\'è altro');
  const caricamento = tutte.filter((a) => a.utente === UFFICIO).sort((a, b) => b.righe - a.righe)[0];
  const schedeCaricate = caricamento.voci.find((v) => v.tabella === 'schede' && v.operazione === 'inserimento');
  assert.ok(caricamento.righe > 100 && schedeCaricate.quante > 1);
  assert.deepEqual([schedeCaricate.riga, schedeCaricate.nome, schedeCaricate.scheda], [undefined, undefined, undefined]);
  const partenzaRegistro = tutte.at(-1);
  assert.equal(partenzaRegistro.utente, 'Sistema');
  assert.ok(partenzaRegistro.voci.some((v) => v.operazione === 'nota' && v.quante === 1 && v.descrizione.startsWith('Registro automatico acceso')));
  ok(`un caricamento di ${caricamento.righe} righe è un'azione sola, con le righe contate per tabella; la più vecchia è l'accensione del registro`);

  // una scheda nuova con un defunto: un'azione sola
  const { fotoId: _fotoLocale, ...schedaDallApp } = dallApp;
  await pausa();
  const perRegistro = await salva({ ...schedaDallApp, id: 'CIM-RAG-999997', note: 'Per il registro', defunti: [{ nome: 'Rita', cognome: 'Registro', sesso: 'F' }], storico: [] }, true);
  const azNuova = await ultimaAzione();
  assert.deepEqual([azNuova.utente, azNuova.righe, azNuova.id > tutte[0].id], ['Anna Amministratrice', 2, true]);
  assert.deepEqual(azNuova.voci.map(senzaRiga), [
    { tabella: 'schede', operazione: 'inserimento', quante: 1, riga: undefined, scheda: perRegistro.id },
    { tabella: 'defunti', operazione: 'inserimento', quante: 1, riga: undefined, nome: 'Rita Registro', scheda: perRegistro.id },
  ]);
  assert.equal(azNuova.voci[0].riga, perRegistro.id);
  ok('una scheda nuova con il suo defunto è un\'azione sola: la scheda con il suo codice, il defunto con nome e cognome');

  // una modifica: la nota della scheda e il cognome del defunto
  await pausa();
  const perRegistro2 = await salva({ ...perRegistro, note: 'Cambiata', defunti: [{ ...perRegistro.defunti[0], cognome: 'Corretta' }] });
  const azModifica = await ultimaAzione();
  assert.equal(azModifica.righe, 2);
  assert.deepEqual(azModifica.voci.map(senzaRiga), [
    { tabella: 'schede', operazione: 'modifica', quante: 1, riga: undefined, scheda: perRegistro.id, campi: ['note'] },
    { tabella: 'defunti', operazione: 'modifica', quante: 1, riga: undefined, nome: 'Rita Corretta', scheda: perRegistro.id, campi: ['cognome'] },
  ]);
  ok('di una modifica il registro dice i campi cambiati; il defunto ha il nome di dopo la correzione e la sua scheda, anche se la riga non la nomina');

  // solo un defunto in più: la scheda non cambia, ma la voce dice di quale scheda è
  await pausa();
  const perRegistro3 = await salva({ ...perRegistro2, defunti: [...perRegistro2.defunti, { nome: 'Remo', cognome: 'Aggiunto', sesso: 'M' }] });
  const azDefunto = await ultimaAzione();
  assert.deepEqual(azDefunto.voci.map(senzaRiga), [{ tabella: 'defunti', operazione: 'inserimento', quante: 1, riga: undefined, nome: 'Remo Aggiunto', scheda: perRegistro.id }]);
  await pausa();
  await salva({ ...perRegistro3, defunti: [perRegistro3.defunti[0]] });
  const azTolto = await ultimaAzione();
  assert.deepEqual(azTolto.voci.map(senzaRiga), [{ tabella: 'defunti', operazione: 'eliminazione', quante: 1, riga: undefined, nome: 'Remo Aggiunto', scheda: perRegistro.id }]);
  await pausa();
  await salva({ ...perRegistro3, defunti: [] });
  assert.deepEqual((await ultimaAzione()).voci.map(senzaRiga), [{ tabella: 'defunti', operazione: 'eliminazione', quante: 1, riga: undefined, nome: 'Rita Corretta', scheda: perRegistro.id }]);
  ok('un defunto aggiunto o tolto senza toccare la scheda dice comunque a quale scheda appartiene, con il nome che aveva quando è stato tolto');

  // una segnalazione sulla scheda
  await pausa();
  const manRegistro = await salvaMan({ id: 'MAN-2026-9997', schedaId: perRegistro.id, cimiteroId: 'ragusa-centro', categoria: 'pulizia', priorita: 'media', stato: 'aperta', descrizione: 'Per il registro', segnalataDa: 'ufficio', segnalataIl: '2026-12-27' }, true);
  const azMan = await ultimaAzione();
  assert.deepEqual(azMan.voci.find((v) => v.tabella === 'manutenzioni'), { tabella: 'manutenzioni', operazione: 'inserimento', quante: 1, riga: manRegistro.id, scheda: perRegistro.id });
  ok('una segnalazione compare con il suo codice e la scheda a cui si riferisce');

  // una persona: il nome è quello che aveva in quel momento
  const remo = { id: '7a1c2b1e-0c0a-4a55-9d53-0b7f1c2d3e50', nome: 'Remo Registro', ruolo: 'Operatore', telefono: '', email: 'remo@esempio.it', colore: '#2F6FB3', attivo: true };
  await pausa();
  await salvaUt(remo);
  assert.deepEqual((await ultimaAzione()).voci, [{ tabella: 'utenti', operazione: 'inserimento', quante: 1, riga: remo.id, nome: 'Remo Registro' }]);
  await pausa();
  await salvaUt({ ...remo, telefono: '0932 222222' });
  const azTelefono = await ultimaAzione();
  assert.deepEqual(azTelefono.voci, [{ tabella: 'utenti', operazione: 'modifica', quante: 1, riga: remo.id, nome: 'Remo Registro', campi: ['telefono'] }]);
  await pausa();
  await salvaUt({ ...remo, nome: 'Remo Rinominato', telefono: '0932 222222', ruolo: 'Amministratore' });
  assert.deepEqual((await ultimaAzione()).voci, [{ tabella: 'utenti', operazione: 'modifica', quante: 1, riga: remo.id, nome: 'Remo Rinominato', campi: ['nome', 'ruolo'] }]);
  await pausa();
  await salvaUt({ ...remo, nome: 'Remo Rinominato', telefono: '', ruolo: 'Amministratore' });
  assert.deepEqual((await ultimaAzione()).voci, [{ tabella: 'utenti', operazione: 'modifica', quante: 1, riga: remo.id, nome: 'Remo Rinominato', campi: ['telefono'] }]);
  assert.deepEqual((await leggiReg(azTelefono.id + 1, 1)).azioni[0], azTelefono);
  ok('una persona compare con il nome che aveva in quel momento: prima e dopo che le è stato cambiato');

  // una nota scritta a mano dall'amministratore
  await pausa();
  await db.query("insert into registro_modifiche (utente_id, utente, operazione, descrizione) values ($1, 'Anna Amministratrice', 'nota', 'Nota di prova')", [idAnna]);
  assert.deepEqual((await ultimaAzione()).voci, [{ operazione: 'nota', quante: 1, descrizione: 'Nota di prova' }]);
  ok('una nota scritta a mano compare con le sue parole');

  // due persone nello stesso istante restano due azioni
  await come(undefined);
  await pausa();
  await db.query("insert into registro_modifiche (utente_id, utente, operazione, descrizione) values ($1, 'Anna Amministratrice', 'nota', 'Insieme: Anna'), ($2, 'Omar Operatore', 'nota', 'Insieme: Omar')", [idAnna, idOmar]);
  await come(anna);
  const insieme = (await leggiReg(null, 2)).azioni;
  assert.deepEqual(insieme.map((a) => [a.utente, a.righe, a.voci]).sort((a, b) => a[0].localeCompare(b[0])), [
    ['Anna Amministratrice', 1, [{ operazione: 'nota', quante: 1, descrizione: 'Insieme: Anna' }]],
    ['Omar Operatore', 1, [{ operazione: 'nota', quante: 1, descrizione: 'Insieme: Omar' }]],
  ]);
  ok('due persone che scrivono nello stesso istante restano due azioni, ognuna con le sue righe');

  // leggere non scrive, e lo fa solo l'amministratore
  const regDopoLetture = await righeNelRegistro(anna);
  await tuttoIlRegistro(50);
  assert.equal(await righeNelRegistro(anna), regDopoLetture);
  ok('leggere il registro non ci scrive niente');
  await come(omar);
  await rifiuta('leggere il registro da operatore', 'solo l\'amministratore', () => leggiReg());
  await come(ester);
  await rifiuta('leggere il registro con un account non abilitato', 'solo l\'amministratore', () => leggiReg());
  await come(null);
  await rifiuta('leggere il registro senza login', 'permission denied', () => leggiReg());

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
