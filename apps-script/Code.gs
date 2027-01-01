/**
 * PING PONG Spot turnyrų serveris (Google Apps Script).
 * Duomenys: Google lentelė, lapas „Turnyrai“ (vienas turnyras = viena eilutė)
 * ir lapas „Registracijos“ (žmogui skaitoma kopija su kontaktais).
 *
 * Script Properties:
 *   ORGANIZATORIAI – ADMINISTRATORIAI, pvz. {"Rasa":"slaptazodis"} (mato ir keičia viską);
 *   PASKYROS – organizatoriai, kuriami puslapio skiltyje „Organizatoriai“ (slaptažodžius mato tik administratorius).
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
      case 'all': {
        const u = whoIs(d.token), R = getT('_reitingai');
        return out({ok: true, items: allTournaments().filter(t => t.id[0] !== '_').map(t => { hidePts(t, u, R); t.players.forEach(p => { delete p.key; delete p.contact; }); t.rlist = listKey(t.owner); delete t.owner; return t; })});
      }
      case 'list': {
        const u = whoIs(d.token);   // can – ar prisijungęs žmogus gali tvarkyti turnyrą
        return out({ok: true, auth: !!u, items: allTournaments().filter(t => t.id[0] !== '_').map(t => Object.assign(summary(t), u && canEdit(t, u) ? {can: true} : {})).sort((a, b) => String(b.date).localeCompare(String(a.date)))});
      }
      case 'get': {
        const t = getT(d.id);
        if (!t) return out({ok: false, error: 'Turnyras nerastas'});
        const u = whoIs(d.token), can = canEdit(t, u);
        if (t.rtype === 'vietinis' && !can) hidePts(t, u, getT('_reitingai'));
        forUser(t, u, t.id === '_reitingai' && u && !u.admin ? getT('_lygos') : null);
        return out({ok: true, t, can, auth: !!u, me: u ? listKey(u.id) : ''});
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
          lg.v = (lg.v || 0) + 1; L.version = (L.version || 0) + 1; putT(L);
          return out({ok: true});
        });
      }
      case 'login': {
        const pw = String(d.password || '').trim();
        const u = pw && users().find(x => x.hash === sha(x.salt + ':' + pw));
        if (!u) { Utilities.sleep(800); return out({ok: false, error: 'Neteisingas slaptažodis'}); }
        return out({ok: true, token: newToken(u), who: u.name, role: u.admin ? 'admin' : 'org'});
      }
      case 'orgList': case 'orgCreate': case 'orgReset': case 'orgDelete': case 'export': {
        const u = whoIs(d.token);
        if (!u) return out({ok: false, error: 'Reikia prisijungti'});
        if (!u.admin) return out({ok: false, error: 'Tai gali tik administratorius.'});
        return withLock(() => out(orgAction(d, u)));
      }
      case 'setPass': {   // savo slaptažodžio keitimas į sugalvotą
        const u = whoIs(d.token);
        if (!u) return out({ok: false, error: 'Reikia prisijungti'});
        return withLock(() => {
          const pw = String(d.password || '').trim(), err = passErr(pw);
          if (err) return out({ok: false, error: err});
          if (users().some(x => x.id !== u.id && x.hash === sha(x.salt + ':' + pw))) return out({ok: false, error: 'Šis slaptažodis netinka, sugalvokite kitą.'});
          if (u.admin) { const a = props('ORGANIZATORIAI'); a[u.name] = pw; setProps('ORGANIZATORIAI', a); }
          else { const l = props('PASKYROS'); l.find(x => x.id === u.id).pass = pw; setProps('PASKYROS', l); }
          return out({ok: true, token: newToken(users().find(x => x.id === u.id))});
        });
      }
      case 'file': return out(getFile(String(d.id || '')));
      case 'fileUp': {
        const u = whoIs(d.token);
        if (!u) return out({ok: false, error: 'Reikia prisijungti'});
        return withLock(() => out(putFile(d, u)));
      }
      case 'save': {
        const u = whoIs(d.token);
        if (!u) return out({ok: false, error: 'Reikia prisijungti'});
        return withLock(() => {
          const t = d.t || {}; const old = getT(t.id);
          if (old && old.version !== t.version) return out({ok: false, conflict: true, error: 'Turnyras ką tik pasikeitė (galbūt kažkas užsiregistravo). Duomenys perkrauti, pakartokite veiksmą.'});
          const err = guardSave(old, t, u);
          if (err) return out({ok: false, error: err});
          // kontaktai neperrašomi tuščiais (jei jų nebuvo atsiųsta)
          if (old) (t.players || []).forEach(p => { const o = (old.players || []).find(x => x.id === p.id); if (o && !p.contact) p.contact = o.contact; if (o && o.key) p.key = o.key; });
          t.version = (t.version || 0) + 1;
          putT(t);
          if (old && old.rulesFile && (!t.rulesFile || t.rulesFile.id !== old.rulesFile.id)) dropFile(old.rulesFile.id, u);
          return out({ok: true, t});
        });
      }
      case 'lsave': case 'ldelete': {   // lygos: kiekviena saugoma atskirai
        const u = whoIs(d.token);
        return withLock(() => {
          const L = getT('_lygos') || {id: '_lygos', name: 'Lygos', players: [], leagues: []}; L.leagues = L.leagues || [];
          const was = L.leagues.find(l => l.id === (d.action === 'lsave' ? (d.league || {}).id : d.id)), wf = was && was.rulesFile && was.rulesFile.id;
          const err = d.action === 'lsave' ? applyLeague(L, d.league, u) : deleteLeague(L, d.id, u);
          if (err) return out({ok: false, error: err, conflict: /ką tik/.test(err)});
          L.version = (L.version || 0) + 1; putT(L);
          if (wf && (d.action === 'ldelete' || !d.league.rulesFile || d.league.rulesFile.id !== wf)) dropFile(wf, u);
          if (d.action === 'ldelete') { const R = getT('_reitingai'); if (R && R.lists && R.lists['lyga:' + d.id]) { delete R.lists['lyga:' + d.id]; R.version = (R.version || 0) + 1; putT(R); } }
          return out({ok: true});
        });
      }
      case 'rlist': case 'snapLsta': {   // vietiniai reitingai; mėnesio LSTA taškų užfiksavimas
        const u = whoIs(d.token);
        if (!u) return out({ok: false, error: 'Reikia prisijungti'});
        return withLock(() => {
          const R = getT('_reitingai') || {id: '_reitingai', name: 'Reitingai', players: []}; R.lsta = R.lsta || {};
          if (d.action === 'snapLsta') {
            const m = Utilities.formatDate(new Date(), 'Europe/Vilnius', 'yyyy-MM');
            const r = ratings(true), s = R.lsta[m], rd = r.reitingo_data || '';
            if (!(r.male || []).length || (s && !(rd.slice(0, 7) === m && rd > (s.date || '')))) return out({ok: true});   // vėliau paskelbtas šio mėnesio sąrašas pakeičia ankstesnį
            R.lsta[m] = {date: r.reitingo_data || '', male: r.male, female: r.female};
            Object.keys(R.lsta).sort().slice(0, -3).forEach(k => { delete R.lsta[k]; });
          } else {
            const key = String(d.key || ''), L = key.slice(0, 5) === 'lyga:' ? getT('_lygos') : null, lg = leagueOf(key, L);
            const err = applyList(R, d, u, L, lg ? lg.name : key === 'admin' ? (u.admin ? u.name : '') : (users().find(x => x.id === key) || {}).name, Utilities.formatDate(new Date(), 'Europe/Vilnius', 'yyyy-MM'));
            if (err) return out({ok: false, error: err});
          }
          R.version = (R.version || 0) + 1; putT(R);
          return out({ok: true});
        });
      }
      case 'readRatings': {
        if (!whoIs(d.token)) return out({ok: false, error: 'Reikia prisijungti'});
        return out(readRatingsWithClaude(d));
      }
      case 'delete': {
        const u = whoIs(d.token);
        if (!u) return out({ok: false, error: 'Reikia prisijungti'});
        return withLock(() => {
          const t = getT(d.id);
          if (t && !canEdit(t, u)) return out({ok: false, error: 'Šį turnyrą tvarko kitas organizatorius.'});
          deleteT(d.id); if (t && t.rulesFile) dropFile(t.rulesFile.id, u);
          return out({ok: true});
        });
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

function ratings(fresh) {
  const c = CacheService.getScriptCache();
  const hit = c.get('reitingai');
  if (hit && !fresh) return JSON.parse(hit);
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
/* ---------- nuostatų failai (lapas „Failai“: viena dalis = viena eilutė) ---------- */
const FILE_TYPES = {pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png'};
const FILE_MAX = 5 * 1024 * 1024 * 4 / 3 + 8;
function fSheet() { return sheet('Failai', ['ID', 'Dalis', 'Pavadinimas', 'Tipas', 'Savininkas', 'Duomenys']); }
function fileRows(sh, id) {   // [pirma eilutė, kiek]
  const n = sh.getLastRow(); if (n < 2) return null;
  const ids = sh.getRange(2, 1, n - 1, 1).getValues().map(r => r[0]), i = ids.indexOf(id);
  return i < 0 ? null : [i + 2, ids.lastIndexOf(id) - i + 1];
}
function putFile(d, u) {
  const name = String(d.name || '').slice(-120), type = FILE_TYPES[(name.split('.').pop() || '').toLowerCase()], data = String(d.data || '');
  if (!type) return {ok: false, error: 'Tinka PDF, Word arba nuotrauka (JPG, PNG).'};
  if (!data || !/^[A-Za-z0-9+/]+=*$/.test(data)) return {ok: false, error: 'Failas tuščias arba sugadintas.'};
  if (data.length > FILE_MAX) return {ok: false, error: 'Failas per didelis (daugiausia 5 MB).'};
  const sh = fSheet(), id = 'f' + Utilities.getUuid().replace(/-/g, '').slice(0, 16), part = [];
  for (let i = 0; i * CHUNK < data.length; i++) part.push([id, String(i), name, type, u.id, 'x' + data.slice(i * CHUNK, (i + 1) * CHUNK)]);
  const at = sh.getLastRow() + 1, need = at + part.length - 1 - sh.getMaxRows();
  if (need > 0) sh.insertRowsAfter(sh.getMaxRows(), need);
  sh.getRange(at, 1, part.length, 6).setNumberFormat('@').setValues(part);
  return {ok: true, file: {id, name}};
}
function getFile(id) {
  const sh = fSheet(), r = id && fileRows(sh, id); if (!r) return {ok: false, error: 'Failas nerastas'};
  const v = sh.getRange(r[0], 1, r[1], 6).getValues();
  return {ok: true, name: v[0][2], type: v[0][3], data: v.map(x => String(x[5]).slice(1)).join('')};
}
function dropFile(id, u) {
  const sh = fSheet(), r = fileRows(sh, id); if (!r) return;
  if (!u.admin && sh.getRange(r[0], 5, 1, 1).getValues()[0][0] !== u.id) return;
  sh.deleteRows(r[0], r[1]);
}
function summary(t) { return {id: t.id, name: t.name, date: t.date, time: t.time, place: t.place || '', address: t.address || '', status: t.status, gender: t.gender, count: (t.players || []).length, max: t.maxPlayers, rules: t.rulesFile ? '#/failas/' + t.rulesFile.id : t.rulesUrl || ''}; }

/* ---------- teisės (tos pačios taisyklės index.html ir Code.gs) ----------
   Administratorius – viskas. Organizatorius – tik savo turnyrai, savo lygos ir savo vietinis reitingas.
   Vietiniai reitingai: _reitingai.lists[raktas]; raktas – organizatoriaus id, „admin“ arba „lyga:<id>“. */
const LIST_HIST = 3;
function canEdit(t, u) { return !!u && (u.admin || (!!t.owner && t.owner === u.id)); }
function listKey(owner) { return owner && owner[0] === 'o' ? owner : 'admin'; }   // be savininko – administratoriaus
function leagueOf(key, L) { return key.slice(0, 5) === 'lyga:' ? ((L && L.leagues) || []).find(l => 'lyga:' + l.id === key) : null; }
function canList(key, u, L) { const lg = leagueOf(key, L); return !!u && (u.admin || key === u.id || (!!lg && canEdit(lg, u))); }
// patikrina ir sutvarko saugomą turnyrą; grąžina klaidos tekstą arba ''
function guardSave(old, t, u) {
  if (!u) return 'Reikia prisijungti';
  if (!t || typeof t.id !== 'string' || !t.id) return 'Blogi duomenys';
  if (t.id[0] === '_') return 'Puslapis atnaujintas. Paspauskite F5 ir pakartokite.';
  if (old && !canEdit(old, u)) return 'Šį turnyrą tvarko kitas organizatorius.';
  delete t.rlist; delete t.ptsHidden; cleanFile(t); if (t.rtype === 'be') (t.players || []).forEach(p => { p.rating = 0; delete p.manual; });
  if (!u.admin) {
    t.owner = old ? old.owner : u.id;
    if (t.rtype !== 'vietinis') (t.players || []).forEach(p => {   // LSTA taškų organizatorius nekeičia
      const o = old && old.rtype !== 'vietinis' && (old.players || []).find(x => x.id === p.id);
      if (o && o.manual) { p.manual = true; p.rating = o.rating; } else delete p.manual;
    });
  } else if (!old && !t.owner) t.owner = u.id;
  return '';
}
function cleanFile(t) { const f = t.rulesFile; if (f && !/^f[a-z0-9]{6,40}$/.test(f.id)) delete t.rulesFile; else if (f) t.rulesFile = {id: f.id, name: String(f.name || 'Nuostatai').slice(0, 120)}; }
function passErr(p) { return p.length < 8 ? 'Slaptažodis turi būti bent 8 ženklų.' : p.length > 60 ? 'Slaptažodis per ilgas.' : /\s/.test(p) ? 'Slaptažodyje negali būti tarpų.' : ''; }
// op = vis – viešas / neviešas (priv)
// vietinio reitingo sąrašas: op = set (įkelti) | undo (grąžinti ankstesnį) | del (ištrinti) | add / edit / remove (vienas žaidėjas)
// Pataisymai galioja nuo einamojo mėnesio 1 d.: pradinio mėnesio sąraše keičiama eilutė, vėliau – įrašas „adj“.
function applyList(R, d, u, L, name, month) {
  const key = String(d.key || ''); R.lists = R.lists || {};
  if (!u) return 'Reikia prisijungti';
  if (!key || (key.slice(0, 5) === 'lyga:' && !leagueOf(key, L) && d.op !== 'del')) return 'Lyga nerasta';
  if (!canList(key, u, L)) return 'Šį reitingą tvarko kitas organizatorius.';
  const old = R.lists[key], hist = (old && old.hist) || [];
  if (d.op === 'del') { delete R.lists[key]; return ''; }
  if (d.op === 'vis') { if (!old) return 'Sąrašas nerastas'; if (d.priv) old.priv = true; else delete old.priv; return ''; }
  if (d.op === 'undo') {
    if (!hist.length) return 'Ankstesnio sąrašo nėra.';
    const cur = {month: old.month, rows: old.rows, source: old.source, at: old.at, adj: old.adj};
    R.lists[key] = Object.assign({name: old.name}, hist[0], {hist: [cur].concat(hist.slice(1))}, old.priv ? {priv: true} : {}); return '';
  }
  if (d.op === 'add' || d.op === 'edit' || d.op === 'remove') {
    const nm = String(d.name || '').trim().replace(/\s+/g, ' ').slice(0, 80), to = String(d.to || nm).trim().replace(/\s+/g, ' ').slice(0, 80), pts = Math.round((+d.pts || 0) * 100) / 100;
    if (!nm || !to) return 'Įrašykite vardą ir pavardę.';
    if (pts < 0 || pts > 100000) return 'Netinkami taškai.';
    if (!old && d.op !== 'add') return 'Sąrašas nerastas';
    const x = old || (R.lists[key] = {name: name || '', month, rows: [], source: '', at: '', hist: []});
    if (key.slice(0, 5) === 'lyga:' || month <= x.month) {
      const i = x.rows.findIndex(r => norm(r[0]) === norm(nm)), j = x.rows.findIndex(r => norm(r[0]) === norm(to));
      if (d.op === 'add') { if (i >= 0) return 'Toks žaidėjas sąraše jau yra.'; x.rows.push([nm, pts]); return ''; }
      if (i < 0) return 'Žaidėjas nerastas';
      if (d.op === 'remove') { x.rows.splice(i, 1); return ''; }
      if (j >= 0 && j !== i) return 'Toks žaidėjas sąraše jau yra.';
      x.rows[i] = [to, pts]; return '';
    }
    x.adj = (x.adj || []).concat([d.op === 'remove' ? {m: month, n: nm, del: 1} : {m: month, n: nm, to, pts}]).slice(-3000);
    return '';
  }
  const x = d.list || {};
  if (!/^\d{4}-\d{2}$/.test(x.month) || !Array.isArray(x.rows) || !x.rows.length) return 'Sąrašas tuščias';
  R.lists[key] = {name: name || (old && old.name) || '', month: x.month, rows: x.rows.slice(0, 2000).map(r => [String(r[0]).slice(0, 80), +r[1] || 0]), source: String(x.source || '').slice(0, 120), at: String(x.at || '').slice(0, 10),
    hist: old ? [{month: old.month, rows: old.rows, source: old.source, at: old.at, adj: old.adj}].concat(hist).slice(0, LIST_HIST) : []};
  if (x.priv === undefined ? old && old.priv : x.priv) R.lists[key].priv = true;
  return '';
}
function applyLeague(L, lg, u) {
  if (!u) return 'Reikia prisijungti';
  if (!lg || typeof lg.id !== 'string' || !lg.id || !Array.isArray(lg.teams) || !Array.isArray(lg.matches)) return 'Blogi duomenys';
  const i = L.leagues.findIndex(l => l.id === lg.id), old = L.leagues[i];
  if (old && !canEdit(old, u)) return 'Šią lygą tvarko kitas organizatorius.';
  if (old && (old.v || 0) !== (lg.v || 0)) return 'Lyga ką tik pasikeitė (galbūt užsiregistravo komanda). Duomenys perkrauti, pakartokite veiksmą.';
  if (!old && lg.v) return 'Lyga nerasta';
  delete lg.can; cleanFile(lg);
  if (!u.admin) lg.owner = old ? old.owner : u.id; else if (!old && !lg.owner) lg.owner = u.id;
  lg.v = (lg.v || 0) + 1;
  if (old) L.leagues[i] = lg; else L.leagues.push(lg);
  return '';
}
function deleteLeague(L, id, u) {
  const old = L.leagues.find(l => l.id === id);
  if (!u) return 'Reikia prisijungti';
  if (!old) return 'Lyga nerasta';
  if (!canEdit(old, u)) return 'Šią lygą tvarko kitas organizatorius.';
  L.leagues = L.leagues.filter(l => l.id !== id); return '';
}
// neviešas vietinis reitingas (list.priv): kitiems nesiunčiamas nei sąrašas, nei taškai turnyruose
function isPriv(R, key) { return !!(R && R.lists && R.lists[key] && R.lists[key].priv); }
function hidePts(t, u, R) {
  if (t.rtype !== 'vietinis' || canEdit(t, u) || !isPriv(R, listKey(t.owner))) return t;
  const ps = t.players || [], on = (t.groups && t.groups.length) || t.finals || t.bracket;   // išdėsčius lieka tik eiliškumas (lygiosioms spręsti), ne taškai
  const v = ps.map(p => +p.rating || 0).filter((x, i, a) => a.indexOf(x) === i).sort((a, b) => a - b);
  ps.forEach(p => { p.rating = on ? v.indexOf(+p.rating || 0) : 0; delete p.points; delete p.manual; });
  t.ptsHidden = true; return t;
}
// ką galima išsiųsti į naršyklę
function forUser(t, u, L) {
  if (t.id === '_lygos') (t.leagues || []).forEach(l => { l.can = canEdit(l, u); if (!l.can) { delete l.owner; l.teams.forEach(x => { delete x.email; delete x.phone; delete x.comment; }); } });
  else if (t.id === '_reitingai') Object.keys(t.lists = t.lists || {}).forEach(k => { const x = t.lists[k]; x.can = canList(k, u, L); x.undo = x.can && (x.hist || []).length > 0; delete x.hist; if (x.priv && !x.can) delete t.lists[k]; });
  else { t.rlist = listKey(t.owner); (t.players || []).forEach(p => { delete p.key; if (!canEdit(t, u)) delete p.contact; }); if (!canEdit(t, u)) delete t.owner; }
  return t;
}

/* ---------- prisijungimai ---------- */
function sha(s) { return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8).map(b => ('0' + (b & 255).toString(16)).slice(-2)).join(''); }
function props(k) { return JSON.parse(PropertiesService.getScriptProperties().getProperty(k) || 'null'); }
function setProps(k, v) { PropertiesService.getScriptProperties().setProperty(k, JSON.stringify(v)); }
// visi prisijungimai: [{id, name, admin, salt, hash}]
function users() {
  const a = props('ORGANIZATORIAI') || {};
  return Object.keys(a).filter(k => a[k]).map(k => ({id: 'a:' + k, name: k, admin: true, salt: 'a', hash: sha('a:' + a[k])}))
    .concat((props('PASKYROS') || []).map(x => ({id: x.id, name: x.name, admin: false, salt: x.id, hash: sha(x.id + ':' + x.pass)})));
}
function newToken(u) { const token = Utilities.getUuid(); CacheService.getScriptCache().put('tok_' + token, JSON.stringify({id: u.id, v: u.hash}), 21600); return token; }
// panaikinus prisijungimą ar pakeitus slaptažodį, seni prisijungimai nustoja galioti iškart
function whoIs(token) {
  const c = token && CacheService.getScriptCache().get('tok_' + token); if (!c) return null;
  let s; try { s = JSON.parse(c); } catch (e) { return null; }
  return users().find(u => u.id === s.id && u.hash === s.v) || null;
}
function genPass() {
  const ABC = 'abcdefghjkmnpqrstuvwxyz23456789';   // be panašių ženklų (l, 1, i, o, 0)
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid()).slice(0, 10).map(b => ABC[(b & 255) % ABC.length]).join('');
}
function orgAction(d, u) {
  const list = props('PASKYROS') || [];
  if (d.action === 'export') return {ok: true, items: allTournaments(), orgs: list.map(x => ({id: x.id, name: x.name, at: x.at}))};   // be slaptažodžių
  if (d.action === 'orgList') {
    const n = {}, lg = {}; allTournaments().forEach(t => {
      if (t.id === '_lygos') (t.leagues || []).forEach(l => { if (l.owner) (lg[l.owner] = lg[l.owner] || []).push({id: l.id, name: l.name, season: l.season, count: l.teams.length}); });
      else if (t.id[0] !== '_' && t.owner) (n[t.owner] = n[t.owner] || []).push(summary(t));
    });
    return {ok: true, mine: (props('ORGANIZATORIAI') || {})[u.name], backup: props('KOPIJA'), items: list.map(x => ({id: x.id, name: x.name, password: x.pass, at: x.at, tours: n[x.id] || [], leagues: lg[x.id] || []}))};
  }
  if (d.action === 'orgCreate') {
    const name = String(d.name || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    if (!name) return {ok: false, error: 'Įrašykite vardą.'};
    if (users().some(x => x.name.toLowerCase() === name.toLowerCase())) return {ok: false, error: 'Organizatorius tokiu vardu jau yra.'};
    const pass = genPass();
    list.push({id: 'o' + uid(), name, pass, at: Utilities.formatDate(new Date(), 'Europe/Vilnius', 'yyyy-MM-dd')});
    setProps('PASKYROS', list);
    return {ok: true, name, password: pass};
  }
  const x = list.find(o => o.id === d.id);
  if (!x) return {ok: false, error: 'Organizatorius nerastas'};
  if (d.action === 'orgDelete') { setProps('PASKYROS', list.filter(o => o !== x)); return {ok: true}; }
  const pass = genPass(); x.pass = pass;
  setProps('PASKYROS', list);
  return {ok: true, name: x.name, password: pass};
}
function withLock(fn) { const l = LockService.getScriptLock(); l.waitLock(20000); try { return fn(); } finally { l.releaseLock(); } }
function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* ---------- kasnaktinė kopija ----------
 * Atskira Google lentelė „PING PONG Spot turnyrai – kopijos“: kiekvienai dienai lapas (tokia pat eilučių tvarka kaip lape „Turnyrai“),
 * laikomi 30 naujausių lapų. Nuostatų failai kopijuojami po vieną kartą į lapą „Failai“. Slaptažodžiai nekopijuojami.
 * Paleidžia laikmatis (Triggers → naktineKopija, kasdien 3–4 val.). Jei nepavyksta, Google praneša el. paštu.
 * Atkurti: reikiamą eilutę iš dienos lapo nukopijuoti į lapą „Turnyrai“ (jei eilutė tokiu ID yra – ją pakeisti).
 */
const KEEP = 30;
function naktineKopija() {
  const src = withLock(() => rows().filter(r => r[0]));   // visi duomenys vienu metu
  src.forEach(parseRow);                                   // sugadinti duomenys nekopijuojami – geriau klaida ir laiškas
  const day = Utilities.formatDate(new Date(), 'Europe/Vilnius', 'yyyy-MM-dd'), stamp = Utilities.formatDate(new Date(), 'Europe/Vilnius', 'yyyy-MM-dd HH:mm');
  const orgs = (props('PASKYROS') || []).map(x => ({id: x.id, name: x.name, at: x.at}));
  const data = src.concat([['_organizatoriai', 'Organizatoriai', '', stamp, JSON.stringify({id: '_organizatoriai', name: 'Organizatoriai', players: [], items: orgs})].concat(Array(CHUNKS - 1).fill(''))]);
  const id = props('KOPIJOS_ID'), ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.create('PING PONG Spot turnyrai – kopijos');
  if (!id) setProps('KOPIJOS_ID', ss.getId());
  const tmp = day + ' (rašoma)', left = ss.getSheetByName(tmp); if (left) ss.deleteSheet(left);
  const sh = ss.insertSheet(tmp);
  sh.appendRow(['ID', 'Pavadinimas', 'Data', 'Atnaujinta'].concat(Array.from({length: CHUNKS}, (_, i) => 'Duomenys ' + (i + 1))));
  sh.getRange(2, 1, data.length, 4 + CHUNKS).setNumberFormat('@').setValues(data);
  const back = sh.getRange(2, 1, data.length, 4 + CHUNKS).getValues();
  if (back.some((r, i) => r[0] !== data[i][0] || r.slice(4).join('') !== data[i].slice(4).join(''))) throw new Error('Kopija nesutampa su duomenimis');
  const old = ss.getSheetByName(day); if (old) ss.deleteSheet(old);   // tos pačios dienos kopija pakeičiama tik kai nauja patikrinta
  sh.setName(day);
  copyFiles(ss);
  const days = ss.getSheets().map(s => s.getName()).filter(n => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort();
  days.slice(0, Math.max(0, days.length - KEEP)).forEach(n => ss.deleteSheet(ss.getSheetByName(n)));
  setProps('KOPIJA', {at: stamp, count: src.filter(r => String(r[0])[0] !== '_').length});
}
function copyFiles(ss) {
  const from = fSheet(), n = from.getLastRow(); if (n < 2) return;
  let to = ss.getSheetByName('Failai'); if (!to) { to = ss.insertSheet('Failai'); to.appendRow(['ID', 'Dalis', 'Pavadinimas', 'Tipas', 'Savininkas', 'Duomenys']); }
  const key = r => r[0] + '|' + r[1], m = to.getLastRow(), have = {};
  if (m > 1) to.getRange(2, 1, m - 1, 2).getValues().forEach(r => { have[key(r)] = 1; });
  const ids = from.getRange(2, 1, n - 1, 2).getValues().filter(r => !have[key(r)]).map(r => r[0]);
  ids.filter((x, i) => ids.indexOf(x) === i).forEach(id => {
    const r = fileRows(from, id); if (!r) return;
    const v = from.getRange(r[0], 1, r[1], 6).getValues().filter(x => x[0] === id && !have[key(x)]); if (!v.length) return;
    const at = to.getLastRow() + 1, need = at + v.length - 1 - to.getMaxRows(); if (need > 0) to.insertRowsAfter(to.getMaxRows(), need);
    to.getRange(at, 1, v.length, 6).setNumberFormat('@').setValues(v);
  });
}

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
