// Il censimento nel database.
//
// Chi entra con l'account lavora sui dati del database, non su quelli tenuti nel browser:
// - all'ingresso si legge tutto il censimento (funzione "leggi_censimento")
// - ogni scheda, manutenzione o verifica creata o cambiata si salva da sola, una riga alla volta
//   (funzioni "salva_scheda", "salva_manutenzione", "salva_verifica")
// - le Impostazioni (campi e sezioni della scheda, categorie, motivi, viali) si salvano tutte insieme
//   (funzione "salva_impostazioni"), prima delle righe: le righe ci si appoggiano
// - i quadranti si salvano tutti insieme, con le schede che per questo cambiano quadrante ("salva_quadranti")
// - una struttura nuova si salva con la sua scheda e le schede dei suoi posti, tutte insieme ("crea_struttura")
// - le persone (pagina Operatori) si salvano una alla volta, prima di tutto il resto ("salva_utente")
// - foto e documenti vanno nell'archivio dei file e si scaricano solo quando servono
// - il registro delle modifiche si legge a pagine quando l'amministratore apre la sua pagina ("leggi_registro")
//
// Sono collegate le schede (con defunti, foto, documenti e storico), le manutenzioni, le verifiche, le Impostazioni,
// i quadranti, le strutture nuove e le persone. Il resto si legge dal database ma non si può ancora cambiare:
// una modifica viene annullata, e l'app lo dice.
//
// L'ingresso dimostrativo non passa da qui: resta com'era, con i dati nel browser.

import type { SupabaseClient } from '@supabase/supabase-js';
import { CONFIG_DEFAULT, FILTRI_VUOTI, REGOLE_DEFAULT, UFFICIO } from '../config/defaults';
import { quadranteDi } from '../lib/geo';
import type { PaginaRegistro } from '../lib/registro';
import { cliente } from '../lib/supabase';
import { pacchettiCensimento, personeDimostrative } from './pacchetti';
import { DB_VUOTO, VERSIONE_DATI, caricaDemo, codiceUnico, codiciCambiati, configFissa, entra, leggiLocale, toast, useStore } from './store';
import type { ConfigScheda, Database, Manutenzione, Operatore, Quadrante, Scheda, Struttura, Verifica, Viale } from './types';

const S = () => useStore.getState();
const setS = useStore.setState;

const ARCHIVIO = 'archivio';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Quello che restituisce "leggi_censimento". */
type Censimento = Pick<Database, 'operatori' | 'cimiteri' | 'quadranti' | 'viali' | 'aree' | 'strutture' | 'schede' | 'manutenzioni' | 'verifiche'> & {
  config: Pick<ConfigScheda, 'sezioni' | 'campi' | 'categorieManutenzione' | 'motiviVerifica'>;
};

/** Le parti che si salvano nel database, una riga alla volta. */
type Parte = 'schede' | 'manutenzioni' | 'verifiche';
type Riga = Scheda | Manutenzione | Verifica;
const PARTI: Parte[] = ['schede', 'manutenzioni', 'verifiche'];
const FUNZIONE: Record<Parte, string> = { schede: 'salva_scheda', manutenzioni: 'salva_manutenzione', verifiche: 'salva_verifica' };
/** Come si chiama una riga di ogni parte, nei messaggi a chi lavora. */
const NOME: Record<Parte, { la: string; alla: string; nuova: string; eliminare: string }> = {
  schede: { la: 'La scheda', alla: 'alla scheda', nuova: 'la scheda nuova', eliminare: 'eliminare o unire schede' },
  manutenzioni: { la: 'La manutenzione', alla: 'alla manutenzione', nuova: 'la segnalazione', eliminare: 'eliminare manutenzioni' },
  verifiche: { la: 'La verifica', alla: 'alla verifica', nuova: 'la verifica nuova', eliminare: 'eliminare verifiche' },
};

/** Le Impostazioni che si salvano nel database, tutte insieme: gli elenchi della scheda e i viali. */
type Elenchi = Pick<ConfigScheda, 'sezioni' | 'campi' | 'categorieManutenzione' | 'motiviVerifica'>;
type Impostazioni = Elenchi & { viali: Viale[] };
const ELENCHI = ['sezioni', 'campi', 'categorieManutenzione', 'motiviVerifica'] as const;
const elenchiDi = (c: Elenchi): Elenchi => ({ sezioni: c.sezioni, campi: c.campi, categorieManutenzione: c.categorieManutenzione, motiviVerifica: c.motiviVerifica });

