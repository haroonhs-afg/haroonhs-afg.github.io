/* ============================================================
   Haroon app — Phase 1 backend layer (Firebase)
   ------------------------------------------------------------
   Services page works with NO backend. Chat turns real only
   when firebase-config.js has Haroon's project values.
   Voice/video/group calls + full-phone screen sharing are
   Phase 2 (native app) — buttons exist, nothing is faked.
   There is intentionally NO flagging option anywhere in
   this app, and users cannot change app settings/updates.
   ============================================================ */
import { firebaseConfig, HAROON_UID as CONFIG_HAROON_UID, HAROON_PHONE, HAROON_NAME, HAROON_TIKTOK, WHATSAPP_FALLBACK } from './firebase-config.js';
let HAROON_UID = CONFIG_HAROON_UID;

const configured = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId);
const $ = (id) => document.getElementById(id);
const toast = (m) => { if (window.toast) window.toast(m); };
const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const todayKey = () => new Date().toISOString().slice(0, 10);

/* ---------- install prompt (PWA) ---------- */
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; });
window.installApp = async () => {
  if (window.closeSheets) window.closeSheets();
  if (deferredInstall) {
    deferredInstall.prompt();
    const choice = await deferredInstall.userChoice.catch(() => null);
    deferredInstall = null;
    if (choice && choice.outcome === 'accepted') { countDownload(); toast('App installed 🌹'); return; }
  }
  toast('Open the browser menu ⋮ and tap Install app / Add to Home screen');
};
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}

/* ---------- state ---------- */
let fb = null;              // firebase modules + instances, once loaded
let me = null;              // signed-in user {uid, phone}
let myProfile = null;
let isMainAdmin = false;
let adminUids = new Set();
let confirmationResult = null;
let currentChatId = null;
let currentOtherUid = null;
let unsubMessages = null;
let unsubChats = null;
let pendingServiceText = '';

const isHaroonMe = () => Boolean(me && me.phoneVerified && me.phone === HAROON_PHONE);

/* Haroon signs in with his own number: his TikTok name and
   username are filled in automatically, nothing to type. */
async function ensureHaroonProfile() {
  if (!isHaroonMe()) return null;
  const ref = fb.doc(fb.db, 'users', me.uid);
  const snap = await fb.getDoc(ref);
  const data = snap.exists() ? snap.data() : {};
  myProfile = { ...data, name: HAROON_NAME, phone: me.phone, tiktokUsername: HAROON_TIKTOK, photoURL: data.photoURL || '', online: true };
  await fb.setDoc(ref, {
    name: HAROON_NAME, phone: me.phone, tiktokUsername: HAROON_TIKTOK,
    photoURL: myProfile.photoURL, online: true, lastSeen: fb.serverTimestamp(),
    ...(snap.exists() ? {} : { createdAt: fb.serverTimestamp(), role: 'customer' })
  }, { merge: true });
  HAROON_UID = me.uid;
  return myProfile;
}

/* Customers find Haroon by his number until his UID is in config. */
async function resolveHaroonUid() {
  if (HAROON_UID) return HAROON_UID;
  if (isHaroonMe()) { HAROON_UID = me.uid; return HAROON_UID; }
  try {
    const q = fb.query(fb.collection(fb.db, 'users'), fb.where('phone', '==', HAROON_PHONE));
    const snap = await fb.getDocs(q);
    if (!snap.empty) HAROON_UID = snap.docs[0].id;
  } catch (e) { /* stays empty; WhatsApp notice shows */ }
  return HAROON_UID;
}

function setBanner(text) {
  const b = $('statusBanner');
  if (!b) return;
  if (!text) { b.style.display = 'none'; return; }
  b.style.display = '';
  b.textContent = text;
}

function hideFakeChats() {
  document.querySelectorAll('#screen-chats .chatrow').forEach((r) => { r.style.display = 'none'; });
  const chats = $('screen-chats');
  if (chats && !$('chat-notice')) {
    const div = document.createElement('div');
    div.id = 'chat-notice';
    div.className = 'pad';
    div.innerHTML = '<div class="card" style="text-align:center;line-height:1.8">'
      + '<div style="font-size:34px">💬</div>'
      + '<b>Chat is being connected</b><br>'
      + 'Message Haroon on WhatsApp <b>' + esc(WHATSAPP_FALLBACK) + '</b> for now.<br>'
      + '<button class="btn" style="margin-top:10px" onclick="openSignup()">Sign up / Log in with your number</button></div>';
    chats.appendChild(div);
  }
}

