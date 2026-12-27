// Un Supabase finto, tutto sul computer, per provare l'app con l'account senza toccare quello vero.
//
//   npm run db:finto              database vuoto (si vede la schermata "Il database è vuoto")
//   npm run db:finto -- --dati    con i dati dimostrativi già dentro
//
// Dentro c'è lo stesso database della prova (PostgreSQL in memoria + i file di supabase/migrations):
// le richieste dell'app arrivano alle funzioni vere, con i permessi veri. Di finto ci sono solo
// l'accesso (gli account di prova, qui sotto), la posta (i codici per scegliere la password non partono:
// restano qui), l'archivio dei file (in memoria) e la rete.
// Tutto sparisce quando lo si ferma.
//
// Per usarlo, l'app in sviluppo deve puntare qui: nel file .env.development.local (che non va su git)
//   VITE_SUPABASE_URL=http://localhost:54329
//   VITE_SUPABASE_KEY=finta
//
// Per provare la rete che cade, dal browser o con curl:
//   POST /finto/rete/giu      le richieste non arrivano più
//   POST /finto/rete/persa    le richieste arrivano e vengono eseguite, ma la risposta si perde
//   POST /finto/rete/su       tutto torna a funzionare
//
// Per provare la scelta della password:
//   GET  /finto/posta                  i codici "mandati", dal più vecchio
//   POST /finto/posta/un-minuto-dopo   come se fosse passato un minuto: si può chiedere un altro codice
//   POST /finto/posta/un-ora-dopo      come se fosse passata un'ora: i codici sono scaduti
//   le email che finiscono con @fuori.test sono rifiutate, come fa Supabase finché la posta non è configurata
//
// Ascolta solo su questo computer. Non usarlo per niente di vero.

import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PORTA = 54329;
const qui = dirname(fileURLToPath(import.meta.url));
const radice = join(qui, '..', '..');

// Gli account di prova. Valgono solo qui dentro.
const PASSWORD_DI_PROVA = 'prova-sul-computer';
const PERSONE = [
  { email: 'anna@prova.test', nome: 'Anna Amministratrice', ruolo: 'amministratore' },
  { email: 'omar@prova.test', nome: 'Omar Operatore', ruolo: 'operatore' },
  { email: 'ester@prova.test', nome: null }, // ha l'account ma nessuno l'ha abilitata
  { email: 'nina@prova.test', nome: 'Nina Nuova', ruolo: 'operatore', senzaAccount: true }, // l'amministratore l'ha aggiunta, la password non l'ha ancora scelta
];

const db = new PGlite();
await db.exec(readFileSync(join(qui, 'supabase-finto.sql'), 'utf8'));
const cartella = join(qui, '..', 'migrations');
for (const f of readdirSync(cartella).filter((x) => x.endsWith('.sql')).sort()) await db.exec(readFileSync(join(cartella, f), 'utf8'));

const account = new Map(); // email -> id
const password = new Map(); // email -> password: chi non l'ha ancora scelta non c'è
const confermati = new Set(); // le email confermate
for (const p of PERSONE) {
  if (p.nome) await db.query('insert into utenti (nome, ruolo, email) values ($1, $2, $3)', [p.nome, p.ruolo, p.email]);
  if (p.senzaAccount) continue;
  const { rows } = await db.query('insert into auth.users (email, email_confirmed_at) values ($1, now()) returning id', [p.email]);
  account.set(p.email, rows[0].id);
  password.set(p.email, PASSWORD_DI_PROVA);
  confermati.add(p.email);
}

/** Esegue come chi ha fatto la richiesta: i permessi sono quelli del database, non di questo file. */
async function come(chi, azione) {
  return db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claims', $1, true)", [chi ? JSON.stringify({ sub: chi, role: 'authenticated' }) : '']);
    await tx.exec(chi ? 'set local role authenticated' : 'set local role anon');
    return azione(tx);
  });
}

