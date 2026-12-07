/* Bankroll · card packs. Classic uses public-domain court art (Byron Knoll's Vector Playing Cards, see img/classic/SOURCE.md)
   on the game's own drawn cards; Clear is drawn by the game for small screens. The other packs are pictures: one SVG
   per card and a back (img/packs/<pack>/, from SVG kits: img/packs/SOURCE.md, tools/build-packs.mjs), unlocked by
   level. Tarot puts a Rider–Waite–Smith picture on every card (img/tarot/SOURCE.md; off for now). */
'use strict';

const PACKS = [
  { id:'classic',   name:'Classic',      level:1,  back:['#b8282f', '#8e1b22'], note:'Traditional English courts' },
  { id:'clear',     name:'Clear',        level:1,  back:['#2f6db5', '#173f73'], note:'Big, easy-to-read corners for small screens' },
  { id:'seasons',   name:'Four Seasons', level:2,  back:['#5b7c4a', '#2f4426'], img:true, note:'A suit for every season' },
  { id:'jungle',    name:'Jungle',       level:5,  back:['#efe2c4', '#c9b48a'], img:true, note:'Inked birds, foxes and plants' },
  { id:'clockwork', name:'Clockmaker',   level:10, back:['#3b2f22', '#1e1710'], img:true, note:'Gears, springs and brass' },
  { id:'oneline',   name:'One Line',     level:15, back:['#f4efe6', '#d9d1c2'], img:true, note:'Every card in a single stroke' },
  { id:'deco',      name:'Art Deco',     level:20, back:['#1a1813', '#100f0d'], img:true, note:'Black and gold casino' },
  { id:'arcade',    name:'Retro Arcade', level:25, back:['#2a2350', '#120e2a'], img:true, note:'Pixel heroes in neon' },
];
// The Tarot pack is off for now (its pictures, img/tarot/, are left out of every build: tools/build-site.mjs,
// tools/build-crazygames.mjs). To bring it back: TAROT_ON = true and remove those exclusions.
const TAROT_ON = typeof window !== 'undefined' && window.BANKROLL_TAROT === true;   // (tests turn it on)
if (TAROT_ON) PACKS.push({ id:'tarot', name:'Tarot', level:4, back:['#2b5d78', '#0f2a3a'], note:'The 1909 Rider–Waite–Smith pictures' });
// earlier versions picked a card back, or a pack that has since gone: the Classic pack; a renamed pack: its new name
const BACK_TO_PACK = { burgundy:'classic' };
const PACK_RENAMED = { sketch:'jungle' };
const packById = id => PACKS.find(p => p.id === (PACK_RENAMED[id] || id));
function currentPack(){
  const p = packById(prefs.pack);
  return p && bestLevel() >= p.level ? p.id : 'classic';
}
const isImgPack = pk => !!(packById(pk) || {}).img;
// a picture pack's file for a card (S01 … C13, J for both Jokers) or its back
const packPath = (pk, c) => `img/packs/${pk}/${!c ? 'back' : c.rank === 0 ? 'J' : c.suit + String(c.rank).padStart(2, '0')}.svg`;
// …as the page uses it: the copy kept on this device once it's in (packStore), else the file on the server
const packBlobs = new Map();
const packSrc = (pk, c) => { const p = packPath(pk, c); return packBlobs.get(p) || p; };
/* The picture decks are kept on the device (the page's own CacheStorage, which works where the offline helper sw.js
   doesn't run, e.g. Telegram on iPhone): a deck comes down once, then opens instantly from the device. A deck whose
   art changes needs a new PACK_STORE name. */
