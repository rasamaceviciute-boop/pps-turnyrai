/**
 * PING PONG Spot turnyrų serveris (Google Apps Script).
 * Duomenys: Google lentelė, lapas „Turnyrai“ (vienas turnyras = viena eilutė)
 * ir lapas „Registracijos“ (žmogui skaitoma kopija su kontaktais).
 *
 * Organizatorių slaptažodžiai laikomi Script Properties, raktas ORGANIZATORIAI,
 * pvz. {"Rasa":"slaptazodis1","Teisėjas":"slaptazodis2"}.
 */
const SHEET_ID = '1QcL44DKWDSOYT7hGifFwkHk1ciIxbwO85tgb0PIWNjs';
const RATINGS_URL = 'https://raw.githubusercontent.com/rasamaceviciute-boop/pps-turnyrai/main/reitingai.json';
const NO_RATING = 0;   // reitingas = LSTA taškai; nerastam – 0
const CHUNK = 45000;     // Google lentelės langelyje telpa iki 50 000 ženklų
const CHUNKS = 8;

function doGet() {
  return out({ok: true, info: 'PING PONG Spot turnyrų serveris veikia'});
}

function doPost(e) {
  let d;
  try { d = JSON.parse(e.postData.contents); } catch (err) { return out({ok: false, error: 'Blogi duomenys'}); }
  try {
    switch (d.action) {
      case 'all': return out({ok: true, items: allTournaments().filter(t => t.id[0] !== '_').map(t => { t.players.forEach(p => { delete p.key; delete p.contact; }); return t; })});
      case 'list': return out({ok: true, items: allTournaments().filter(t => t.id[0] !== '_').map(summary).sort((a, b) => String(b.date).localeCompare(String(a.date)))});
      case 'get': {
        const t = getT(d.id);
        if (!t) return out({ok: false, error: 'Turnyras nerastas'});
        const adm = whoIs(d.token);
        (t.players || []).forEach(p => { delete p.key; if (!adm) delete p.contact; });
        if (t.id === '_lygos' && !adm) (t.leagues || []).forEach(l => l.teams.forEach(x => { delete x.email; delete x.phone; delete x.comment; }));
        return out({ok: true, t});
      }
      case 'lteam': {   // komandos registracija į lygą (be prisijungimo)
        return withLock(() => {
          const L = getT('_lygos'); const lg = L && (L.leagues || []).find(x => x.id === d.league);
          if (!lg) return out({ok: false, error: 'Lyga nerasta'});
          if (!lg.regOpen) return out({ok: false, error: 'Registracija į šią lygą baigta'});
          const tm = d.team || {}; const nm = String(tm.name || '').trim();
          if (!nm || !Array.isArray(tm.players) || tm.players.length < 2) return out({ok: false, error: 'Trūksta komandos duomenų'});
          if (lg.teams.some(x => norm(x.name) === norm(nm))) return out({ok: false, error: 'Tokia komanda jau užregistruota'});
          lg.teams.push({id: Utilities.getUuid().slice(0, 8), name: nm.slice(0, 80), captain: String(tm.captain || '').slice(0, 80), email: String(tm.email || '').slice(0, 80),
            phone: String(tm.phone || '').slice(0, 40), comment: String(tm.comment || '').slice(0, 300), players: tm.players.slice(0, 12).map(x => String(x).slice(0, 60)), at: new Date().toISOString()});
          L.version = (L.version || 0) + 1; putT(L);
          return out({ok: true});
        });
      }
      case 'login': {
        const orgs = JSON.parse(PropertiesService.getScriptProperties().getProperty('ORGANIZATORIAI') || '{}');
        const who = Object.keys(orgs).find(k => orgs[k] && orgs[k] === String(d.password || ''));
        if (!who) { Utilities.sleep(800); return out({ok: false, error: 'Neteisingas slaptažodis'}); }
        const token = Utilities.getUuid();
        CacheService.getScriptCache().put('tok_' + token, who, 21600);
        return out({ok: true, token, who});
      }
      case 'save': {
        if (!whoIs(d.token)) return out({ok: false, error: 'Reikia prisijungti'});
        return withLock(() => {
          const t = d.t; const old = getT(t.id);
          if (old && old.version !== t.version) return out({ok: false, conflict: true, error: 'Turnyras ką tik pasikeitė (galbūt kažkas užsiregistravo). Duomenys perkrauti, pakartokite veiksmą.'});
          // kontaktai neperrašomi tuščiais (jei jų nebuvo atsiųsta)
          if (old) t.players.forEach(p => { const o = old.players.find(x => x.id === p.id); if (o && !p.contact) p.contact = o.contact; if (o && o.key) p.key = o.key; });
          t.version = (t.version || 0) + 1;
          putT(t);
          return out({ok: true, t});
        });
      }
      case 'readRatings': {
        if (!whoIs(d.token)) return out({ok: false, error: 'Reikia prisijungti'});
        return out(readRatingsWithClaude(d));
      }
      case 'delete': {
        if (!whoIs(d.token)) return out({ok: false, error: 'Reikia prisijungti'});
        return withLock(() => { deleteT(d.id); return out({ok: true}); });
      }
      case 'unregister': {
        return withLock(() => {
          const t = getT(d.id);
          if (!t) return out({ok: false, error: 'Turnyras nerastas'});
          const r = checkUnregister(t, d);
          if (!r.ok) { Utilities.sleep(800); return out(r); }
          t.players = t.players.filter(p => p.id !== r.player.id); t.version = (t.version || 0) + 1;
          putT(t);
          sheet('Registracijos', ['Laikas', 'Turnyras', 'Data', 'Vardas Pavardė', 'Lytis', 'Kontaktai', 'Reitingas'])
            .appendRow([new Date(), t.name, t.date, r.player.name, 'IŠSIREGISTRAVO', r.player.contact, r.player.rating]);
          return out({ok: true, name: r.player.name});
        });
      }
      case 'register': {
        return withLock(() => {
          const t = getT(d.id);
          if (!t) return out({ok: false, error: 'Turnyras nerastas'});
          const r = validateRegistration(t, d, findRating(d.name, d.gender));
          if (!r.ok) return out(r);
          t.players.push(r.player); t.version = (t.version || 0) + 1;
          putT(t);
          sheet('Registracijos', ['Laikas', 'Turnyras', 'Data', 'Vardas Pavardė', 'Lytis', 'Kontaktai', 'Reitingas'])
            .appendRow([new Date(), t.name, t.date, r.player.name, r.player.gender === 'female' ? 'Moteris' : 'Vyras', r.player.contact, r.player.rating]);
          const p = Object.assign({}, r.player); delete p.contact; delete p.key;
          return out({ok: true, player: p});
        });
      }
    }
    return out({ok: false, error: 'Nežinomas veiksmas'});
  } catch (err) {
    return out({ok: false, error: 'Serverio klaida: ' + err.message});
  }
}