if (process.argv.includes('--dati')) {
  const { CONFIG_DEFAULT } = await import(pathToFileURL(join(radice, 'src', 'config', 'defaults.ts')).href);
  const { pacchettiCensimento, personeDimostrative } = await import(pathToFileURL(join(radice, 'src', 'data', 'pacchetti.ts')).href);
  const demo = JSON.parse(readFileSync(join(radice, 'public', 'demo', 'salmup-demo.json'), 'utf8'));
  for (const p of pacchettiCensimento({ ...demo, operatori: personeDimostrative(demo.operatori) }, CONFIG_DEFAULT))
    await come(account.get('anna@prova.test'), (tx) => tx.query('select importa_censimento($1)', [p]));
}

// --- l'accesso ---
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const gettone = (id) => `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: id, role: 'authenticated', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.finto`;
function chiChiede(req) {
  try {
    return JSON.parse(Buffer.from((req.headers.authorization ?? '').split('.')[1] ?? '', 'base64url').toString()).sub ?? null;
  } catch {
    return null;
  }
}
function sessione(email) {
  const id = account.get(email);
  const ora = new Date().toISOString();
  return {
    access_token: gettone(id), token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: `rinnova:${email}`,
    user: { id, aud: 'authenticated', role: 'authenticated', email, email_confirmed_at: ora, app_metadata: { provider: 'email' }, user_metadata: {}, created_at: ora, updated_at: ora },
  };
}

// --- la posta: i codici non partono, restano qui e si leggono da GET /finto/posta ---
const UN_MINUTO = 60_000; // come Supabase: un codice al minuto per indirizzo
const UN_ORA = 3_600_000; // e un codice vale un'ora
const posta = []; // { a, codice }
const codici = new Map(); // email -> { codice, chiesto, usato }

// --- le risposte, con gli stessi codici di Supabase ---
const archivio = new Map(); // percorso -> { tipo, bytes }
const statoDi = (e) => (e.code === '42501' ? 403 : e.code?.startsWith('23') ? 409 : 400);
const erroreDb = (e) => ({ code: e.code ?? 'XX000', message: e.message, details: e.detail ?? null, hint: e.hint ?? null });