const PACK_STORE = 'bankroll-packs-v1';
async function packStored(path){
  let cache = null;
  try { if (typeof caches !== 'undefined' && window.isSecureContext) cache = await caches.open(PACK_STORE); } catch(e){}
  let res = null;
  try { res = cache && await cache.match(path); } catch(e){}
  if (!res){
    res = await fetch(path);
    if (!res.ok) throw new Error('pack picture ' + res.status);
    try { if (cache) await cache.put(path, res.clone()); } catch(e){}
  }
  const url = URL.createObjectURL(await res.blob());
  packBlobs.set(path, url);
  return url;
}
// a card of a picture pack: the whole face is the picture (corners included), the Jokers too. Under it, a plain face
// (the rank and suit in the pack's colours), so a card whose picture hasn't arrived yet never shows as a blank
function imgCardInner(c, pk){
  const fb = c.rank === 0 ? '★' : `${RANKS[c.rank]}<i>${SUITS[c.suit].sym}</i>`;
  return `<span class="cfb${c.rank && SUITS[c.suit].red ? ' red' : ''}" aria-hidden="true">${fb}</span><img class="cimg" src="${packSrc(pk, c)}" alt="" draggable="false" decoding="async" onerror="this.style.visibility='hidden'">`;
}
// each picture pack's colours, under its cards (face and back) until their pictures are in
(function packFallbacks(){
  if (typeof document === 'undefined') return;
  const lum = hex => { const n = parseInt(hex.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; };
  const css = PACKS.filter(p => p.img).map(p => `.card.pk-${p.id}.imgcard,.card.pk-${p.id}.imgback{background-color:${p.back[1]};background-image:linear-gradient(160deg,${p.back[0]},${p.back[1]})}`
    + `.card.pk-${p.id}.imgback{background-image:url(${packSrc(p.id)}),linear-gradient(160deg,${p.back[0]},${p.back[1]})}`
    + `.card.pk-${p.id} .cfb{color:${lum(p.back[1]) > 0.55 ? '#2a2418' : '#f3ead6'}}`).join('');
  const st = document.createElement('style'); st.id = 'pack-fallbacks'; st.textContent = css; document.head.appendChild(st);
})();

const RANK_LETTER = { 11:'J', 12:'Q', 13:'K' };

// The centre panel of a J, Q or K in the given pack. The panel is 100 × 176 (it matches the card's centre area),
// split into two mirrored halves of 100 × 88 for the double-headed designs.
// Clear: the rank, very large, with its suit once under it: the corner index does it all
const CROWN = '<svg class="cl-crown" viewBox="0 0 40 24" aria-hidden="true"><path d="M3 20 L1 5 L11 12 L20 1 L29 12 L39 5 L37 20 Z"/><rect x="3" y="20" width="34" height="4" rx="1"/></svg>';
function clearMid(c){ return ''; }                                   // (the crown on court cards was dropped: the big J/Q/K says it)
// The Classic pack's face-card art downloads quietly as soon as the game is up, so a J, Q or K never arrives blank
// in the middle of a hand (the images otherwise load only when the first one is dealt).
const COURT_IMGS = [];
// the Tarot pack's picture for a card: suit + rank (H01 … S13), or JR / JB for the Jokers (The Fool, The Magician)
const tarotSrc = c => `img/tarot/${isJoker(c) ? (c.suit === 'JR' ? 'JR' : 'JB') : c.suit + String(c.rank).padStart(2, '0')}.webp`;
function tarotHTML(c){ return `<div class="tart"><img src="${tarotSrc(c)}" alt="" draggable="false" decoding="async"></div>`; }
/* A picture deck is shown only once all of it has loaded (and decoded), so no card ever changes its look in front of
   the player. Until then the table plays with the Classic deck (drawn by the game, nothing to download); it changes to
   the chosen deck when a new hand starts (or straight away when the player picks it in Settings). */
const packLoads = {}, packReadySet = new Set();
let tablePk = null;                                   // the deck the table is drawn with (null: decide when asked)
function packSrcs(pk){
  const all = f => ['S', 'H', 'D', 'C'].flatMap(s => Array.from({ length:13 }, (_, i) => f({ rank:i + 1, suit:s })));
  return pk === 'tarot' ? all(tarotSrc).concat(['img/tarot/JR.webp', 'img/tarot/JB.webp'])
    : isImgPack(pk) ? all(c => packPath(pk, c)).concat([packPath(pk), packPath(pk, { rank:0 })])   // a picture pack: every card, its Joker and its back
    : ['J', 'Q', 'K'].flatMap(R => ['S', 'H', 'D', 'C'].map(s => `img/classic/${R}${s}.webp`)); // Classic: its court pictures
}
// every picture of a deck, downloaded and decoded (kept, so they stay ready); resolves when all are in (or failed)
function loadPack(pk){
  if (packLoads[pk]) return packLoads[pk];
  const pic = isImgPack(pk);
  packLoads[pk] = Promise.all(packSrcs(pk).map(path => (pic ? packStored(path).catch(() => path) : Promise.resolve(path)).then(src => new Promise(res => {
    const im = new Image(); im.decoding = 'async';
    const done = () => { COURT_IMGS.push(im); res(); };
    im.onload = () => (im.decode ? im.decode().catch(() => {}) : Promise.resolve()).then(done);
    im.onerror = done; im.src = src;
  })))).then(() => {
    // the back, as kept on the device (the colours' style sheet points at the server's file)
    const back = packBlobs.get(packPath(pk));
    if (pic && back){ const st = document.createElement('style'); st.textContent = `.card.pk-${pk}.imgback{background-image:url(${back}),linear-gradient(160deg,${packById(pk).back[0]},${packById(pk).back[1]})}`; document.head.appendChild(st); }
    packReadySet.add(pk);
  });
  return packLoads[pk];
}
const packReady = pk => !(isImgPack(pk) || pk === 'tarot') || packReadySet.has(pk);
// the deck the table shows: the chosen one once it's all in, else the Classic deck
function tablePack(){
  const want = currentPack();
  if (tablePk === null) tablePk = packReady(want) ? want : 'classic';
  return tablePk;
}
// a new hand (flow.js), or the game shown: change to the chosen deck if it's ready
function syncTablePack(){ const want = currentPack(); tablePk = packReady(want) ? want : (tablePk || 'classic'); if (!packReady(want)) loadPack(want); }
// the chosen deck came in after the game was shown (a slow connection): until the player first touches the game it
// can still change without changing anything in front of them, so it does straight away rather than at the next hand
let tableTouched = false;
if (typeof document !== 'undefined'){
  const touched = () => { tableTouched = true; };
  document.addEventListener('pointerdown', touched, { capture:true, once:true });
  document.addEventListener('keydown', touched, { capture:true, once:true });
}
function packLateSwap(){
  const want = currentPack();
  loadPack(want).then(() => {
    if (tableTouched || currentPack() !== want || tablePk === want) return;
    tablePk = want; if (typeof applyPrefs === 'function') applyPrefs(); if (typeof render === 'function' && S) render();
  });
}
// the deck just picked in Settings: shown as soon as it's in
function choosePack(pk){ loadPack(pk).then(() => { if (currentPack() === pk && tablePk !== pk){ tablePk = pk; applyPrefs(); if (typeof render === 'function' && S) render(); } }); }
function preloadCourts(){ loadPack(currentPack()); loadPack('classic'); }
function courtHTML(c, pk){
  if (pk === 'clear') return clearMid(c);
  return `<div class="court"><img src="img/classic/${RANK_LETTER[c.rank]}${c.suit}.webp" alt="" draggable="false" decoding="async"></div>`;
}
function aceHTML(c, pk){
  if (pk === 'clear') return clearMid(c);
  return `<div class="pips ace">${suitSVG(c.suit, 'pp')}</div>`;
}
