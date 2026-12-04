import { useCallback, useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent as PuntatoreReact, type ReactNode, type RefObject } from 'react';

// Il pannello della pagina principale sul telefono: sta sopra la mappa a tutto schermo e si trascina
// dal basso tra tre altezze. È sempre alto quanto da aperto e scende sotto il bordo dello schermo:
// quanto se ne vede sta in una variabile CSS del contenitore (--foglio-h), così mentre si trascina
// si sposta soltanto, senza rifare l'impaginazione, e i comandi della mappa lo seguono.

type Tacca = 'basso' | 'medio' | 'alto';
const ORDINE: Tacca[] = ['basso', 'medio', 'alto'];
const NOME: Record<Tacca, string> = { basso: 'chiuso', medio: 'a metà', alto: 'aperto' };
/** sotto questa distanza un tocco è un tocco, non un trascinamento */
const SOGLIA = 6;
/** quanto se ne vede da chiuso: maniglia, azioni rapide e legenda. Uguale a --foglio-basso in spazi.css */
const BASSO = 156;
/** da aperto si ferma sotto i comandi in alto (menu, cimitero, campanella). Uguale a --foglio-sopra in spazi.css */
const SOPRA = 60;

/** un dito (o il mouse) che sta trascinando il pannello */
interface Presa {
  muovi: (y: number) => void;
  lascia: (y: number, t: number) => void;
  annulla: () => void;
}

