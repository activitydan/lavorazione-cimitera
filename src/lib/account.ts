// Accesso con email e password.
//
// L'account (email e password) lo custodisce Supabase; chi può entrare e con quale ruolo lo dice
// la tabella "utenti" del database, che scrive l'amministratore. Qui non si decide niente:
// si chiede al database chi è la persona e si apre l'app con il suo ruolo.
//
// La libreria di Supabase si scarica solo quando serve, così l'ingresso dimostrativo resta leggero.

import type { SupabaseClient } from '@supabase/supabase-js';
import { BACKEND, BACKEND_ATTIVO } from '../config/backend';
import { entra, esci, useStore } from '../data/store';
import type { Sessione } from '../data/types';

export type EsitoAccesso =
  | { ok: true }
  | { ok: false; motivo: 'credenziali' | 'email_non_confermata' | 'non_abilitato' | 'rete' };

let pronto: Promise<SupabaseClient> | null = null;

function cliente(): Promise<SupabaseClient> {
  if (!BACKEND_ATTIVO) return Promise.reject(new Error('Database non configurato'));
  pronto ??= import('@supabase/supabase-js').then(({ createClient }) => {
    const c = createClient(BACKEND.url, BACKEND.chiave, {
      auth: { storageKey: 'cimitera:account', detectSessionInUrl: false },
    });
    // la sessione finisce (scaduta, chiusa da un'altra scheda del browser): si torna all'ingresso
    c.auth.onAuthStateChange((evento) => {
      if (evento === 'SIGNED_OUT' && useStore.getState().sessione?.account) esci();
    });
    return c;
  });
  return pronto;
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
  if (p === 'rete' || p === null) {
    // niente sessione a metà: chi non è abilitato non resta con un accesso aperto
    await c.auth.signOut({ scope: 'local' }).catch(() => undefined);
    return { ok: false, motivo: p === 'rete' ? 'rete' : 'non_abilitato' };
  }
  entra(sessioneDi(p));
  return { ok: true };
}

/** Esce dall'account e torna all'ingresso. */
export async function esciAccount() {
  try {
    const c = await cliente();
    await c.auth.signOut({ scope: 'local' });
  } catch {
    /* senza rete si esce lo stesso da questo dispositivo */
  }
  esci();
}

/**
 * All'apertura dell'app: se si era entrati con un account, si chiede al database se vale ancora.
 * Accesso scaduto o persona disattivata: si torna all'ingresso. Ruolo cambiato: si aggiorna.
 * Senza rete non si butta fuori nessuno.
 */
export async function verificaAccount() {
  if (!useStore.getState().sessione?.account) return;
  let c: SupabaseClient;
  try {
    c = await cliente();
  } catch {
    return;
  }
  const { data } = await c.auth.getSession();
  if (!data.session) {
    esci();
    return;
  }
  const p = await profilo(c, data.session.user.id);
  if (p === 'rete') return;
  if (p === null) {
    await esciAccount();
    return;
  }
  entra(sessioneDi(p));
}
