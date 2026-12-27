import { useState, type FormEvent } from 'react';
import { ArrowLeft, Building2, ChevronRight, ClipboardList, LogIn, Search, ShieldCheck } from 'lucide-react';
import { BACKEND_ATTIVO } from '../config/backend';
import { UFFICIO } from '../config/defaults';
import { entra, useStore } from '../data/store';
import { accedi, chiediCodice, lasciaPassword, scegliPassword, type EsitoAccesso, type EsitoCodice, type EsitoPassword } from '../lib/account';
import { vai } from '../router';
import { FIRMA, Mark, Wordmark } from './Logo';

type Motivo = Extract<EsitoAccesso, { ok: false }>['motivo'];

const ERRORI: Record<Motivo, string> = {
  credenziali: 'Email o password non corrette. Controlla e riprova.',
  email_non_confermata: 'L\'email di questo account non è ancora confermata. Usa «Prima volta o password dimenticata?» per ricevere il codice.',
  non_abilitato: 'Questo account non è abilitato a CimiTera. Chiedi all\'amministratore di aggiungerti agli utenti.',
  rete: 'Non riesco a collegarmi. Controlla la connessione e riprova.',
};

const ERRORI_CODICE: Record<Extract<EsitoCodice, { ok: false }>['motivo'], string> = {
  troppe_richieste: 'Hai chiesto troppi codici in poco tempo. Aspetta un minuto e riprova.',
  posta_non_configurata: 'La posta di CimiTera non è ancora configurata: a questo indirizzo il codice non può partire. Chiedi all\'amministratore.',
  email_non_valida: 'Questa email non sembra giusta. Controlla e riprova.',
  non_attivo: 'La scelta della password non è attiva. Chiedi all\'amministratore.',
  posta: 'Non riesco a mandare l\'email in questo momento. Riprova più tardi.',
  rete: ERRORI.rete,
};

const ERRORI_PASSWORD: Record<Extract<EsitoPassword, { ok: false }>['motivo'], string> = {
  codice: 'Codice sbagliato o scaduto. Controlla, oppure fatti mandare un altro codice.',
  password_debole: 'Questa password è troppo debole: usane una più lunga, con lettere e numeri.',
  rete: ERRORI.rete,
  non_abilitato: 'La password è salvata, ma questo account non è abilitato a CimiTera. Chiedi all\'amministratore di aggiungerti agli utenti.',
  dati_non_letti: 'La password è salvata, ma non riesco a leggere i dati. Controlla la connessione ed entra con email e password.',
};

const PASSWORD_MINIMA = 8;

/**
 * La password la sceglie la persona: un codice mandato alla sua email dimostra che l'email è sua.
 * Serve la prima volta e quando la password è dimenticata.
 */