/* ---------- screen sharing (Phase 2 native; consent UI now) ---------- */
function consentSheet() {
  let el = $('share-consent');
  if (el) return el;
  el = document.createElement('div');
  el.id = 'share-consent';
  el.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:99;display:none;align-items:center;justify-content:center;padding:20px';
  el.innerHTML = '<div style="background:#fff;border-radius:18px;padding:22px;max-width:340px;width:100%;text-align:center;line-height:1.7">'
    + '<div style="font-size:40px">🖥️</div>'
    + '<p><b>Haroon is asking to see your screen.</b><br>He will only watch — he cannot control your phone. You can stop anytime.</p>'
    + '<button class="btn" id="share-allow" style="width:100%;margin-top:14px">Allow</button>'
    + '<button class="btn light" id="share-decline" style="width:100%;margin-top:8px">Decline</button></div>';
  document.body.appendChild(el);
  const bar = document.createElement('div');
  bar.id = 'sharing-bar';
  bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:100;background:#c62828;color:#fff;text-align:center;padding:9px;font-size:14px;display:none';
  bar.innerHTML = '🔴 You are sharing your screen — <button id="share-stop" style="background:#fff;color:#c62828;border:0;border-radius:999px;padding:3px 14px;font-weight:700;cursor:pointer">Stop</button>';
  document.body.appendChild(bar);
  $('share-decline').onclick = () => { el.style.display = 'none'; toast('Screen sharing declined'); };
  $('share-allow').onclick = () => {
    el.style.display = 'none';
    // Honest Phase 1 behaviour: full-phone capture needs the native app.
    toast('Thank you 🌹 Screen sharing starts with the native app update — Haroon will guide you on WhatsApp ' + WHATSAPP_FALLBACK);
  };
  $('share-stop').onclick = () => { bar.style.display = 'none'; toast('Screen sharing stopped'); };
  return el;
}

