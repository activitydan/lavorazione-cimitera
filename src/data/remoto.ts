// Il censimento nel database.
//
// Chi entra con l'account lavora sui dati del database, non su quelli tenuti nel browser:
// - all'ingresso si legge tutto il censimento (funzione "leggi_censimento")
// - ogni scheda creata o cambiata si salva da sola (funzione "salva_scheda"), una alla volta
// - foto e documenti vanno nell'archivio dei file e si scaricano solo quando servono
//
// Per ora sono collegate le schede, con defunti, foto, documenti e storico. Il resto si legge dal
// database ma non si può ancora cambiare: una modifica viene annullata, e l'app lo dice.
//
// L'ingresso dimostrativo non passa da qui: resta com'era, con i dati nel browser.

import type { SupabaseClient } from '@supabase/supabase-js';
import { CONFIG_DEFAULT, FILTRI_VUOTI, REGOLE_DEFAULT } from '../config/defaults';
import { cliente } from '../lib/supabase';
import { pacchettiCensimento, personeDimostrative } from './pacchetti';
import { DB_VUOTO, VERSIONE_DATI, caricaDemo, codiceUnico, configFissa, leggiLocale, toast, useStore } from './store';
import type { ConfigScheda, Database, Scheda } from './types';

const S = () => useStore.getState();
const setS = useStore.setState;

const ARCHIVIO = 'archivio';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Quello che restituisce "leggi_censimento". */
type Censimento = Pick<Database, 'operatori' | 'cimiteri' | 'quadranti' | 'viali' | 'aree' | 'strutture' | 'schede' | 'manutenzioni' | 'verifiche'> & {
  config: Pick<ConfigScheda, 'sezioni' | 'campi' | 'categorieManutenzione' | 'motiviVerifica'>;
};

/** Le parti che si leggono dal database ma non si possono ancora cambiare, con il nome da dire a chi ci prova. */
const NON_COLLEGATE: [keyof Database, string][] = [
  ['manutenzioni', 'manutenzioni'],
  ['verifiche', 'verifiche'],
  ['strutture', 'colombari e cappelle'],
  ['quadranti', 'quadranti'],
  ['viali', 'viali'],
  ['aree', 'aree'],
  ['cimiteri', 'cimiteri'],
  ['operatori', 'utenti'],
  ['concessioni', 'concessioni'],
  ['utenze', 'lampade votive'],
  ['pratiche', 'operazioni'],
  ['agenzie', 'agenzie'],
  ['richieste', 'richieste'],
  ['defuntiAltrove', 'operazioni'],
  ['avvisi', 'pagamenti'],
  ['lotti', 'pagamenti'],
  ['invii', 'pagamenti'],
  ['regole', 'regole'],
];

/** Com'erano i dati all'ultimo controllo andato bene: qui si torna se si tocca una parte non collegata. */
let buono: { db: Database; config: ConfigScheda } | null = null;
/** Le schede come stanno nel database, per quel che ne sa questa app. */
let nelDatabase = new Map<string, Scheda>();
/** I file che il database ha già. */
const fileCaricati = new Set<string>();
/** Le foto già chieste all'archivio: non si chiedono due volte. */
const fotoChieste = new Set<string>();
/** La chiave di ogni scheda nuova non ancora salvata: se il salvataggio va ripetuto, il database non crea un doppione. */
const chiaviNuove = new Map<string, string>();

let inAscolto = false;
let daEsaminare = false;
let alLavoro = false;
let riprova: number | undefined;

const uguali = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------------------
// Leggere
// ---------------------------------------------------------------------------

/** Legge il censimento dal database e ci apre l'app sopra. */
export async function collegaDatabase(): Promise<'ok' | 'errore'> {
  setS((s) => ({ remoto: { ...s.remoto, stato: 'carico' } }));
  try {
    const c = await cliente();
    const { data, error } = await c.rpc('leggi_censimento');
    if (error || !data) throw new Error(error?.message ?? 'Nessuna risposta');
    apri(data as Censimento);
    return 'ok';
  } catch {
    // se l'app era già aperta sui dati del database resta com'è: non si è riusciti solo a rileggerli
    setS((s) => ({ remoto: { ...s.remoto, stato: s.fonte === 'database' ? 'pronto' : 'errore' } }));
    return 'errore';
  }
}