/* ---------- taisyklės (tos pačios kaip index.html) ---------- */
function norm(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z\s-]/g, ' ').replace(/[\s-]+/g, ' ').trim(); }
function niceName(s) { s = String(s || '').trim().replace(/\s+/g, ' '); if (s === s.toUpperCase()) s = s.toLowerCase(); return s.replace(/(^|[\s-])(\S)/g, (m, a, b) => a + b.toUpperCase()); }
function uid() { return Utilities.getUuid().replace(/-/g, '').slice(0, 7); }

function validateRegistration(t, d, rr) {
  const name = niceName(d.name);
  if (t.status !== 'registracija') return {ok: false, error: 'Registracija į šį turnyrą uždaryta.'};
  if (name.split(' ').length < 2) return {ok: false, error: 'Įrašykite vardą ir pavardę.'};
  if (['male', 'female'].indexOf(d.gender) < 0) return {ok: false, error: 'Pasirinkite lytį.'};
  if (t.gender === 'vyrai' && d.gender !== 'male') return {ok: false, error: 'Šis turnyras skirtas vyrams.'};
  if (t.gender === 'moterys' && d.gender !== 'female') return {ok: false, error: 'Šis turnyras skirtas moterims.'};
  if (t.maxPlayers && t.players.length >= t.maxPlayers) return {ok: false, error: 'Vietų nebeliko.'};
  if (t.players.some(p => norm(p.name) === norm(name))) return {ok: false, error: 'Žaidėjas tokiu vardu jau užregistruotas.'};
  if (t.minRank && rr.found && rr.place < t.minRank) return {ok: false, error: 'Šiame turnyre gali žaisti tik žaidėjai, kurių LSTA reitingo vieta ' + t.minRank + ' ar žemesnė (jūsų ' + rr.place + ').'};
  return {ok: true, player: {id: uid(), name, gender: d.gender, contact: String(d.contact || '').trim().slice(0, 100), key: String(d.key || '').slice(0, 40), rating: rr.rating, points: rr.found ? rr.points : null, at: new Date().toISOString()}};
}

