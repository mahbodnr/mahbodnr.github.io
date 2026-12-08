/* Bankroll · leaderboard: "Today" (UTC) and "All time" boards, plus the biggest multipliers.
   Two backends, picked automatically:
   - mahbod.me (or any host configured by window.BANKROLL_CONFIG): Supabase. The server issues each run
     (bankroll_start_run) and the bankroll-verify function replays the run's moves to work out its score, so
     players never send scores themselves. See supabase/bankroll-leaderboard.sql and supabase/functions/.
   - claude.ai page: the page's shared database (window.claude.use('db')); each player keeps one document
     scores/<id> with their bests. Nothing checks these, so that board is labelled unverified.
   With neither (opening index.html from disk), the leaderboard stays hidden.
   Runs the player seeded themselves (typed a seed, or "Try the same cards") are left out unless the
   viewer turns on "Include seeded runs". */
'use strict';

const LB = { kind:null, state:'off', period:'today', seeded:false, boards:{ today:[], week:[], daily:[] }, hands:{ today:[], week:[], daily:[] },
  me:null, myName:'', emoji:'', signedIn:false, writeFailed:false, pending:null, posting:false, backend:null, closedRun:null,
  navigate: url => { location.href = url; } };
const leaderboardAvailable = () => LB.state !== 'off';
const CLAIM_KEY = 'bankroll-claims' + KEY_NS;
const randomCode = () => { try { return crypto.randomUUID() + '-' + crypto.randomUUID(); } catch(e){ return Array.from({ length: 48 }, () => Math.floor(Math.random() * 36).toString(36)).join(''); } };

/* ---------- error reports (website and Telegram) ----------
   Uncaught errors are sent to bankroll_errors so problems on players' devices show up (supabase/bankroll-leaderboard.sql).
   Each message once per visit, at most 15 a visit; they wait in a queue until the leaderboard has connected. */