const HaroonBackend = {
  configured,

  /* Customer taps Share screen in a chat / in-call. */
  shareScreen() { consentSheet().style.display = 'flex'; },

  /* Haroon taps Request screen share (Admin page / customer chat). */
  async requestScreenShare() {
    if (!currentOtherUid) { toast('Open a customer chat first, then tap Request screen share'); return; }
    if (configured && me && fb) {
      try {
        await fb.addDoc(fb.collection(fb.db, 'chats', currentChatId, 'messages'), {
          type: 'screenShareRequest', text: '🖥️ Haroon is asking to see your screen. Tap Share screen 🖥️ at the top, then Allow. You can stop anytime.',
          senderUid: me.uid, createdAt: fb.serverTimestamp()
        });
        toast('Request sent — the customer must tap Allow on their phone');
        return;
      } catch (e) { /* fall through to honest notice */ }
    }
    toast('Chat is being connected — ask the customer on WhatsApp ' + WHATSAPP_FALLBACK);
  },

  /* ---------- phone sign-in ---------- */
  async startPhoneAuth() {
    if (!configured) { toast('Chat is being connected — message Haroon on WhatsApp ' + WHATSAPP_FALLBACK); return; }
    await ensureFirebase();
    const cc = ($('ccode').value || '+93').trim();
    const num = ($('pnumber').value || '').replace(/[\s-]/g, '').replace(/^0+/, '');
    if (!num) { toast('Enter your phone number'); return; }
    const phone = (cc.startsWith('+') ? cc : '+' + cc) + num;
    try {
      if (!window.__recaptcha) {
        window.__recaptcha = new fb.RecaptchaVerifier(fb.auth, 'recaptcha-container', { size: 'invisible' });
      }
      confirmationResult = await fb.signInWithPhoneNumber(fb.auth, phone, window.__recaptcha);
      if (window.signupStep) window.signupStep(2);
      toast('SMS code sent to ' + phone);
    } catch (e) {
      /* SMS to Afghanistan is not reaching phones (free Firebase SMS).
         Customers continue with name + number, no code needed, so they
         can still message Haroon. Haroon's own number always needs
         his code, so nobody can enter as Haroon this way. */
      if (phone === HAROON_PHONE) { toast('Enter your code, Haroon — tap Send code again'); return; }
      try {
        const cred = await fb.signInAnonymously(fb.auth);
        me = { uid: cred.user.uid, phone, phoneVerified: false };
        const snap = await fb.getDoc(fb.doc(fb.db, 'users', me.uid));
        if (snap.exists() && snap.data().name) {
          myProfile = snap.data();
          await afterSignIn();
          window.__haroonAdmin=false; if (window.setMode) window.setMode('customer');
          if (window.setPage) window.setPage('chat');
          toast('Welcome back 🌹');
        } else {
          if (window.signupStep) window.signupStep(3);
          toast('No code needed — write your name and tap Continue');
        }
      } catch (e2) {
        toast('Could not send the code. Check the number and try again.');
      }
    }
  },

  async verifyCode() {
    if (!configured || !confirmationResult) { toast('First tap Send code'); return; }
    const digits = [...document.querySelectorAll('#signup-step2 .otp input')].map((i) => i.value).join('');
    if (digits.length < 6) { toast('Enter the 6-digit code'); return; }
    try {
      const cred = await confirmationResult.confirm(digits);
      me = { uid: cred.user.uid, phone: cred.user.phoneNumber, phoneVerified: true };
      if (isHaroonMe()) {
        await ensureHaroonProfile();
        await afterSignIn();
        window.__haroonAdmin=true; if (window.setMode) window.setMode('admin');
        if (window.setPage) window.setPage('chat');
        toast('Welcome, ' + HAROON_NAME + ' 🌹');
        return;
      }
      const snap = await fb.getDoc(fb.doc(fb.db, 'users', me.uid));
      if (snap.exists() && snap.data().name) {
        myProfile = snap.data();
        await afterSignIn();
        window.__haroonAdmin=false; if (window.setMode) window.setMode('customer');
        if (window.setPage) window.setPage('chat');
        toast('Welcome back 🌹');
      } else {
        if (window.signupStep) window.signupStep(3);
      }
    } catch (e) { toast('Wrong code — check the SMS and try again'); }
  },

  async saveProfile() {
    if (!configured || !me) { if (window.finishSignup) window.finishSignup(); return; }
    await ensureFirebase();
    const name = isHaroonMe() ? HAROON_NAME : ($('signupname').value || '').trim();
    const tiktok = isHaroonMe() ? HAROON_TIKTOK : ($('signuptiktok').value || '').trim().replace(/^@+/, '');
    if (!name) { toast('Enter your name'); return; }
    const ref = fb.doc(fb.db, 'users', me.uid);
    const before = await fb.getDoc(ref);
    const isNew = !before.exists();
    const hadTikTok = before.exists() && Boolean(before.data().tiktokUsername);
    let photoURL = before.exists() ? (before.data().photoURL || '') : '';
    const photoFile = $('signup-photo').files && $('signup-photo').files[0];
    if (photoFile) photoURL = await uploadPhoto(photoFile, 'profilePhotos/' + me.uid + '/profile.jpg');
    myProfile = { name, phone: me.phone, tiktokUsername: tiktok, photoURL, online: true };
    await fb.setDoc(ref, {
      ...myProfile,
      lastSeen: fb.serverTimestamp(),
      ...(isNew ? { createdAt: fb.serverTimestamp(), role: 'customer' } : {})
    }, { merge: true });
    if (isNew) bumpStat('registered');
    if (tiktok && !hadTikTok) bumpStat('tiktokLinked');
    if (isHaroonMe()) HAROON_UID = me.uid;
    await afterSignIn();
    window.__haroonAdmin=isHaroonMe(); if (window.setMode) window.setMode(isHaroonMe() ? 'admin' : 'customer');
    if (window.setPage) window.setPage('chat');
    toast('Welcome, ' + name + ' 🌹');
  },

  /* ---------- linked accounts / photos ---------- */
  async saveLinkedAccount(key, username) {
    if (!configured || !me) return;
    await ensureFirebase();
    const clean = String(username || '').replace(/^@+/, '');
    const field = key + 'Username';
    const before = await fb.getDoc(fb.doc(fb.db, 'users', me.uid));
    const had = before.exists() && Boolean(before.data()[field]);
    await fb.setDoc(fb.doc(fb.db, 'users', me.uid), { [field]: clean }, { merge: true });
    if (clean && !had) bumpStat(key + 'Linked');
  },
  async saveProfilePhoto(input) {
    if (!configured || !me || !input.files || !input.files[0]) return;
    await ensureFirebase();
    const url = await uploadPhoto(input.files[0], 'profilePhotos/' + me.uid + '/profile.jpg');
    await fb.setDoc(fb.doc(fb.db, 'users', me.uid), { photoURL: url }, { merge: true });
  },
  async saveCoverPhoto(input) {
    if (!configured || !me || !input.files || !input.files[0]) return;
    await ensureFirebase();
    const url = await uploadPhoto(input.files[0], 'profilePhotos/' + me.uid + '/cover.jpg');
    await fb.setDoc(fb.doc(fb.db, 'users', me.uid), { coverURL: url }, { merge: true });
  },

  /* ---------- admins / devices (main admin only, enforced by rules) ---------- */
  async giveAdminAccess(person, access) {
    if (!configured || !me) return;
    if (!isMainAdmin) { toast('Only Haroon can give admin access'); return; }
    await ensureFirebase();
    // person.id is the phone number or @username Haroon typed; resolve to a user.
    const target = await findUser(person.id);
    if (!target) { toast('That person must join the app first with their number'); return; }
    await fb.setDoc(fb.doc(fb.db, 'admins', target.uid), {
      name: target.name || person.name, access, givenBy: me.uid, givenAt: fb.serverTimestamp()
    });
    adminUids.add(target.uid);
    toast('Access given — now admin (' + access + ')');
  },
  async removeAdminAccess(person) {
    if (!configured || !me || !isMainAdmin) return;
    await ensureFirebase();
    const target = person.uid ? person : await findUser(person.id);
    if (target) { await fb.deleteDoc(fb.doc(fb.db, 'admins', target.uid)); adminUids.delete(target.uid); }
  },
  async logoutDevice(device) {
    if (!configured || !me) return;
    await ensureFirebase();
    if (device && device.id) await fb.deleteDoc(fb.doc(fb.db, 'users', me.uid, 'devices', device.id));
  }
};
window.HaroonBackend = HaroonBackend;

