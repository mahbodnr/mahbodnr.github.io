/* Bankroll · settings: sound, vibration, animation speed, theme, four-colour deck, cosmetics, seeds */
'use strict';

const PREF_DEFAULTS = { sound:true, volume:0.8, music:true, musicVolume:0.8, haptics:true, speed:'normal', theme:'dark', fourColor:false, pack:'classic', felt:'green', sort:'rank' };

// Card packs (js/packs.js) unlock as your best level climbs. One table felt for now (the others are off; a felt chosen
// earlier falls back to it).
const FELTS = [
  { id:'green',    name:'Classic',  level:1, c1:'#17574b', c2:'#0f3d35' },
];
// (a tester account has every pack: LB.unlockAll, from the server)
// (the account's best level, from the server, counts too: packs follow the player to another device)
// (the account's, as last heard from the server, until it answers: prefs.acctAll / acctBest)
const acctKnown = () => typeof LB !== 'undefined' && LB.flagsIn;
const bestLevel = () => (typeof LB !== 'undefined' && LB.unlockAll) || (!acctKnown() && prefs.acctAll) ? 999
  : Math.max((prefs.record && prefs.record.level) || 1, (typeof LB !== 'undefined' && LB.bestLevel) || 1, acctKnown() ? 1 : prefs.acctBest || 1, S ? lvl() : 1);
const isUnlocked = item => !!item && bestLevel() >= item.level;

function effectiveTheme(){
  if (prefs.theme === 'light' || prefs.theme === 'dark') return prefs.theme;
  const dt = document.documentElement.getAttribute('data-theme');
  if (dt === 'light' || dt === 'dark') return dt;
  try { return matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'; } catch(e){ return 'dark'; }
}
function applyPrefs(){
  const r = document.documentElement;
  const light = effectiveTheme() === 'light';
  r.classList.toggle('light', light);
  r.style.colorScheme = light ? 'light' : 'dark';
  r.classList.add('four-color');                       // the four-colour deck, always (diamonds orange, clubs green)
  r.classList.toggle('speed-fast', prefs.speed === 'fast');
  r.classList.toggle('speed-off', prefs.speed === 'off');
  const pack = packById(typeof tablePack === 'function' ? tablePack() : currentPack());   // (the deck on the table)
  const felt = FELTS.find(f => f.id === prefs.felt && isUnlocked(f)) || FELTS[0];
  r.style.setProperty('--back-hi', pack.back[0]); r.style.setProperty('--back', pack.back[1]);
  r.style.setProperty('--table-hi', felt.c1); r.style.setProperty('--table', felt.c2);
  const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.content = light ? '#efe9dc' : '#082621';
}
try { matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyPrefs); } catch(e){}
try { new MutationObserver(applyPrefs).observe(document.documentElement, { attributes:true, attributeFilter:['data-theme'] }); } catch(e){}

function setPref(k, v){
  if (!(k in PREF_DEFAULTS)) return;
  if (k === 'volume' || k === 'musicVolume') v = Math.max(0, Math.min(1, +v));
  if (k === 'sound' || k === 'music' || k === 'fourColor' || k === 'haptics') v = v === true || v === 'true';
  if (k === 'pack' && !isUnlocked(packById(v))) return;
  if (k === 'felt' && !isUnlocked(FELTS.find(x => x.id === v))) return;
  prefs[k] = v; if (k === 'theme') prefs.themeChosen = true;
  if (k === 'sound' || k === 'music') prefs.audioChosen = true;     // the player's own choice (see AUDIO_OPT_IN)
  store(PREF_KEY, prefs); applyPrefs();
  if (k === 'sound' && v) sfx('coin');
  if (k === 'music'){ applyMusic(); musicBtnState(); }
  if (k === 'pack'){
    choosePack(v);                                     // (shown as soon as all of it has loaded)
    // kept with the account too (signed in): the same deck on every device; marked unsent until the server has it
    prefs.packSynced = false; store(PREF_KEY, prefs);
    if (typeof LB !== 'undefined' && LB.signedIn && LB.backend && LB.backend.savePack) LB.backend.savePack(v);
  }
  if (k === 'haptics' && v) buzz(20);
}

const LOCK_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>';
/* ---------- the player's emoji ----------
   Signed-in players (website, Telegram, Reddit) can put an emoji after their name on the boards and in the bot's messages: one
   of the quick picks, or any one emoji (More: a small box that takes only emoji), from the smiley on their own row of a
   leaderboard, or from the emoji itself once they have one. Kept with the account (bankroll_set_emoji). */
