import { useState } from 'react';
import { DatabaseZap, LogOut, RefreshCw } from 'lucide-react';
import { useUtente } from '../data/selectors';
import { caricaDimostrativiNelDatabase } from '../data/remoto';
import { useStore } from '../data/store';
import { esciAccount, verificaAccount } from '../lib/account';
import { Mark, Wordmark } from './Logo';

/** Chi è entrato con l'account aspetta i dati dal database; se non arrivano, può riprovare o uscire. */
export function AttesaDatabase() {
  const stato = useStore((s) => s.remoto.stato);
  return (
    <div className="splash">
      <Mark size={84} />
      <Wordmark firma />
      {stato === 'errore' ? (
        <>
          <p className="callout callout--danger" role="alert">Non riesco a leggere i dati dal database. Controlla la connessione e riprova.</p>
          <div className="row mt-16">
            <button className="btn btn--primary" onClick={() => void verificaAccount()}><RefreshCw size={16} />Riprova</button>
            <button className="btn" onClick={() => void esciAccount()}><LogOut size={16} />Esci</button>
          </div>
        </>
      ) : (
        <>
          <div className="spinner" />
          <p className="muted mt-16" role="status">Leggo i dati dal database…</p>
        </>
      )}
    </div>
  );
}

/** Il database non ha ancora nessun cimitero: l'amministratore può caricarci i dati dimostrativi. */
export function DatabaseVuoto() {
  const utente = useUtente();
  const [passo, setPasso] = useState<{ fatti: number; totale: number } | null>(null);
  const [errore, setErrore] = useState<string | null>(null);

  const carica = async () => {
    setErrore(null);
    setPasso({ fatti: 0, totale: 1 });
    try {
      await caricaDimostrativiNelDatabase((fatti, totale) => setPasso({ fatti, totale }));
    } catch (e) {
      setErrore(`Il caricamento si è fermato: ${(e as Error).message}. Puoi riprovare: quello che è già arrivato resta.`);
    }
    setPasso(null);
  };

  return (
    <div className="entra">
      <div className="entra__box">
        <div className="entra__logo">
          <Mark size={64} />
          <Wordmark firma />
        </div>
        <h1 className="entra__titolo">Il database è vuoto</h1>
        {utente.amministratore ? (
          <>
            <p className="entra__nota">Non c'è ancora nessun cimitero. Per provare l'app puoi caricare nel database i dati dimostrativi: sono dati finti, gli stessi dell'ingresso dimostrativo.</p>
            {errore && <div className="callout callout--danger" role="alert">{errore}</div>}
            {passo ? (
              <p className="entra__nota" role="status">Carico i dati: {Math.round((passo.fatti / passo.totale) * 100)}%. Non chiudere la pagina.</p>
            ) : (
              <button className="btn btn--primary btn--block" onClick={() => void carica()}><DatabaseZap size={16} />Carica i dati dimostrativi</button>
            )}
          </>
        ) : (
          <p className="entra__nota">Non c'è ancora nessun cimitero. Chiedi all'amministratore di caricare i dati.</p>
        )}
        {!passo && <button className="btn btn--ghost btn--sm" onClick={() => void esciAccount()}><LogOut size={15} />Esci</button>}
      </div>
    </div>
  );
}
