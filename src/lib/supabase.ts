// Il collegamento con Supabase (account, database e archivio dei file).
// La libreria si scarica solo quando serve, così l'ingresso dimostrativo resta leggero.

import type { SupabaseClient } from '@supabase/supabase-js';
import { BACKEND, BACKEND_ATTIVO } from '../config/backend';

/** Dove il browser tiene l'accesso con l'account. */
export const CHIAVE_ACCOUNT = 'cimitera:account';

let pronto: Promise<SupabaseClient> | null = null;

export function cliente(): Promise<SupabaseClient> {
  if (!BACKEND_ATTIVO) return Promise.reject(new Error('Database non configurato'));
  pronto ??= import('@supabase/supabase-js')
    .then(({ createClient }) =>
      createClient(BACKEND.url, BACKEND.chiave, {
        auth: { storageKey: CHIAVE_ACCOUNT, detectSessionInUrl: false },
      }),
    )
    .catch((e) => {
      // senza rete la libreria non arriva: al prossimo tentativo si riprova da capo
      pronto = null;
      throw e;
    });
  return pronto;
}