const ERR = { queue:[], seen:new Set() };
function reportError(message, source, stack){
  message = String(message || '').replace(/^Uncaught /, '').slice(0, 500);
  if (!message || /^Script error\.?$/i.test(message) || /ResizeObserver loop/i.test(message) || ERR.seen.has(message) || ERR.seen.size >= 15) return;
  ERR.seen.add(message);
  ERR.queue.push({ p_message:message, p_source:source ? String(source).slice(0, 300) : null, p_stack:stack ? String(stack).slice(0, 2000) : null,
    p_platform: onPortal() ? PORTAL : telegramLaunch() ? 'telegram' : 'web', p_client:'rules ' + RULES, p_agent:navigator.userAgent.slice(0, 300), p_page:location.pathname.slice(0, 300) });
  if (ERR.queue.length > 15) ERR.queue.shift();
  flushErrors();
}
function flushErrors(){
  if (LB.kind !== 'supabase' || !supabaseBackend.client) return;
  while (ERR.queue.length){ const e = ERR.queue.shift(); try { supabaseBackend.client.rpc('bankroll_log_error', e).then(() => {}, () => {}); } catch(x){} }
}
window.addEventListener('error', e => reportError(e.message, e.filename ? `${e.filename.split('/').pop()}:${e.lineno}:${e.colno}` : '', e.error && e.error.stack));
window.addEventListener('unhandledrejection', e => { const r = e.reason; reportError((r && r.message) || String(r), 'promise', r && r.stack); });
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const todayUTC = () => new Date().toISOString().slice(0, 10);
// the week's first day (Monday, UTC): the "This week" boards start again then
const weekUTC = () => { const d = new Date(); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
const telegramLaunch = () => (typeof BankrollTG !== 'undefined' && BankrollTG) || null;   // js/telegram.js, inside Telegram only
// infinite coins first (stored as the text 'Infinity': JSON can't hold the number), then level, coins, biggest win
const isInf = v => +v === Infinity;
const cmpNum = (x, y) => { x = +x || 0; y = +y || 0; return x === y ? 0 : x > y ? 1 : -1; };
const byScore = (a, b) => (isInf(b.peak) - isInf(a.peak)) || cmpNum(b.level, a.level) || cmpNum(b.peak, a.peak) || cmpNum(b.biggestWin, a.biggestWin);
const byMult = (a, b) => (b.mult || 0) - (a.mult || 0) || (a.at || 0) - (b.at || 0);
function refreshBoard(){
  if (document.activeElement && document.activeElement.id === 'emojiInput') return;   // (typing an emoji: the board waits)
  if (ui.modal === 'history' || ui.modal === 'over') render();
}

/* ---------- backend: claude.ai shared database ---------- */
// scores/<player>: { day, week, runs, all:{ ever, today, week }, open:{ ever, today, week } }
//   all = every run, open = unseeded runs only; each slot is { level, peak, biggestWin, hand }
//   hand = { mult, cards:[[rank, suit]…], labels, at }; "today" slots count only while day is today (UTC).
const emptySlot = () => ({ level:0, peak:0, biggestWin:0, hand:null });
function mergeSlot(cur, p){
  cur = cur || emptySlot();
  const hand = p.hand && p.hand.mult > ((cur.hand && cur.hand.mult) || 0)
    ? { mult:p.hand.mult, cards:p.hand.cards, labels:p.hand.labels, at:Date.now() } : cur.hand || null;
  return { level:Math.max(cur.level || 0, p.level), peak:Math.max(cur.peak || 0, p.peak), biggestWin:Math.max(cur.biggestWin || 0, p.biggestWin), hand };
}
// documents written before seeded runs were tracked: nearly all of those runs were fresh shuffles, so they count as both
function readDoc(r){
  if (!(r.rules >= RULES_FLOOR)) return null;    // written under rules no longer on the boards
  if (r.all) return r;
  const ever = { level:r.level || 1, peak:r.peak || 0, biggestWin:r.biggestWin || 0, hand:null };
  const slots = { ever, today:{ level:r.dayLevel || 1, peak:r.dayPeak || 0, biggestWin:r.dayWin || 0, hand:null } };
  return { day:r.day, runs:r.runs, all:slots, open:slots };
}
const claudeBackend = {
  docs: [], names: {},
  async init(host){
    const [db, user] = await Promise.all([host.use('db'), host.use('user')]);
    if (!db) return false;
    this.db = db; this.user = user;
    LB.me = user ? await user.id() : null;
    LB.signedIn = !!LB.me;
    const timer = setTimeout(() => { if (LB.state === 'loading'){ LB.state = 'slow'; refreshBoard(); } }, 10000);
    db.collection('scores').limit(500).onSnapshot(async snap => {
      clearTimeout(timer);
      this.docs = snap.docs.filter(d => d.exists).map(d => Object.assign({ id:d.id }, d.data()));
      const missing = this.docs.map(r => r.id).filter(id => !this.names[id]);
      if (this.user && missing.length){ try { Object.assign(this.names, await this.user.profiles(missing)); } catch(e){} }
      LB.state = 'ready';
      this.refresh();
    }, () => { clearTimeout(timer); LB.state = 'error'; refreshBoard(); });
    return true;
  },
  // builds the boards from the documents for the current "include seeded" choice
  refresh(){
    if (LB.state !== 'ready') return;
    const scope = LB.seeded ? 'all' : 'open', day = todayUTC();
    const person = id => ({ id, name:(this.names[id] && this.names[id].name) || 'Player', avatar:this.names[id] && this.names[id].avatarUrl });
    const week = weekUTC();
    const slots = per => this.docs.map(r => { const d = readDoc(r); if (!d) return null; const s = d[scope] && d[scope][per];
      if ((per === 'today' && d.day !== day) || (per === 'week' && d.week !== week)) return null;
      return s ? { r, s } : null; }).filter(Boolean);
    for (const per of ['today', 'week']){
      const list = slots(per);
      LB.boards[per] = list.filter(x => x.s.level > 0).map(({ r, s }) => ({ ...person(r.id), level:s.level || 1, peak:+s.peak || 0, biggestWin:+s.biggestWin || 0 })).sort(byScore).slice(0, 50);
      LB.hands[per] = list.filter(x => x.s.hand && x.s.hand.mult > 0).map(({ r, s }) => ({ ...person(r.id), ...s.hand })).sort(byMult).slice(0, 10);
    }
    checkTopHand();
    refreshBoard();
  },
  async submit(p){
    if (!LB.me) return 'not_signed_in';
    const found = this.docs.find(r => r.id === LB.me), raw = found && readDoc(found) ? found : null, cur = raw ? readDoc(raw) : { all:{}, open:{} };
    const day = todayUTC(), same = cur.day === day, week = weekUTC(), sameWeek = cur.week === week;
    const upd = (scope, on) => ({ ever: on ? mergeSlot(scope.ever, p) : scope.ever || emptySlot(),
      today: on ? mergeSlot(same ? scope.today : null, p) : same ? scope.today || emptySlot() : emptySlot(),
      week: on ? mergeSlot(sameWeek ? scope.week : null, p) : sameWeek ? scope.week || emptySlot() : emptySlot() });
    const body = { rules:RULES, day, week, runs:Math.max(cur.runs || 0, (prefs.record && prefs.record.runs) || 0, 1),
      all:upd(cur.all || {}, true), open:upd(cur.open || {}, !p.seeded) };
    const strip = o => JSON.stringify(o, (k, v) => k === 'at' ? undefined : v);
    if (raw && raw.all && strip({ rules:raw.rules, day:raw.day, week:raw.week, runs:raw.runs, all:raw.all, open:raw.open }) === strip(body)) return 'ok';
    try { await this.db.doc('scores/' + LB.me).set(JSON.parse(JSON.stringify(body, (k, v) => v === Infinity ? 'Infinity' : v))); return 'ok'; }
    catch(e){ LB.writeFailed = true; return 'denied'; }
  },
};

// the page's query string as it arrived (the game tidies the address bar soon after, see js/social.js)
const ARRIVED_QS = (() => { try { return location.search; } catch(e){ return ''; } })();

/* ---------- backend: Supabase (mahbod.me) ---------- */
const supabaseBackend = {
  async init(cfg){
    if (!window.supabase || !window.supabase.createClient) return false;
    this.cfg = cfg;
    this.client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth:{ persistSession:true, autoRefreshToken:true, detectSessionInUrl:true,
      // inside Telegram, each Telegram account its own sign-in on the device (js/core.js: TG_ID)
      ...(TG_ID ? { storageKey:'sb-bankroll-auth' + KEY_NS } : {}),
      // on CrazyGames the account's session is kept with the game's other saves (the data module), so it follows the player
      ...(SAVE_AREA ? { storage:{ getItem:k => rawGet(k), setItem:(k, v) => rawSet(k, v), removeItem:k => unstore(k) } } : {}) } });
    this.logVisit();
    // an anonymous session (a player who hasn't signed in) records runs for analysis but counts as signed out
    const setSession = session => {
      LB.anon = !!(session && session.user.is_anonymous) && !(this.portalName && session.user.id === this.portalId);   // a portal guest with a profile plays as a player
      LB.signedIn = !!session && !LB.anon; LB.me = session ? session.user.id : null;
      const md = (session && session.user.user_metadata) || {};
      LB.myName = (!LB.anon && this.portalName) || md.full_name || md.name || (session && session.user.email ? session.user.email.split('@')[0] : '');
      LB.tgId = md.telegram_id || null;
    };
    try { const { data } = await this.client.auth.getSession(); setSession(data && data.session); } catch(e){}
    if (LB.signedIn) this.loadFlags();
    this.client.auth.onAuthStateChange((event, session) => {
      const was = LB.signedIn; setSession(session);
      if (LB.signedIn && !was){ this.ensureProfile(session.user); this.claimRuns(); this.loadFlags(); if (LB.backend) syncRuns().then(() => upgradeFreshRun()); }
      refreshBoard();
    });
    // inside Telegram: sign in with the Telegram account (Google sign-in doesn't work in Telegram's browser)
    const tg = telegramLaunch();
    if (tg && tg.user && !(LB.signedIn && LB.tgId === tg.user.id)){
      if (await this.telegramSignIn()){ try { const { data } = await this.client.auth.getSession(); setSession(data && data.session); } catch(e){} }
    }
    if (LB.signedIn){ const { data } = await this.client.auth.getSession(); this.ensureProfile(data.session.user); await this.claimRuns(); }
    // not signed in: an anonymous account, so the run is still recorded (off the boards until the player signs in,
    // when claimRuns moves it to their account). Needs "Allow anonymous sign-ins" in Supabase.
    else if (!LB.anon){
      try { const { data, error } = await this.client.auth.signInAnonymously(); if (!error && data && data.session) setSession(data.session); } catch(e){}
    }
    if (onPortal() && LB.anon){ await this.portalProfile(); try { const { data } = await this.client.auth.getSession(); setSession(data && data.session); } catch(e){} }
    if (LB.anon && !onPortal()) await this.registerClaim();
    flushErrors();
    await this.refresh();
    return true;
  },
  // On a games portal (no outside sign-in): this anonymous account gets a profile with the portal's username for the
  // player (or a guest name), which makes it count on the boards and for the daily challenge (bankroll_portal_profile)
  async portalProfile(given){
    const { data: s } = await this.client.auth.getSession().catch(() => ({ data:null }));
    if (!s || !s.session) return false;
    const u = given !== undefined ? given : await Portal.user();   // given: from CrazyGames' login/logout listener
    const name = (u && u.username) || guestName();
    try { console.info('[Bankroll] CrazyGames player:', u ? u.username : 'guest (not logged in)'); } catch(e){}
    try {
      const { data, error } = await this.client.rpc('bankroll_portal_profile', { p_portal:PORTAL, p_username:name, p_avatar_url:(u && u.profilePictureUrl) || null,
        p_tz:(() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch(e){ return null; } })() });
      if (error || !data || !data.success) return false;
      this.portalId = s.session.user.id; this.portalName = data.name;
      return true;
    } catch(e){ return false; }
  },
  // A random code, kept only on this device, that later proves these anonymous runs are this player's.
  async registerClaim(){
    const list = load(CLAIM_KEY) || [];
    let c = list.find(x => x.anon === LB.me);
    if (c && c.registered) return;
    if (!c){ c = { anon:LB.me, code:randomCode(), registered:false }; list.push(c); store(CLAIM_KEY, list.slice(-5)); }
    try { const { data } = await this.client.rpc('bankroll_register_claim', { p_code:c.code }); if (data && data.success){ c.registered = true; store(CLAIM_KEY, list.slice(-5)); } } catch(e){}
  },
  // Signed in: runs played earlier on this device without an account become this account's (and count on the boards).
  async claimRuns(){
    const list = (load(CLAIM_KEY) || []).filter(c => c.registered && c.anon !== LB.me);
    if (!list.length || !LB.signedIn) return;
    let moved = 0;
    for (const c of list){
      try {
        const { data, error } = await this.client.rpc('bankroll_claim_runs', { p_code:c.code });
        if (error) continue;
        moved += (data && data.runs) || 0;
        store(CLAIM_KEY, (load(CLAIM_KEY) || []).filter(x => x.code !== c.code));    // claimed, or no longer claimable
      } catch(e){}
    }
    if (moved){ toast(`${moved} earlier run${moved > 1 ? 's' : ''} added to your account`); await this.refresh(); }
  },
  // the player's name and avatar on Bankroll's boards: Bankroll's own profile (bankroll_users), not Latent Space's
  async ensureProfile(user){
    const md = user.user_metadata || {};
    try {
      await this.client.rpc('bankroll_ensure_profile', { p_username: md.full_name || md.name || (user.email || 'player').split('@')[0],
        p_avatar_url: md.avatar_url || null, p_telegram_id: md.telegram_id || null,
        p_tz: (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch(e){ return null; } })() });   // for the afternoon reminder
    } catch(e){}
  },
  async refresh(){
    const seeded = LB.seeded;
    try {
      const calls = [];
      for (const p of ['today', 'week']){
        calls.push(this.client.rpc('bankroll_leaderboard', { p_period:p, p_include_seeded:seeded, p_limit:50 }));
        calls.push(this.client.rpc('bankroll_top_hands', { p_period:p, p_include_seeded:seeded, p_limit:10 }));
      }
      if (LB.daily && LB.daily.code) calls.push(this.client.rpc('bankroll_challenge_board', { p_code:LB.daily.code }));
      const [today, todayHands, week, weekHands, daily = {}] = await Promise.all(calls);
      const bad = [today, todayHands, week, weekHands, daily].find(r => r.error);
      if (bad) throw bad.error;
      if (seeded !== LB.seeded) return;                       // the toggle changed while this was loading
      const row = r => ({ id:r.user_id, name:r.username || 'Player', emoji:r.emoji || '', avatar:r.avatar_url, level:r.level, peak:+r.peak, biggestWin:+r.biggest_win, seeded:!!r.seeded });
      const hand = r => ({ id:r.user_id, name:r.username || 'Player', emoji:r.emoji || '', avatar:r.avatar_url, mult:+r.mult, seeded:!!r.seeded, powers:(r.hand && r.hand.powers) || [],
        cards:(r.hand && r.hand.cards) || [], labels:(r.hand && r.hand.labels) || [], pack:(r.hand && r.hand.pack) || null, at:Date.parse(r.achieved_at) || 0 });
      LB.boards.today = (today.data || []).map(row); LB.boards.week = (week.data || []).map(row);
      LB.hands.today = (todayHands.data || []).map(hand); LB.hands.week = (weekHands.data || []).map(hand);
      LB.boards.daily = ((daily.data && daily.data.players) || []).map(r => ({ id:r.user_id, name:r.name || 'Player', emoji:r.emoji || '', avatar:r.avatar_url || null, level:r.level, peak:+r.peak, biggestWin:+r.biggest_win, seeded:false, bestHand:r.best_hand || null,
        playing:!r.finished && Date.now() - (Date.parse(r.at) || 0) < 30 * 60e3 }));   // (not touched for half an hour: gone, not playing)
      LB.hands.daily = [];
      LB.state = 'ready';
      checkTopHand();
      announceBoardPlace();
    } catch(e){ LB.state = LB.boards.week.length || LB.boards.today.length ? 'ready' : 'error'; }
    refreshBoard();
  },
  // the account's own flags: a tester has every card pack unlocked (bankroll_my_flags, tools/grant-tester.mjs)
  async loadFlags(){
    try {
      const { data, error } = await this.client.rpc('bankroll_my_flags');
      if (!error && data) LB.flagsIn = true;                         // (bestLevel: the server's word from now on)
      const all = !error && !!(data && data.unlock_all);
      const best = !error && data && +data.best_level > 0 ? Math.floor(+data.best_level) : 0;   // the account's best level, on any device
      if (all !== !!LB.unlockAll || best !== (LB.bestLevel || 0)){ LB.unlockAll = all; LB.bestLevel = best; applyPrefs(); if (typeof render === 'function' && S) render(); }
      // kept on the device too, so the next opening knows the player's decks before the server answers
      if (!error && data && (!!prefs.acctAll !== all || (prefs.acctBest || 0) !== best)){ prefs.acctAll = all; prefs.acctBest = best; store(PREF_KEY, prefs); }
      // the player's emoji (shown after their name on the boards)
      if (!error && data){ const e = typeof data.emoji === 'string' ? data.emoji : ''; if (e !== (LB.emoji || '')){ LB.emoji = e; if (ui.modal === 'settings') render(); } }
      // the deck kept with the account: it's used here too; a choice made on this device the server doesn't have yet goes up
      const kept = !error && data && typeof data.pack === 'string' && /^[a-z]{2,16}$/.test(data.pack) ? data.pack : null;
      if (prefs.packSynced === false && prefs.pack) this.savePack(prefs.pack);
      else if (kept && kept !== prefs.pack && typeof packById === 'function' && packById(kept)){
        prefs.pack = kept; prefs.packSynced = true; store(PREF_KEY, prefs); applyPrefs();
        if (typeof preloadCourts === 'function') preloadCourts();
        if (typeof render === 'function' && S) render();
      }
      if (typeof packLateSwap === 'function') packLateSwap();           // (the deck may be the player's only now)
    } catch(e){}
  },
  // the player's emoji, or '' for none: true when the server took it
  async saveEmoji(emoji){
    try {
      const { data, error } = await this.client.rpc('bankroll_set_emoji', { p_emoji:emoji });
      if (error || data !== true) return false;
      LB.emoji = emoji; this.refresh();
      return true;
    } catch(e){ return false; }
  },
  // the deck the player chose, kept with their account
  async savePack(pack){
    try {
      const { data, error } = await this.client.rpc('bankroll_set_pack', { p_pack:pack });
      if (!error && data === true && prefs.pack === pack){ prefs.packSynced = true; store(PREF_KEY, prefs); }
    } catch(e){}
  },
  // the player's own latest runs (normal and daily), with every move recorded so far: another device's progress
  async myRuns(){
    try {
      const { data, error } = await this.client.rpc('bankroll_my_runs');
      return error || !data ? null : data;
    } catch(e){ return null; }
  },
  // asks the server for a run: it picks the seed unless the player chose one
  async startRun(seed, challenge){
    try {
      const args = { p_seed:seed || null, p_platform: onPortal() ? PORTAL : telegramLaunch() ? 'telegram' : 'web', p_client: 'rules ' + RULES };
      if (challenge) args.p_challenge = challenge;
      const { data, error } = await this.client.rpc('bankroll_start_run', args);
      if (error || !data) return { error:'error' };
      return data.success ? data : { error:data.error || 'error', challenge:data.challenge };
    } catch(e){ return { error:'error' }; }
  },
  // today's daily challenge: its code, and whether this player has played it
  async daily(){
    try { const { data, error } = await this.client.rpc('bankroll_daily'); return error || !data ? { error:'error' } : data; }
    catch(e){ return { error:'error' }; }
  },
  async createChallenge(runId, kind){
    try { const { data, error } = await this.client.rpc('bankroll_create_challenge', { p_run_id:runId || null, p_kind:kind === 'duel' ? 'duel' : 'group' }); return error || !data ? { error:'error' } : data; }
    catch(e){ return { error:'error' }; }
  },
  // Telegram: the bot prepares the challenge card (video, description, scores, Play button) for shareMessage
  async shareCard(code){
    const tg = telegramLaunch();
    if (!tg) return null;
    try { const { data, error } = await this.client.functions.invoke('bankroll-telegram', { body:{ initData:tg.initData, action:'share', code } }); return error || !data ? null : data.id || null; }
    catch(e){ return null; }
  },
  // the chat leaderboard (a Telegram game): post a finished run, read the scores, send the game to a chat
  async postGameScore(token, runId){
    try { const { data, error } = await this.client.functions.invoke('bankroll-telegram', { body:{ action:'gamescore', token, run_id:runId } }); return error || !data ? { error:'error' } : data; }
    catch(e){ return { error:'error' }; }
  },
  async gameScores(token){
    try { const { data, error } = await this.client.functions.invoke('bankroll-telegram', { body:{ action:'gamescores', token } }); return error || !data ? { error:'error' } : data; }
    catch(e){ return { error:'error' }; }
  },
  // Telegram: the daily has started (or ended), so the bot's message about it becomes today's leaderboard
  async dailyStarted(){
    const tg = telegramLaunch();
    if (!tg) return;
    try { await this.client.functions.invoke('bankroll-telegram', { body:{ initData:tg.initData, action:'dailystarted' } }); } catch(e){}
  },
  // a moment to share, as the bot's card (Telegram)
  async shareMoment(moment, image){
    const tg = telegramLaunch();
    if (!tg) return null;
    try {
      const body = { initData:tg.initData, action:'shareresult', moment };
      if (image) body.image = image;
      const { data, error } = await this.client.functions.invoke('bankroll-telegram', { body });
      if (error || !data || !data.id){
        // what the bot's server said, in the error log (it explains a share that didn't open)
        let why = data && data.error; try { if (!why && error && error.context && error.context.json) why = (await error.context.json()).error; } catch(e){}
        try { this.client.rpc('bankroll_log_error', { p_message:'share card failed: ' + (why || (error && error.message) || 'no id'), p_source:'shareMoment ' + (moment && moment.kind), p_stack:null,
          p_platform:'telegram', p_client:'rules ' + RULES, p_agent:navigator.userAgent.slice(0, 300), p_page:image ? 'with picture' : 'no picture' }).then(() => {}, () => {}); } catch(e){}
        return null;
      }
      return data.id;
    }
    catch(e){ return null; }
  },
  async shareGame(){
    const tg = telegramLaunch();
    if (!tg) return null;
    try { const { data, error } = await this.client.functions.invoke('bankroll-telegram', { body:{ initData:tg.initData, action:'sharegame' } }); return error || !data ? null : data.id || null; }
    catch(e){ return null; }
  },
  // a challenge's scores changed: the bot updates its cards in chats
  async pingChallenge(code){
    try { await this.client.functions.invoke('bankroll-telegram', { body:{ action:'refresh', code } }); } catch(e){}
  },
  async challengeBoard(code){
    try { const { data, error } = await this.client.rpc('bankroll_challenge_board', { p_code:code }); return error || !data ? { error:'error' } : data; }
    catch(e){ return { error:'error' }; }
  },
  // sends the run's moves; the verify function replays them and stores what the replay scored
  async submit(p){
    if (!LB.signedIn && !LB.anon) return 'not_signed_in';
    if (!p.official) return 'unofficial';
    try {
      const { data, error } = await this.client.functions.invoke('bankroll-verify', { body:{ run_id:p.runId, moves:p.moves, pack:p.pack, rules:p.rules } });
      if (error){
        const res = error.context, status = res && res.status;
        let code = '';
        try { code = (await res.json()).error || ''; } catch(e){}
        if (status === 401) return 'not_signed_in';
        // this run can't be posted: most likely another device has moved on with it (or started a newer one), so catch up
        if (status >= 400 && status < 500){ LB.closedRun = p.runId; setTimeout(() => syncRuns(), 0); return code || 'closed'; }
        return 'error';
      }
      if (data && data.success === false) return data.error || 'error';
      this.refresh();
      return 'ok';
    } catch(e){ return 'error'; }
  },
  // One visit per page load (a reload within the same tab session doesn't count again). No IDs, cookies or IP: where the
  // visitor came from, website or Telegram, phone or computer, language, and whether this browser has been here before.
  logVisit(){
    try {
      if (sessionStorage.getItem('bankroll-visit' + KEY_NS)) return;
      sessionStorage.setItem('bankroll-visit' + KEY_NS, '1');
    } catch(e){}
    let ref = '', tag = '';
    try { const r = document.referrer && new URL(document.referrer); if (r && r.host !== location.host) ref = r.host.replace(/^www\./, ''); } catch(e){}
    try { const q = new URLSearchParams(ARRIVED_QS); tag = q.get('ref') || q.get('utm_source') || q.get('src') || ''; } catch(e){}
    const tg = telegramLaunch(), today = new Date().toISOString().slice(0, 10);
    let seen = null; try { seen = rawGet('bankroll-last-visit' + KEY_NS); rawSet('bankroll-last-visit' + KEY_NS, today); } catch(e){}
    const args = { p_source: tag || ref || (tg ? 'telegram' : 'direct'), p_referrer: ref || null, p_platform: onPortal() ? PORTAL : tg ? 'telegram' : 'web',
      p_mobile: matchMedia('(pointer: coarse)').matches, p_lang: (navigator.language || '').slice(0, 12), p_new: !seen, p_new_today: seen !== today };
    this.client.rpc('bankroll_log_visit', args).then(() => {}, () => {});
  },
  // Telegram's signed launch data → the bankroll-telegram function → a one-time token → a Supabase session
  async telegramSignIn(){
    const tg = telegramLaunch();
    if (!tg) return false;
    try {
      const { data, error } = await this.client.functions.invoke('bankroll-telegram', { body:{ initData:tg.initData } });
      if (error || !data || !data.token_hash) return false;
      const res = await this.client.auth.verifyOtp({ token_hash:data.token_hash, type:'magiclink' });
      return !res.error;
    } catch(e){ return false; }
  },
  // Bankroll's own Google sign-in: straight to Google and back to this page (Latent Space's login page isn't used,
  // so Bankroll players don't get a Latent Space profile)
  async signIn(){
    if (PORTAL === 'reddit'){ toast('Log in to Reddit to post scores'); return; }   // the Reddit account is the player (reddit/)
    if (onPortal()){ if (await this.portalProfile()){ try { const { data } = await this.client.auth.getSession(); LB.anon = false; LB.signedIn = !!(data && data.session); LB.myName = this.portalName; } catch(e){} await this.refresh(); refreshBoard(); } else toast('The leaderboard can’t be reached right now'); return; }
    if (telegramLaunch()){
      if (await this.telegramSignIn()) refreshBoard(); else toast('Couldn’t sign in');
      return;
    }
    try {
      const { error } = await this.client.auth.signInWithOAuth({ provider:'google', options:{ redirectTo: location.origin + location.pathname + location.search } });
      if (error) toast('Couldn’t sign in');
    } catch(e){ toast('Couldn’t sign in'); }
  },
};

