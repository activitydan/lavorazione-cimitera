// Il registro delle modifiche come lo dà il database (funzione "leggi_registro"), detto a parole.
//
// Un'azione è ciò che una persona ha cambiato con un salvataggio. Le sue voci dicono cosa: una per tipo
// di dato e per tipo di modifica (2 defunti aggiunti, la scheda modificata…). Qui diventano una riga da leggere.
// Nel database resta tutto il dettaglio: una riga per ogni riga cambiata, con i valori di prima e di dopo.

export interface VoceAzione {
  /** la tabella toccata; una nota non ne ha */
  tabella?: string;
  operazione: 'inserimento' | 'modifica' | 'eliminazione' | 'nota';
  /** quante righe di quella tabella */
  quante: number;
  /** solo se la riga è una: il suo codice */
  riga?: string;
  /** solo se la riga è una: il suo nome, com'era in quel momento */
  nome?: string;
  /** la scheda a cui la voce appartiene, quando è una sola */
  scheda?: string;
  /** di una modifica: le colonne cambiate */
  campi?: string[];
  /** di una nota: le sue parole */
  descrizione?: string;
}

export interface AzioneRegistro {
  id: number;
  quando: string;
  utente: string;
  righe: number;
  voci: VoceAzione[];
}

export interface PaginaRegistro {
  azioni: AzioneRegistro[];
  /** ci sono azioni più vecchie di queste */
  altre: boolean;
}

type Genere = 'm' | 'f';

/** Come si chiama, a parole, una riga di ogni tabella: singolare, plurale, genere. */
const COSE: Record<string, [string, string, Genere]> = {
  utenti: ['operatore', 'operatori', 'm'],
  cimiteri: ['cimitero', 'cimiteri', 'm'],
  aree: ['area', 'aree', 'f'],
  strutture: ['struttura', 'strutture', 'f'],
  quadranti: ['quadrante', 'quadranti', 'm'],
  viali: ['viale', 'viali', 'm'],
  manutenzioni: ['manutenzione', 'manutenzioni', 'f'],
  verifiche: ['verifica', 'verifiche', 'f'],
  schede: ['scheda', 'schede', 'f'],
  defunti: ['defunto', 'defunti', 'm'],
  documenti_scheda: ['documento', 'documenti', 'm'],
  sezioni_scheda: ['sezione della scheda', 'sezioni della scheda', 'f'],
  campi_scheda: ['campo della scheda', 'campi della scheda', 'm'],
  categorie_manutenzione: ['categoria di manutenzione', 'categorie di manutenzione', 'f'],
  motivi_verifica: ['motivo di verifica', 'motivi di verifica', 'm'],
  file_caricati: ['file', 'file', 'm'],
};

/** In che ordine si dicono le voci di un'azione: prima ciò di cui l'azione parla, poi le sue conseguenze. */
const ORDINE = [
  'cimiteri', 'aree', 'strutture', 'quadranti', 'viali', 'manutenzioni', 'manutenzioni_operatori', 'verifiche',
  'schede', 'defunti', 'documenti_scheda', 'utenti', 'sezioni_scheda', 'campi_scheda', 'categorie_manutenzione',
  'motivi_verifica', 'file_caricati',
];

/** Le righe che si riconoscono dal loro codice. */
const CON_CODICE = new Set(['schede', 'manutenzioni', 'verifiche']);
/** Le voci delle Impostazioni: il loro nome va tra virgolette, come nel resto dell'app. */
const TRA_VIRGOLETTE = new Set(['sezioni_scheda', 'campi_scheda', 'categorie_manutenzione', 'motivi_verifica']);

/** Le colonne dette a parole. Quelle che mancano si leggono come sono scritte nel database. */
const COLONNE: Record<string, string> = {
  account_id: 'account',
  annullata_il: 'data di annullamento',
  applica_a: 'tipologie',
  archiviata: 'archiviazione',
  archiviato: 'archiviazione',
  attivo: 'attivazione',
  campi: 'campi della scheda',
  completata_il: 'data di completamento',
  data_morte: 'data di morte',
  data_nascita: 'data di nascita',
  data_programmata: 'data programmata',
  file_id: 'file',
  foto_id: 'foto',
  foto_problema_id: 'foto del problema',
  foto_risoluzione_id: 'foto della risoluzione',
  in_app: 'visibile nell\'app',
  in_export: 'nelle esportazioni',
  in_filtri: 'nei filtri',
  in_popup: 'nel riquadro della mappa',
  in_tabella: 'in tabella',
  lampada_accesa: 'lampada',
  lampada_vista_il: 'lampada',
  larghezza_m: 'misure',
  lat: 'posizione',
  lng: 'posizione',
  lunghezza_m: 'misure',
  motivo_annullamento: 'motivo dell\'annullamento',
  nome_manufatto: 'nome del manufatto',
  note_esito: 'note dell\'esito',
  note_risoluzione: 'note di risoluzione',
  numero_posto: 'numero del posto',
  operatore_id: 'operatore',
  poligono: 'disegno',
  posto_colonna: 'posto nella struttura',
  posto_faccia: 'posto nella struttura',
  posto_fila: 'posto nella struttura',
  posto_spazi: 'posto nella struttura',
  posto_struttura_id: 'posto nella struttura',
  priorita: 'priorità',
  provvisorio_dal: 'sepoltura provvisoria',
  provvisorio_fino: 'sepoltura provvisoria',
  quadrante_id: 'quadrante',
  rilevato_da: 'rilevatore',
  rilevato_il: 'data del rilievo',
  risolta_il: 'data di risoluzione',
  scheda_id: 'scheda',
  sezione_id: 'sezione',
  stima_manufatti: 'stima dei manufatti',
  tracciato: 'disegno',
  unita: 'unità',
  viale_id: 'viale',
  visibile_pubblico: 'visibilità al pubblico',
};

