import { seleziona } from '../data/store';
import { vai } from '../router';
import { seTelefono } from './schermo';

// La mappa grande: sul computer è la pagina Mappa; sul telefono è la Dashboard, che è già la mappa a tutto schermo.

/** Apre la mappa, dovunque stia. */
export function vaiAllaMappa() {
  vai(seTelefono() ? '/' : '/mappa');
}

/**
 * Apre la mappa e vola sopra una scheda. Sul telefono la scheda resta chiusa, perché coprirebbe la mappa:
 * il punto resta segnato e si riapre toccandolo.
 */
export function mostraSullaMappa(id: string, pannello = true) {
  const telefono = seTelefono();
  vaiAllaMappa();
  seleziona(id, { vola: true, pannello: telefono ? false : pannello });
}