// the account's own state is in (its card packs, a run carried over from another device): js/main.js shows the table
let markAccountReady = () => {};
const accountReady = new Promise(r => { markAccountReady = r; });
async function initLeaderboard(){
  try { await initLeaderboardSteps(); } finally { markAccountReady(); }
}
async function initLeaderboardSteps(){
  const host = window.claude, cfg = window.BANKROLL_CONFIG;
  let backend = null;
  if (host && typeof host.use === 'function') backend = claudeBackend;
  else if (cfg && cfg.supabaseUrl && cfg.supabaseAnonKey) backend = supabaseBackend;
  if (!backend) return;
  LB.state = 'loading'; LB.kind = backend === claudeBackend ? 'claude' : 'supabase';
  refreshBoard();
  let ok = false;
  try { ok = await backend.init(backend === claudeBackend ? host : cfg); } catch(e){}
  // posting starts only once the backend (and the player's sign-in) is ready
  if (ok) LB.backend = backend; else LB.state = 'off';
  refreshBoard();
  if (LB.backend && LB.signedIn && LB.backend.loadFlags) await LB.backend.loadFlags();   // (the packs this account has unlocked)
  if (LB.backend){ await syncRuns(); await upgradeFreshRun(); reportProgress(); }
  markAccountReady();                                     // (the daily and the boards can follow while the game shows)
  if (ui.pendingGroup){ const c = ui.pendingGroup; ui.pendingGroup = null; offerGroup(c); }
  if (!LB.backend && ui.modal === 'joinGroup' && ui.group && ui.group.loading){ ui.group = { code:ui.group.code, error:'offline' }; render(); }
  if (LB.backend){ await loadDaily(); if (LB.daily && LB.backend.refresh) LB.backend.refresh(); refreshBoard(); afterDailyLoaded(); }
}