/* ---------- firebase loading ---------- */
async function ensureFirebase() {
  if (fb) return fb;
  const V = '10.12.2';
  const base = 'https://www.gstatic.com/firebasejs/' + V + '/';
  const [appMod, authMod, fsMod, stMod] = await Promise.all([
    import(base + 'firebase-app.js'),
    import(base + 'firebase-auth.js'),
    import(base + 'firebase-firestore.js'),
    import(base + 'firebase-storage.js')
  ]);
  const app = appMod.initializeApp(firebaseConfig);
  fb = {
    app,
    auth: authMod.getAuth(app),
    db: fsMod.getFirestore(app),
    storage: stMod.getStorage(app),
    RecaptchaVerifier: authMod.RecaptchaVerifier,
    signInWithPhoneNumber: authMod.signInWithPhoneNumber,
    signInAnonymously: authMod.signInAnonymously,
    onAuthStateChanged: authMod.onAuthStateChanged,
    doc: fsMod.doc, getDoc: fsMod.getDoc, setDoc: fsMod.setDoc, deleteDoc: fsMod.deleteDoc,
    collection: fsMod.collection, addDoc: fsMod.addDoc, query: fsMod.query, where: fsMod.where,
    orderBy: fsMod.orderBy, onSnapshot: fsMod.onSnapshot, serverTimestamp: fsMod.serverTimestamp,
    increment: fsMod.increment, updateDoc: fsMod.updateDoc, getDocs: fsMod.getDocs, limit: fsMod.limit,
    ref: stMod.ref, uploadBytes: stMod.uploadBytes, getDownloadURL: stMod.getDownloadURL
  };
  return fb;
}

async function uploadPhoto(file, path) {
  const r = fb.ref(fb.storage, path);
  await fb.uploadBytes(r, file, { contentType: file.type || 'image/jpeg' });
  return fb.getDownloadURL(r);
}

