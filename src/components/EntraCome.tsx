import { useState, type FormEvent } from 'react';
import { ArrowLeft, Building2, ChevronRight, ClipboardList, LogIn, Search, ShieldCheck } from 'lucide-react';
import { BACKEND_ATTIVO } from '../config/backend';
import { UFFICIO } from '../config/defaults';
import { entra, useStore } from '../data/store';
import { accedi, type EsitoAccesso } from '../lib/account';
import { vai } from '../router';
import { FIRMA, Mark, Wordmark } from './Logo';

type Motivo = Extract<EsitoAccesso, { ok: false }>['motivo'];

const ERRORI: Record<Motivo, string> = {
  credenziali: 'Email o password non corrette. Controlla e riprova.',
  email_non_confermata: 'L\'email di questo account non è ancora confermata. Apri il messaggio che hai ricevuto e conferma.',
  non_abilitato: 'Questo account non è abilitato a CimiTera. Chiedi all\'amministratore di aggiungerti agli utenti.',
  rete: 'Non riesco a collegarmi. Controlla la connessione e riprova.',
};

/** Accesso con email e password: chi può entrare e con quale ruolo lo dice il database. */
function Accedi({ indietro }: { indietro: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [attesa, setAttesa] = useState(false);
  const [errore, setErrore] = useState<Motivo | null>(null);

  const invia = async (e: FormEvent) => {
    e.preventDefault();
    if (attesa) return;
    setAttesa(true);
    setErrore(null);
    const esito = await accedi(email, password);
    if (esito.ok) {
      vai('/');
      return;
    }
    setAttesa(false);
    setErrore(esito.motivo);
  };

  return (
    <>
      <h1 className="entra__titolo">Accedi</h1>
      <form className="entra__modulo" onSubmit={invia}>
        <div className="field">
          <label htmlFor="accedi-email">Email</label>
          <input id="accedi-email" className="input" type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="accedi-password">Password</label>
          <input id="accedi-password" className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {errore && <div className="callout callout--danger" role="alert">{ERRORI[errore]}</div>}
        <button className="btn btn--primary btn--block" type="submit" disabled={attesa}>{attesa ? 'Accesso in corso…' : 'Accedi'}</button>
      </form>
      <p className="entra__nota">L'account te lo dà l'amministratore. Per ora, dopo l'accesso, i dati restano quelli dimostrativi.</p>
      <button className="btn btn--ghost btn--sm" onClick={indietro}><ArrowLeft size={15} />Indietro</button>
    </>
  );
}

/** Ingresso: con il proprio account (email e password) oppure, nella versione dimostrativa, scegliendo un ruolo senza password. */
export function EntraCome() {
  const operatori = useStore((s) => s.db.operatori);
  const agenzie = useStore((s) => s.db.agenzie).filter((a) => a.attiva && a.accesso);
  // null = scelta del ruolo; poi si sceglie chi si è
  const [scegli, setScegli] = useState<'operatore' | 'agenzia' | 'account' | null>(null);
  const scegliOperatore = scegli === 'operatore';
  const setScegliOperatore = (v: boolean) => setScegli(v ? 'operatore' : null);
  const attivi = operatori.filter((o) => o.attivo);
  const dopo = () => vai('/');

  return (
    <div className="entra">
      <div className="entra__box">
        <div className="entra__logo">
          <Mark size={64} />
          <Wordmark firma />
        </div>
        {scegli === 'account' ? (
          <Accedi indietro={() => setScegli(null)} />
        ) : scegli === 'agenzia' ? (
          <>
            <h1 className="entra__titolo">Quale agenzia?</h1>
            <div className="entra__lista">
              {agenzie.map((a) => (
                <button key={a.id} className="entra__voce" onClick={() => { entra({ ruolo: 'agenzia', agenziaId: a.id }); vai('/'); }}>
                  <span className="entra__ico"><Building2 size={20} /></span>
                  <span className="grow">
                    <b>{a.nome}</b>
                    <span>Agenzia funebre</span>
                  </span>
                  <ChevronRight size={18} />
                </button>
              ))}
            </div>
            <button className="btn btn--ghost btn--sm" onClick={() => setScegli(null)}><ArrowLeft size={15} />Indietro</button>
          </>
        ) : !scegliOperatore ? (
          <>
            <h1 className="entra__titolo">Entra come</h1>
            <div className="entra__lista">
              <button className="entra__voce" onClick={() => vai('/cittadino')}>
                <span className="entra__ico"><Search size={20} /></span>
                <span className="grow">
                  <b>Cittadino</b>
                  <span>Cerca dove si trova un defunto</span>
                </span>
                <ChevronRight size={18} />
              </button>
              <button className="entra__voce" onClick={() => setScegliOperatore(true)}>
                <span className="entra__ico"><ClipboardList size={20} /></span>
                <span className="grow">
                  <b>Operatore</b>
                  <span>Censimento sul campo e lavoro d'ufficio</span>
                </span>
                <ChevronRight size={18} />
              </button>
              {agenzie.length > 0 && (
                <button className="entra__voce" onClick={() => setScegli('agenzia')}>
                  <span className="entra__ico"><Building2 size={20} /></span>
                  <span className="grow">
                    <b>Agenzia funebre</b>
                    <span>Le tue operazioni e le richieste all'ufficio</span>
                  </span>
                  <ChevronRight size={18} />
                </button>
              )}
              <button className="entra__voce" onClick={() => { entra({ ruolo: 'amministratore' }); dopo(); }}>
                <span className="entra__ico"><ShieldCheck size={20} /></span>
                <span className="grow">
                  <b>Amministratore</b>
                  <span>{UFFICIO}: tutto, più operatori e impostazioni</span>
                </span>
                <ChevronRight size={18} />
              </button>
            </div>
            <p className="entra__nota">Versione dimostrativa: si entra senza password e i dati sono inventati.</p>
            {BACKEND_ATTIVO && (
              <div className="entra__account">
                <button className="btn btn--block" onClick={() => setScegli('account')}><LogIn size={16} />Accedi con email e password</button>
              </div>
            )}
          </>
        ) : (
          <>
            <h1 className="entra__titolo">Chi sei?</h1>
            <div className="entra__lista">
              {attivi.map((o) => (
                <button key={o.id} className="entra__voce" onClick={() => { entra({ ruolo: o.ruolo === 'Amministratore' ? 'amministratore' : 'operatore', operatoreId: o.id }); dopo(); }}>
                  <span className="avatar" style={{ borderColor: o.colore }}>{o.nome.split(/\s+/).map((p) => p[0]).slice(0, 2).join('')}</span>
                  <span className="grow">
                    <b>{o.nome}</b>
                    <span>{o.ruolo}</span>
                  </span>
                  <ChevronRight size={18} />
                </button>
              ))}
            </div>
            <button className="btn btn--ghost btn--sm" onClick={() => setScegliOperatore(false)}><ArrowLeft size={15} />Indietro</button>
          </>
        )}
      </div>
      <div className="entra__firma">{FIRMA}</div>
    </div>
  );
}