/* ---------- starting runs ---------- */
const officialPossible = () => !!(LB.backend && LB.backend.startRun && (LB.signedIn || LB.anon));
const isFresh = () => !!S && !S.official && Array.isArray(S.log) && S.log.length === 0 && S.phase === 'bet' && !(S.stats.cashouts > 0);
function useServerRun(run){
  newGame(run.seed, run.rules, /^DAY\d{6}$/.test(String(run.challenge || '')));   // (a run carries on under the rules it started with; the daily starts richer)
  S.seedChosen = !!run.seeded;
  S.official = { runId:run.run_id, seeded:!!run.seeded };
  S.runId = run.run_id;
  S.challenge = run.challenge || null;             // a group challenge (js/social.js)
}
// Every new run goes through here. Signed in on the website, the server issues the run first so it can be
// verified later; if the server can't be reached, the run is dealt locally and simply isn't posted.
let runStarting = false;
async function beginRun(seed, challenge){
  const chosen = cleanSeed(seed || '');
  if (challenge && !officialPossible()){ toast('Group challenges need a connection to the server'); return; }
  if (!officialPossible()){ newGame(chosen || undefined); render(); return; }
  if (runStarting) return;
  // the window stays open with its buttons busy until the server answers (or 6 seconds pass: then the run is dealt
  // locally and simply isn't posted), so the player never sees an empty table while waiting
  runStarting = true; ui.starting = true; render();
  const ask = () => Promise.race([LB.backend.startRun(chosen || null, challenge), new Promise(r => setTimeout(() => r({ error:'timeout' }), 6000))]);
  let run = await ask();
  if (run.error === 'rate_limited'){ await new Promise(r => setTimeout(r, 2100)); run = await ask(); }
  runStarting = false; ui.starting = false; ui.modal = null;
  if (challenge && !run.run_id){                    // a challenge is played on the server or not at all
    if (run.error === 'already_played'){
      // started on another device and not finished: carry on with it here
      if (isDailyCode(challenge) && await syncRuns() && isDailyRun()) return;
      openGroup(run.challenge || challenge); toast(isDailyCode(challenge) ? 'You\'ve played today\'s daily challenge' : 'You\'ve played this challenge');
    }
    else if (run.error === 'sign_in_required'){ ui.modal = 'dailySignIn'; }
    else toast(run.error === 'unknown_challenge' ? 'That challenge doesn\'t exist' : 'Couldn\'t start the challenge. Try again in a moment');
    render(); return;
  }
  if (run.run_id){
    useServerRun(run);
    if (challenge){ S.chInfo = challengeInfo(challenge); toast(S.chInfo.kind === 'duel' ? 'Duel on! Same deck as your friend, one try. Good luck!' : 'Challenge on! Same deck as everyone, one try. Good luck!'); }
  }
  else {
    newGame(chosen || undefined);
    toast(run.error === 'banned' ? 'Posting disabled for this account' : 'Offline: this run won’t be posted');
  }
  render();
}
// After the page loads or the player signs in: a run that hasn't been touched yet is swapped for a server-issued one.
async function upgradeFreshRun(){
  if (!officialPossible() || !isFresh() || runStarting) return;
  const before = S;
  runStarting = true;
  const run = await LB.backend.startRun(S.seedChosen ? S.seed : null);
  runStarting = false;
  if (!run.run_id || S !== before || !isFresh()) return;
  const keep = ui.modal;
  useServerRun(run);
  if (keep === 'history' || keep === 'settings' || keep === 'help') ui.modal = keep;
  render();
}