async function findUser(idText) {
  const v = String(idText || '').trim();
  if (!v) return null;
  const field = v.startsWith('@') ? 'tiktokUsername' : 'phone';
  const value = v.startsWith('@') ? v.replace(/^@+/, '') : v.replace(/[\s-]/g, '');
  const q = fb.query(fb.collection(fb.db, 'users'), fb.where(field, '==', value), fb.limit(1));
  const snap = await fb.getDocs(q);
  if (snap.empty) return null;
  const d = snap.docs[0];
  return { uid: d.id, ...d.data() };
}

/* ---------- counters (main admin reads; rules limit writes to +1 steps) ---------- */
function bumpStat(field) {
  if (!configured || !fb) return;
  const ref = fb.doc(fb.db, 'stats', 'global');
  fb.setDoc(ref, { [field]: fb.increment(1), updatedAt: fb.serverTimestamp() }, { merge: true }).catch(() => {});
}
function countDownload() {
  try {
    if (localStorage.getItem('haroon-app-first-open')) return;
    localStorage.setItem('haroon-app-first-open', todayKey());
  } catch (e) { return; }
  if (configured) ensureFirebase().then(() => bumpStat('downloads')).catch(() => {});
}
function countActiveToday() {
  try {
    if (localStorage.getItem('haroon-app-active') === todayKey()) return;
    localStorage.setItem('haroon-app-active', todayKey());
  } catch (e) { return; }
  bumpStat('activeToday');
}
function bumpDailyMessage() {
  if (!fb) return;
  const ref = fb.doc(fb.db, 'stats', 'global');
  fb.getDoc(ref).then((snap) => {
    const d = snap.exists() ? snap.data() : {};
    if (d.messagesDate === todayKey()) {
      fb.setDoc(ref, { messagesToday: fb.increment(1) }, { merge: true }).catch(() => {});
    } else {
      fb.setDoc(ref, { messagesToday: 1, messagesDate: todayKey(), activeToday: 0, activeDate: todayKey() }, { merge: true }).catch(() => {});
    }
  }).catch(() => {});
}
function bumpAdminCount(uid, kind) {
  // kind: 'received' | 'replied'
  if (!fb || !adminUids.has(uid)) return;
  const ref = fb.doc(fb.db, 'adminStats', uid);
  fb.getDoc(ref).then((snap) => {
    const d = snap.exists() ? snap.data() : {};
    const patch = { [kind + 'Total']: fb.increment(1), updatedAt: fb.serverTimestamp() };
    if (d.date === todayKey()) patch[kind + 'Today'] = fb.increment(1);
    else { patch.date = todayKey(); patch.receivedToday = kind === 'received' ? 1 : 0; patch.repliedToday = kind === 'replied' ? 1 : 0; }
    fb.setDoc(ref, patch, { merge: true }).catch(() => {});
  }).catch(() => {});
}

/* ---------- after sign-in: presence, chats, admin data ---------- */
async function afterSignIn() {
  setBanner('');
  const notice = $('chat-notice'); if (notice) notice.remove();
  countActiveToday();
  // presence
  const uref = fb.doc(fb.db, 'users', me.uid);
  fb.setDoc(uref, { online: true, lastSeen: fb.serverTimestamp() }, { merge: true }).catch(() => {});
  document.addEventListener('visibilitychange', () => {
    fb.setDoc(uref, { online: document.visibilityState === 'visible', lastSeen: fb.serverTimestamp() }, { merge: true }).catch(() => {});
  });
  // this device (linked devices list, max 10 enforced in UI)
  try {
    const devId = localStorage.getItem('haroon-device-id') || ('dev-' + Math.random().toString(36).slice(2, 10));
    localStorage.setItem('haroon-device-id', devId);
    await fb.setDoc(fb.doc(fb.db, 'users', me.uid, 'devices', devId), {
      name: /Mobi|Android|iPhone/i.test(navigator.userAgent) ? 'This phone' : 'Computer',
      lastActive: fb.serverTimestamp()
    }, { merge: true });
  } catch (e) { /* device list is best-effort */ }
  // admins + main-admin check
  try {
    const snap = await fb.getDocs(fb.collection(fb.db, 'admins'));
    adminUids = new Set(snap.docs.map((d) => d.id));
    const mine = snap.docs.find((d) => d.id === me.uid);
    isMainAdmin = isHaroonMe() || me.uid === HAROON_UID || Boolean(mine && mine.data().access === 'Main admin');
    if (HAROON_UID) adminUids.add(HAROON_UID);
  } catch (e) { isMainAdmin = isHaroonMe() || me.uid === HAROON_UID; }
  await resolveHaroonUid();
  listenChats();
  if (isMainAdmin) listenAdminStats();
  if (pendingServiceText && HAROON_UID && me.uid !== HAROON_UID) {
    openRealChat(HAROON_UID, pendingServiceText);
    pendingServiceText = '';
  }
}

