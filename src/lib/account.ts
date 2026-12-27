// Accesso con email e password.
//
// L'account (email e password) lo custodisce Supabase; chi può entrare e con quale ruolo lo dice
// la tabella "utenti" del database, che scrive l'amministratore. Qui non si decide niente:
// si chiede al database chi è la persona, si leggono i suoi dati e si apre l'app con il suo ruolo.
//
// La password la sceglie la persona: scrive la sua email, riceve un codice e con quello la crea.
// Vale la prima volta e quando l'ha dimenticata. Senza il codice non si sceglie niente.

import type { SupabaseClient } from '@supabase/supabase-js';
import { collegaDatabase, modificheInSospeso, tornaAiDatiLocali } from '../data/remoto';
import { entra, esci, toast, useStore } from '../data/store';
import type { Sessione } from '../data/types';
import { CHIAVE_ACCOUNT, cliente as collegamento } from './supabase';

export type EsitoAccesso =
  | { ok: true }
  | { ok: false; motivo: 'credenziali' | 'email_non_confermata' | 'non_abilitato' | 'rete' };

export type EsitoCodice =
  | { ok: true }
  | { ok: false; motivo: 'troppe_richieste' | 'posta_non_configurata' | 'email_non_valida' | 'non_attivo' | 'posta' | 'rete' };

export type EsitoPassword =
  | { ok: true }
  // "accettato": il codice era giusto, alla prossima prova non serve più
  | { ok: false; motivo: 'codice' | 'password_debole' | 'rete'; accettato: boolean }
  // la password è salvata, ma non si entra
  | { ok: false; motivo: 'non_abilitato' | 'dati_non_letti' };

const segna = (stato: 'carico' | 'errore') => useStore.setState((s) => ({ remoto: { ...s.remoto, stato } }));

let inAscolto = false;

async function cliente(): Promise<SupabaseClient> {
  const c = await collegamento();
  if (!inAscolto) {
    inAscolto = true;
    // la sessione finisce (scaduta, chiusa da un'altra scheda del browser): si torna all'ingresso
    c.auth.onAuthStateChange((evento) => {
      if (evento === 'SIGNED_OUT' && useStore.getState().sessione?.account) void fuori();
    });
  }
  return c;
}

let uscita: Promise<void> | null = null;

/** Si torna all'ingresso, con i dati dimostrativi tenuti nel browser. */
function fuori(): Promise<void> {
  uscita ??= (async () => {
    try {
      await tornaAiDatiLocali();
    } finally {
      esci();
      uscita = null;
    }
  })();
  return uscita;
}

type Profilo = NonNullable<Sessione['account']> & { ruolo: 'operatore' | 'amministratore' };

/** La riga di "utenti" di chi ha fatto l'accesso. Il database la mostra solo a chi è abilitato. */
async function profilo(c: SupabaseClient, accountId: string): Promise<Profilo | null | 'rete'> {
  const { data, error } = await c.from('utenti').select('id, nome, email, ruolo, colore').eq('account_id', accountId).maybeSingle();
  if (error) return 'rete';
  return (data as Profilo | null) ?? null;
}

const sessioneDi = (p: Profilo): Sessione => ({
  ruolo: p.ruolo,
  // l'operatore firma con il suo nome ciò che rileva; l'amministratore lavora come ufficio
  operatoreId: p.ruolo === 'operatore' ? p.id : undefined,
  account: { id: p.id, nome: p.nome, email: p.email, colore: p.colore },
});

/** Dopo l'accesso: chi è la persona, i suoi dati, e si apre l'app. */
async function apri(c: SupabaseClient, accountId: string): Promise<{ ok: true } | { ok: false; motivo: 'non_abilitato' | 'rete' }> {
  const p = await profilo(c, accountId);
  // prima i dati, poi si entra: l'app si apre già sul censimento del database
  const letti = p !== 'rete' && p !== null && (await collegaDatabase()) === 'ok';
  if (p === 'rete' || p === null || !letti) {
    // niente sessione a metà: chi non è abilitato, o non riesce a leggere i dati, non resta con un accesso aperto
    await c.auth.signOut({ scope: 'local' }).catch(() => undefined);
    await tornaAiDatiLocali();
    return { ok: false, motivo: p === null ? 'non_abilitato' : 'rete' };
  }
  entra(sessioneDi(p));
  return { ok: true };
}

export async function accedi(email: string, password: string): Promise<EsitoAccesso> {
  let c: SupabaseClient;
  try {
    c = await cliente();
  } catch {
    return { ok: false, motivo: 'rete' };
  }
  const { data, error } = await c.auth.signInWithPassword({ email: email.trim(), password });
  if (error || !data.user) {
    if (error?.code === 'invalid_credentials') return { ok: false, motivo: 'credenziali' };
    if (error?.code === 'email_not_confirmed') return { ok: false, motivo: 'email_non_confermata' };
    return { ok: false, motivo: 'rete' };
  }
  return apri(c, data.user.id);
}

// --- la password la sceglie la persona ---

const senzaRete = (e: { name: string }) => e.name === 'AuthRetryableFetchError';