/** Le parti che si leggono dal database ma non si possono ancora cambiare, con il nome da dire a chi ci prova. */
const NON_COLLEGATE: [keyof Database, string][] = [
  ['aree', 'aree'],
  ['cimiteri', 'cimiteri'],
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
/** Le righe come stanno nel database, per quel che ne sa questa app. */
type NelDatabase = { schede: Map<string, Scheda>; manutenzioni: Map<string, Manutenzione>; verifiche: Map<string, Verifica> };
const niente = (): NelDatabase => ({ schede: new Map(), manutenzioni: new Map(), verifiche: new Map() });
let nelDatabase = niente();
const righeDi = (db: Database, parte: Parte) => db[parte] as Riga[];
const mappaDi = (parte: Parte) => nelDatabase[parte] as Map<string, Riga>;
/** Le Impostazioni come stanno nel database, per quel che ne sa questa app. */
let impNelDatabase: Impostazioni | null = null;
/** I quadranti come stanno nel database, per quel che ne sa questa app. */
let quadrantiNelDatabase: Quadrante[] | null = null;
/** Le strutture come stanno nel database. Da qui si creano; quelle che ci sono non si cambiano, seguono solo il nome dei viali. */
let struttureNelDatabase: Struttura[] = [];
/** Le persone come stanno nel database, per quel che ne sa questa app. */
let personeNelDatabase: Map<string, Operatore> | null = null;
/** I file che il database ha già. */
const fileCaricati = new Set<string>();
/** Le foto già chieste all'archivio: non si chiedono due volte. */
const fotoChieste = new Set<string>();
/** La chiave di ogni riga o struttura nuova non ancora salvata ("parte:codice"): se il salvataggio va ripetuto, il database non crea un doppione. */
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
  nelDatabase = {
    schede: new Map(db.schede.map((x) => [x.id, x])),
    manutenzioni: new Map(db.manutenzioni.map((x) => [x.id, x])),
    verifiche: new Map(db.verifiche.map((x) => [x.id, x])),
  };
  impNelDatabase = { ...elenchiDi(config), viali: db.viali };
  quadrantiNelDatabase = db.quadranti;
  struttureNelDatabase = db.strutture;
  personeNelDatabase = new Map(db.operatori.map((o) => [o.id, o]));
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
  nelDatabase = niente();
  impNelDatabase = null;
  quadrantiNelDatabase = null;
  struttureNelDatabase = [];
  personeNelDatabase = null;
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
  for (const [chiave, nome] of NON_COLLEGATE) {
    if (db[chiave] !== buono.db[chiave] && !uguali(db[chiave], buono.db[chiave])) return nome;
  }
  // Le strutture si creano. Quelle che ci sono non si cambiano e non si tolgono; seguono solo il nome dei viali:
  // un viale rinominato non è una modifica alle strutture.
  if (db.strutture !== buono.db.strutture) {
    const ora = new Map(db.strutture.map((t) => [t.id, t]));
    const toccata = conViali(buono.db.strutture, rinomine(buono.db.viali, db.viali)).some((t) => {
      const n = ora.get(t.id);
      return !n || (n !== t && !uguali(n, t));
    });
    if (toccata) return 'cambiare o eliminare colombari e cappelle';
  }
  // le persone si aggiungono e si cambiano; non si tolgono: si disattivano
  if (db.operatori !== buono.db.operatori && personeNelDatabase) {
    const rimaste = new Set(db.operatori.map((o) => o.id));
    for (const id of personeNelDatabase.keys()) if (!rimaste.has(id)) return 'eliminare una persona';
  }
  // dei viali, da Impostazioni, si cambia il nome: il tracciato e il cimitero no
  if (db.viali !== buono.db.viali) {
    const prima = new Map(buono.db.viali.map((v) => [v.id, v]));
    const toccato = db.viali.some((v) => {
      const p = prima.get(v.id);
      return !!p && (p.cimiteroId !== v.cimiteroId || !uguali(p.tracciato, v.tracciato));
    });
    if (toccato) return 'tracciato dei viali';
  }
  // stati e tipologie sono fissi; il resto delle Impostazioni si salva
  if (!uguali(config.stati, buono.config.stati) || !uguali(config.tipologie, buono.config.tipologie)) return 'stati e tipologie';
  for (const parte of PARTI) {
    if (db[parte] === buono.db[parte]) continue;
    const rimaste = new Set(righeDi(db, parte).map((r) => r.id));
    if (righeDi(buono.db, parte).some((r) => !rimaste.has(r.id))) return NOME[parte].eliminare;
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

/**
 * Cambia i dati per conto del database (un codice definitivo, una riga tornata com'era): non è una modifica
 * di chi lavora. La stessa correzione vale per i dati dell'ultimo controllo, così resta distinta da ciò che
 * chi lavora ha fatto nel frattempo. "fn" non deve fare altro che calcolare i dati nuovi.
 */
function scriviDb(fn: (db: Database) => Database) {
  setS((s) => {
    if (buono) buono = { db: fn(buono.db), config: buono.config };
    return { db: fn(s.db) };
  });
}

/** Come scriviDb, ma anche per le Impostazioni. */
function scrivi(fn: (d: { db: Database; config: ConfigScheda }) => { db: Database; config: ConfigScheda }) {
  setS((s) => {
    if (buono) buono = fn(buono);
    return fn({ db: s.db, config: s.config });
  });
}

/** La lista con ogni riga passata da "fn"; se nessuna riga cambia, resta la lista di prima. */
function conRighe<T>(righe: T[], fn: (r: T) => T): T[] {
  let cambiata = false;
  const fuori = righe.map((r) => {
    const n = fn(r);
    if (n !== r) cambiata = true;
    return n;
  });
  return cambiata ? fuori : righe;
}

/** Un viale si riconosce dal codice dentro il suo cimitero. */
const chiaveViale = (v: Viale) => `${v.cimiteroId}\n${v.id}`;

/** I viali che hanno cambiato nome tra "prima" e "dopo": cimitero e nome di prima → nome di dopo. */
function rinomine(prima: Viale[], dopo: Viale[]): Map<string, string> {
  const nomi = new Map<string, string>();
  if (prima === dopo) return nomi;
  const ora = new Map(dopo.map((v) => [chiaveViale(v), v]));
  for (const v of prima) {
    const n = ora.get(chiaveViale(v));
    if (n && n.nome !== v.nome) nomi.set(`${v.cimiteroId}\n${v.nome}`, n.nome);
  }
  return nomi;
}

/** Schede e strutture conoscono il viale per nome: qui lo aggiornano. */
function conViali<T extends { cimiteroId: string; viale: string }>(righe: T[], nomi: Map<string, string>): T[] {
  if (!nomi.size) return righe;
  return conRighe(righe, (r) => {
    const n = nomi.get(`${r.cimiteroId}\n${r.viale}`);
    return n === undefined ? r : { ...r, viale: n };
  });
}

// ---------------------------------------------------------------------------
// Salvare le Impostazioni
// ---------------------------------------------------------------------------

/** I viali per quel che conta da Impostazioni: quali sono e come si chiamano, non in che ordine stanno. */
const nomiViali = (viali: Viale[]) => viali.map((v) => `${chiaveViale(v)}\n${v.nome}`).sort();

/** true se le Impostazioni dell'app sono diverse da quelle del database. */
function impostazioniDaSalvare(): boolean {
  if (!impNelDatabase) return false;
  const { config, db } = S();
  if (ELENCHI.some((k) => !uguali(config[k], impNelDatabase![k]))) return true;
  return db.viali !== impNelDatabase.viali && !uguali(nomiViali(db.viali), nomiViali(impNelDatabase.viali));
}

/** Salva le Impostazioni, tutte insieme: il database le prende tutte o nessuna. */
async function salvaImpostazioni(): Promise<'ok' | 'rete' | 'rifiutata'> {
  const prima = impNelDatabase!;
  const { config, db } = S();
  const inviate: Impostazioni = { ...elenchiDi(config), viali: db.viali };
  // si elimina solo ciò che questa app sapeva esserci e ora non ha più: le voci aggiunte da un collega restano
  const tolti = Object.fromEntries(
    ELENCHI.map((k) => {
      const rimaste = new Set((inviate[k] as { id: string }[]).map((x) => x.id));
      return [k, (prima[k] as { id: string }[]).map((x) => x.id).filter((id) => !rimaste.has(id))];
    }),
  ) as Record<keyof Impostazioni, string[]>;
  const rimasti = new Set(inviate.viali.map(chiaveViale));
  tolti.viali = prima.viali.filter((v) => !rimasti.has(chiaveViale(v))).map((v) => v.id);
  let c: SupabaseClient;
  try {
    c = await cliente();
  } catch {
    return 'rete';
  }
  let risposta;
  try {
    // Dei viali parte il nome: il tracciato non si cambia da qui. Un viale nuovo parte senza codice,
    // glielo dà il database: quello dell'app potrebbe esserci già in un altro cimitero.
    const noti = new Set(prima.viali.map(chiaveViale));
    const dati = { ...inviate, viali: inviate.viali.map((v) => (noti.has(chiaveViale(v)) ? { id: v.id, cimiteroId: v.cimiteroId, nome: v.nome } : { cimiteroId: v.cimiteroId, nome: v.nome })) };
    risposta = await c.rpc('salva_impostazioni', { dati, tolti });
  } catch {
    return 'rete';
  }
  if (risposta.error || !risposta.data) {
    if (diRete(risposta.status, risposta.error)) return 'rete';
    rifiutaImpostazioni(inviate, risposta.error);
    return 'rifiutata';
  }
  const salvate = risposta.data as { config: Elenchi; viali: Viale[] };
  adottaImpostazioni(prima, inviate, tolti.campi, { ...elenchiDi(salvate.config), viali: salvate.viali });
  return 'ok';
}

/** Le Impostazioni salvate prendono il posto di quelle dell'app, e le schede seguono ciò che il database ha cambiato da solo. */
function adottaImpostazioni(prima: Impostazioni, inviate: Impostazioni, campiTolti: string[], salvate: Impostazioni) {
  impNelDatabase = salvate;
  // Nel database un viale rinominato cambia nome nelle sue schede, e un campo eliminato sparisce dalle schede:
  // lo stesso vale per ciò che l'app sa del database, così quelle schede non risultano da salvare.
  const nomi = rinomine(prima.viali, salvate.viali);
  const spariti = campiTolti.filter((k) => !salvate.campi.some((x) => x.id === k));
  const segue = (s: Scheda, nome: string | undefined): Scheda => {
    const via = spariti.filter((k) => k in s.campi);
    if (nome === undefined && !via.length) return s;
    const n = { ...s, viale: nome ?? s.viale };
    if (via.length) n.campi = Object.fromEntries(Object.entries(s.campi).filter(([k]) => !via.includes(k)));
    return n;
  };
  const struttureErano = nomi.size ? new Map(struttureNelDatabase.map((x) => [x.id, x])) : null;
  struttureNelDatabase = conViali(struttureNelDatabase, nomi);
  const comErano = nomi.size || spariti.length ? new Map(nelDatabase.schede) : null;
  if (comErano) {
    for (const [id, d] of comErano) {
      const n = segue(d, nomi.get(`${d.cimiteroId}\n${d.viale}`));
      if (n !== d) nelDatabase.schede.set(id, n);
    }
  }
  // Sullo schermo le schede hanno già il nome nuovo (lo mette la pagina Impostazioni); se una ha ancora quello
  // che aveva nel database, lo segue qui. Mai due volte: un viale può prendere il nome lasciato da un altro.
  const sulloSchermo = (s: Scheda): Scheda => {
    const d = comErano?.get(s.id);
    return segue(s, d && d.viale === s.viale ? nomi.get(`${s.cimiteroId}\n${s.viale}`) : undefined);
  };
  const strutturaSulloSchermo = (x: Struttura): Struttura => {
    const d = struttureErano?.get(x.id);
    const nome = d && d.viale === x.viale ? nomi.get(`${x.cimiteroId}\n${x.viale}`) : undefined;
    return nome === undefined ? x : { ...x, viale: nome };
  };
  // un viale nuovo prende il codice che gli ha dato il database
  const noti = new Set(prima.viali.map(chiaveViale));
  const codici = new Map<string, string>();
  for (const v of inviate.viali) {
    if (noti.has(chiaveViale(v))) continue;
    const nato = salvate.viali.find((x) => x.cimiteroId === v.cimiteroId && x.nome === v.nome.trim() && !inviate.viali.some((i) => chiaveViale(i) === chiaveViale(x)));
    if (nato) codici.set(chiaveViale(v), nato.id);
  }
  const conCodice = (v: Viale): Viale => {
    const id = codici.get(chiaveViale(v));
    return id === undefined ? v : { ...v, id };
  };
  // se intanto le Impostazioni sono state cambiate ancora, restano quelle dell'app: si salvano al prossimo giro
  const ferme = ELENCHI.every((k) => S().config[k] === inviate[k]) && S().db.viali === inviate.viali;
  scrivi(({ db, config }) => ({
    db: {
      ...db,
      viali: ferme ? salvate.viali : conRighe(db.viali, conCodice),
      schede: comErano ? conRighe(db.schede, sulloSchermo) : db.schede,
      strutture: struttureErano ? conRighe(db.strutture, strutturaSulloSchermo) : db.strutture,
    },
    config: ferme ? { ...config, ...elenchiDi(salvate) } : config,
  }));
}

/** Il database non ha accettato le Impostazioni: tornano com'erano, e con loro ciò che nelle schede le aveva seguite. */
function rifiutaImpostazioni(inviate: Impostazioni, errore: { code?: string; message?: string } | null) {
  const prima = impNelDatabase!;
  const indietro = rinomine(inviate.viali, prima.viali);
  const tornano = prima.campi.map((x) => x.id).filter((k) => !inviate.campi.some((x) => x.id === k));
  const rimetti = (s: Scheda): Scheda => {
    const d = nelDatabase.schede.get(s.id);
    // torna indietro solo il nome che la scheda non ha nel database
    const nome = !d || d.viale !== s.viale ? indietro.get(`${s.cimiteroId}\n${s.viale}`) : undefined;
    const mancano = d ? tornano.filter((k) => k in d.campi && !(k in s.campi)) : [];
    if (nome === undefined && !mancano.length) return s;
    const n = { ...s, viale: nome ?? s.viale };
    // i valori tornano al loro posto, nell'ordine che hanno nel database
    if (d && mancano.length) {
      n.campi = { ...Object.fromEntries(Object.keys(d.campi).filter((k) => k in s.campi || mancano.includes(k)).map((k) => [k, k in s.campi ? s.campi[k] : d.campi[k]])), ...s.campi };
    }
    return n;
  };
  const note = new Set(struttureNelDatabase.map((t) => t.id));
  scrivi(({ db, config }) => ({
    db: {
      ...db,
      viali: prima.viali,
      schede: conRighe(db.schede, rimetti),
      // le strutture del database tornano com'erano; quelle nuove, non ancora salvate, restano
      strutture: [...struttureNelDatabase, ...conViali(db.strutture.filter((t) => !note.has(t.id)), indietro)],
    },
    config: { ...config, ...elenchiDi(prima) },
  }));
  // a chi lavora si dice cosa è successo; il motivo tecnico resta nella console, per chi deve capire perché
  console.warn(`Impostazioni non accettate dal database: ${errore?.message ?? 'nessuna risposta'}`);
  const cosa =
    errore?.code === '23503' ? 'Una voce ancora in uso non si può eliminare, si può archiviare: le Impostazioni sono tornate com\'erano'
    : errore?.code === '23505' ? 'Due voci hanno lo stesso nome: le Impostazioni sono tornate com\'erano'
    : errore?.code === '42501' ? 'Le Impostazioni le cambia solo l\'amministratore: sono tornate com\'erano'
    : 'Il database non ha accettato le Impostazioni: sono tornate com\'erano';
  toast(cosa, 'errore');
}

// ---------------------------------------------------------------------------
// Salvare le persone
// ---------------------------------------------------------------------------

/** Le persone nuove o cambiate rispetto al database. */
function personeCambiate(): Operatore[] {
  const note = personeNelDatabase;
  if (!note) return [];
  return S().db.operatori.filter((o) => {
    const p = note.get(o.id);
    return !p || (p !== o && !uguali(p, o));
  });
}

/** Salva una persona nuova o cambiata. Se l'id non c'è ancora nel database, per lui è una persona nuova. */
async function salvaPersona(inviata: Operatore): Promise<'ok' | 'rete' | 'rifiutata'> {
  let c: SupabaseClient;
  try {
    c = await cliente();
  } catch {
    return 'rete';
  }
  let risposta;
  try {
    risposta = await c.rpc('salva_utente', { dati: inviata });
  } catch {
    return 'rete';
  }
  if (risposta.error || !risposta.data) {
    if (diRete(risposta.status, risposta.error)) return 'rete';
    rifiutaPersona(inviata, risposta.error);
    return 'rifiutata';
  }
  adottaPersona(inviata, risposta.data as Operatore);
  return 'ok';
}

/**
 * Di un documento il database dice chi l'ha caricato con il nome che la persona ha adesso: se una persona cambia
 * nome, lo cambia anche lì. Se quel nome ce l'ha anche un'altra persona non si può sapere di chi sono i documenti:
 * restano come sono, e il nome giusto arriva alla prossima lettura.
 */
function seguiNome(prima: string, dopo: string) {
  const segui = (x: Scheda): Scheda =>
    x.documenti?.some((d) => d.caricatoDa === prima) ? { ...x, documenti: x.documenti.map((d) => (d.caricatoDa === prima ? { ...d, caricatoDa: dopo } : d)) } : x;
  for (const [id, d] of [...nelDatabase.schede]) {
    const n = segui(d);
    if (n !== d) nelDatabase.schede.set(id, n);
  }
  scriviDb((db) => ({
    ...db,
    schede: conRighe(db.schede, (x) => {
      const n = segui(x);
      if (n === x) return x;
      const d = nelDatabase.schede.get(x.id);
      return d && uguali(n, d) ? d : n;
    }),
  }));
}

/** La persona salvata prende il posto di quella dell'app, se intanto non è stata cambiata ancora. */
function adottaPersona(inviata: Operatore, salvata: Operatore) {
  const prima = personeNelDatabase?.get(salvata.id);
  const omonimi = prima ? [...(personeNelDatabase?.values() ?? [])].some((p) => p.id !== prima.id && p.nome === prima.nome) : true;
  if (prima && prima.nome !== salvata.nome && !omonimi && prima.nome !== UFFICIO) seguiNome(prima.nome, salvata.nome);
  personeNelDatabase?.set(salvata.id, salvata);
  scriviDb((db) => ({ ...db, operatori: conRighe(db.operatori, (o) => (o.id === salvata.id && (o === inviata || uguali(o, inviata)) ? salvata : o)) }));
  // chi ha cambiato il proprio nome o il proprio colore lo vede subito anche accanto al suo nome
  const { sessione } = S();
  const io = sessione?.account;
  if (sessione && io && io.id === salvata.id && (io.nome !== salvata.nome || io.email !== salvata.email || io.colore !== salvata.colore)) {
    entra({ ...sessione, account: { ...io, nome: salvata.nome, email: salvata.email, colore: salvata.colore } });
  }
}

/** Il database non ha accettato la persona: se era nuova si toglie, altrimenti torna com'era. */
function rifiutaPersona(inviata: Operatore, errore: { code?: string; message?: string; hint?: string } | null) {
  const prima = personeNelDatabase?.get(inviata.id);
  scriviDb((db) => ({
    ...db,
    operatori: prima ? conRighe(db.operatori, (o) => (o.id === inviata.id ? prima : o)) : db.operatori.filter((o) => o.id !== inviata.id),
  }));
  // a chi lavora si dice cosa è successo; il motivo tecnico resta nella console, per chi deve capire perché
  console.warn(`Persona non accettata dal database: ${errore?.message ?? 'nessuna risposta'}`);
  const esito = prima ? `la modifica a ${prima.nome} è stata annullata` : `l'aggiunta di ${inviata.nome} è stata annullata`;
  const cosa =
    errore?.hint === 'se_stesso' ? 'Non puoi disattivarti né toglierti il ruolo di amministratore: lo fa un altro amministratore'
    : errore?.hint === 'email_con_account' ? `${prima?.nome ?? inviata.nome} ha già un account con la sua email: non si cambia`
    : errore?.code === '23505' ? `C'è già una persona con questa email: ${esito}`
    : errore?.code === '42501' ? `Le persone le cambia solo l'amministratore: ${esito}`
    : `Il database non ha accettato la persona: ${esito}`;
  toast(cosa, 'errore');
}

// ---------------------------------------------------------------------------
// Salvare i quadranti
// ---------------------------------------------------------------------------

/** I quadranti cambiati rispetto al database: quelli nuovi o diversi, e i codici di quelli tolti. */
function quadrantiCambiati(): { dati: Quadrante[]; tolti: string[] } | null {
  const ora = S().db.quadranti;
  if (!quadrantiNelDatabase || ora === quadrantiNelDatabase) return null;
  const prima = new Map(quadrantiNelDatabase.map((q) => [q.id, q]));
  const dati = ora.filter((q) => {
    const p = prima.get(q.id);
    return !p || (p !== q && !uguali(p, q));
  });
  // si elimina solo ciò che questa app sapeva esserci e ora non ha più: i quadranti aggiunti da un collega restano
  const rimasti = new Set(ora.map((q) => q.id));
  const tolti = quadrantiNelDatabase.filter((q) => !rimasti.has(q.id)).map((q) => q.id);
  return dati.length || tolti.length ? { dati, tolti } : null;
}

/** Le schede che il database ha e che nell'app stanno in un altro quadrante: scheda → quadrante di adesso. */
function schedeSpostate(): Map<string, string | null> {
  const fuori = new Map<string, string | null>();
  for (const s of S().db.schede) {
    const d = nelDatabase.schede.get(s.id);
    if (d && d !== s && (d.quadranteId ?? null) !== (s.quadranteId ?? null)) fuori.set(s.id, s.quadranteId ?? null);
  }
  return fuori;
}

/** Salva i quadranti cambiati, con le schede che per questo cambiano quadrante: il database prende tutto o niente. */
async function salvaQuadranti({ dati, tolti }: { dati: Quadrante[]; tolti: string[] }): Promise<'ok' | 'rete' | 'rifiutata'> {
  const inviati = S().db.quadranti;
  // dove sta ogni scheda lo decide l'app, che conosce i disegni e le precedenze: al database si dice chi si è spostato
  const spostate = schedeSpostate();
  let c: SupabaseClient;
  try {
    c = await cliente();
  } catch {
    return 'rete';
  }
  let risposta;
  try {
    risposta = await c.rpc('salva_quadranti', { dati, tolti, spostate: Object.fromEntries(spostate) });
  } catch {
    return 'rete';
  }
  if (risposta.error || !risposta.data) {
    if (diRete(risposta.status, risposta.error)) return 'rete';
    rifiutaQuadranti(risposta.error);
    return 'rifiutata';
  }
  adottaQuadranti(inviati, tolti, spostate, risposta.data as { quadranti: Quadrante[]; schede?: Record<string, string> });
  return 'ok';
}

/** I quadranti salvati prendono il posto di quelli dell'app, e ciò che l'app sa del database segue le schede spostate. */
function adottaQuadranti(inviati: Quadrante[], tolti: string[], spostate: Map<string, string | null>, salvato: { quadranti: Quadrante[]; schede?: Record<string, string> }) {
  const salvati = salvato.quadranti;
  const quando = salvato.schede ?? {};
  quadrantiNelDatabase = salvati;
  const via = new Set(tolti);
  // Nel database le schede spostate hanno già il quadrante nuovo, e come ultima modifica la data che il database
  // ha dato loro; quelle rimaste in un quadrante eliminato non ne hanno più, e così le sue strutture.
  // Lo stesso vale per ciò che l'app sa del database: non sono da salvare.
  const prima = new Map<string, Scheda>();
  for (const [id, d] of [...nelDatabase.schede]) {
    const q = spostate.has(id) ? (spostate.get(id) ?? null) : d.quadranteId && via.has(d.quadranteId) ? null : undefined;
    const quadrante = q !== undefined && q !== (d.quadranteId ?? null);
    const data = quando[id] !== undefined && quando[id] !== d.aggiornatoIl;
    if (!quadrante && !data) continue;
    prima.set(id, d);
    nelDatabase.schede.set(id, { ...d, ...(quadrante ? { quadranteId: q } : {}), ...(data ? { aggiornatoIl: quando[id] } : {}) });
  }
  const senza = (t: Struttura): Struttura => (via.has(t.quadranteId) ? { ...t, quadranteId: '' } : t);
  if (via.size) struttureNelDatabase = conRighe(struttureNelDatabase, senza);
  // se intanto i quadranti sono stati cambiati ancora, restano quelli dell'app: si salvano al prossimo giro
  const ferme = S().db.quadranti === inviati;
  scriviDb((db) => ({
    ...db,
    quadranti: ferme ? salvati : db.quadranti,
    strutture: via.size ? conRighe(db.strutture, senza) : db.strutture,
    schede: conRighe(db.schede, (s) => {
      let r: Scheda = s.quadranteId && via.has(s.quadranteId) ? { ...s, quadranteId: null } : s;
      const p = prima.get(s.id);
      if (!p) return r;
      const d = nelDatabase.schede.get(s.id)!;
      // la data dell'ultima modifica è quella del database, se intanto la scheda non è stata cambiata ancora
      if (r.aggiornatoIl === p.aggiornatoIl && r.aggiornatoIl !== d.aggiornatoIl) r = { ...r, aggiornatoIl: d.aggiornatoIl };
      return r !== d && uguali(r, d) ? d : r;
    }),
  }));
}

/** Il database non ha accettato i quadranti: tornano com'erano, e le schede tornano nel quadrante che avevano. */
function rifiutaQuadranti(errore: { code?: string; message?: string } | null) {
  const prima = quadrantiNelDatabase!;
  const noti = new Set(prima.map((q) => q.id));
  // il quadrante di un punto, sui quadranti tornati com'erano
  const dalDisegno = (r: { cimiteroId: string; lat: number; lng: number }) =>
    quadranteDi([r.lat, r.lng], prima.filter((q) => q.cimiteroId === r.cimiteroId))?.id ?? null;
  const rimetti = (s: Scheda): Scheda => {
    const ora = s.quadranteId ?? null;
    const d = nelDatabase.schede.get(s.id);
    // cambiata solo nel quadrante (l'ha spostata il ridisegno): torna com'è nel database
    if (d && d !== s && (d.quadranteId ?? null) !== ora && uguali({ ...s, quadranteId: d.quadranteId }, d)) return d;
    // nuova, o cambiata anche in altro: tiene il suo quadrante se c'è ancora, altrimenti lo riprende dal disegno
    return ora === null || noti.has(ora) ? s : { ...s, quadranteId: dalDisegno(s) };
  };
  const rimettiStruttura = (t: Struttura): Struttura => (!t.quadranteId || noti.has(t.quadranteId) ? t : { ...t, quadranteId: dalDisegno(t) ?? '' });
  scriviDb((db) => ({ ...db, quadranti: prima, schede: conRighe(db.schede, rimetti), strutture: conRighe(db.strutture, rimettiStruttura) }));
  // a chi lavora si dice cosa è successo; il motivo tecnico resta nella console, per chi deve capire perché
  console.warn(`Quadranti non accettati dal database: ${errore?.message ?? 'nessuna risposta'}`);
  const cosa =
    errore?.code === '23505' ? 'Due quadranti hanno lo stesso codice: i quadranti sono tornati com\'erano'
    : errore?.code === '42501' ? 'I quadranti li cambia solo l\'amministratore: sono tornati com\'erano'
    : 'Il database non ha accettato i quadranti: sono tornati com\'erano';
  toast(cosa, 'errore');
}

// ---------------------------------------------------------------------------
// Creare una struttura
// ---------------------------------------------------------------------------

/** Le strutture che l'app ha e il database no: si creano, ognuna con le sue schede. */
function struttureNuove(): Struttura[] {
  const strutture = S().db.strutture;
  if (strutture === struttureNelDatabase) return [];
  const note = new Set(struttureNelDatabase.map((t) => t.id));
  return strutture.filter((t) => !note.has(t.id));
}

/** Le schede di una struttura nuova che il database non ha ancora: la sua, e quelle dei suoi posti. */
const schedeDella = (t: Struttura): Scheda[] =>
  S().db.schede.filter((s) => !nelDatabase.schede.has(s.id) && (s.id === t.schedaId || s.posizione?.strutturaId === t.id));

/** Il posto di una scheda nella sua struttura (vuoto per la scheda della struttura stessa). */
const postoDi = (s: Scheda) => (s.posizione ? `${s.posizione.faccia}:${s.posizione.fila}:${s.posizione.colonna}` : '');

/** Crea una struttura con la sua scheda e le schede dei suoi posti: il database prende tutto o niente. */
async function salvaStruttura(struttura: Struttura, tronche: Set<string>): Promise<'ok' | 'rete' | 'rifiutata'> {
  // le voci di storico che citano una manutenzione o una verifica non ancora salvata aspettano il codice definitivo
  const provvisori = (['manutenzioni', 'verifiche'] as Parte[]).flatMap((parte) => righeDi(S().db, parte).filter((r) => !mappaDi(parte).has(r.id)).map((r) => r.id));
  const coppie = schedeDella(struttura).map((riga) => ({ riga, invio: senzaProvvisori(riga, provvisori) }));
  let c: SupabaseClient;
  try {
    c = await cliente();
  } catch {
    return 'rete';
  }
  // prima i file: una scheda non può puntare a una foto che il database non ha
  for (const { invio } of coppie) {
    for (const id of fileDi('schede', invio)) {
      if (!id || id === 'demo' || fileCaricati.has(id)) continue;
      const esito = await caricaFile(c, id);
      if (esito === 'rete') return 'rete';
      if (esito !== 'ok') return rifiutaStruttura(struttura, esito);
    }
  }
  const posto = `strutture:${struttura.id}`;
  const chiave = chiaviNuove.get(posto) ?? codiceUnico();
  chiaviNuove.set(posto, chiave);
  let risposta;
  try {
    risposta = await c.rpc('crea_struttura', { dati: struttura, nuove: coppie.map((x) => x.invio), chiave });
  } catch {
    return 'rete';
  }
  if (risposta.error || !risposta.data) {
    if (diRete(risposta.status, risposta.error)) return 'rete';
    chiaviNuove.delete(posto);
    return rifiutaStruttura(struttura, risposta.error?.message ?? 'nessuna risposta');
  }
  chiaviNuove.delete(posto);
  adottaStruttura(struttura, coppie, risposta.data as { struttura: Struttura; schede: Scheda[] }, tronche);
  return 'ok';
}

/** La struttura salvata e le sue schede prendono il posto di quelle dell'app, con i codici del database: tutte insieme. */
function adottaStruttura(inviata: Struttura, coppie: { riga: Scheda; invio: Scheda }[], salvata: { struttura: Struttura; schede: Scheda[] }, tronche: Set<string>) {
  const nuova = salvata.struttura;
  // ogni scheda mandata ritrova la sua dal posto che occupa
  const perPosto = new Map(salvata.schede.map((s) => [postoDi(s), s]));
  const fatte = new Map<string, { riga: Scheda; invio: Scheda; salvata: Scheda }>();
  const codici = new Map<string, string>();
  for (const { riga, invio } of coppie) {
    const s = perPosto.get(postoDi(riga));
    if (!s) continue;
    fatte.set(riga.id, { riga, invio, salvata: s });
    if (s.id !== riga.id) codici.set(riga.id, s.id);
    if (invio !== riga) tronche.add(s.id);
  }
  // i codici del database possono essere già usati, qui, da altre schede non ancora salvate
  faiPosto('schede', [...fatte.values()].map((x) => x.salvata.id), new Set(fatte.keys()));
  for (const { salvata: s } of fatte.values()) nelDatabase.schede.set(s.id, s);
  struttureNelDatabase = [...struttureNelDatabase, nuova];
  const nellaStruttura = (x: Scheda): Scheda => ({
    ...x,
    ...(x.strutturaId === inviata.id ? { strutturaId: nuova.id } : {}),
    ...(x.posizione?.strutturaId === inviata.id ? { posizione: { ...x.posizione, strutturaId: nuova.id } } : {}),
  });
  // le schede cambiano codice tutte in una volta: due di loro possono scambiarselo
  scriviDb((db) => ({
    ...db,
    strutture: conRighe(db.strutture, (t) => (t.id === inviata.id ? nuova : t)),
    schede: conRighe(db.schede, (x) => {
      const fatta = fatte.get(x.id);
      if (!fatta) return x;
      const { riga, invio, salvata: s } = fatta;
      // se intanto è stata cambiata ancora, resta quella dell'app (con i codici giusti): si salverà al prossimo giro
      if (x !== riga) return nellaStruttura({ ...x, id: s.id });
      // le voci di storico tenute da parte tornano in fondo alla scheda: partono al prossimo giro
      const coda = invio !== riga ? (riga.storico ?? []).slice((invio.storico ?? []).length) : [];
      return coda.length ? { ...s, storico: [...(s.storico ?? []), ...coda] } : s;
    }),
  }));
  seguiCodici('schede', codici);
  if (nuova.id !== inviata.id) {
    setS((s) => (s.ui.parete?.strutturaId === inviata.id ? { ui: { ...s.ui, parete: { ...s.ui.parete, strutturaId: nuova.id } } } : s));
  }
  const sua = codici.get(inviata.schedaId);
  if (sua) toast(`${NOME.schede.la} ha preso il codice ${sua}`, 'info');
}

/** Il database non ha accettato la struttura: se ne va dallo schermo con le sue schede, che non sono mai state salvate. */
function rifiutaStruttura(struttura: Struttura, motivo: string): 'rifiutata' {
  const sue = new Set(schedeDella(struttura).map((s) => s.id));
  scriviDb((db) => ({ ...db, strutture: db.strutture.filter((t) => t.id !== struttura.id), schede: db.schede.filter((s) => !sue.has(s.id)) }));
  setS((s) => {
    const scheda = !!s.ui.selezionata && sue.has(s.ui.selezionata);
    const parete = s.ui.parete?.strutturaId === struttura.id;
    if (!scheda && !parete) return s;
    return { ui: { ...s.ui, ...(scheda ? { selezionata: null, pannello: false } : {}), ...(parete ? { parete: null } : {}) } };
  });
  // a chi lavora si dice cosa è successo; il motivo tecnico resta nella console, per chi deve capire perché
  console.warn(`${struttura.nome} (${struttura.id}) non accettata dal database: ${motivo}`);
  toast(`Il database non ha accettato ${struttura.nome || 'la struttura'}: non è stata salvata`, 'errore');
  return 'rifiutata';
}

// ---------------------------------------------------------------------------
// Salvare le righe
// ---------------------------------------------------------------------------

/** Le righe di una parte che l'app ha diverse da come stanno nel database. */
function diverse(parte: Parte): Riga[] {
  const mappa = mappaDi(parte);
  const fuori: Riga[] = [];
  for (const r of righeDi(S().db, parte)) {
    const prima = mappa.get(r.id);
    if (prima === r) continue;
    if (prima && uguali(prima, r)) {
      mappa.set(r.id, r);
      continue;
    }
    fuori.push(r);
  }
  return fuori;
}

interface DaFare {
  parte: Parte;
  /** la riga com'è nell'app */
  riga: Riga;
  /** quello che parte: la riga stessa, oppure la scheda senza le voci di storico che devono aspettare */
  invio: Riga;
}

/** Una scheda senza le voci di storico, non ancora mandate, che citano un codice provvisorio. */
function senzaProvvisori(s: Scheda, provvisori: string[]): Scheda {
  if (!provvisori.length || !s.storico?.length) return s;
  const gia = nelDatabase.schede.get(s.id)?.storico?.length ?? 0;
  const taglio = s.storico.findIndex((e, i) => i >= gia && provvisori.some((p) => e.azione.includes(p)));
  return taglio < 0 ? s : { ...s, storico: s.storico.slice(0, taglio) };
}

/** Quante righe aspettano, e quale parte per prima. L'ordine conta: ogni riga deve trovare nel database quelle a cui è legata. */
function prossima(tronche: Set<string>): { quante: number; fare: DaFare | null } {
  const schede = diverse('schede') as Scheda[];
  const altre: [Parte, (Manutenzione | Verifica)[]][] = [
    ['manutenzioni', diverse('manutenzioni') as Manutenzione[]],
    ['verifiche', diverse('verifiche') as Verifica[]],
  ];
  const quante = schede.length + altre[0][1].length + altre[1][1].length;
  if (!quante) return { quante, fare: null };

  // 1. Manutenzioni e verifiche la cui scheda è già nel database (o che non hanno scheda). Vanno per prime:
  //    così la scheda, che ne parla nello storico, parte dopo e con il loro codice definitivo.
  for (const [parte, lista] of altre) {
    for (const r of lista) {
      if (!r.schedaId || nelDatabase.schede.has(r.schedaId)) return { quante, fare: { parte, riga: r, invio: r } };
    }
  }

  // 2. Le schede. Se una scheda nuova ha già una manutenzione o una verifica (succede quando manca la rete),
  //    le voci di storico che ne citano il codice provvisorio aspettano il codice definitivo.
  const provvisori = altre.flatMap(([parte, lista]) => lista.filter((r) => !mappaDi(parte).has(r.id)).map((r) => r.id));
  for (const s of schede) {
    const invio = senzaProvvisori(s, provvisori);
    if (invio === s) return { quante, fare: { parte: 'schede', riga: s, invio } };
    const prima = nelDatabase.schede.get(s.id);
    if (!tronche.has(s.id) && (!prima || !uguali(invio, prima))) return { quante, fare: { parte: 'schede', riga: s, invio } };
  }

  // 3. Quello che resta: il database dice di no a ciò che non può stare in piedi, e l'app lo toglie.
  for (const [parte, lista] of altre) if (lista.length) return { quante, fare: { parte, riga: lista[0], invio: lista[0] } };
  return { quante, fare: { parte: 'schede', riga: schede[0], invio: schede[0] } };
}

/** Salva, una alla volta, tutte le righe cambiate. Se manca la rete si ferma e riprova da solo. */
async function salvaTutto() {
  if (alLavoro) return;
  alLavoro = true;
  window.clearTimeout(riprova);
  let senzaRete = false;
  // le schede già mandate senza una parte dello storico: non si rimandano uguali
  const tronche = new Set<string>();
  let giri = 0;
  try {
    for (;;) {
      if (S().fonte !== 'database') return;
      // Prima ciò a cui le righe si appoggiano: le persone (a chi è assegnato un quadrante o una verifica), poi
      // quello che si salva tutto insieme: le Impostazioni (un viale rinominato, una categoria nuova), i quadranti,
      // le strutture nuove con le loro schede.
      const persona = personeCambiate()[0];
      const impostazioni = persona ? false : impostazioniDaSalvare();
      const quadranti = persona || impostazioni ? null : quadrantiCambiati();
      const struttura = persona || impostazioni || quadranti ? undefined : struttureNuove()[0];
      const insieme = !!persona || impostazioni || !!quadranti || !!struttura;
      const { quante, fare } = insieme ? { quante: Math.max(1, S().remoto.daSalvare), fare: null } : prossima(tronche);
      setS((s) => (s.remoto.daSalvare === quante && !s.remoto.senzaRete ? s : { remoto: { ...s.remoto, daSalvare: quante, senzaRete: false } }));
      if (!insieme && !fare) return;
      giri += 1;
      if (giri > 2000) {
        // non deve succedere: meglio fermarsi che chiamare il database all'infinito
        console.warn('Salvataggio fermato: troppe richieste di fila');
        return;
      }
      const esito = fare ? await salvaUna(fare, tronche)
        : persona ? await salvaPersona(persona)
        : impostazioni ? await salvaImpostazioni()
        : quadranti ? await salvaQuadranti(quadranti)
        : await salvaStruttura(struttura!, tronche);
      if (esito === 'rete') {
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
  return personeCambiate().length > 0 || impostazioniDaSalvare() || !!quadrantiCambiati() || struttureNuove().length > 0 || PARTI.some((parte) => diverse(parte).length > 0);
}

/** Un errore di rete (si riprova) oppure un rifiuto del database (si dice a chi lavora)? */
function diRete(stato: number | undefined, errore: { code?: string; message?: string } | null): boolean {
  // 401: l'accesso è scaduto e si sta rinnovando; al prossimo tentativo passa
  if (!stato || stato >= 500 || stato === 401 || stato === 408 || stato === 429) return true;
  return !errore?.code && /fetch|network|rete/i.test(errore?.message ?? '');
}

/** I file a cui una riga punta: devono essere nel database prima di lei. */
function fileDi(parte: Parte, r: Riga): (string | undefined)[] {
  if (parte === 'schede') {
    const s = r as Scheda;
    return [s.fotoId, ...(s.documenti ?? []).map((d) => d.fileId)];
  }
  if (parte === 'manutenzioni') {
    const m = r as Manutenzione;
    return [m.fotoProblemaId, m.fotoRisoluzione];
  }
  return [];
}

async function salvaUna({ parte, riga, invio }: DaFare, tronche: Set<string>): Promise<'ok' | 'rete' | 'rifiutata'> {
  const nuova = !mappaDi(parte).has(riga.id);
  let c: SupabaseClient;
  try {
    c = await cliente();
  } catch {
    return 'rete';
  }

  // prima i file: una riga non può puntare a una foto o a un documento che il database non ha
  for (const id of fileDi(parte, invio)) {
    if (!id || id === 'demo' || fileCaricati.has(id)) continue;
    const esito = await caricaFile(c, id);
    if (esito === 'rete') return 'rete';
    if (esito !== 'ok') return rifiuta(parte, riga, nuova, esito);
  }

  const posto = `${parte}:${riga.id}`;
  let chiave: string | null = null;
  if (nuova) {
    chiave = chiaviNuove.get(posto) ?? codiceUnico();
    chiaviNuove.set(posto, chiave);
  }
  let risposta;
  try {
    risposta = await c.rpc(FUNZIONE[parte], { dati: invio, nuova, chiave });
  } catch {
    return 'rete';
  }
  if (risposta.error || !risposta.data) {
    if (diRete(risposta.status, risposta.error)) return 'rete';
    chiaviNuove.delete(posto);
    return rifiuta(parte, riga, nuova, risposta.error?.message ?? 'nessuna risposta');
  }
  chiaviNuove.delete(posto);
  const salvata = risposta.data as Riga;
  if (invio !== riga) tronche.add(salvata.id);
  adotta(parte, riga, invio, salvata);
  return 'ok';
}

/** La riga salvata prende il posto di quella dell'app: stesso contenuto, più ciò che decide il database (codice, date, nomi). */
function adotta(parte: Parte, riga: Riga, invio: Riga, salvata: Riga) {
  const vecchio = riga.id;
  const cambiaCodice = salvata.id !== vecchio;
  if (cambiaCodice) faiPosto(parte, [salvata.id]);
  // le voci di storico tenute da parte tornano in fondo alla scheda: partono al prossimo giro
  const coda = invio !== riga ? ((riga as Scheda).storico ?? []).slice(((invio as Scheda).storico ?? []).length) : [];
  mappaDi(parte).set(salvata.id, salvata);
  scriviDb((db) => ({
    ...db,
    [parte]: righeDi(db, parte).map((x) => {
      if (x.id !== vecchio) return x;
      // se intanto è stata cambiata ancora, resta quella dell'app (con il codice giusto): si salverà al prossimo giro
      if (x !== riga) return cambiaCodice ? { ...x, id: salvata.id } : x;
      return coda.length ? { ...salvata, storico: [...((salvata as Scheda).storico ?? []), ...coda] } : salvata;
    }),
  }) as Database);
  if (cambiaCodice) {
    // il database ha dato un codice diverso da quello provvisorio: lo si dice, e tutto il resto lo segue
    seguiCodici(parte, new Map([[vecchio, salvata.id]]));
    toast(`${NOME[parte].la} ha preso il codice ${salvata.id}`, 'info');
  }
}

/**
 * I codici dati dal database sono già usati, qui, da altre righe non ancora salvate: quelle prendono i primi
 * codici liberi. "tranne": le righe che stanno per ricevere proprio questi codici, e che quindi lasciano il loro.
 */
function faiPosto(parte: Parte, codici: string[], tranne?: Set<string>) {
  const presenti = new Set(righeDi(S().db, parte).map((r) => r.id));
  const usati = new Set([...presenti, ...codici]);
  const cambi = new Map<string, string>();
  for (const codice of codici) {
    if (tranne?.has(codice) || mappaDi(parte).has(codice) || !presenti.has(codice)) continue;
    const pezzi = /^(.*?)(\d+)$/.exec(codice);
    if (!pezzi) continue;
    let n = Number(pezzi[2]);
    let libero = codice;
    while (usati.has(libero)) {
      n += 1;
      libero = pezzi[1] + String(n).padStart(pezzi[2].length, '0');
    }
    usati.add(libero);
    cambi.set(codice, libero);
  }
  if (!cambi.size) return;
  scriviDb((db) => ({ ...db, [parte]: conRighe(righeDi(db, parte), (r) => (cambi.has(r.id) ? { ...r, id: cambi.get(r.id)! } : r)) }) as Database);
  seguiCodici(parte, cambi);
}

/**
 * Delle righe hanno cambiato codice, tutte insieme (codice di prima → codice di adesso): le seguono le loro chiavi
 * contro i doppioni, le righe che le citano e la pagina aperta. Tutte in una passata: due righe possono scambiarsi il codice.
 */
function seguiCodici(parte: Parte, cambi: Map<string, string>) {
  if (!cambi.size) return;
  const chiavi = [...cambi].map(([da, a]) => [a, chiaviNuove.get(`${parte}:${da}`)] as const);
  for (const da of cambi.keys()) chiaviNuove.delete(`${parte}:${da}`);
  for (const [a, chiave] of chiavi) if (chiave) chiaviNuove.set(`${parte}:${a}`, chiave);
  // nei testi i codici si sostituiscono tutti insieme, i più lunghi per primi
  const sorgente = [...cambi.keys()].sort((x, y) => y.length - x.length).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const cita = new RegExp(sorgente);
  const nelTesto = (t: string) => t.replace(new RegExp(sorgente, 'g'), (k) => cambi.get(k) ?? k);
  // gli avvisi della campanella restano su questo dispositivo: il codice lo portano scritto nel testo
  const altrove = <T>(lista: T[]): T[] => {
    const testo = JSON.stringify(lista);
    return cita.test(testo) ? (JSON.parse(nelTesto(testo)) as T[]) : lista;
  };
  scriviDb((db) => {
    let { schede, manutenzioni, verifiche, strutture } = db;
    if (parte === 'schede') {
      manutenzioni = conRighe(manutenzioni, (m) => (m.schedaId && cambi.has(m.schedaId) ? { ...m, schedaId: cambi.get(m.schedaId)! } : m));
      verifiche = conRighe(verifiche, (v) => (cambi.has(v.schedaId) ? { ...v, schedaId: cambi.get(v.schedaId)! } : v));
      // una struttura non ancora salvata conosce la sua scheda dal codice provvisorio (quelle salvate hanno già il codice del database)
      const note = new Set(struttureNelDatabase.map((t) => t.id));
      strutture = conRighe(strutture, (t) => (!note.has(t.id) && cambi.has(t.schedaId) ? { ...t, schedaId: cambi.get(t.schedaId)! } : t));
    } else {
      // il codice provvisorio sta nelle voci di storico che la scheda non ha ancora mandato
      const tocca = (s: Scheda) => {
        const gia = nelDatabase.schede.get(s.id)?.storico?.length ?? 0;
        return !!s.storico?.some((e, i) => i >= gia && cita.test(e.azione)) && gia;
      };
      schede = conRighe(schede, (s) => {
        const gia = tocca(s);
        if (gia === false) return s;
        return { ...s, storico: s.storico!.map((e, i) => (i >= gia && cita.test(e.azione) ? { ...e, azione: nelTesto(e.azione) } : e)) };
      });
    }
    return { ...db, schede, manutenzioni, verifiche, strutture, alert: altrove(db.alert), daInviare: altrove(db.daInviare) };
  });
  if (parte === 'schede') {
    // chi ha tenuto da parte un codice (la schermata "Scheda salvata") ritrova quello di adesso
    codiciCambiati(cambi);
    setS((s) => {
      const selezionata = s.ui.selezionata ? cambi.get(s.ui.selezionata) : undefined;
      const nellaParete = s.ui.parete?.schedaId ? cambi.get(s.ui.parete.schedaId) : undefined;
      if (!selezionata && !nellaParete) return s;
      return { ui: { ...s.ui, selezionata: selezionata ?? s.ui.selezionata, parete: nellaParete && s.ui.parete ? { ...s.ui.parete, schedaId: nellaParete } : s.ui.parete } };
    });
  }
  const hash = window.location.hash;
  if (cita.test(hash)) window.location.replace(nelTesto(hash));
}

/** Il database non ha accettato la riga: sullo schermo torna com'è nel database. */
function rifiuta(parte: Parte, riga: Riga, nuova: boolean, motivo: string): 'rifiutata' {
  const prima = mappaDi(parte).get(riga.id);
  // la scheda che parlava di una manutenzione o di una verifica rifiutata, nelle voci non ancora mandate
  const idScheda = parte === 'schede' ? '' : (riga as Manutenzione | Verifica).schedaId;
  const neParla = (s: Scheda) => {
    const gia = nelDatabase.schede.get(s.id)?.storico?.length ?? 0;
    return s.id === idScheda && !!s.storico?.some((e, i) => i >= gia && e.azione.includes(riga.id));
  };
  scriviDb((db) => {
    const righe = nuova ? righeDi(db, parte).filter((x) => x.id !== riga.id) : righeDi(db, parte).map((x) => (x.id === riga.id && prima ? prima : x));
    if (parte === 'schede' || !idScheda || !db.schede.some(neParla)) return { ...db, [parte]: righe } as Database;
    const schede = db.schede.map((s) => {
      if (!neParla(s)) return s;
      // torna com'è nel database; se è nuova anche lei, perde solo le voci che parlavano della riga rifiutata
      const gia = nelDatabase.schede.get(s.id);
      return gia ?? { ...s, storico: s.storico!.filter((e) => !e.azione.includes(riga.id)) };
    });
    return { ...db, [parte]: righe, schede } as Database;
  });
  if (parte === 'schede' && nuova) setS((s) => (s.ui.selezionata === riga.id ? { ui: { ...s.ui, selezionata: null, pannello: false } } : s));
  // a chi lavora si dice cosa è successo; il motivo tecnico resta nella console, per chi deve capire perché
  console.warn(`${NOME[parte].la} ${riga.id} non accettata dal database: ${motivo}`);
  toast(
    nuova
      ? `Il database non ha accettato ${NOME[parte].nuova}: non è stata salvata`
      : `Il database non ha accettato la modifica ${NOME[parte].alla} ${riga.id}: è tornata com'era`,
    'errore',
  );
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
// Il registro delle modifiche
// ---------------------------------------------------------------------------

/**
 * Una pagina del registro, dalla più recente; "primaDi" è l'ultima azione già letta. Lo legge solo l'amministratore.
 * null = non ci si è riusciti (rete caduta, o il database ha detto di no).
 */
export async function leggiRegistro(primaDi?: number): Promise<PaginaRegistro | null> {
  if (S().fonte !== 'database') return null;
  try {
    const c = await cliente();
    const { data, error } = await c.rpc('leggi_registro', primaDi === undefined ? {} : { prima_di: primaDi });
    const pagina = data as PaginaRegistro | null;
    return error || !pagina || !Array.isArray(pagina.azioni) ? null : pagina;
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