function listenChats() {
  if (unsubChats) unsubChats();
  const q = fb.query(
    fb.collection(fb.db, 'chats'),
    fb.where('members', 'array-contains', me.uid),
    fb.orderBy('updatedAt', 'desc')
  );
  unsubChats = fb.onSnapshot(q, (snap) => {
    const screen = $('screen-chats');
    screen.querySelectorAll('.chatrow.real').forEach((r) => r.remove());
    document.querySelectorAll('#screen-chats .chatrow').forEach((r) => { r.style.display = 'none'; });
    snap.forEach((d) => {
      const c = d.data();
      const otherUid = (c.members || []).find((u) => u !== me.uid) || '';
      const info = (c.memberInfo && c.memberInfo[otherUid]) || {};
      const name = otherUid === HAROON_UID ? '𓆩♡𓆪 هارون 𓆩♡𓆪' : (info.name || 'Customer');
      const unread = (c.unread && c.unread[me.uid]) || 0;
      const row = document.createElement('div');
      row.className = 'row chatrow real';
      row.setAttribute('data-name', name);
      row.setAttribute('data-kind', unread ? 'unread' : '');
      row.innerHTML = '<div class="ava' + (otherUid === HAROON_UID ? ' haroon-photo' : '') + '"'
        + (otherUid === HAROON_UID ? '' : ' style="background:#128c7e"') + '>'
        + (otherUid === HAROON_UID ? '' : esc((name || '?').charAt(0).toUpperCase())) + '</div>'
        + '<div class="mid"><div class="name">' + esc(name) + '</div>'
        + '<div class="sub">' + esc(c.lastMessage || 'Say hello 🌹') + '</div></div>'
        + '<div class="meta">' + (unread ? '<span class="badge">' + unread + '</span>' : '') + '</div>';
      row.onclick = () => openRealChat(otherUid, '', d.id, name);
      screen.appendChild(row);
    });
  }, () => {});
}

function chatIdFor(a, b) { return [a, b].sort().join('_'); }

async function openRealChat(otherUid, prefill, existingChatId, displayName) {
  if (!me) { if (window.openSignup) window.openSignup(); toast('Sign in with your number first'); return; }
  currentOtherUid = otherUid;
  currentChatId = existingChatId || chatIdFor(me.uid, otherUid);
  const isHaroon = otherUid === HAROON_UID;
  if (window.openChat) {
    window.openChat(isHaroon ? '𓆩♡𓆪 هارون 𓆩♡𓆪' : (displayName || 'Customer'), 'online', (displayName || 'C').charAt(0), '#128c7e');
  }
  // ensure chat doc exists
  const cref = fb.doc(fb.db, 'chats', currentChatId);
  const snap = await fb.getDoc(cref);
  if (!snap.exists()) {
    await fb.setDoc(cref, {
      members: [me.uid, otherUid],
      memberInfo: {
        [me.uid]: { name: (myProfile && myProfile.name) || '', tiktokUsername: (myProfile && myProfile.tiktokUsername) || '' },
        [otherUid]: { name: isHaroon ? '𓆩♡𓆪 هارون 𓆩♡𓆪' : (displayName || '') }
      },
      lastMessage: '', updatedAt: fb.serverTimestamp(), unread: { [me.uid]: 0, [otherUid]: 0 }
    });
  } else {
    fb.setDoc(cref, { unread: { [me.uid]: 0 } }, { merge: true }).catch(() => {});
  }
  listenMessages();
  if (prefill) {
    const inp = $('msginput');
    inp.value = 'Hello brother 🌹 I want ' + prefill + '.';
    if (window.composerInput) window.composerInput();
  }
}