async function rispondi(req, corpo) {
  const url = new URL(req.url, `http://localhost:${PORTA}`);
  const chi = chiChiede(req);
  const json = () => (corpo.length ? JSON.parse(corpo.toString('utf8')) : {});
  const percorso = url.pathname;

  if (percorso === '/auth/v1/token') {
    const d = json();
    if (url.searchParams.get('grant_type') === 'refresh_token') {
      const email = String(d.refresh_token ?? '').replace(/^rinnova:/, '');
      return account.has(email) ? [200, sessione(email)] : [400, { code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }];
    }
    const email = String(d.email ?? '').toLowerCase();
    if (!account.has(email) || password.get(email) !== d.password) return [400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' }];
    if (!confermati.has(email)) return [400, { code: 400, error_code: 'email_not_confirmed', msg: 'Email not confirmed' }];
    return [200, sessione(email)];
  }
  if (percorso === '/auth/v1/logout') return [204, null];
  if (percorso === '/auth/v1/user') {
    const email = [...account].find(([, id]) => id === chi)?.[0];
    if (!email) return [401, { code: 401, error_code: 'bad_jwt', msg: 'invalid JWT' }];
    if (req.method === 'PUT') {
      const nuova = String(json().password ?? '');
      // sotto i 6 caratteri come Supabase; le sole cifre sono rifiutate per provare una regola più severa
      if (nuova.length < 6 || /^\d+$/.test(nuova)) return [422, { code: 422, error_code: 'weak_password', msg: 'Password should be at least 6 characters.', weak_password: { reasons: ['length'] } }];
      if (password.get(email) === nuova) return [422, { code: 422, error_code: 'same_password', msg: 'New password should be different from the old password.' }];
      password.set(email, nuova);
    }
    return [200, sessione(email).user];
  }
  if (percorso === '/auth/v1/otp') {
    const d = json();
    const email = String(d.email ?? '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+$/.test(email)) return [400, { code: 400, error_code: 'validation_failed', msg: 'Unable to validate email address: invalid format' }];
    // come la posta di prova di Supabase, che scrive solo a chi gestisce il progetto
    if (email.endsWith('@fuori.test')) return [400, { code: 400, error_code: 'email_address_not_authorized', msg: 'Email address not authorized' }];
    const ultimo = codici.get(email);
    if (ultimo && Date.now() - ultimo.chiesto < UN_MINUTO) return [429, { code: 429, error_code: 'over_email_send_rate_limit', msg: 'For security purposes, you can only request this after 60 seconds.' }];
    if (!account.has(email)) {
      if (d.create_user === false) return [422, { code: 422, error_code: 'otp_disabled', msg: 'Signups not allowed for otp' }];
      // chi non ha ancora l'account lo riceve adesso, non confermato
      const { rows } = await db.query('insert into auth.users (email) values ($1) returning id', [email]);
      account.set(email, rows[0].id);
    }
    const codice = String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0');
    codici.set(email, { codice, chiesto: Date.now(), usato: false });
    posta.push({ a: email, codice });
    return [200, {}];
  }
  if (percorso === '/auth/v1/verify') {
    const d = json();
    const email = String(d.email ?? '').trim().toLowerCase();
    const atteso = codici.get(email);
    if (d.type !== 'email' || !atteso || atteso.usato || atteso.codice !== String(d.token) || Date.now() - atteso.chiesto > UN_ORA) return [403, { code: 403, error_code: 'otp_expired', msg: 'Token has expired or is invalid' }];
    atteso.usato = true;
    // l'email è confermata: il database collega l'account alla persona, se l'amministratore l'ha aggiunta
    await db.query('update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()) where id = $1', [account.get(email)]);
    confermati.add(email);
    return [200, sessione(email)];
  }

  try {
    if (percorso === '/rest/v1/utenti' && req.method === 'GET') {
      const id = (url.searchParams.get('account_id') ?? '').replace(/^eq\./, '');
      const { rows } = await come(chi, (tx) => tx.query('select id, nome, email, ruolo, colore from utenti where account_id = $1', [id]));
      if ((req.headers.accept ?? '').includes('vnd.pgrst.object')) return rows.length === 1 ? [200, rows[0]] : [406, { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: `The result contains ${rows.length} rows`, hint: null }];
      return [200, rows];
    }
    if (percorso === '/rest/v1/file_caricati' && req.method === 'POST') {
      const d = json();
      await come(chi, (tx) => tx.query('insert into file_caricati (id, percorso, mime, dimensione, caricato_da) values ($1, $2, $3, $4, $5)', [d.id, d.percorso, d.mime, d.dimensione, d.caricato_da ?? null]));
      return [201, null];
    }
    if (percorso.startsWith('/rest/v1/rpc/')) {
      const d = json();
      const chiamate = {
        leggi_censimento: ['select leggi_censimento() as r', []],
        salva_scheda: ['select salva_scheda($1, $2, $3) as r', [d.dati, d.nuova ?? false, d.chiave ?? null]],
        salva_manutenzione: ['select salva_manutenzione($1, $2, $3) as r', [d.dati, d.nuova ?? false, d.chiave ?? null]],
        salva_verifica: ['select salva_verifica($1, $2, $3) as r', [d.dati, d.nuova ?? false, d.chiave ?? null]],
        salva_impostazioni: ['select salva_impostazioni($1, $2) as r', [d.dati, d.tolti ?? {}]],
        salva_quadranti: ['select salva_quadranti($1, $2, $3) as r', [JSON.stringify(d.dati ?? null), JSON.stringify(d.tolti ?? []), JSON.stringify(d.spostate ?? {})]],
        crea_struttura: ['select crea_struttura($1, $2, $3) as r', [JSON.stringify(d.dati ?? null), JSON.stringify(d.nuove ?? null), d.chiave ?? null]],
        salva_utente: ['select salva_utente($1) as r', [JSON.stringify(d.dati ?? null)]],
        leggi_registro: ['select leggi_registro($1, $2) as r', [d.prima_di ?? null, d.quante ?? null]],
        importa_censimento: ['select importa_censimento($1) as r', [d.dati]],
      };
      const chiamata = chiamate[percorso.slice('/rest/v1/rpc/'.length)];
      if (!chiamata) return [404, { code: 'PGRST202', message: 'Could not find the function', details: null, hint: null }];
      const { rows } = await come(chi, (tx) => tx.query(...chiamata));
      return [200, rows[0].r];
    }
    if (percorso.startsWith('/storage/v1/object/archivio/')) {
      const nome = decodeURIComponent(percorso.slice('/storage/v1/object/archivio/'.length));
      if (req.method === 'POST') {
        let file = { tipo: req.headers['content-type'] ?? 'application/octet-stream', bytes: corpo };
        if (file.tipo.startsWith('multipart/form-data')) {
          const parti = await new Response(corpo, { headers: { 'content-type': file.tipo } }).formData();
          const f = [...parti.values()].find((v) => typeof v !== 'string');
          file = { tipo: f.type || 'application/octet-stream', bytes: Buffer.from(await f.arrayBuffer()) };
        }
        try {
          await come(chi, (tx) => tx.query("insert into storage.objects (bucket_id, name) values ('archivio', $1)", [nome]));
        } catch (e) {
          if (e.code === '23505') return [400, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' }];
          return [400, { statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy' }];
        }
        archivio.set(nome, file);
        return [200, { Key: `archivio/${nome}`, Id: nome }];
      }
      const { rows } = await come(chi, (tx) => tx.query("select 1 from storage.objects where bucket_id = 'archivio' and name = $1", [nome]));
      const file = archivio.get(nome);
      if (!rows.length || !file) return [400, { statusCode: '404', error: 'not_found', message: 'Object not found' }];
      return [200, file.bytes, file.tipo];
    }
  } catch (e) {
    return [statoDi(e), erroreDb(e)];
  }
  return [404, { message: `Il servizio finto non conosce ${req.method} ${percorso}` }];
}

let rete = 'su';

createServer((req, res) => {
  const pezzi = [];
  req.on('data', (p) => pezzi.push(p));
  req.on('end', async () => {
    const comuni = {
      'access-control-allow-origin': req.headers.origin ?? '*',
      'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      'access-control-allow-headers': req.headers['access-control-request-headers'] ?? '*',
      'access-control-max-age': '600',
    };
    if (req.method === 'OPTIONS') return res.writeHead(204, comuni).end();
    if (req.url.startsWith('/finto/rete/')) {
      rete = req.url.slice('/finto/rete/'.length);
      console.log(`rete: ${rete}`);
      return res.writeHead(200, { ...comuni, 'content-type': 'application/json' }).end(JSON.stringify({ rete }));
    }
    if (req.url === '/finto/posta') return res.writeHead(200, { ...comuni, 'content-type': 'application/json' }).end(JSON.stringify(posta));
    if (req.url === '/finto/posta/un-minuto-dopo' || req.url === '/finto/posta/un-ora-dopo') {
      const salto = req.url.endsWith('ora-dopo') ? UN_ORA + 1000 : UN_MINUTO;
      for (const c of codici.values()) c.chiesto -= salto;
      return res.writeHead(200, { ...comuni, 'content-type': 'application/json' }).end(JSON.stringify({ salto }));
    }
    if (rete === 'giu') return req.socket.destroy();
    let esito;
    try {
      esito = await rispondi(req, Buffer.concat(pezzi));
    } catch (e) {
      esito = [500, { message: e.message }];
    }
    if (rete === 'persa') {
      console.log(`persa la risposta a ${req.method} ${req.url.split('?')[0]}`);
      return req.socket.destroy();
    }
    const [stato, corpo, tipo] = esito;
    console.log(`${stato}  ${req.method} ${req.url.split('?')[0]}${stato >= 400 ? `  ${JSON.stringify(corpo).slice(0, 160)}` : ''}`);
    if (corpo === null) return res.writeHead(stato, comuni).end();
    if (Buffer.isBuffer(corpo)) return res.writeHead(stato, { ...comuni, 'content-type': tipo }).end(corpo);
    res.writeHead(stato, { ...comuni, 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(corpo));
  });
}).listen(PORTA, '127.0.0.1', () => {
  console.log(`Supabase finto in ascolto su http://localhost:${PORTA}${process.argv.includes('--dati') ? ' (con i dati dimostrativi)' : ' (database vuoto)'}`);
  console.log(`Account di prova: ${PERSONE.filter((p) => !p.senzaAccount).map((p) => p.email).join(', ')}. La password è scritta in questo file.`);
  console.log(`Senza account: ${PERSONE.filter((p) => p.senzaAccount).map((p) => p.email).join(', ')}. I codici per scegliere la password si leggono da GET /finto/posta.`);
});
