/**
 * Dove sta il database di CimiTera (Supabase).
 *
 * Sono due valori pubblici: finiscono comunque dentro il sito e da soli non aprono niente,
 * perché nel database ogni tabella è chiusa da permessi. La chiave segreta non va mai qui.
 *
 * Si possono cambiare con VITE_SUPABASE_URL e VITE_SUPABASE_KEY; lasciandoli vuoti
 * l'accesso con account sparisce e l'app resta la sola versione dimostrativa.
 */
export const BACKEND = {
  url: (import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? 'https://wmsaskjiofovdmlcfwac.supabase.co',
  chiave: (import.meta.env.VITE_SUPABASE_KEY as string | undefined) ?? 'sb_publishable_qs_HNsULTqXXpvXvM_MkQA_UWgKQLG7',
};

export const BACKEND_ATTIVO = Boolean(BACKEND.url && BACKEND.chiave);