function listenMessages() {
  if (unsubMessages) unsubMessages();
  const bg = $('chatbg');
  const q = fb.query(fb.collection(fb.db, 'chats', currentChatId, 'messages'), fb.orderBy('createdAt', 'asc'));
  unsubMessages = fb.onSnapshot(q, (snap) => {
    bg.querySelectorAll('.bubble.real').forEach((b) => b.remove());
    const empty = $('conv-empty'); if (empty) empty.style.display = snap.empty ? '' : 'none';
    snap.forEach((d) => {
      const m = d.data();
      const mine = m.senderUid === me.uid;
      const div = document.createElement('div');
      div.className = 'bubble real ' + (mine ? 'out' : 'in');
      const time = m.createdAt && m.createdAt.toDate
        ? m.createdAt.toDate().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
      if (m.type === 'photo' && m.photoURL) {
        div.innerHTML = '<img src="' + esc(m.photoURL) + '" alt="Photo" style="max-width:220px;border-radius:10px;display:block">'
          + (m.text ? esc(m.text) : '') + '<div class="time">' + time + (mine ? ' <span class="ticks">✓✓</span>' : '') + '</div>';
      } else if (m.type === 'screenShareRequest' && !mine) {
        div.innerHTML = esc(m.text || '')
          + '<br><button class="btn" style="margin-top:8px" onclick="HaroonBackend.shareScreen()">🖥️ Share screen</button>'
          + '<div class="time">' + time + '</div>';
      } else {
        div.innerHTML = esc(m.text || '') + '<div class="time">' + time + (mine ? ' <span class="ticks">✓✓</span>' : '') + '</div>';
      }
      bg.appendChild(div);
    });
    const main = $('main'); if (main) main.scrollTop = main.scrollHeight;
  }, () => {});
}

async function sendRealMessage(text, photoURL) {
  if (!me || !currentChatId) return false;
  await fb.addDoc(fb.collection(fb.db, 'chats', currentChatId, 'messages'), {
    type: photoURL ? 'photo' : 'text',
    text: text || '',
    ...(photoURL ? { photoURL } : {}),
    senderUid: me.uid,
    createdAt: fb.serverTimestamp()
  });
  const cref = fb.doc(fb.db, 'chats', currentChatId);
  const snap = await fb.getDoc(cref);
  const unread = (snap.exists() && snap.data().unread) || {};
  await fb.setDoc(cref, {
    lastMessage: photoURL ? '📷 Photo' : text,
    updatedAt: fb.serverTimestamp(),
    unread: { ...unread, [currentOtherUid]: (unread[currentOtherUid] || 0) + 1, [me.uid]: 0 }
  }, { merge: true });
  bumpDailyMessage();
  bumpAdminCount(currentOtherUid, 'received');
  bumpAdminCount(me.uid, 'replied');
  return true;
}

/* ---------- admin dashboard (real counters, main admin only) ---------- */
function listenAdminStats() {
  const order = ['downloads', 'registered', 'tiktokLinked', 'facebookLinked', 'instagramLinked', 'telegramLinked', 'activeToday', 'messagesToday'];
  fb.onSnapshot(fb.doc(fb.db, 'stats', 'global'), (snap) => {
    const d = snap.exists() ? snap.data() : {};
    const nums = document.querySelectorAll('#screen-admin .statcard .num');
    order.forEach((key, i) => {
      if (nums[i]) nums[i].textContent = Number(d[key] || 0).toLocaleString('en-US');
    });
  }, () => {});
  fb.onSnapshot(fb.collection(fb.db, 'adminStats'), (snap) => {
    const box = $('msg-by-admin');
    if (!box) return;
    if (snap.empty) { box.innerHTML = '<div class="pad"><p style="font-size:13px;color:var(--muted)">No admin messages yet.</p></div>'; return; }
    let h = '';
    snap.forEach((d) => {
      const a = d.data();
      const name = d.id === HAROON_UID || d.id === me.uid ? '𓆩♡𓆪 هارون 𓆩♡𓆪 (Main admin)' : (a.name || 'Admin');
      h += '<div class="mrow"><div class="mhead"><span class="mname">' + esc(name) + '</span>'
        + '<span class="mtoday">' + Number(a.receivedToday || 0) + ' today</span></div>'
        + '<div class="msub">Messages received today: ' + Number(a.receivedToday || 0)
        + ' • Total received: ' + Number(a.receivedTotal || 0)
        + ' • Replied: ' + Number(a.repliedTotal || 0) + '</div></div>';
    });
    box.innerHTML = h;
  }, () => {});
}

