import { NOMI_OPERAZIONE } from './pratiche';
import { descrizioneScheda, labelLista } from './selectors';
import type { ConfigScheda, Database, Scheda } from './types';
import { euro, nomeCompleto } from '../lib/format';

// "Attività recente" della Dashboard: le ultime cose fatte nell'app, da chiunque e in qualunque sezione.
// Non è il Registro modifiche di Amministrazione, che segna solo i cambi di regole, operatori e agenzie.

export interface Attivita {
  id: string;
  /** giorno, con l'ora quando si conosce */
  data: string;
  titolo: string;
  /** chi l'ha fatta: operatore, ufficio, agenzia o chi ha pagato */
  chi: string;
  /** l'operatore, per il cerchio con le iniziali nel suo colore */
  operatoreId?: string;
  /** la scheda da aprire nel pannello di lato */
  schedaId?: string;
  /** la pagina da aprire sul computer, quando c'è */
  link?: string;
}

const UFFICIO = 'Ufficio Cimiteri';

/** Le ultime attività di un cimitero, dalla più recente. `adesso` taglia fuori ciò che è ancora in programma. */
export function attivitaRecenti(db: Database, config: ConfigScheda, cimiteroId: string, adesso: string, quante = 50): Attivita[] {
  const operatori = new Map(db.operatori.map((o) => [o.id, o.nome]));
  const nome = (id?: string) => (id ? operatori.get(id) ?? UFFICIO : UFFICIO);
  const io = (id?: string) => (id && operatori.has(id) ? id : undefined);
  const schede = db.schede.filter((s) => s.cimiteroId === cimiteroId);
  const mie = new Map(schede.map((s) => [s.id, s]));
  const out: Attivita[] = [];

  // I rilievi sono decine al giorno: una riga per operatore e per giorno, con l'ultima scheda rilevata e quante altre.
  const rilievi = new Map<string, { ultima: Scheda; quanti: number }>();
  for (const s of schede) {
    const k = `${s.rilevatoDa}|${s.rilevatoIl.slice(0, 10)}`;
    const g = rilievi.get(k);
    if (!g) rilievi.set(k, { ultima: s, quanti: 1 });
    else {
      g.quanti++;
      if (s.rilevatoIl > g.ultima.rilevatoIl) g.ultima = s;
    }
    for (const e of s.storico ?? [])
      if (e.data !== s.rilevatoIl) out.push({ id: `sch-${s.id}-${e.data}-${e.azione}`, data: e.data, titolo: `${e.azione} · ${descrizioneScheda(s)}`, chi: e.utente, schedaId: s.id });
  }
  for (const [k, g] of rilievi) {
    const altri = g.quanti - 1;
    out.push({
      id: `ril-${k}`, data: g.ultima.rilevatoIl, titolo: `Rilievo · ${descrizioneScheda(g.ultima)}${altri ? ` e ${altri === 1 ? 'un altro' : `altri ${altri}`}` : ''}`,
      chi: nome(g.ultima.rilevatoDa), operatoreId: io(g.ultima.rilevatoDa), schedaId: g.ultima.id,
    });
  }
  for (const p of db.pratiche) {
    if (p.cimiteroId !== cimiteroId || !p.eseguitaIl) continue;
    out.push({
      id: `pr-${p.id}`, data: p.dataOra?.startsWith(p.eseguitaIl) ? p.dataOra : p.eseguitaIl, titolo: `${NOMI_OPERAZIONE[p.tipo]} eseguita · ${nomeCompleto(p.defunto)}`,
      chi: nome(p.operatoriIds?.[0]), operatoreId: io(p.operatoriIds?.[0]), schedaId: mie.has(p.schedaId) ? p.schedaId : undefined, link: `/operazioni?id=${p.id}`,
    });
  }
  for (const m of db.manutenzioni) {
    if (m.cimiteroId !== cimiteroId) continue;
    const cosa = labelLista(config.categorieManutenzione, m.categoria);
    out.push({ id: `man-${m.id}`, data: m.segnalataIl, titolo: `Segnalazione · ${cosa}`, chi: nome(m.segnalataDa), operatoreId: io(m.segnalataDa), link: `/manutenzioni?id=${m.id}` });
    if (m.risoltaIl) out.push({ id: `man-ok-${m.id}`, data: m.risoltaIl, titolo: `Manutenzione risolta · ${cosa}`, chi: nome(m.operatoriIds?.[0]), operatoreId: io(m.operatoriIds?.[0]), link: `/manutenzioni?id=${m.id}` });
  }
  for (const v of db.verifiche) {
    const s = mie.get(v.schedaId);
    if (s && v.completataIl) out.push({ id: `ver-${v.id}`, data: v.completataIl, titolo: `Verifica chiusa · ${descrizioneScheda(s)}`, chi: nome(v.operatoreId), operatoreId: io(v.operatoreId), schedaId: s.id });
  }
  // Anche i pagamenti arrivano a gruppi: una riga per giorno, con il totale incassato.
  const incassi = new Map<string, { quanti: number; totale: number; chi: string }>();
  for (const a of db.avvisi) {
    if (a.cimiteroId !== cimiteroId || !a.pagatoIl) continue;
    const giorno = a.pagatoIl.slice(0, 10);
    const g = incassi.get(giorno);
    if (!g) incassi.set(giorno, { quanti: 1, totale: a.importo, chi: a.intestatario.nome });
    else {
      g.quanti++;
      g.totale += a.importo;
    }
  }
  for (const [giorno, g] of incassi)
    out.push({
      id: `pag-${giorno}`, data: giorno, titolo: g.quanti === 1 ? `Pagamento ricevuto · ${euro(g.totale)}` : `${g.quanti} pagamenti ricevuti · ${euro(g.totale)}`,
      chi: g.quanti === 1 ? g.chi : 'Avvisi di pagamento', link: '/scadenze?tab=avvisi',
    });
  for (const l of db.lotti) out.push({ id: `dat-${l.id}`, data: l.data, titolo: `Lettere inviate tramite DAT · invio n. ${l.numero}`, chi: l.operatore, link: `/scadenze?tab=invii&lotto=${l.id}` });
  for (const r of db.richieste)
    if (r.cimiteroId === cimiteroId) out.push({ id: `ric-${r.id}`, data: r.inviataIl, titolo: `Richiesta di ${NOMI_OPERAZIONE[r.tipo].toLowerCase()} · ${nomeCompleto(r.defunto)}`, chi: db.agenzie.find((x) => x.id === r.agenziaId)?.nome ?? 'Agenzia funebre', link: '/operazioni' });
  for (const c of db.concessioni)
    if (c.cimiteroId === cimiteroId) for (const e of c.storico) out.push({ id: `con-${c.id}-${e.data}-${e.azione}`, data: e.data, titolo: `${e.azione} · ${c.numero}`, chi: e.operatore, link: `/concessioni?id=${c.id}` });
  for (const u of db.utenze)
    if (u.cimiteroId === cimiteroId) for (const e of u.storico) out.push({ id: `ute-${u.id}-${e.data}-${e.azione}`, data: e.data, titolo: `${e.azione} · utenza ${u.numero}`, chi: e.operatore, link: `/illuminazione-votiva?id=${u.id}` });

  // una data senza ora vale per tutto il giorno: oggi compreso
  const limite = `${adesso.slice(0, 10)}T23:59`;
  return out.filter((a) => a.data && a.data <= limite && (a.data.length <= 10 || a.data <= adesso)).sort((a, b) => b.data.localeCompare(a.data)).slice(0, quante);
}