function normContact(c) { c = String(c || '').toLowerCase().trim(); return c.indexOf('@') >= 0 ? c.replace(/\s/g, '') : c.replace(/\D/g, '').slice(-8); }
function checkUnregister(t, d) {
  if (t.status !== 'registracija') return {ok: false, error: 'Registracija baigta, išsiregistruoti nebegalima. Susisiekite su organizatoriumi.'};
  const p = t.players.find(x => norm(x.name) === norm(d.name));
  if (!p) return {ok: false, error: 'Tokio žaidėjo dalyvių sąraše nėra.'};
  return {ok: true, player: p};   // kontakto tikrinti nereikia (Rasos sprendimas 2026-12-30)
}

function ratings() {
  const c = CacheService.getScriptCache();
  const hit = c.get('reitingai');
  if (hit) return JSON.parse(hit);
  const txt = UrlFetchApp.fetch(RATINGS_URL + '?t=' + Date.now(), {muteHttpExceptions: true}).getContentText();
  const j = JSON.parse(txt);
  try { c.put('reitingai', txt, 21600); } catch (e) { /* per didelis kešui - nieko tokio */ }
  return j;
}
function findRating(name, gender) {
  const list = ratings()[gender === 'female' ? 'female' : 'male'] || [];
  const n = norm(name);
  const hits = list.filter(p => norm(p[0] + ' ' + p[1]) === n || norm(p[1] + ' ' + p[0]) === n);
  if (!hits.length) return {rating: NO_RATING, found: false};
  const best = hits.reduce((a, b) => (b[2] < a[2] ? b : a));
  return {rating: best[3] || 0, place: best[2], points: best[3] || 0, found: true};
}

/* ---------- saugykla ---------- */
function sheet(name, header) {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); sh.appendRow(header); sh.setFrozenRows(1); }
  return sh;
}
function tSheet() { return sheet('Turnyrai', ['ID', 'Pavadinimas', 'Data', 'Atnaujinta'].concat(Array.from({length: CHUNKS}, (_, i) => 'Duomenys ' + (i + 1)))); }
function rows() { const sh = tSheet(); const n = sh.getLastRow(); return n < 2 ? [] : sh.getRange(2, 1, n - 1, 4 + CHUNKS).getValues(); }
function parseRow(r) { return JSON.parse(r.slice(4).join('')); }
function allTournaments() { return rows().filter(r => r[0]).map(parseRow); }
function getT(id) { const r = rows().find(r => r[0] === id); return r ? parseRow(r) : null; }
function putT(t) {
  const sh = tSheet(); const json = JSON.stringify(t);
  if (json.length > CHUNK * CHUNKS) throw new Error('Turnyro duomenys per dideli');
  const parts = Array.from({length: CHUNKS}, (_, i) => json.slice(i * CHUNK, (i + 1) * CHUNK));
  const row = [t.id, t.name, t.date, new Date()].concat(parts);
  const all = rows(); const i = all.findIndex(r => r[0] === t.id);
  const range = i >= 0 ? sh.getRange(i + 2, 1, 1, row.length) : sh.getRange(sh.getLastRow() + 1, 1, 1, row.length);
  range.setNumberFormat('@').setValues([row]);
}
function deleteT(id) { const i = rows().findIndex(r => r[0] === id); if (i >= 0) tSheet().deleteRow(i + 2); }
function summary(t) { return {id: t.id, name: t.name, date: t.date, time: t.time, place: t.place || '', address: t.address || '', status: t.status, gender: t.gender, count: (t.players || []).length, max: t.maxPlayers, rules: t.rulesUrl || ''}; }