const colonna = (c: string) => COLONNE[c] ?? c.replace(/_id$/, '').replace(/_/g, ' ');

/** aggiunto, aggiunta, aggiunti, aggiunte */
const finale = (genere: Genere, plurale: boolean) => (genere === 'm' ? (plurale ? 'i' : 'o') : plurale ? 'e' : 'a');
const FATTO = { inserimento: 'aggiunt', modifica: 'modificat', eliminazione: 'eliminat' } as const;

/** I campi cambiati, senza doppioni (latitudine e longitudine sono "posizione"); oltre i primi quattro si contano. */
function campiCambiati(campi: string[] | undefined): string {
  const nomi = [...new Set((campi ?? []).map(colonna))];
  if (nomi.length === 0) return '';
  const altri = nomi.length - 4;
  return `: ${nomi.slice(0, 4).join(', ')}${altri > 0 ? ` e ${altri === 1 ? 'un altro campo' : `altri ${altri} campi`}` : ''}`;
}

/** Una voce a parole, senza la maiuscola iniziale. "nominate": le schede già dette nella stessa azione. */
function descriviVoce(v: VoceAzione, nominate: Set<string>): string {
  if (v.operazione === 'nota') return v.descrizione ?? 'Nota';
  const tabella = v.tabella ?? '';
  const [singolare, plurale, genere] = COSE[tabella] ?? [`riga di ${tabella}`, `righe di ${tabella}`, 'f' as Genere];
  // una tabella svuotata in un colpo solo: non ha righe da contare
  if (!v.riga && v.descrizione && v.quante === 1) return `tutti i dati di "${plurale}" eliminati in un colpo solo`;
  const dellaScheda = v.scheda && tabella !== 'schede' && !nominate.has(v.scheda) ? ` (scheda ${v.scheda})` : '';
  const uno = v.quante === 1;

  if (tabella === 'manutenzioni_operatori') {
    const tolti = v.operazione === 'eliminazione';
    return uno ? `un operatore ${tolti ? 'tolto' : 'assegnato'}` : `${v.quante} operatori ${tolti ? 'tolti' : 'assegnati'}`;
  }
  const fatto = tabella === 'file_caricati' && v.operazione === 'inserimento' ? 'caricat' : FATTO[v.operazione];
  const verbo = `${fatto}${finale(genere, !uno)}`;
  const campi = v.operazione === 'modifica' ? campiCambiati(v.campi) : '';
  const chi = uno ? (CON_CODICE.has(tabella) ? v.riga : v.nome) : undefined;
  // un nome che dice già che cos'è ("Quadrante A", "Viale dei Cipressi") non si ripete
  const giaDetto = chi?.toLocaleLowerCase('it').startsWith(`${singolare} `);
  if (chi) return `${giaDetto ? '' : `${singolare} `}${TRA_VIRGOLETTE.has(tabella) ? `“${chi}”` : chi} ${verbo}${campi}${dellaScheda}`;
  return `${v.quante} ${uno ? singolare : plurale} ${verbo}${campi}${dellaScheda}`;
}

const posto = (v: VoceAzione) => {
  if (v.operazione === 'nota') return -1;
  const i = ORDINE.indexOf(v.tabella ?? '');
  return i < 0 ? ORDINE.length : i;
};

/** Un'azione del registro in una riga: cosa è stato cambiato. */
export function descriviAzione(a: AzioneRegistro): string {
  const voci = [...a.voci].sort((x, y) => posto(x) - posto(y));
  const nominate = new Set(voci.filter((v) => v.tabella === 'schede' && v.quante === 1 && v.riga).map((v) => v.riga as string));
  const testo = voci.map((v) => descriviVoce(v, nominate)).join(' · ');
  return testo ? testo.charAt(0).toLocaleUpperCase('it') + testo.slice(1) : 'Modifica';
}
