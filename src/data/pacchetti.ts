import type { ConfigScheda, Database } from './types';

type Censimento = Pick<Database, 'operatori' | 'cimiteri' | 'quadranti' | 'viali' | 'aree' | 'strutture' | 'schede' | 'manutenzioni' | 'verifiche'>;
type SchedaPro = Pick<ConfigScheda, 'sezioni' | 'campi' | 'categorieManutenzione' | 'motiviVerifica'>;

/**
 * Divide un censimento in pacchetti per la funzione "importa_censimento" del database.
 *
 * - le persone vanno in ogni pacchetto: servono a sapere chi ha fatto cosa
 * - il primo pacchetto porta il cimitero, le Impostazioni e le strutture insieme alle loro schede
 * - poi le altre schede, un po' alla volta; in fondo manutenzioni e verifiche, che puntano alle schede
 *
 * Un pacchetto già arrivato si può rimandare: il database salta quello che ha già.
 */
export function pacchettiCensimento(db: Censimento, config: SchedaPro, perVolta = 250): Record<string, unknown>[] {
  const operatori = db.operatori;
  const delleStrutture = new Set(db.strutture.map((t) => t.schedaId));
  const pacchetti: Record<string, unknown>[] = [
    {
      operatori,
      cimiteri: db.cimiteri,
      quadranti: db.quadranti,
      viali: db.viali,
      aree: db.aree,
      config: { sezioni: config.sezioni, campi: config.campi, categorieManutenzione: config.categorieManutenzione, motiviVerifica: config.motiviVerifica },
      strutture: db.strutture,
      schede: db.schede.filter((s) => delleStrutture.has(s.id)),
    },
  ];
  const altre = db.schede.filter((s) => !delleStrutture.has(s.id));
  for (let i = 0; i < altre.length; i += perVolta) pacchetti.push({ operatori, schede: altre.slice(i, i + perVolta) });
  pacchetti.push({ operatori, manutenzioni: db.manutenzioni, verifiche: db.verifiche });
  return pacchetti;
}

/**
 * Le persone dei dati dimostrativi non esistono: nel database entrano con un'email
 * che non può ricevere posta, così nessuno può farci un account.
 */
export function personeDimostrative<T extends { id: string; email: string }>(operatori: T[]): T[] {
  return operatori.map((o) => ({ ...o, email: `${o.id}@demo.invalid` }));
}