/* ---------- the same run on another device ----------
   A run lives on the server as its seed and every move (each report sends them). When the game opens, comes back into
   view, or a report is refused, it asks for the player's latest runs: a run another device has played on is rebuilt
   here by replaying its moves (the same rules code, with sound, effects and reporting off), so the player carries on
   where they left off; a run that has been replaced by a newer one gives way to it; and a daily challenge in progress
   is picked up, with the normal run kept aside as usual. One run and one daily try per player, on any device. */
let syncing = false, syncedAt = 0;
const todayDailyCode = () => 'DAY' + todayUTC().slice(2).replace(/-/g, '');
const sameMove = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// the server's copy is ahead of (or has gone another way from) this one: replay it
function serverAhead(st, x){
  const L = Array.isArray(st.log) ? st.log : [], M = x.moves;
  if (M.length > L.length) return true;
  for (let i = 0; i < M.length; i++) if (!sameMove(M[i], L[i])) return true;   // gone another way: the server's run counts
  return false;                                                                   // the same, or this device is ahead
}
// a run's state, from its seed and moves (the global S and the screen are left as they were)
function rebuildRun(x){
  const MUTE = ['sfx', 'buzz', 'toast', 'announce', 'reportProgress', 'applyPrefs', 'checkUnlocks', 'store', 'unstore', 'render'];
  const saved = MUTE.map(n => window[n]), prevS = S, prevUi = Object.assign({}, ui);
  const rec = prefs.record ? JSON.parse(JSON.stringify(prefs.record)) : prefs.record;
  let built = null;
  try {
    MUTE.forEach(n => { window[n] = () => {}; });
    S = null;
    useServerRun({ run_id:x.run_id, seed:x.seed, seeded:x.seeded, challenge:x.challenge || null, rules:x.rules });
    x.moves.forEach(m => { if (Array.isArray(m) && typeof m[0] === 'string') act(m[0], m[1]); });
    built = S;
  } catch(e){ built = null; }
  finally {
    MUTE.forEach((n, i) => { window[n] = saved[i]; });
    S = prevS; Object.keys(ui).forEach(k => { if (!(k in prevUi)) delete ui[k]; }); Object.assign(ui, prevUi);
    prefs.record = rec;                                                  // (a run that ended there was counted there)
  }
  if (!built) return null;
  if (built.bestHand && x.best_hand && x.best_hand.pack) built.bestHand.pack = x.best_hand.pack;   // the deck it was played with
  built.lbSent = { runId:built.runId, finished:built.phase === 'over', moves:built.log.length };       // the server has all of it
  return built;
}
function showRun(st){
  S = st; ui.modal = null; ui.prev = null; ui.armed = null; ui.seen.clear();
  ['dealFx', 'swapFx', 'coinEv', 'upkeepFx', 'celebrate', 'shake', 'levelUp', 'shuffleFx'].forEach(k => { ui[k] = null; });
  if (LB.closedRun === S.runId) LB.closedRun = null;
  resumeModal(); store(SAVE_KEY, S);
}
async function syncRuns(){
  if (syncing || runStarting || !LB.backend || !LB.backend.myRuns || !officialPossible()) return false;
  if ((S && S.intro) || (typeof intro !== 'undefined' && intro)) return false;
  syncing = true;
  let r = null;
  try { r = await LB.backend.myRuns(); } catch(e){}
  syncing = false; syncedAt = Date.now();
  if (!r || runStarting || (S && S.intro) || (typeof intro !== 'undefined' && intro)) return false;
  const usable = x => !!(x && x.run_id && x.seed && Array.isArray(x.moves) && (!x.rules || x.rules >= RULES_FLOOR) && x.status !== 'abandoned');
  const hasPlay = st => !!(st && st.phase !== 'over' && (st.stats.sets > 0 || st.stats.cashouts > 0 || (st.log && st.log.length)));
  // the normal run: here (or kept aside for the daily) and on the server
  const n = usable(r.run) ? r.run : null, inDaily = isDailyRun();
  const local = inDaily ? migrate(stashed()) : S;
  let normal = null;
  // a run this device stopped posting when the rules changed (before runs of earlier rules were kept by default):
  // still open on the server and carrying on from the moves it has, so it posts again
  if (n && local && local === S && !local.official && local.runId === n.run_id && n.status === 'active'
      && (n.rules || RULES) >= RULES_FLOOR && !serverAhead(local, n)){
    S.official = { runId:n.run_id, seeded:!!n.seeded }; if (LB.closedRun === S.runId) LB.closedRun = null;
    store(SAVE_KEY, S); setTimeout(() => reportProgress(S.phase === 'over'), 0);
  }
  if (n){
    if (local && local.runId === n.run_id){ if (serverAhead(local, n)) normal = rebuildRun(n); }
    // a newer run on the server (this one was replaced, or this device has none of its own yet); a run played here
    // without the server (offline, signed out) is left alone
    else if (n.status === 'active' && (!local || local.official || !hasPlay(local) || local.phase === 'over')) normal = rebuildRun(n);
  }
  // today's daily: carried on here when it's under way, or caught up when this device is on it
  const d = usable(r.daily) && r.daily.challenge === todayDailyCode() ? r.daily : null;
  let daily = null;
  if (d){
    if (inDaily && S.runId === d.run_id){ if (serverAhead(S, d)) daily = rebuildRun(d); }
    else if (!inDaily && d.status === 'active') daily = rebuildRun(d);
  }
  if (!normal && !daily) return false;
  if (daily){
    const keep = normal || (inDaily ? null : S);                         // the normal run waits for the daily, as usual
    if (keep && hasPlay(keep) && !keep.intro) store(STASH_KEY, JSON.parse(JSON.stringify(keep)));
    showRun(daily);
    if (LB.daily) LB.daily.played = true;
  } else if (inDaily) store(STASH_KEY, JSON.parse(JSON.stringify(normal)));
  else showRun(normal);
  if (daily || !inDaily){ render(); toast(daily ? 'Back to your daily challenge, where you left off' : 'Your run, where you left off'); }
  return true;
}
// back to the game (another tab, app or device in between): anything played elsewhere is picked up; leaving it, what
// has been played here goes to the server first
document.addEventListener('visibilitychange', () => {
  if (document.hidden){ if (LB.kind === 'supabase') reportProgress(false, true); return; }
  if (Date.now() - syncedAt > 3000) syncRuns();
});