const EMOJI_PICKS = ['😎', '🦊', '🐯', '🦁', '🐼', '🐸', '🦄', '🐙', '🔥', '⚡', '🌟', '🍀', '🎯', '🎲', '🃏', '💰', '💎', '👑', '🚀', '🌈', '🍕', '☕', '🏆'];
const emojiOn = () => typeof LB !== 'undefined' && LB.kind === 'supabase' && LB.signedIn && !!LB.backend && LB.backend.saveEmoji && (!onPortal() || PORTAL === 'reddit');   // (Reddit: kept by its own server)
// exactly one emoji (a flag, a skin tone, a family … each counts as one), else null
function oneEmoji(text){
  const t = String(text || '').trim();
  if (!t || t.length > 16 || /[A-Za-z\s<>&"'\\]/.test(t)) return null;
  try { const re = new RegExp('^\\p{RGI_Emoji}$', 'v'); return re.test(t) ? t : re.test(t + '\uFE0F') ? t + '\uFE0F' : null; } catch(e){}   // (♠ typed plain: ♠️)
  // (older browsers: one character as the reader sees it, and a picture)
  let one = true;
  try { one = [...new Intl.Segmenter(undefined, { granularity:'grapheme' }).segment(t)].length === 1; } catch(e){}
  return one && /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(t) ? t : null;
}
// what the More box keeps of what was typed: the last emoji in it (letters, digits and the rest are dropped), or ''
function lastEmoji(text){
  const t = String(text || '');
  let parts;
  try { parts = [...new Intl.Segmenter(undefined, { granularity:'grapheme' }).segment(t)].map(x => x.segment); }
  catch(e){ parts = t.match(/\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*)*|[#*0-9]\uFE0F?\u20E3|./gsu) || []; }
  for (let i = parts.length - 1; i >= 0; i--){
    const p = parts[i];
    if (/^[\p{L}\p{N}\p{P}\s]/u.test(p) && !/\u20E3/.test(p)) continue;   // (a keycap 1️⃣ is an emoji; a plain 1 isn't)
    const e = oneEmoji(p); if (e) return e;
  }
  return '';
}
// the picker, opened from the player's own row of a leaderboard (leaderboard.js: emoBtn)
function emojiPanelHTML(){
  const cur = LB.emoji || '', more = !!ui.emojiMore, extra = cur && !EMOJI_PICKS.includes(cur) ? cur : '';
  return `<div class="emopanel" role="group" aria-label="Your emoji">
    <div class="emo-head"><span><b>Your emoji</b><small>Shown after your name on the leaderboards and in Telegram</small></span>
      <button type="button" class="emo-x" data-act="emojiClose" aria-label="Close">✕</button></div>
    <div class="emoji-picks" role="group" aria-label="Pick an emoji">${(extra ? [extra, ...EMOJI_PICKS] : EMOJI_PICKS).map(e => `<button type="button" class="ep" data-act="emojiPick" data-v="${esc(e)}" aria-pressed="${e === cur}" aria-label="${esc(e)}">${esc(e)}</button>`).join('')}<button type="button" class="ep more" data-act="emojiMore" aria-expanded="${more}" aria-label="More emoji" title="Any emoji"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button></div>
    ${cur ? '<div class="emo-foot"><button type="button" class="btn" data-act="emojiPick" data-v="">Remove my emoji</button></div>' : ''}
    ${more ? '' : '<p class="snote" id="emojiMsg" role="status"></p>'}
    ${more ? `<div class="emo-more" role="dialog" aria-label="Any emoji">
      <form data-form="emoji"><b>Any emoji</b>
        <input id="emojiInput" class="emoji-in" value="" placeholder="🙂" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" inputmode="text" aria-label="One emoji">
        <small id="emojiMsg" role="status">Open your emoji keyboard and pick one</small>
        <span class="emo-more-btns"><button type="button" class="btn" data-act="emojiMore">Cancel</button><button class="btn gold" type="submit">Save</button></span></form></div>` : ''}</div>`;
}
async function setEmoji(text){
  const msg = $('emojiMsg'), say = (t, bad) => { if (msg){ msg.textContent = t; msg.classList.toggle('err', !!bad); } };
  const e = text === '' ? '' : oneEmoji(text);
  if (e === null){ say('Pick one emoji', true); return; }
  if (e === (LB.emoji || '')){ say(e ? 'That is your emoji' : 'No emoji'); return; }
  say('Saving…');
  const ok = await LB.backend.saveEmoji(e);
  if (!ok){ say('Couldn’t save it. Try again in a moment.', true); return; }
  ui.emojiPick = false; ui.emojiMore = false; render();
  toast(e ? `${e} is your emoji now` : 'Emoji removed');
}

function settingsHTML(){
  const seg = (k, opts, label) => `<div class="sg" role="group" aria-label="${label}">${opts.map(([v, t]) =>
    `<button data-act="setPref" data-k="${k}" data-v="${v}" aria-pressed="${String(prefs[k]) === String(v)}">${t}</button>`).join('')}</div>`;
  const toggle = (k, label, note) => `<div class="srow"><span>${label}${note ? `<small>${note}</small>` : ''}</span>
    <button class="switch" role="switch" data-act="setPref" data-k="${k}" data-v="${!prefs[k]}" aria-checked="${!!prefs[k]}" aria-label="${label}"><i></i></button></div>`;
  // on/off and volume on one line: the slider is greyed out while it's off
  const volRow = (k, label, id, v) => `<div class="srow svol"><span>${label}</span>
    <input type="range" id="${id}" min="0" max="100" value="${Math.round((v ?? .8) * 100)}" aria-label="${label} volume" ${prefs[k] ? '' : 'disabled'}>
    <button class="switch" role="switch" data-act="setPref" data-k="${k}" data-v="${!prefs[k]}" aria-checked="${!!prefs[k]}" aria-label="${label}"><i></i></button></div>`;
  const swatches = (k, list, kind) => `<div class="swatches">${list.map(it => {
    const ok = isUnlocked(it), on = (prefs[k] || list[0].id) === it.id;
    return `<button class="sw sw-${kind}" data-act="setPref" data-k="${k}" data-v="${it.id}" ${ok ? '' : 'disabled'} aria-pressed="${on}" style="--c1:${it.c1};--c2:${it.c2}" title="${ok ? it.name : `Reach level ${it.level} to unlock`}">
      <span class="swv"></span><b>${it.name}</b>${ok ? '' : `<small>${LOCK_SVG}Level ${it.level}</small>`}</button>`; }).join('')}</div>`;
  return `<h2>Settings</h2>
    <h3>Sound</h3>
    ${volRow('music', 'Music', 'musicRange', prefs.musicVolume)}
    ${volRow('sound', 'Sound effects', 'volRange', prefs.volume)}
    ${toggle('haptics', 'Vibration')}
    <h3>Look</h3>
    <div class="srow"><span>Theme</span>${seg('theme', [['system','System'],['dark','Dark'],['light','Light']], 'Theme')}</div>
    <div class="srow"><span>Animations</span>${seg('speed', [['normal','Normal'],['fast','Fast'],['off','Off']], 'Animations')}</div>
    <h3>Card pack</h3>
    <div class="packs">${PACKS.map(p => {
      const ok = isUnlocked(p), on = currentPack() === p.id;
      const demo = [{ id:'pv-k-' + p.id, rank:13, suit:'S' }, { id:'pv-q-' + p.id, rank:12, suit:'H' }, { id:'pv-a-' + p.id, rank:1, suit:'D' }]
        .map(c => cardHTML(c, { pack:p.id, track:false })).join('');
      const back = cardHTML(null, { back:true, pack:p.id, style:`--back-hi:${p.back[0]};--back:${p.back[1]}` });
      return `<button class="pk" data-act="setPref" data-k="pack" data-v="${p.id}" ${ok ? '' : 'disabled'} aria-pressed="${on}" title="${ok ? p.name : `Reach level ${p.level} to unlock`}">
        <span class="pkcards">${demo}${back}</span>
        <span class="pkname"><b>${p.name}</b>${ok ? '' : `<small>${LOCK_SVG}Level ${p.level}</small>`}</span></button>`;
    }).join('')}</div>
    <h3>Seed</h3>
    <div class="srow"><span>This run</span><span class="seedline">${seedHTML()}</span></div>
    ${!CHALLENGES_ON && telegramLaunch() && groupsOn() ? `<div class="srow"><span>Chat leaderboard<small>Send a scoreboard to a group: everyone's best run shows on it</small></span><button class="btn" data-act="shareChatGame">Send</button></div>` : ''}
    ${CHALLENGES_ON && groupsOn() ? `<div class="srow"><span>Play with friends<small>Send a new deck to a chat: everyone plays it once, then compare</small></span><button class="btn" data-act="createGroup">Challenge</button></div>` : ''}
    ${dailyTodo() ? `<div class="srow"><span>Daily challenge<small>Today's deck for everyone, one try</small></span><button class="btn" data-act="playDaily">Play</button></div>` : ''}
    <form class="seedform" data-form="seed"><input id="seedInput" placeholder="ABCD-1234" maxlength="9" autocomplete="off" spellcheck="false" aria-label="Seed to play">
      <button class="btn" type="submit">Play</button></form>
    <p class="snote" id="seedMsg"></p>
    <h3>Help</h3>
    <div class="srow"><span>Introduction</span><button class="btn" data-act="replayTutorial">Replay</button></div>
    ${onPortal() ? `<div class="srow"><span>Privacy<small>What Bankroll stores for its leaderboard</small></span><button class="btn" data-act="privacy">Read</button></div>` : ''}
    <div class="srow kbrow"><span>Keys<small>1–9 swap · D discard/deal · C cash out · N next · T throw away · P power-up · W 10-swap · ↑↓ bet · K tracker · Y history · ? help</small></span></div>
    <div class="actions"><button class="btn gold" data-act="close">Done</button></div>`;
}

/* ---------- unlock announcements ---------- */
// The first time a level is reached (beyond any earlier run), the card packs and felts it unlocks are announced,
// with a button to start using each one. prefs.unlockedUpTo remembers the highest level already announced.
function checkUnlocks(){
  const seen = Math.max(prefs.unlockedUpTo || 0, (prefs.record && prefs.record.level) || 1, (typeof LB !== 'undefined' && LB.bestLevel) || 1);
  const L = lvl();
  if (L <= seen) return;
  prefs.unlockedUpTo = L; store(PREF_KEY, prefs);
  const items = PACKS.filter(p => p.level > seen && p.level <= L).map(p => ({ kind:'pack', item:p }))
    .concat(FELTS.filter(f => f.level > seen && f.level <= L).map(f => ({ kind:'felt', item:f })));
  if (!items.length) return;
  ui.unlocks = items; ui.modal = 'unlock';
  sfx('power'); buzz([20, 30, 20]);
  setTimeout(celebrate, dur(250));
  announce('Unlocked: ' + items.map(x => x.item.name + (x.kind === 'pack' ? ' card pack' : ' table felt')).join(', '));
}
function unlockHTML(){
  const list = ui.unlocks || [];
  const tiles = list.map(({ kind, item }) => {
    const k = kind === 'pack' ? 'pack' : 'felt', on = (kind === 'pack' ? currentPack() : (prefs.felt || 'green')) === item.id;
    const look = kind === 'pack'
      ? `<span class="pkcards ul-cards">${[{ rank:13, suit:'S' }, { rank:12, suit:'H' }, { rank:1, suit:'D' }].map((c, i) => cardHTML({ id:'ul-' + item.id + i, ...c }, { pack:item.id, track:false })).join('')}${cardHTML(null, { back:true, pack:item.id, style:`--back-hi:${item.back[0]};--back:${item.back[1]}` })}</span>`
      : `<span class="swv ul-felt" style="--c1:${item.c1};--c2:${item.c2}"></span>`;
    return `<div class="ul-item">${look}<b>${item.name}</b><small>${kind === 'pack' ? 'Card pack' : 'Table felt'}</small>
      <button class="btn ${on ? '' : 'gold'}" data-act="setPref" data-k="${k}" data-v="${item.id}" ${on ? 'disabled' : ''}>${on ? 'In use' : 'Use it'}</button></div>`;
  }).join('');
  return `<div class="ul-head"><svg class="ul-lock" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7.5a4 4 0 0 1 7.6-1.7"/></svg>
      <div class="rs-eyebrow">Level ${lvl()} reached</div><h2>Unlocked!</h2></div>
    <div class="ul-list">${tiles}</div>
    <p class="snote" style="text-align:center">You can switch any time in Settings.</p>
    <div class="actions"><button class="btn" data-act="close">Continue</button></div>`;
}