function CreaPassword({ emailIniziale, indietro }: { emailIniziale: string; indietro: (email: string) => void }) {
  const [passo, setPasso] = useState<'email' | 'codice' | 'salvata'>('email');
  const [email, setEmail] = useState(emailIniziale);
  const [codice, setCodice] = useState('');
  const [password, setPassword] = useState('');
  const [mostra, setMostra] = useState(false);
  // il codice è già stato accettato: resta da salvare la password
  const [accettato, setAccettato] = useState(false);
  const [altro, setAltro] = useState(false);
  const [attesa, setAttesa] = useState(false);
  const [errore, setErrore] = useState<string | null>(null);

  const chiedi = async (e?: FormEvent) => {
    e?.preventDefault();
    if (attesa) return;
    setAttesa(true);
    setErrore(null);
    const esito = await chiediCodice(email);
    setAttesa(false);
    if (!esito.ok) {
      setErrore(ERRORI_CODICE[esito.motivo]);
      return;
    }
    setAltro(passo === 'codice');
    setCodice('');
    setPasso('codice');
  };

  const salva = async (e: FormEvent) => {
    e.preventDefault();
    if (attesa) return;
    if (!accettato && codice.replace(/\D/g, '').length < 6) {
      setErrore(ERRORI_PASSWORD.codice);
      return;
    }
    if (password.length < PASSWORD_MINIMA) {
      setErrore(`La password deve avere almeno ${PASSWORD_MINIMA} caratteri.`);
      return;
    }
    setAttesa(true);
    setErrore(null);
    const esito = await scegliPassword(email, codice, password);
    if (esito.ok) {
      vai('/');
      return;
    }
    setAttesa(false);
    setErrore(ERRORI_PASSWORD[esito.motivo]);
    if ('accettato' in esito) setAccettato(esito.accettato);
    else setPasso('salvata');
  };

  const cambiaEmail = () => {
    void lasciaPassword();
    setAccettato(false);
    setErrore(null);
    setPassword('');
    setPasso('email');
  };

  if (passo === 'salvata') {
    return (
      <>
        <h1 className="entra__titolo">Password salvata</h1>
        <div className="callout callout--warn" role="alert">{errore}</div>
        <button className="btn btn--primary btn--block" onClick={() => indietro(email)}>Torna all'accesso</button>
      </>
    );
  }

  if (passo === 'email') {
    return (
      <>
        <h1 className="entra__titolo">Crea la password</h1>
        <form className="entra__modulo" onSubmit={chiedi}>
          <div className="field">
            <label htmlFor="crea-email">Email</label>
            <input id="crea-email" className="input" type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          {errore && <div className="callout callout--danger" role="alert">{errore}</div>}
          <button className="btn btn--primary btn--block" type="submit" disabled={attesa}>{attesa ? 'Invio in corso…' : 'Mandami il codice'}</button>
        </form>
        <p className="entra__nota">Vale la prima volta e quando hai dimenticato la password. Ti arriva un codice via email: serve a scegliere la password.</p>
        <button className="btn btn--ghost btn--sm" onClick={() => indietro(email)}><ArrowLeft size={15} />Indietro</button>
      </>
    );
  }

  return (
    <>
      <h1 className="entra__titolo">Scegli la password</h1>
      <form className="entra__modulo" onSubmit={salva}>
        {/* chi salva le password nel browser le lega a questa email */}
        <input type="email" autoComplete="username" value={email} readOnly hidden />
        {accettato ? (
          <div className="callout" role="status">Il codice è giusto. Resta da scegliere la password.</div>
        ) : (
          <>
            <div className="callout" role="status">
              <span>{altro ? 'Ti ho mandato un altro codice a ' : 'Ti ho mandato un codice a '}<b>{email.trim()}</b>{altro ? ': vale solo l\'ultimo.' : '. Scrivilo qui sotto e scegli la password.'}</span>
            </div>
            <div className="field">
              <label htmlFor="crea-codice">Codice</label>
              <input id="crea-codice" className="input" inputMode="numeric" autoComplete="one-time-code" required autoFocus value={codice} onChange={(e) => setCodice(e.target.value)} />
            </div>
          </>
        )}
        <div className="field">
          <label htmlFor="crea-password">Nuova password</label>
          <input id="crea-password" className="input" type={mostra ? 'text' : 'password'} autoComplete="new-password" required minLength={PASSWORD_MINIMA} value={password} onChange={(e) => setPassword(e.target.value)} />
          <span className="field__hint">Almeno {PASSWORD_MINIMA} caratteri.</span>
        </div>
        <label className="row small"><input className="check" type="checkbox" checked={mostra} onChange={(e) => setMostra(e.target.checked)} />Mostra la password</label>
        {errore && <div className="callout callout--danger" role="alert">{errore}</div>}
        <button className="btn btn--primary btn--block" type="submit" disabled={attesa}>{attesa ? 'Salvataggio in corso…' : 'Salva ed entra'}</button>
      </form>
      {!accettato && <button className="btn btn--ghost btn--sm" disabled={attesa} onClick={() => void chiedi()}>Manda un altro codice</button>}
      <button className="btn btn--ghost btn--sm" onClick={cambiaEmail}><ArrowLeft size={15} />Indietro</button>
    </>
  );
}

/** Accesso con email e password: chi può entrare e con quale ruolo lo dice il database. */
function Accedi({ indietro }: { indietro: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [attesa, setAttesa] = useState(false);
  const [errore, setErrore] = useState<Motivo | null>(null);
  const [crea, setCrea] = useState(false);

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

  if (crea) return <CreaPassword emailIniziale={email} indietro={(e) => { setEmail(e); setCrea(false); }} />;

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
      <button className="btn btn--ghost btn--sm" onClick={() => { setErrore(null); setPassword(''); setCrea(true); }}>Prima volta o password dimenticata?</button>
      <p className="entra__nota">Ti aggiunge l'amministratore, con la tua email. Con l'account lavori sui dati del database.</p>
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