/* ---------- posting progress ---------- */
// Called after cash-outs, level-ups and when a run ends. Posts only when something improved,
// one request at a time; a newer report replaces one that is still waiting.
const SCORE_KEYS = ['level', 'peak', 'biggestWin', 'bestPayout', 'bestMult'];
function reportProgress(finished, leaving){
  // (a run that ends before any cash-out is reported too: otherwise the server keeps it "playing" forever; and when the
  // player leaves the game, whatever has been played so far, so another device can carry on from there)
  if (!S || !S.runId || !(S.stats.cashouts > 0 || finished || S.phase === 'over' || (leaving && Array.isArray(S.log) && S.log.length))) return;
  if (LB.kind === 'supabase' && (!S.official || !Array.isArray(S.log) || LB.closedRun === S.runId)) return;
  const p = { runId:S.runId, seed:S.seed, seeded:!!S.seedChosen, official:!!S.official, level:lvl(), peak:S.stats.peak || 0,
    biggestWin:S.stats.biggestWin || 0, bestPayout:S.stats.bestPayout || 0, bestMult:S.stats.bestMult || 0, hands:S.stats.cashouts || 0,
    hand:S.bestHand || null, finished:!!finished || S.phase === 'over', challenge:S.challenge || null,
    pack:(S.bestHand && S.bestHand.pack) || tablePack(), rules:S.rules || RULES };                  // the deck the best hand was played with
  const last = S.lbSent || {};
  if (last.runId === p.runId && last.finished) return;
  if (LB.kind === 'supabase'){ if (last.runId === p.runId && !p.finished && last.moves === S.log.length) return; }   // every hand is recorded
  else if (last.runId === p.runId && !p.finished && SCORE_KEYS.every(k => (last[k] || 0) >= p[k])) return;           // claude.ai: bests only
  if (LB.kind === 'supabase') p.moves = S.log.slice();
  LB.pending = p;
  flushProgress();
}
async function flushProgress(){
  if (LB.posting || !LB.pending || !LB.backend || LB.state === 'off') return;
  LB.posting = true;
  const p = LB.pending; LB.pending = null;
  const res = await LB.backend.submit(p);
  LB.posting = false;
  if (res === 'ok' && S && S.runId === p.runId){
    S.lbSent = { runId:p.runId, finished:p.finished, moves:p.moves ? p.moves.length : undefined };
    SCORE_KEYS.forEach(k => { S.lbSent[k] = p[k]; });
    store(SAVE_KEY, S);
  }
  // a finished run: the challenge's result, or the chat leaderboard's score
  if (res === 'ok' && p.finished && p.challenge) loadGroup(p.challenge);
  if (res === 'ok' && p.finished && isDailyCode(p.challenge) && LB.backend.dailyStarted) LB.backend.dailyStarted();   // its final place in the bot's chat
  if (res === 'ok' && p.finished && !p.challenge && !p.seeded && typeof gameToken !== 'undefined' && gameToken) postGameRun(p.runId);
  // a challenge run: the chat cards show the new score (at most every 30 seconds, and always when the run ends)
  if (res === 'ok' && p.challenge && LB.backend.pingChallenge){
    const now = Date.now(), last = LB.pinged || {};
    if (p.finished || last.code !== p.challenge || now - last.at > 30000){ LB.pinged = { code:p.challenge, at:now }; LB.backend.pingChallenge(p.challenge); }
  }
  if (LB.pending) return flushProgress();                         // a newer report arrived meanwhile
  if (res === 'error') LB.pending = p;                            // a network hiccup: keep it for the next try
}

/* ---------- top hand of the day ---------- */
// When the board comes back with this player on top of today's hands, for the hand they just made in this run,
// a celebration opens (once per day and multiplier). It shows over whatever dialog is open and returns to it.
// While a run is under way, only the big ones interrupt: best hands above ×10, a place on the board once past level 1
// (at the run's end everything shows). Held back for now, they can still come later.
const midRun = () => !!(S && !S.intro && S.phase !== 'over');
const BIG_HAND = 10;
// a hand worth a notice: ×10 or more (always, not only mid-run)
const bigHand = m => m === 'Infinity' || Number(m) >= BIG_HAND;
const inTutorial = () => !!((S && S.intro) || (typeof intro !== 'undefined' && intro));
function checkTopHand(){
  if (inTutorial()) return;                                // (practice hands count nowhere)
  const top = LB.hands.today[0];
  if (!top || !LB.me || top.id !== LB.me || !S || !S.bestHand || top.mult !== S.bestHand.mult) return;
  if (!bigHand(top.mult)) return;
  const key = todayUTC() + ':' + top.mult;
  if (prefs.topHandSeen === key) return;
  prefs.topHandSeen = key; store(PREF_KEY, prefs);
  ui.record = { mult:top.mult, cards:top.cards, powers:top.powers || [], labels:top.labels || [], name:top.name, pack:top.pack || null, second:LB.hands.today[1] || null };
  if (ui.modal !== 'record') ui.modalBack = ui.modal;
  ui.modal = 'record';
  render();
  sfx('win'); buzz([30, 40, 30, 40, 60]);
  setTimeout(celebrate, dur(200));
  announce(`Top hand of the day: times ${top.mult}. Your name is first on today's leaderboard.`);
}
function recordHTML(){
  const r = ui.record; if (!r) return '';
  return `<div class="rec">
      <div class="rec-rays" aria-hidden="true"></div>
      <svg class="rec-crown" viewBox="0 0 64 48" aria-hidden="true"><path d="M6 40 2 10l16 12L32 2l14 20 16-12-4 30z"/><path class="band" d="M7 40h50v6H7z"/><circle cx="32" cy="27" r="4"/></svg>
      <div class="rs-eyebrow">Top hand of the day</div>
      <h2 class="rec-title">Nobody has beaten it today!</h2>
      <div class="rec-mult"><span class="x">×</span>${fmtFit(r.mult)}</div>
      <div class="minihand rec-cards">${lbCards(r.cards, r.pack)}</div>${puChipsHTML(r.powers)}
      ${r.labels.length ? `<p class="rec-labels">${r.labels.map(esc).join(' <span>×</span> ')}</p>` : ''}
    </div>
    <div class="actions"><button class="btn" data-act="recordBoard">See leaderboard</button>${shareBtn('tophand', 'Share')}<button class="btn gold" data-act="close">Keep playing</button></div>`;
}

