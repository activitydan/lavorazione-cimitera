// Accesso con email e password.
//
// L'account (email e password) lo custodisce Supabase; chi può entrare e con quale ruolo lo dice
// la tabella "utenti" del database, che scrive l'amministratore. Qui non si decide niente:
// si chiede al database chi è la persona, si leggono i suoi dati e si apre l'app con il suo ruolo.

import type { SupabaseClient } from '@supabase/supabase-js';
import { collegaDatabase, modificheInSospeso, tornaAiDatiLocali } from '../data/remoto';
import { entra, esci, toast, useStore } from '../data/store';
import type { Sessione } from '../data/types';
import { cliente as collegamento } from './supabase';

export type EsitoAccesso =
  | { ok: true }
  | { ok: false; motivo: 'credenziali' | 'email_non_confermata' | 'non_abilitato' | 'rete' };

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
  const p = await profilo(c, data.user.id);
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
  if (!useStore.getState().sessione?.account) return;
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