function whoIs(token) { return token ? CacheService.getScriptCache().get('tok_' + token) : null; }
function withLock(fn) { const l = LockService.getScriptLock(); l.waitLock(20000); try { return fn(); } finally { l.releaseLock(); } }
function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/** Paleisti vieną kartą redaktoriuje: patikrina prieigą prie lentelės ir reitingų. */
function patikrinti() {
  tSheet();
  Logger.log('Reitingų: vyrai ' + ratings().male.length + ', moterys ' + ratings().female.length);
  Logger.log('Organizatoriai: ' + Object.keys(JSON.parse(PropertiesService.getScriptProperties().getProperty('ORGANIZATORIAI') || '{}')).join(', '));
}


/* ---------- Vietinis reitingas: Claude perskaito nuotrauką ar PDF ----------
 * Raktas laikomas Script Properties, raktas ANTHROPIC_API_KEY (į naršyklę nepatenka).
 * Grąžina {ok, rows:[{name, place, points}]}.
 */
const CLAUDE_MODEL = 'claude-opus-5-5';
function readRatingsWithClaude(d) {
  const key = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
  if (!key) return {ok: false, error: 'Serveryje neįrašytas dirbtinio intelekto raktas (ANTHROPIC_API_KEY).'};
  const media = String(d.mediaType || '');
  const isPdf = media === 'application/pdf';
  if (!isPdf && !/^image\/(jpeg|png|webp|gif)$/.test(media)) return {ok: false, error: 'Netinkamas failo tipas'};
  const file = isPdf
    ? {type: 'document', source: {type: 'base64', media_type: media, data: d.data}}
    : {type: 'image', source: {type: 'base64', media_type: media, data: d.data}};
  const names = (d.names || []).slice(0, 300).join('\n');
  const prompt =
    'Tai stalo teniso reitingų sąrašas (nuotrauka arba failas). Išrašyk VISUS jame esančius žaidėjus. ' +
    'Kiekvienam: name – vardas ir pavardė taip, kaip parašyta (su lietuviškomis raidėmis); ' +
    'place – vieta sąraše (skaičius prie žaidėjo, jei yra; jei nėra – eilės numeris sąraše nuo viršaus); ' +
    'points – reitingo taškai, jei jie nurodyti atskirai nuo vietos, kitaip null. ' +
    'Jei ranka rašytas vardas neaiškus, padėti gali šis turnyro dalyvių sąrašas (bet išrašyk tik tuos, kurie tikrai yra nuotraukoje):\n' + names;
  const body = {
    model: CLAUDE_MODEL,
    max_tokens: 16000,
    fallbacks: 'default',   // jei modelis atsisako, užklausa automatiškai perduodama kitam
    output_config: {
      effort: 'medium',
      format: {type: 'json_schema', schema: {
        type: 'object', additionalProperties: false, required: ['rows'],
        properties: {rows: {type: 'array', items: {
          type: 'object', additionalProperties: false, required: ['name', 'place', 'points'],
          properties: {name: {type: 'string'}, place: {type: ['integer', 'null']}, points: {type: ['number', 'null']}}
        }}}
      }}
    },
    messages: [{role: 'user', content: [file, {type: 'text', text: prompt}]}]
  };
  const res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: {'x-api-key': key, 'anthropic-version': '2026-10-21', 'anthropic-beta': 'server-side-fallback-2026-07-01'},
    payload: JSON.stringify(body)
  });
  const code = res.getResponseCode();
  let j; try { j = JSON.parse(res.getContentText()); } catch (e) { j = {}; }
  if (code !== 200) {
    const msg = (j.error && j.error.message) || ('klaida ' + code);
    return {ok: false, error: 'Dirbtinis intelektas neatsakė: ' + msg};
  }
  if (j.stop_reason === 'refusal') return {ok: false, error: 'Dirbtinis intelektas atsisakė skaityti šį failą.'};
  if (j.stop_reason === 'max_tokens') return {ok: false, error: 'Sąrašas per ilgas vienam kartui. Nufotografuokite dalimis.'};
  const text = (j.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  let parsed; try { parsed = JSON.parse(text); } catch (e) { return {ok: false, error: 'Nepavyko perskaityti atsakymo.'}; }
  return {ok: true, rows: (parsed.rows || []).filter(r => r && r.name)};
}