function apri(c: Censimento) {
  const { config: pro, ...censimento } = c;
  // le parti che il database non ha ancora (concessioni, lampade, operazioni, pagamenti) restano vuote
  const db: Database = { ...DB_VUOTO, ...censimento, versione: VERSIONE_DATI, regole: REGOLE_DEFAULT };
  const config = configFissa({ ...CONFIG_DEFAULT, ...pro, registro: [] });

  buono = { db, config };
  nelDatabase = new Map(db.schede.map((s) => [s.id, s]));
  fileCaricati.clear();
  fotoChieste.clear();
  chiaviNuove.clear();
  for (const s of db.schede) {
    if (s.fotoId) fileCaricati.add(s.fotoId);
    for (const d of s.documenti ?? []) fileCaricati.add(d.fileId);
  }
  for (const m of db.manutenzioni) {
    if (m.fotoProblemaId) fileCaricati.add(m.fotoProblemaId);
    if (m.fotoRisoluzione) fileCaricati.add(m.fotoRisoluzione);
  }

  setS((s) => {
    const giaDentro = s.fonte === 'database';
    return {
      db,
      config,
      fonte: 'database',
      foto: giaDentro ? s.foto : {},
      filtri: giaDentro ? s.filtri : FILTRI_VUOTI,
      cimiteroId: db.cimiteri.some((x) => x.id === s.cimiteroId) ? s.cimiteroId : (db.cimiteri[0]?.id ?? s.cimiteroId),
      ui: giaDentro ? s.ui : { ...s.ui, selezionata: null, pannello: false, parete: null },
      remoto: { stato: 'pronto', daSalvare: 0, senzaRete: false },
    };
  });
  ascolta();
}

/** Si esce dall'account: tornano i dati tenuti nel browser, quelli dell'ingresso dimostrativo. */
export async function tornaAiDatiLocali() {
  if (S().fonte !== 'database') {
    setS((s) => ({ remoto: { ...s.remoto, stato: 'fermo' } }));
    return;
  }
  window.clearTimeout(riprova);
  const locale = await leggiLocale();
  buono = null;
  nelDatabase = new Map();
  fileCaricati.clear();
  fotoChieste.clear();
  chiaviNuove.clear();
  setS((s) => ({
    db: locale.db,
    config: locale.config,
    foto: locale.foto,
    fonte: 'locale',
    filtri: FILTRI_VUOTI,
    cimiteroId: locale.db.cimiteri.some((x) => x.id === 'ragusa-centro') ? 'ragusa-centro' : (locale.db.cimiteri[0]?.id ?? s.cimiteroId),
    ui: { ...s.ui, selezionata: null, pannello: false, parete: null },
    remoto: { stato: 'fermo', daSalvare: 0, senzaRete: false },
  }));
}

// ---------------------------------------------------------------------------
// Accorgersi di ciò che cambia
// ---------------------------------------------------------------------------