/* ---------- view ---------- */
function resetIn(){
  const now = new Date(), next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  const m = Math.round((next - now) / 60000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}
// The player's emoji, after the name (the board sends 'Name 🦊' and the emoji on its own). On their own row it's a button
// that opens the picker (emojiPanelHTML in settings.js): the emoji itself, or a smiley-plus when there's none yet.
const EMO_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="12.5" r="8.5"/><path d="M7.6 14.6c.9 1.3 2 1.9 3.4 1.9s2.5-.6 3.4-1.9"/><circle cx="8.3" cy="10.3" r=".6" class="f"/><circle cx="13.7" cy="10.3" r=".6" class="f"/><path d="M19.5 1.8v5M17 4.3h5"/></svg>';
const nameOnly = (name, emoji) => { const n = String(name || 'Player'); return emoji && n.endsWith(' ' + emoji) ? n.slice(0, -(emoji.length + 1)) || 'Player' : n; };
const emoBtn = r => {
  if (r.id === LB.me && typeof emojiOn === 'function' && emojiOn()){
    const e = LB.emoji || '';
    return e ? `<button type="button" class="emo-btn has" data-act="emojiEdit" aria-label="Your emoji ${esc(e)}: change it" title="Change your emoji">${esc(e)}</button>`
      : `<button type="button" class="emo-btn" data-act="emojiEdit" aria-label="Add your emoji" title="Add your emoji">${EMO_ICON}</button>`;
  }
  return r.emoji ? `<span class="emo" aria-hidden="true">${esc(r.emoji)}</span>` : '';
};
const lbName = r => `<span class="bname">${r.avatar ? `<img src="${esc(r.avatar)}" alt="" referrerpolicy="no-referrer">` : ''}<span class="bn">${esc(nameOnly(r.name, r.emoji))}</span>${r.id === LB.me ? ' <em>you</em>' : ''}${r.seeded ? ' <i class="seedtag" title="The player chose this run’s seed">seeded</i>' : ''}${emoBtn(r)}</span>`;
// a stored hand, in rank order like the hand's Rank sort: low to high, Ace high, Jokers last
const lbRankVal = ([rank]) => +rank === 0 ? 99 : +rank === 1 ? 14 : +rank;
// The top hand in one row, cards slightly overlapping, with the game's combo brackets: straights above the cards,
// pairs and flushes below. Its combos are worked out again from the cards (Two-tone from its flush label).
// When the cards would be too small to read, they're drawn in the Clear pack.
// the power-ups a best hand used, as small chips under it (Ace boost, Two-tone, Extra seat)
const PU_CHIP = { A:'Ace boost +1', '2':'Two-tone', '5':'Extra seat' };
function puChipsHTML(powers){
  const list = (powers || []).filter(p => Array.isArray(p) && PU_CHIP[p[2]]);
  if (!list.length) return '';
  return `<div class="th-pus">${list.map(([rank, suit, type]) => `<span class="th-pu"><span class="${suit === 'H' || suit === 'D' ? 'r' : ''}">${RANKS[rank]}${(SUITS[suit] || {}).sym || ''}</span>${PU_CHIP[type]}</span>`).join('')}</div>`;
}
// (handPack: the deck the hand was played with, saved with it. A hand from before decks were saved, or in a deck since
// gone: Classic, the same for everyone, never the viewer's own deck)
const handPackOf = p => (p && typeof packById === 'function' && packById(p) ? packById(p).id : 'classic');
function lbHandHTML(cards, labels, powers, handPack){
  const list = (cards || []).filter(c => Array.isArray(c)).slice().sort((a, b) => lbRankVal(a) - lbRankVal(b) || String(a[1]).localeCompare(String(b[1])));
  if (!list.length) return '';
  const objs = list.map(([rank, suit], i) => ({ id:'lh' + i, rank:+rank, suit:String(suit) }));
  const pus = (powers || []).filter(p => Array.isArray(p)).map(p => ({ type:p[2] }));
  const twoTone = (labels || []).some(l => /^(Red|Black) flush/.test(l));
  const ev = evaluate(objs, pus.length ? pus : twoTone ? [{ type:'2' }] : []);
  const combos = ev.combos.filter(c => c.ids.length > 1 && (!labels || !labels.length || labels.includes(c.label)));
  const n = objs.length, STEP = .8;                                  // each card shows 80% of its width
  const z = typeof ZK === 'number' ? ZK : 1;
  const avail = Math.min(560, innerWidth / z - 32) - 2 * 26 - 28;  // the dialog's width, less its padding and the panel's
  const cw = Math.max(26, Math.min(58, avail / (1 + (n - 1) * STEP))), ch = cw * 1.42, step = cw * STEP;
  const pack = handPackOf(handPack);
  const W = cw + (n - 1) * step, ROW = 19, GAP = 15;
  // straights on top; pairs and flushes below. Wider combos nearest the cards (they have room to place their label
  // between the lines passing through), short ones further out.
  const wide = (a, b) => b.ids.length - a.ids.length;
  const above = combos.filter(c => c.kind === 'straight').sort(wide), below = combos.filter(c => c.kind !== 'straight').sort(wide);
  const padTop = above.length ? GAP + above.length * ROW + 4 : 0, padBot = below.length ? GAP + below.length * ROW + 4 : 0;
  const cx = id => { const i = objs.findIndex(o => o.id === id); return i * step + cw / 2; };
  let paths = '', tags = '';
  // a card in several combos on the same side gets one line per combo, side by side
  const nudge = (id, cb, side) => { const list = side.filter(c => c.ids.includes(id)); return (list.indexOf(cb) - (list.length - 1) / 2) * 6; };
  const draw = (cb, k, up) => {
    const col = (typeof LINK_COLORS !== 'undefined' && LINK_COLORS[cb.kind]) || '#f5d98c';
    const xs = cb.ids.map(id => cx(id) + nudge(id, cb, up ? above : below)), x1 = Math.min(...xs), x2 = Math.max(...xs);
    const edge = up ? padTop - 2 : padTop + ch + 2, y = up ? padTop - GAP - k * ROW : padTop + ch + GAP + k * ROW;
    paths += `<path d="M${x1} ${y}H${x2}" style="stroke:${col}"/>` + xs.map(x => `<path d="M${x} ${edge}V${y}" style="stroke:${col}"/><circle cx="${x}" cy="${edge}" r="2" style="fill:${col}"/>`).join('');
    const outer = (up ? above : below).slice(k + 1).flatMap(c => c.ids.map(id => cx(id) + nudge(id, c, up ? above : below)));
    const text = `${cb.label} ×${fmt(cb.factor)}`;             // with its multiplier (Ace boosts included), as in play
    tags += `<span class="lk" style="left:${labelSpot(x1, x2, outer, text, W)}px;top:${y}px;--lc:${col}">${esc(text)}</span>`;
  };
  below.forEach((cb, k) => draw(cb, k, false)); above.forEach((cb, k) => draw(cb, k, true));
  const H = padTop + ch + padBot;
  return `<div class="th-hand" style="width:${W}px;height:${H}px;--cw:${cw}px;--ch:${ch}px">
      ${objs.map((o, i) => cardHTML(o, { track:false, pack, style:'' }).replace('class="card', `style="left:${i * step}px;top:${padTop}px" class="card`)).join('')}
      <div class="links" aria-hidden="true"><svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${paths}</svg>${tags}</div></div>`;
}
const lbCards = (cards, pack) => (cards || []).filter(c => Array.isArray(c)).slice().sort((a, b) => lbRankVal(a) - lbRankVal(b) || String(a[1]).localeCompare(String(b[1])))
  .map(([rank, suit], i) => cardHTML({ id:'lb' + i, rank:+rank, suit:String(suit) }, { track:false, pack:handPackOf(pack) })).join('');
function handsHTML(per){
  const list = LB.hands[per];
  const title = `<h3 class="lbh">Top hand</h3>`;
  if (!list.length) return `${title}<p class="empty">None yet</p>`;
  const [top, ...rest] = list;
  const best = `<div class="tophand ${top.id === LB.me ? 'me' : ''}">
      <div class="th-head"><b class="th-mult"><small>×</small>${fmtFit(top.mult)}</b>${lbName(top)}</div>
      ${lbHandHTML(top.cards, top.labels, top.powers, top.pack)}${puChipsHTML(top.powers)}</div>`;
  const others = rest.length ? `<div class="board hboard" role="table" aria-label="Runner-up hands">${rest.map((r, i) => `<div class="brow ${r.id === LB.me ? 'me' : ''}" role="row">
      <span>${i + 2}</span>${lbName(r)}<span class="hm">×${fmtFit(r.mult)}</span><span class="hlab">${r.labels.map(esc).join(' + ')}${(r.powers || []).filter(p => Array.isArray(p) && PU_CHIP[p[2]]).map(p => ` + ${PU_CHIP[p[2]]}`).join('')}</span></div>`).join('')}</div>` : '';
  return title + best + others;
}
function leaderboardHTML(){
  if (LB.state === 'loading') return `<p class="empty">Loading the leaderboard…</p>`;
  if (LB.state === 'slow') return `<p class="empty">The leaderboard can't be reached right now. It will appear once it loads.</p>`;
  if (LB.state === 'error') return `<p class="empty">The leaderboard isn't available right now. Try again in a moment.</p>`;
  const hasDaily = dailyOn() && !!LB.daily;                    // the daily board needs the website's server
  const per = LB.period === 'week' ? 'week' : LB.period === 'daily' && hasDaily ? 'daily' : 'today';
  const rows = LB.boards[per];
  const toggle = `<div class="lbbar"><div class="sg lbper" role="group" aria-label="Leaderboard period">
      ${hasDaily ? `<button class="lbper-daily" data-act="lbPeriod" data-v="daily" aria-pressed="${per === 'daily'}">Daily Challenge</button>` : ''}
      <button data-act="lbPeriod" data-v="today" aria-pressed="${per === 'today'}">Today</button>
      <button data-act="lbPeriod" data-v="week" aria-pressed="${per === 'week'}">This week</button></div>
</div>`;
  const seeded = `<button class="lbseed" data-act="lbSeeded" aria-pressed="${LB.seeded}" title="${LB.seeded ? 'Hide' : 'Include'} runs where the player chose the seed" aria-label="${LB.seeded ? 'Hide' : 'Include'} seeded runs">${LB.seeded ? '− seeded' : '+ seeded'}</button>`;
  const sub = per === 'today' ? `<p class="snote lbsub">Resets in ${resetIn()}</p>`
    : per === 'week' ? `<p class="snote lbsub">Resets on Monday (UTC)</p>`
    : per === 'daily' ? dailyHeadHTML(rows) : '';
  // not played today's daily yet: a way in from every tab
  const dailyCta = hasDaily && dailyTodo() && per !== 'daily' ? `<div class="lbdaily"><span><b>Daily challenge</b><small>Today's deck, one try, its own board</small></span>
      <button class="btn gold" data-act="playDaily">Play</button></div>` : '';
  let foot;
  if (LB.kind === 'supabase' && !LB.signedIn)
    foot = `<div class="lbsign"><button class="btn gold" data-act="lbSignIn">${onPortal() ? 'Join the leaderboard' : 'Sign in to post scores'}</button></div>`;
  else if (LB.kind === 'supabase'){
    const note = !S.official ? 'This run isn’t posted (started signed out, or under older rules)' : LB.closedRun === S.runId ? 'This run can’t be posted' : '';
    foot = note ? `<p class="snote">${note}</p>` : '';
  }
  else foot = `<p class="snote">Unverified scores${!LB.me ? ' · sign in to post' : LB.writeFailed ? ' · view only' : ''}</p>`;
  const list = !rows.length
    ? `<p class="empty">${per === 'daily' ? 'Nobody has played today\'s deck yet. The top spot is open.' : 'No runs yet'}</p>`
    : per === 'daily' ? dailyBoardHTML(rows)
    : `<div class="board" role="table" aria-label="Leaderboard, ${per === 'today' ? 'today' : 'this week'}">
      <div class="brow bhead" role="row"><span>#</span><span>Player</span><span>Level</span><span>Most coins</span><span>Biggest win</span></div>
      ${rows.map((r, i) => `<div class="brow ${r.id === LB.me ? 'me' : ''}" role="row"><span>${i + 1}</span>${lbName(per === 'daily' ? { ...r, seeded:false } : r)}
        <span>${fmtFit(r.level || 1)}</span><span>${fmtFit(r.peak || 0)}</span><span class="pos">${r.biggestWin ? '+' + fmtFit(r.biggestWin) : '—'}</span></div>`).join('')}
    </div>`;
  const mine = per !== 'daily' && LB.me ? rows.findIndex(r => r.id === LB.me) : -1;
  const shareMine = mine >= 0 ? `<div class="lbshare">${shareBtn('board', `Share my #${mine + 1}`, 'btn gold-line', per)}</div>` : '';
  const emo = ui.emojiPick && typeof emojiOn === 'function' && emojiOn() ? emojiPanelHTML() : '';
  return `${dailyCta}${toggle}${sub}${emo}${list}${shareMine}${per === 'daily' ? '' : handsHTML(per)}${foot}${per === 'daily' ? '' : seeded}`;
}


/* ---------- the Daily Challenge tab: a header with the day's state, and a podium-style board ---------- */
function dailyHeadHTML(rows){
  const me = LB.me ? rows.findIndex(r => r.id === LB.me) : -1;
  // challenge friends to today's deck: with your place when you're on the board, an invitation otherwise
  const invite = shareBtn(me >= 0 ? 'daily' : 'dailyinvite', 'Challenge your friends', 'btn gold-line');
  return `<div class="dailyhead"><div><div class="rs-eyebrow">Daily Challenge · ${dayLabel()}${streakChip(dailyStreak())}</div>
      <p>Same deck for everyone, one try each. ${rows.length} ${rows.length === 1 ? 'player' : 'players'} so far · new deck in ${resetIn()}.</p></div>
      <div class="dh-acts">${dailyTodo() ? '<button class="btn gold" data-act="playDaily">Play today\'s deck</button>' : ''}${invite}</div></div>`;
}
function dailyBoardHTML(rows){
  return `<div class="board dboard" role="table" aria-label="Daily challenge board, today">
    <div class="brow bhead" role="row"><span>#</span><span>Player</span><span>Level</span><span>Most coins</span></div>
    ${rows.map((r, i) => `<div class="brow ${r.id === LB.me ? 'me' : ''} ${i < 3 ? 'pod p' + (i + 1) : ''}" role="row"><span class="rk">${i + 1}</span>${lbName({ ...r, seeded:false })}
      <span>${fmtFit(r.level || 1)}</span><span>${fmtFit(r.peak || 0)}${r.playing ? ' <i class="playing">playing</i>' : ''}</span></div>`).join('')}
  </div>`;
}


/* ---------- a place on today's leaderboard: a short announcement ----------
   When the player first appears on today's board, or moves up it (their run, or one of today's best hands), a banner
   says so for a few seconds, with Share and View. Top hand of the day has its own celebration (checkTopHand). */
const LB_SEEN_KEY = 'bankroll-lb-seen' + KEY_NS;
function announceBoardPlace(){
  if (!LB.me || !LB.signedIn || inTutorial()) return;
  const day = todayUTC(), seen = load(LB_SEEN_KEY), prev = seen && seen.day === day ? seen : { day };
  const run = LB.boards.today.findIndex(r => r.id === LB.me) + 1, hand = LB.hands.today.findIndex(r => r.id === LB.me) + 1;
  const better = (now, was) => now > 0 && (!was || now < was);
  // a best hand only from ×10; mid-run, a place on the board only past level 1 (held back, they're not marked seen)
  const handMult = hand ? LB.hands.today[hand - 1].mult : 0;
  const handOk = bigHand(handMult);
  const runOk = !midRun() || lvl() >= 2;
  let note = null;
  if (handOk && better(hand, prev.hand) && hand > 1) note = { kind:'besthand', rank:hand, text:`Your ×${fmtFit(handMult)} hand is <b>#${hand}</b> of today's best hands` };
  else if (runOk && better(run, prev.run)) note = { kind:'board', rank:run, text:`You're <b>#${run}</b> on today's leaderboard` };
  store(LB_SEEN_KEY, { day, run: runOk && run && (!prev.run || run < prev.run) ? run : (prev.run || 0), hand: handOk && hand && (!prev.hand || hand < prev.hand) ? hand : (prev.hand || 0) });
  if (note){ showLbNote(note); if (typeof Portal !== 'undefined') Portal.happytime(); }
}
let lbNoteTimer = null;
function showLbNote(note){
  let el = document.getElementById('lbnote');
  if (!el){ el = document.createElement('div'); el.id = 'lbnote'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.innerHTML = `<span class="ln-ico" aria-hidden="true">🏆</span><div class="ln-main"><span class="ln-txt">${note.text}</span>
    <div class="ln-acts">${shareBtn(note.kind, 'Share', 'ln-btn', 'today')}<button class="ln-btn" data-act="openBoard">View</button></div></div>
    <button class="ln-x" data-act="lbNoteClose" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>`;
  el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  sfx('coin'); buzz([20, 30, 20]);
  announce(note.text.replace(/<[^>]+>/g, ''));
  clearTimeout(lbNoteTimer); lbNoteTimer = setTimeout(() => el.classList.remove('show'), 8000);
}