/* ---------- overrides of placeholder behaviours ---------- */
const originalChatWithHaroon = window.chatWithHaroon;
window.chatWithHaroon = async function (service) {
  if (!configured) {
    if (originalChatWithHaroon) originalChatWithHaroon(service);
    setBanner('Chat is being connected — message Haroon on WhatsApp ' + WHATSAPP_FALLBACK);
    return;
  }
  if (me && !HAROON_UID) { await ensureFirebase(); await resolveHaroonUid(); }
  if (!me) {
    pendingServiceText = service;
    if (window.openSignup) window.openSignup();
    toast('Sign in with your number, then chat with Haroon here');
    return;
  }
  if (!HAROON_UID) { toast('Chat is being connected — message Haroon on WhatsApp ' + WHATSAPP_FALLBACK); return; }
  if (me.uid === HAROON_UID) { if (window.setPage) window.setPage('chat'); return; }
  openRealChat(HAROON_UID, service);
};

window.sendMsg = async function () {
  const inp = $('msginput');
  const v = inp.value.trim();
  if (!v) return;
  if (!configured || !me || !currentChatId) {
    toast('Chat is being connected — message Haroon on WhatsApp ' + WHATSAPP_FALLBACK);
    return;
  }
  inp.value = '';
  if (window.composerInput) window.composerInput();
  try { await sendRealMessage(v); }
  catch (e) { inp.value = v; toast('Message not sent — check your internet and try again'); }
};

const originalAttach = window.attachAction;
window.attachAction = function (kind) {
  if (window.closeSheets) window.closeSheets();
  if ((kind === 'Gallery' || kind === 'Camera') && configured && me && currentChatId) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    if (kind === 'Camera') input.capture = 'environment';
    input.onchange = async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      toast('Sending photo…');
      try {
        const url = await uploadPhoto(file, 'chatPhotos/' + currentChatId + '/' + me.uid + '/' + Date.now() + '-' + file.name.replace(/[^\w.-]/g, '_'));
        await sendRealMessage('', url);
      } catch (e) { toast('Photo not sent — check your internet and try again'); }
    };
    input.click();
    return;
  }
  if (originalAttach) originalAttach(kind);
};

/* Calls stay Phase 2 — honest notice, screen-share consent still offered. */
const originalStartCall = window.startCall;
window.startCall = function (people, kind) {
  if (kind === 'share') { HaroonBackend.shareScreen(); return; }
  toast('Voice and video calls come with the native app update — message here for now');
  if (originalStartCall && !configured) originalStartCall(people, kind);
};

/* ---------- boot ---------- */
(async function boot() {
  countDownload();
  if (!configured) {
    setBanner('Chat is being connected — message Haroon on WhatsApp ' + WHATSAPP_FALLBACK);
    hideFakeChats();
    return;
  }
  try {
    await ensureFirebase();
    setBanner('Connecting chat…');
    fb.onAuthStateChanged(fb.auth, async (user) => {
      if (user) {
        me = { uid: user.uid, phone: user.phoneNumber, phoneVerified: Boolean(user.phoneNumber) };
        if (isHaroonMe()) {
          await ensureHaroonProfile();
          await afterSignIn();
          window.__haroonAdmin=true; if (window.setMode) window.setMode('admin');
        } else {
          const snap = await fb.getDoc(fb.doc(fb.db, 'users', me.uid));
          if (snap.exists() && snap.data().name) { myProfile = snap.data(); if (!me.phone) me.phone = myProfile.phone || null; await afterSignIn(); }
          else setBanner('Finish your profile: Settings → Sign up / Log in');
        }
      } else {
        setBanner('Sign in with your number to chat — Settings → Sign up / Log in');
        hideFakeChats();
      }
    });
  } catch (e) {
    setBanner('Chat is being connected — message Haroon on WhatsApp ' + WHATSAPP_FALLBACK);
    hideFakeChats();
  }
})();