// L'email di chi ha già dato il codice giusto e deve ancora salvare la password:
// se la password viene rifiutata, o cade la rete, non gli serve un altro codice.
let conCodice: string | null = null;

/** Manda all'email un codice per scegliere la password: la prima volta, o quando la si è dimenticata. */
export async function chiediCodice(email: string): Promise<EsitoCodice> {
  let c: SupabaseClient;
  try {
    c = await cliente();
  } catch {
    return { ok: false, motivo: 'rete' };
  }
  await lasciaPassword();
  const { error } = await c.auth.signInWithOtp({ email: email.trim() });
  if (!error) return { ok: true };
  switch (error.code) {
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit':
      return { ok: false, motivo: 'troppe_richieste' };
    case 'email_address_not_authorized':
      return { ok: false, motivo: 'posta_non_configurata' };
    case 'email_address_invalid':
    case 'validation_failed':
      return { ok: false, motivo: 'email_non_valida' };
    case 'signup_disabled':
    case 'otp_disabled':
    case 'email_provider_disabled':
      return { ok: false, motivo: 'non_attivo' };
    default:
      return { ok: false, motivo: senzaRete(error) ? 'rete' : 'posta' };
  }
}

/**
 * Con il codice ricevuto via email si sceglie la password, e si entra.
 * Il codice dimostra che l'email è della persona: per questo vale anche quando la password è dimenticata.
 */
export async function scegliPassword(email: string, codice: string, password: string): Promise<EsitoPassword> {
  let c: SupabaseClient;
  try {
    c = await cliente();
  } catch {
    return { ok: false, motivo: 'rete', accettato: false };
  }
  const chi = email.trim().toLowerCase();
  if (conCodice !== chi) {
    const { data, error } = await c.auth.verifyOtp({ email: chi, token: codice.replace(/\D/g, ''), type: 'email' });
    if (error || !data.session) return { ok: false, motivo: error && senzaRete(error) ? 'rete' : 'codice', accettato: false };
    conCodice = chi;
  }
  const { error } = await c.auth.updateUser({ password });
  // la stessa password di prima va bene così: chi l'ha scritta ha appena dimostrato che l'email è sua
  if (error && error.code !== 'same_password') {
    if (error.name === 'AuthSessionMissingError') {
      // l'accesso aperto dal codice non c'è più: serve un codice nuovo
      conCodice = null;
      return { ok: false, motivo: 'codice', accettato: false };
    }
    return { ok: false, motivo: error.code === 'weak_password' ? 'password_debole' : 'rete', accettato: true };
  }
  conCodice = null;
  // chi era entrato con la password di prima, da un altro dispositivo, viene fatto uscire
  await c.auth.signOut({ scope: 'others' }).catch(() => undefined);
  const { data } = await c.auth.getSession();
  const esito = data.session ? await apri(c, data.session.user.id) : ({ ok: false, motivo: 'rete' } as const);
  if (esito.ok) return esito;
  return { ok: false, motivo: esito.motivo === 'non_abilitato' ? 'non_abilitato' : 'dati_non_letti' };
}

/** Si lascia la schermata a metà: chi aveva già dato il codice non resta con un accesso aperto. */
export async function lasciaPassword() {
  if (!conCodice) return;
  conCodice = null;
  try {
    const c = await cliente();
    await c.auth.signOut({ scope: 'local' });
  } catch {
    /* niente da chiudere */
  }
}

/** Esce dall'account e torna all'ingresso. Prima salva quello che resta da salvare. */
export async function esciAccount() {
  if (await modificheInSospeso()) {
    toast('Ci sono modifiche non ancora salvate nel database: riprova quando torna la rete', 'errore');
    return;
  }
  try {
    const c = await cliente();
    await c.auth.signOut({ scope: 'local' });
  } catch {
    /* senza rete si esce lo stesso da questo dispositivo */
  }
  await fuori();
}

/**
 * All'apertura dell'app: se si era entrati con un account, si chiede al database se vale ancora
 * e si leggono i dati. Accesso scaduto o persona disattivata: si torna all'ingresso.
 * Senza rete resta la schermata di attesa, con "Riprova".
 */
export async function verificaAccount() {
  if (!useStore.getState().sessione?.account) {
    // Nessuno è entrato con un account: un accesso rimasto a metà (codice dato, password non ancora
    // salvata, pagina chiusa) non resta su questo dispositivo. Senza scaricare la libreria.
    try {
      localStorage.removeItem(CHIAVE_ACCOUNT);
    } catch {
      /* il browser non dà l'archivio: non c'è niente da togliere */
    }
    return;
  }
  segna('carico');
  let c: SupabaseClient;
  try {
    c = await cliente();
  } catch {
    segna('errore');
    return;
  }
  const { data } = await c.auth.getSession();
  if (!data.session) {
    await fuori();
    return;
  }
  const p = await profilo(c, data.session.user.id);
  if (p === 'rete') {
    segna('errore');
    return;
  }
  if (p === null) {
    await esciAccount();
    return;
  }
  entra(sessioneDi(p));
  await collegaDatabase();
}