export function Foglio({ contenitore, etichetta, children }: { contenitore: RefObject<HTMLDivElement | null>; etichetta: string; children: ReactNode }) {
  // all'apertura è chiuso: prima si vede la mappa, il resto si tira su (lo ha chiesto Dan)
  const [tacca, setTacca] = useState<Tacca>('basso');
  const foglio = useRef<HTMLDivElement>(null);
  const corpo = useRef<HTMLDivElement>(null);
  const taccaOra = useRef(tacca);
  taccaOra.current = tacca;
  const appenaTrascinato = useRef(false);
  const smetti = useRef<(() => void) | null>(null);

  const altezze = useCallback((): Record<Tacca, number> => {
    const tutta = contenitore.current?.clientHeight ?? window.innerHeight;
    return { basso: BASSO, medio: Math.max(BASSO, Math.round(tutta * 0.44)), alto: Math.max(BASSO, tutta - SOPRA) };
  }, [contenitore]);

  const applica = useCallback((px: number, animata: boolean) => {
    const c = contenitore.current;
    if (!c) return;
    c.classList.toggle('casa--trascina', !animata);
    c.style.setProperty('--foglio-h', `${Math.round(px)}px`);
  }, [contenitore]);

  // l'altezza della tacca scelta, anche quando il telefono ruota o la finestra cambia
  useEffect(() => {
    applica(altezze()[tacca], true);
    const f = () => applica(altezze()[tacca], false);
    window.addEventListener('resize', f);
    return () => window.removeEventListener('resize', f);
  }, [tacca, altezze, applica]);

  // quando si chiude, il contenuto torna in cima
  useEffect(() => {
    if (tacca !== 'alto') corpo.current?.scrollTo(0, 0);
  }, [tacca]);

  // se la pagina si chiude a metà di un trascinamento, gli ascolti non restano appesi
  useEffect(() => () => smetti.current?.(), []);

  /** Comincia a seguire un dito partito all'altezza y0 dello schermo, nell'istante t0. */
  const prendi = useCallback((y0: number, t0: number): Presa => {
    const c = contenitore.current;
    const f = foglio.current;
    // quanto se ne vede adesso: giusto anche se lo si afferra a metà di un'animazione
    const h0 = c && f ? c.getBoundingClientRect().bottom - f.getBoundingClientRect().top : altezze()[taccaOra.current];
    const altezzaA = (y: number) => {
      const a = altezze();
      return Math.max(a.basso, Math.min(a.alto, h0 + (y0 - y)));
    };
    return {
      muovi: (y) => applica(altezzaA(y), false),
      lascia: (y, t) => {
        // il dito si alza sopra un pulsante: quel tocco non deve premerlo
        appenaTrascinato.current = true;
        window.setTimeout(() => { appenaTrascinato.current = false; }, 80);
        const a = altezze();
        const h = altezzaA(y);
        const ora = taccaOra.current;
        const velocita = (y0 - y) / Math.max(1, t - t0); // pixel al millisecondo, positiva verso l'alto
        // uno strappo veloce va alla tacca dopo nella direzione del gesto; altrimenti vince la più vicina
        let scelta = ORDINE.reduce((m, k) => (Math.abs(a[k] - h) < Math.abs(a[m] - h) ? k : m), ORDINE[0]);
        if (scelta === ora && Math.abs(velocita) > 0.5) scelta = ORDINE[Math.max(0, Math.min(2, ORDINE.indexOf(ora) + (velocita > 0 ? 1 : -1)))];
        if (scelta === ora) applica(a[scelta], true);
        else setTacca(scelta);
      },
      annulla: () => applica(altezze()[taccaOra.current], true),
    };
  }, [contenitore, altezze, applica]);

  const sposta = (di: number) => setTacca((t) => ORDINE[Math.max(0, Math.min(2, ORDINE.indexOf(t) + di))]);
  const cicla = () => setTacca((t) => (t === 'basso' ? 'medio' : t === 'medio' ? 'alto' : 'basso'));

  // Chiuso o a metà, tutto il pannello si trascina. Il gesto si segue sulla finestra: il dito esce quasi subito
  // dal pannello, e senza "catturare" il puntatore i pulsanti dentro continuano a ricevere i loro tocchi.
  const giu = (e: PuntatoreReact<HTMLDivElement>) => {
    if (e.button !== 0 || smetti.current) return;
    const maniglia = (e.target as HTMLElement).closest('.foglio__maniglia');
    // aperto del tutto il contenuto si scorre: da qui lo si riabbassa solo dalla maniglia (il dito sul contenuto lo segue l'ascolto più sotto)
    if (taccaOra.current === 'alto' && !maniglia) return;
    const id = e.pointerId;
    const y0 = e.clientY;
    const t0 = e.timeStamp;
    let presa: Presa | null = null;
    const muovi = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      if (!presa) {
        if (Math.abs(y0 - ev.clientY) < SOGLIA) return;
        presa = prendi(y0, t0);
      }
      presa.muovi(ev.clientY);
    };
    const chiudi = () => {
      window.removeEventListener('pointermove', muovi);
      window.removeEventListener('pointerup', su);
      window.removeEventListener('pointercancel', annulla);
      smetti.current = null;
    };
    const su = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      chiudi();
      presa?.lascia(ev.clientY, ev.timeStamp);
    };
    const annulla = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      chiudi();
      presa?.annulla();
    };
    window.addEventListener('pointermove', muovi);
    window.addEventListener('pointerup', su);
    window.addEventListener('pointercancel', annulla);
    smetti.current = chiudi;
  };

  // Aperto del tutto il contenuto si scorre con il dito, e quello scorrimento è del browser. Ma quando il contenuto
  // è già in cima e il dito tira ancora verso il basso, quel gesto riabbassa il pannello: è quello che ci si aspetta.
  useEffect(() => {
    const el = corpo.current;
    if (!el) return;
    let dito: { id: number; x: number; y: number; t: number; presa: Presa | null } | null = null;
    const trova = (lista: TouchList, id: number) => Array.from(lista).find((d) => d.identifier === id);
    const inizio = (e: TouchEvent) => {
      dito = null;
      if (taccaOra.current !== 'alto' || e.touches.length !== 1 || el.scrollTop > 0) return;
      const d = e.touches[0];
      dito = { id: d.identifier, x: d.clientX, y: d.clientY, t: e.timeStamp, presa: null };
    };
    const mossa = (e: TouchEvent) => {
      if (!dito) return;
      const d = trova(e.touches, dito.id);
      if (!d) return;
      if (!dito.presa) {
        const dy = d.clientY - dito.y;
        const dx = d.clientX - dito.x;
        if (Math.abs(dy) < SOGLIA && Math.abs(dx) < SOGLIA) return;
        // il dito sale o va di lato: è uno scorrimento del contenuto, non è affare del pannello
        if (dy <= 0 || Math.abs(dx) > dy || !e.cancelable) {
          dito = null;
          return;
        }
        dito.presa = prendi(dito.y, dito.t);
      }
      if (e.cancelable) e.preventDefault();
      dito.presa.muovi(d.clientY);
    };
    const fine = (e: TouchEvent) => {
      if (!dito) return;
      const d = trova(e.changedTouches, dito.id);
      if (!d) return;
      if (e.type === 'touchcancel') dito.presa?.annulla();
      else dito.presa?.lascia(d.clientY, e.timeStamp);
      dito = null;
    };
    el.addEventListener('touchstart', inizio, { passive: true });
    el.addEventListener('touchmove', mossa, { passive: false });
    el.addEventListener('touchend', fine);
    el.addEventListener('touchcancel', fine);
    return () => {
      el.removeEventListener('touchstart', inizio);
      el.removeEventListener('touchmove', mossa);
      el.removeEventListener('touchend', fine);
      el.removeEventListener('touchcancel', fine);
    };
  }, [prendi]);

  const tasti = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowUp') { e.preventDefault(); sposta(1); }
    if (e.key === 'ArrowDown') { e.preventDefault(); sposta(-1); }
  };

  // Con la tastiera si arriva anche ai pulsanti che stanno sotto il bordo dello schermo: il pannello si apre e li mostra.
  // E il browser, per farli vedere, non deve far scorrere la pagina che sta sotto.
  const fuoco = (e: FocusEvent<HTMLDivElement>) => {
    contenitore.current?.scrollTo(0, 0);
    if (taccaOra.current === 'alto') return;
    corpo.current?.scrollTo(0, 0);
    const dove = e.target;
    if (!dove.matches(':focus-visible')) return;
    setTacca('alto');
    requestAnimationFrame(() => dove.scrollIntoView({ block: 'nearest' }));
  };

  return (
    <div
      ref={foglio}
      className={`foglio foglio--${tacca}`}
      role="region"
      aria-label={etichetta}
      onPointerDown={giu}
      onClickCapture={(e) => {
        if (!appenaTrascinato.current) return;
        appenaTrascinato.current = false;
        e.stopPropagation();
        e.preventDefault();
      }}
    >
      <button className="foglio__maniglia" onClick={cicla} onKeyDown={tasti} aria-label={`Pannello ${NOME[tacca]}: tocca o trascina per alzarlo o abbassarlo`} />
      <div ref={corpo} className="foglio__corpo" onFocus={fuoco}>{children}</div>
    </div>
  );
}