function ascolta() {
  if (inAscolto) return;
  inAscolto = true;
  useStore.subscribe((s, prev) => {
    if (s.fonte !== 'database' || prev.fonte !== 'database') return;
    if (s.db === prev.db && s.config === prev.config) return;
    // più modifiche fatte insieme si guardano una volta sola, a cose ferme
    if (daEsaminare) return;
    daEsaminare = true;
    window.setTimeout(esamina, 0);
  });
  window.addEventListener('online', () => void salvaTutto());
  window.addEventListener('beforeunload', (e) => {
    if (S().fonte === 'database' && S().remoto.daSalvare > 0) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

/** Il nome della parte non collegata che è stata toccata, se ce n'è una. */
function nonCollegato(db: Database, config: ConfigScheda): string | null {
  if (!buono) return null;
  for (const [chiave, nome] of NON_COLLEGATE) if (!uguali(db[chiave], buono.db[chiave])) return nome;
  if (!uguali(config, buono.config)) return 'Impostazioni';
  if (db.schede !== buono.db.schede) {
    const rimaste = new Set(db.schede.map((s) => s.id));
    if (buono.db.schede.some((s) => !rimaste.has(s.id))) return 'eliminare o unire schede';
  }
  return null;
}

function esamina() {
  daEsaminare = false;
  const { fonte, db, config } = S();
  if (fonte !== 'database' || !buono) return;
  const cosa = nonCollegato(db, config);
  if (cosa) {
    // niente a metà: quello che il database non può ancora tenere non resta nemmeno sullo schermo
    setS({ db: buono.db, config: buono.config });
    toast(`Non ancora collegato al database (${cosa}): la modifica è stata annullata`, 'errore');
    return;
  }
  buono = { db, config };
  void salvaTutto();
}

// ---------------------------------------------------------------------------
// Salvare
// ---------------------------------------------------------------------------

/** Le schede che l'app ha diverse da come stanno nel database. */
function schedeDaSalvare(): Scheda[] {
  const diverse: Scheda[] = [];
  for (const s of S().db.schede) {
    const prima = nelDatabase.get(s.id);
    if (prima === s) continue;
    if (prima && uguali(prima, s)) {
      nelDatabase.set(s.id, s);
      continue;
    }
    diverse.push(s);
  }
  return diverse;
}

/** Salva, una alla volta, tutte le schede cambiate. Se manca la rete si ferma e riprova da solo. */
async function salvaTutto() {
  if (alLavoro) return;
  alLavoro = true;
  window.clearTimeout(riprova);
  let senzaRete = false;
  try {
    for (;;) {
      if (S().fonte !== 'database') return;
      const diverse = schedeDaSalvare();
      setS((s) => (s.remoto.daSalvare === diverse.length && !s.remoto.senzaRete ? s : { remoto: { ...s.remoto, daSalvare: diverse.length, senzaRete: false } }));
      if (!diverse.length) return;
      if ((await salvaUna(diverse[0])) === 'rete') {
        senzaRete = true;
        break;
      }
    }
  } finally {
    alLavoro = false;
  }
  if (senzaRete && S().fonte === 'database') {
    if (!S().remoto.senzaRete) toast('Senza rete: le modifiche si salvano appena torna', 'info');
    setS((s) => ({ remoto: { ...s.remoto, senzaRete: true } }));
    riprova = window.setTimeout(() => void salvaTutto(), 20000);
  }
}

/** true se restano modifiche che il database non ha: prima prova a salvarle. */
export async function modificheInSospeso(): Promise<boolean> {
  if (S().fonte !== 'database') return false;
  await salvaTutto();
  return schedeDaSalvare().length > 0;
}

/** Un errore di rete (si riprova) oppure un rifiuto del database (si dice a chi lavora)? */
function diRete(stato: number | undefined, errore: { code?: string; message?: string } | null): boolean {
  // 401: l'accesso è scaduto e si sta rinnovando; al prossimo tentativo passa
  if (!stato || stato >= 500 || stato === 401 || stato === 408 || stato === 429) return true;
  return !errore?.code && /fetch|network|rete/i.test(errore?.message ?? '');
}

async function salvaUna(locale: Scheda): Promise<'ok' | 'rete' | 'rifiutata'> {
  const nuova = !nelDatabase.has(locale.id);
  let c: SupabaseClient;
  try {
    c = await cliente();
  } catch {
    return 'rete';
  }

  // prima i file: una scheda non può puntare a una foto o a un documento che il database non ha
  for (const id of [locale.fotoId, ...(locale.documenti ?? []).map((d) => d.fileId)]) {
    if (!id || id === 'demo' || fileCaricati.has(id)) continue;
    const esito = await caricaFile(c, id);
    if (esito === 'rete') return 'rete';
    if (esito !== 'ok') return rifiuta(locale, nuova, esito);
  }

  let chiave: string | null = null;
  if (nuova) {
    chiave = chiaviNuove.get(locale.id) ?? codiceUnico();
    chiaviNuove.set(locale.id, chiave);
  }
  let risposta;
  try {
    risposta = await c.rpc('salva_scheda', { dati: locale, nuova, chiave });
  } catch {
    return 'rete';
  }
  if (risposta.error || !risposta.data) {
    if (diRete(risposta.status, risposta.error)) return 'rete';
    chiaviNuove.delete(locale.id);
    return rifiuta(locale, nuova, risposta.error?.message ?? 'nessuna risposta');
  }
  chiaviNuove.delete(locale.id);
  adotta(locale, risposta.data as Scheda);
  return 'ok';
}

/** La scheda salvata prende il posto di quella dell'app: stesso contenuto, più ciò che decide il database (codice, date, nomi). */
function adotta(inviata: Scheda, salvata: Scheda) {
  const cambiaCodice = salvata.id !== inviata.id;
  nelDatabase.set(salvata.id, salvata);
  setS((s) => {
    const schede = s.db.schede.map((x) => {
      if (x.id !== inviata.id) return x;
      // se intanto è stata cambiata ancora, resta quella dell'app (con il codice giusto): si salverà al prossimo giro
      return x === inviata ? salvata : cambiaCodice ? { ...x, id: salvata.id } : x;
    });
    const db = { ...s.db, schede };
    buono = { db, config: s.config };
    return {
      db,
      ui: cambiaCodice && s.ui.selezionata === inviata.id ? { ...s.ui, selezionata: salvata.id } : s.ui,
    };
  });
  if (cambiaCodice) {
    // il database ha dato un codice diverso da quello provvisorio: lo si dice, e l'indirizzo della pagina lo segue
    if (window.location.hash.includes(inviata.id)) window.location.replace(window.location.hash.replace(inviata.id, salvata.id));
    toast(`La scheda ha preso il codice ${salvata.id}`, 'info');
  }
}

/** Il database non ha accettato la scheda: sullo schermo torna com'è nel database. */
function rifiuta(locale: Scheda, nuova: boolean, motivo: string): 'rifiutata' {
  const prima = nelDatabase.get(locale.id);
  setS((s) => {
    const schede = nuova ? s.db.schede.filter((x) => x.id !== locale.id) : s.db.schede.map((x) => (x.id === locale.id && prima ? prima : x));
    const db = { ...s.db, schede };
    buono = { db, config: s.config };
    return { db, ui: nuova && s.ui.selezionata === locale.id ? { ...s.ui, selezionata: null, pannello: false } : s.ui };
  });
  // a chi lavora si dice cosa è successo; il motivo tecnico resta nella console, per chi deve capire perché
  console.warn(`Scheda ${locale.id} non accettata dal database: ${motivo}`);
  toast(nuova ? 'Il database non ha accettato la scheda nuova: non è stata salvata' : `Il database non ha accettato la modifica alla scheda ${locale.id}: è tornata com'era`, 'errore');
  return 'rifiutata';
}

// ---------------------------------------------------------------------------
// Foto e documenti
// ---------------------------------------------------------------------------

async function caricaFile(c: SupabaseClient, id: string): Promise<'ok' | 'rete' | string> {
  const dataUrl = S().foto[id];
  if (!dataUrl || !UUID.test(id)) return 'il file non è più su questo dispositivo';
  let blob: Blob;
  try {
    blob = await (await fetch(dataUrl)).blob();
  } catch {
    return 'il file non si legge';
  }
  const percorso = `file/${id}`;
  try {
    const su = await c.storage.from(ARCHIVIO).upload(percorso, blob, { contentType: blob.type || 'application/octet-stream', upsert: false });
    // "c'è già": il file era arrivato a un tentativo precedente
    if (su.error && !/exist|duplicate/i.test(su.error.message)) {
      const stato = Number((su.error as { statusCode?: string | number; status?: number }).statusCode ?? (su.error as { status?: number }).status ?? 0);
      return diRete(stato, null) || /fetch|network/i.test(su.error.message) ? 'rete' : `il file non è stato accettato (${su.error.message})`;
    }
    const riga = await c.from('file_caricati').insert({
      id,
      percorso,
      mime: blob.type || 'application/octet-stream',
      dimensione: blob.size,
      caricato_da: S().sessione?.account?.id,
    });
    if (riga.error && riga.error.code !== '23505') {
      return diRete(riga.status, riga.error) ? 'rete' : `il file non è stato registrato (${riga.error.message})`;
    }
  } catch {
    return 'rete';
  }
  fileCaricati.add(id);
  return 'ok';
}

/**
 * Chiede all'archivio una foto o un documento che questa app non ha ancora.
 * Si può chiamare mentre si disegna la pagina: parte una volta sola, e quando arriva lo schermo si aggiorna.
 */
export function chiediFoto(id: string | null | undefined) {
  if (!id || fotoChieste.has(id) || !UUID.test(id)) return;
  const s = S();
  if (s.fonte !== 'database' || s.foto[id]) return;
  fotoChieste.add(id);
  void scaricaFile(id);
}

/** Scarica un file dall'archivio e lo tiene in memoria; restituisce il contenuto, o null se non c'è. */
export async function scaricaFile(id: string): Promise<string | null> {
  const gia = S().foto[id];
  if (gia) return gia;
  if (S().fonte !== 'database' || !UUID.test(id)) return null;
  try {
    const c = await cliente();
    const giu = await c.storage.from(ARCHIVIO).download(`file/${id}`);
    if (giu.error || !giu.data) return null;
    const dataUrl = await new Promise<string>((ok, ko) => {
      const lettore = new FileReader();
      lettore.onload = () => ok(String(lettore.result));
      lettore.onerror = () => ko(lettore.error);
      lettore.readAsDataURL(giu.data);
    });
    if (S().fonte === 'database') setS((st) => ({ foto: { ...st.foto, [id]: dataUrl } }));
    return dataUrl;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Un database ancora vuoto
// ---------------------------------------------------------------------------

/**
 * Carica nel database i dati dimostrativi, gli stessi dell'ingresso dimostrativo. Lo può fare solo l'amministratore.
 * I dati partono a pacchetti; se la rete cade si può ripartire: quello che è già arrivato non viene toccato.
 */
export async function caricaDimostrativiNelDatabase(avanza: (fatti: number, totale: number) => void): Promise<void> {
  const c = await cliente();
  const demo = await caricaDemo();
  const pacchetti = pacchettiCensimento({ ...demo, operatori: personeDimostrative(demo.operatori) }, CONFIG_DEFAULT);
  for (let i = 0; i < pacchetti.length; i += 1) {
    avanza(i, pacchetti.length);
    const { error } = await c.rpc('importa_censimento', { dati: pacchetti[i] });
    if (error) throw new Error(error.message);
  }
  avanza(pacchetti.length, pacchetti.length);
  if ((await collegaDatabase()) !== 'ok') throw new Error('I dati sono nel database, ma non riesco a rileggerli. Riprova.');
}
