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
import { firebaseConfig, HAROON_UID as CONFIG_HAROON_UID, HAROON_PHONE, HAROON_NAME, HAROON_TIKTOK, WHATSAPP_FALLBACK } from './firebase-config.js?v=102';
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
/* v91 WhatsApp-Business ticks: receipts live on the chat doc
   (member update is allowed by current rules, no rules change).
   receipts[uid] = { deliveredAt, readAt } written by that person. */
let currentReceipts = {};
let unsubChatDoc = null;
let unsubPresence = null;
const deliveredMarkedFor = {};
const readMarkedFor = {};
const tsMillis = (t) => (t && t.toMillis ? t.toMillis() : 0);
function tickHTML(m) {
  const created = tsMillis(m.createdAt);
  const r = (currentOtherUid && currentReceipts[currentOtherUid]) || {};
  if (created && tsMillis(r.readAt) >= created) return ' <span class="ticks blue">✓✓</span>';
  if (created && tsMillis(r.deliveredAt) >= created) return ' <span class="ticks">✓✓</span>';
  return ' <span class="ticks">✓</span>';
}
function refreshTicks() {
  document.querySelectorAll('.bubble.real.out').forEach((b) => {
    const t = b.querySelector('.ticks'); if (!t) return;
    const created = Number(b.dataset.ts || 0);
    const r = (currentOtherUid && currentReceipts[currentOtherUid]) || {};
    if (created && tsMillis(r.readAt) >= created) { t.textContent = '✓✓'; t.classList.add('blue'); }
    else if (created && tsMillis(r.deliveredAt) >= created) { t.textContent = '✓✓'; t.classList.remove('blue'); }
    else { t.textContent = '✓'; t.classList.remove('blue'); }
  });
}
function markDelivered(chatId, updatedMillis) {
  if (!me || !chatId || deliveredMarkedFor[chatId] >= updatedMillis) return;
  deliveredMarkedFor[chatId] = updatedMillis;
  fb.setDoc(fb.doc(fb.db, 'chats', chatId),
    { receipts: { [me.uid]: { deliveredAt: fb.serverTimestamp() } } }, { merge: true }).catch(() => {});
}
function markRead(chatId, latestIncomingMillis) {
  if (!me || !chatId || document.visibilityState !== 'visible') return;
  if (latestIncomingMillis && readMarkedFor[chatId] >= latestIncomingMillis) return;
  readMarkedFor[chatId] = latestIncomingMillis || Date.now();
  fb.setDoc(fb.doc(fb.db, 'chats', chatId),
    { receipts: { [me.uid]: { deliveredAt: fb.serverTimestamp(), readAt: fb.serverTimestamp() } },
      unread: { [me.uid]: 0 } }, { merge: true }).catch(() => {});
}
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


/* Sample/demo people (Ahmad, Mohammad, Omar, fake groups/lists) must
   NEVER show in the real app — customers only see their own chats. */
function hideSampleData() {
  try {
    if (Array.isArray(window.LISTS)) window.LISTS.length = 0;
    if (Array.isArray(window.PEOPLE)) {
      const keep = window.PEOPLE.filter((x) => x && (x.name === 'Haroon' || String(x.name || '').includes('هارون')));
      window.PEOPLE.length = 0; keep.forEach((x) => window.PEOPLE.push(x));
    }
    if (Array.isArray(window.ADMINS)) window.ADMINS.length = 0;
    if (!document.getElementById('hide-sample-css')) {
      const st = document.createElement('style');
      st.id = 'hide-sample-css';
      st.textContent =
        '#screen-chats .chatrow:not(.real),#screen-chats .archived,'
        + '#screen-communities .row,#screen-communities .card,'
        + '#screen-updates .row,#screen-updates .statusitem:not(#mystatus),'
        + '#screen-calls .row:not(:first-of-type),#screen-calls .section'
        + '{display:none!important}';
      document.head.appendChild(st);
    }
    const lb = $('lists-body');
    if (lb && !lb.dataset.real) { lb.innerHTML = '<div class="pad"><p style="color:var(--muted)">No lists yet.</p></div>'; }
    if (typeof window.renderContacts === 'function') window.renderContacts();
    if (typeof window.renderLists === 'function') window.renderLists();
  } catch (e) {}
}

function hideFakeChats() {
  hideSampleData();
  document.querySelectorAll('#screen-chats .chatrow').forEach((r) => { r.style.display = 'none'; });
  const chats = $('screen-chats');
  if (chats && !$('chat-notice')) {
    const div = document.createElement('div');
    div.id = 'chat-notice';
    div.className = 'pad';
    div.innerHTML = '<div class="card" style="text-align:center;line-height:1.8">'
      + '<div style="font-size:34px">💬</div>'
      + '<b>Chat is being connected</b><br>'
      + 'WhatsApp <b>0748129812</b>, Instagram <b>@haroonhs.2</b>, Telegram <b>0702856538</b>, IMO <b>0747899713</b>, Email <b>uu8897326@gmail.com</b>.<br>'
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
    if (window.__startScreenShareCall) window.__startScreenShareCall();
  };
  $('share-stop').onclick = () => { bar.style.display = 'none'; toast('Screen sharing stopped'); };
  return el;
}

const HaroonBackend = {
  configured,

  /* Customer taps Share screen in a chat / in-call. */
  shareScreen() {
    if (typeof callState !== 'undefined' && callState.pc && window.__shareScreenInCall) { window.__shareScreenInCall(); return; }
    consentSheet().style.display = 'flex';
  },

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
    toast('Message Haroon on WhatsApp 0748129812, Instagram @haroonhs.2, Telegram 0702856538, IMO 0747899713, Email uu8897326@gmail.com');
  },

  /* ---------- phone sign-in ---------- */
  async startPhoneAuth() {
    if (!configured) { toast('Message Haroon on WhatsApp 0748129812, Instagram @haroonhs.2, Telegram 0702856538, IMO 0747899713, Email uu8897326@gmail.com'); return; }
    await ensureFirebase();
    const cc = ($('ccode').value || '+93').trim();
    const num = ($('pnumber').value || '').replace(/[\s-]/g, '').replace(/^0+/, '');
    if (!num) { toast('Enter your phone number'); return; }
    const phone = (cc.startsWith('+') ? cc : '+' + cc) + num;
    /* Customers: no SMS at all (codes do not reach Afghan numbers).
       Name + number straight in. Only Haroon's own number uses his code. */
    if (phone !== HAROON_PHONE) {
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
      } catch (e) { toast('Check your internet and tap Send code again'); }
      return;
    }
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


/* Storage may not be set up on the free project: fall back to a
   data URI inside the message so voice/photo/file still send. */
async function uploadOrDataUri(file, path) {
  try {
    return await Promise.race([
      uploadPhoto(file, path),
      new Promise((_, rej) => setTimeout(() => rej(new Error('storage-timeout')), 8000))
    ]);
  } catch (e) {
    if (file.size > 750000) throw new Error('file-too-big');
    return await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }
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
    if (document.visibilityState === 'visible' && currentChatId) markRead(currentChatId, readMarkedFor[currentChatId] ? readMarkedFor[currentChatId] + 1 : 1);
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') fb.setDoc(uref, { online: true, lastSeen: fb.serverTimestamp() }, { merge: true }).catch(() => {});
  }, 60000);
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
    fb.where('members', 'array-contains', me.uid)
  );
  unsubChats = fb.onSnapshot(q, (snap) => {
    const screen = $('screen-chats');
    screen.querySelectorAll('.chatrow.real').forEach((r) => r.remove());
    document.querySelectorAll('#screen-chats .chatrow').forEach((r) => { r.style.display = 'none'; });
    const docs = [];
    snap.forEach((d) => docs.push(d));
    docs.sort((a, b) => {
      const ta = a.data().updatedAt && a.data().updatedAt.toMillis ? a.data().updatedAt.toMillis() : 0;
      const tb = b.data().updatedAt && b.data().updatedAt.toMillis ? b.data().updatedAt.toMillis() : 0;
      return tb - ta;
    });
    docs.forEach((d) => {
      const c = d.data();
      const otherUid = (c.members || []).find((u) => u !== me.uid) || '';
      const info = (c.memberInfo && c.memberInfo[otherUid]) || {};
      const name = otherUid === HAROON_UID ? '𓆩♡𓆪 هارون 𓆩♡𓆪' : (info.name || 'Customer');
      const unread = (c.unread && c.unread[me.uid]) || 0;
      if (unread > 0) markDelivered(d.id, tsMillis(c.updatedAt) || Date.now());
      const row = document.createElement('div');
      row.className = 'row chatrow real';
      row.setAttribute('data-name', name);
      row.setAttribute('data-kind', unread ? 'unread' : '');
      const updMs = tsMillis(c.updatedAt);
      let timeTxt = '';
      if (updMs) {
        const dt = new Date(updMs), now = new Date();
        const sameDay = dt.toDateString() === now.toDateString();
        const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString() === dt.toDateString();
        timeTxt = sameDay ? dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          : yest ? 'Yesterday' : dt.toLocaleDateString([], { day: '2-digit', month: '2-digit', year: '2-digit' });
      }
      let tick = '';
      if (c.lastSenderUid === me.uid && c.lastMessage) {
        const rc = (c.receipts && c.receipts[otherUid]) || {};
        tick = '<span class="v97ticks' + (rc.readAt && rc.readAt >= updMs - 1000 ? ' blue' : (rc.deliveredAt ? '' : ' one')) + '"></span>';
      }
      row.innerHTML = '<div class="ava' + (otherUid === HAROON_UID ? ' haroon-photo' : '') + '"'
        + (otherUid === HAROON_UID ? '' : ' style="background:#128c7e"') + '>'
        + (otherUid === HAROON_UID ? '' : esc((name || '?').charAt(0).toUpperCase())) + '</div>'
        + '<div class="mid"><div class="name">' + esc(name) + '</div>'
        + '<div class="sub">' + tick + esc(c.lastMessage || 'Say hello 🌹') + '</div></div>'
        + '<div class="meta"><span class="v97time' + (unread ? ' unread' : '') + '">' + timeTxt + '</span>'
        + (unread ? '<br><span class="badge">' + unread + '</span>' : '') + '</div>';
      row.onclick = () => openRealChat(otherUid, '', d.id, name);
      screen.appendChild(row);
    });
  }, () => {});
}

function chatIdFor(a, b) { return [a, b].sort().join('_'); }

async function openRealChat(otherUid, prefill, existingChatId, displayName) {
  if (!me) { if (window.openSignup) window.openSignup(); toast('Sign in with your number first'); return; }
  currentOtherUid = otherUid;
  window.__currentOtherName = displayName || '';
  currentChatId = existingChatId || chatIdFor(me.uid, otherUid);
  const isHaroon = otherUid === HAROON_UID;
  if (window.openChat) {
    window.openChat(isHaroon ? '𓆩♡𓆪 هارون 𓆩♡𓆪' : (displayName || 'Customer'), 'online', (displayName || 'C').charAt(0), '#128c7e');
  }
  // ensure chat doc exists
  const cref = fb.doc(fb.db, 'chats', currentChatId);
  let snap = null;
  try { snap = await fb.getDoc(cref); } catch (e) { snap = null; }
  if (!snap || !snap.exists()) {
    await fb.setDoc(cref, {
      members: [me.uid, otherUid],
      memberInfo: {
        [me.uid]: { name: (myProfile && myProfile.name) || '', tiktokUsername: (myProfile && myProfile.tiktokUsername) || '' },
        [otherUid]: { name: isHaroon ? '𓆩♡𓆪 هارون 𓆩♡𓆪' : (displayName || '') }
      },
      lastMessage: '', updatedAt: fb.serverTimestamp(), unread: { [me.uid]: 0, [otherUid]: 0 }
    }, { merge: true });
  } else {
    fb.setDoc(cref, { unread: { [me.uid]: 0 } }, { merge: true }).catch(() => {});
  }
  if (unsubChatDoc) unsubChatDoc();
  currentReceipts = {};
  unsubChatDoc = fb.onSnapshot(cref, (cs) => {
    currentReceipts = (cs.exists() && cs.data().receipts) || {};
    refreshTicks();
  }, () => {});
  if (unsubPresence) unsubPresence();
  unsubPresence = fb.onSnapshot(fb.doc(fb.db, 'users', otherUid), (us) => {
    if (currentOtherUid !== otherUid) return;
    const el = $('conv-status'); if (!el) return;
    const u = us.exists() ? us.data() : {};
    const seen = tsMillis(u.lastSeen);
    if (u.online && seen && Date.now() - seen < 150000) el.textContent = 'online';
    else if (seen) el.textContent = 'last seen ' + new Date(seen).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    else el.textContent = '';
  }, () => {});
  listenMessages();
  markRead(currentChatId, 1);
  if (prefill) {
    const inp = $('msginput');
    inp.value = 'Hello brother 🌹 I want ' + prefill + '.';
    if (window.composerInput) window.composerInput();
  }
}


/* v76: WhatsApp-style chat + voice player */
(function waStyle(){
  if (document.getElementById('wa-style')) return;
  const st=document.createElement('style'); st.id='wa-style';
  st.textContent = `
  .chatbg{padding:12px 10px 16px !important;direction:ltr !important}
  .bubble{display:block;width:fit-content;clear:both;unicode-bidi:plaintext;max-width:82% !important;padding:6px 8px 4px 10px !important;border-radius:8px !important;margin:0 0 3px !important;font-size:15.5px !important;line-height:1.4 !important;box-shadow:0 1px 1px rgba(11,20,26,.13) !important}
  .bubble.in{border-top-left-radius:0 !important;margin-right:auto !important;margin-left:0 !important;align-self:flex-start}
  .bubble.out{border-top-right-radius:0 !important;margin-left:auto !important;margin-right:0 !important;align-self:flex-end}
  .bubble .time{font-size:11px !important;margin-top:1px !important;float:right;margin-left:10px;position:relative;top:5px}
  .bubble .ticks{color:#8696a0;font-size:12px;letter-spacing:-3px}
  .bubble .ticks.blue{color:#53bdeb}
  .bubble img{border-radius:6px !important}
  .vplayer{display:flex;align-items:center;gap:8px;min-width:238px;max-width:300px;padding:4px 2px 2px}
  .vplay{flex:0 0 42px;width:42px;height:42px;border-radius:50%;border:0;background:transparent;color:#54656f;font-size:26px;line-height:1;cursor:pointer;padding:0}
  .bubble.out .vplay{color:#128c7e}
  .vmid{flex:1;min-width:0}
  .vwave{display:flex;align-items:center;gap:2px;height:28px;cursor:pointer}
  .vwave i{display:block;width:3px;border-radius:2px;background:rgba(84,101,111,.45);flex:0 0 3px}
  .vwave i.on{background:#128c7e}
  .vmeta{display:flex;justify-content:space-between;align-items:center;font-size:11px;color:#667781;margin-top:1px}
  .vspeed{border:0;border-radius:10px;background:rgba(84,101,111,.18);color:#3b4a54;font-size:11px;font-weight:700;padding:1px 7px;cursor:pointer}
  .vavatar{flex:0 0 42px;width:42px;height:42px;border-radius:50%;background:#dfe5e7;display:flex;align-items:center;justify-content:center;font-size:20px;position:relative}
  .vavatar em{position:absolute;right:-2px;bottom:-2px;font-style:normal;font-size:13px;background:transparent}
  #recbar{position:fixed;left:8px;right:8px;bottom:74px;z-index:9999;background:#fff;color:#111;border-radius:28px;box-shadow:0 2px 10px rgba(0,0,0,.25);display:none;align-items:center;gap:12px;padding:10px 14px;font-size:16px}
  #recbar .dot{width:12px;height:12px;border-radius:50%;background:#e53935;animation:recblink 1s infinite}
  @keyframes recblink{50%{opacity:.25}}
  #recbar button{border:0;background:transparent;font-size:22px;cursor:pointer}
  #recbar .send{background:#00a884;color:#fff;width:44px;height:44px;border-radius:50%;font-size:20px}
  `;
  document.head.appendChild(st);
  const bar=document.createElement('div'); bar.id='recbar';
  bar.innerHTML='<span class="dot"></span><span id="rectime">0:00</span><span style="flex:1;color:#667781;font-size:13px">Recording…</span><button id="reccancel" title="Cancel">🗑️</button><button class="send" id="recsend" title="Send">➤</button>';
  document.body.appendChild(bar);
})();
function fmtDur(sec){ if(!isFinite(sec)||sec<0) sec=0; sec=Math.round(sec); return Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0'); }
window.__vToggle=function(btn){
  const wrap=btn.closest('.vplayer'); const au=wrap.querySelector('audio');
  document.querySelectorAll('.vplayer audio').forEach(a=>{ if(a!==au && !a.paused){a.pause(); const b=a.closest('.vplayer').querySelector('.vplay'); if(b)b.textContent='▶';} });
  if(au.paused){ au.play().catch(()=>toast('Voice cannot play on this phone')); btn.textContent='⏸'; }
  else { au.pause(); btn.textContent='▶'; }
};
window.__vSpeed=function(btn){
  const au=btn.closest('.vplayer').querySelector('audio');
  const rates=[1,1.5,2]; const i=(rates.indexOf(au.playbackRate)+1)%rates.length;
  au.playbackRate=rates[i]; btn.textContent=rates[i]+'×';
};
window.__vSeek=function(ev,el){
  const wrap=el.closest('.vplayer'); const au=wrap.querySelector('audio');
  if(!isFinite(au.duration)||!au.duration) return;
  const r=el.getBoundingClientRect(); const f=Math.min(1,Math.max(0,(ev.clientX-r.left)/r.width));
  au.currentTime=f*au.duration;
};
function voicePlayerHTML(url, mine){
  let bars=''; let seed=7;
  for(let i=0;i<34;i++){ seed=(seed*31+17)%97; const h=6+(seed%20); bars+='<i style="height:'+h+'px"></i>'; }
  return '<div class="vplayer" onclick="event.stopPropagation()">'
    + '<button class="vplay" onclick="event.stopPropagation();__vToggle(this)">▶</button>'
    + '<div class="vmid"><div class="vwave" onclick="event.stopPropagation();__vSeek(event,this)">'+bars+'</div>'
    + '<div class="vmeta"><span class="vdur">0:00</span><button class="vspeed" onclick="event.stopPropagation();__vSpeed(this)">1×</button></div></div>'
    + '<div class="vavatar">👤<em>🎤</em></div>'
    + '<audio preload="metadata" src="'+esc(url)+'" '
    + 'onloadedmetadata="this.closest(\'.vplayer\').querySelector(\'.vdur\').textContent=fmtDur(this.duration)" '
    + 'ontimeupdate="var w=this.closest(\'.vplayer\');w.querySelector(\'.vdur\').textContent=fmtDur(this.currentTime);var bs=w.querySelectorAll(\'.vwave i\');var n=this.duration?Math.round(bs.length*this.currentTime/this.duration):0;bs.forEach(function(b,i){b.className=i<n?\'on\':\'\'})" '
    + 'onended="var w=this.closest(\'.vplayer\');w.querySelector(\'.vplay\').textContent=\'▶\';w.querySelector(\'.vdur\').textContent=fmtDur(this.duration);w.querySelectorAll(\'.vwave i\').forEach(function(b){b.className=\'\'})"></audio></div>';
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
      if (m.type === 'text' && typeof m.text === 'string' && m.text.startsWith('☎CALL☎')) return;
      const mine = m.senderUid === me.uid;
      if (hiddenForMe().includes(d.id)) return;
      const div = document.createElement('div');
      div.className = 'bubble real ' + (mine ? 'out' : 'in');
      div.dataset.mid = d.id;
      div.dataset.mine = mine ? '1' : '';
      div.dataset.ts = tsMillis(m.createdAt);
      div.dir = 'auto';
      div.style.cursor = 'pointer';
      div.title = 'Tap for delete options';
      div.onclick = () => messageOptions(d.id, mine);
      const time = m.createdAt && m.createdAt.toDate
        ? m.createdAt.toDate().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
      if (m.type === 'photo' && m.photoURL) {
        const isAudio = /voice-|\.webm|\.m4a|\.mp3|\.ogg/i.test(m.photoURL) || (m.text || '').startsWith('🎤') || (m.text || '').startsWith('🎵');
        const isDoc = (m.text || '').startsWith('📄');
        div.innerHTML = (isAudio
            ? voicePlayerHTML(m.photoURL, mine)
            : isDoc
              ? '<a href="' + esc(m.photoURL) + '" target="_blank" rel="noopener" style="color:#075e54;font-weight:700">⬇️ Open file</a><br>'
              : '<img src="' + esc(m.photoURL) + '" alt="Photo" style="max-width:220px;border-radius:10px;display:block">')
          + (!isAudio && m.text ? esc(m.text) : '') + '<div class="time">' + time + (mine ? tickHTML(m) : '') + '</div>';
      } else if (m.type === 'screenShareRequest' && !mine) {
        div.innerHTML = esc(m.text || '')
          + '<br><button class="btn" style="margin-top:8px" onclick="HaroonBackend.shareScreen()">🖥️ Share screen</button>'
          + '<div class="time">' + time + '</div>';
      } else {
        div.innerHTML = esc(m.text || '') + '<div class="time">' + time + (mine ? tickHTML(m) : '') + '</div>';
      }
      bg.appendChild(div);
    });
    const main = $('main'); if (main) main.scrollTop = main.scrollHeight;
    let latestIncoming = 0;
    snap.forEach((d) => { const m = d.data(); if (m.senderUid !== me.uid) latestIncoming = Math.max(latestIncoming, tsMillis(m.createdAt)); });
    if (latestIncoming) markRead(currentChatId, latestIncoming);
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
    lastSenderUid: me.uid,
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
    setBanner('Message Haroon on WhatsApp 0748129812, Instagram @haroonhs.2, Telegram 0702856538, IMO 0747899713, Email uu8897326@gmail.com');
    return;
  }
  if (me && !HAROON_UID) { await ensureFirebase(); await resolveHaroonUid(); }
  if (!me) {
    pendingServiceText = service;
    if (window.openSignup) window.openSignup();
    toast('Sign in with your number, then chat with Haroon here');
    return;
  }
  if (!HAROON_UID) { toast('Message Haroon on WhatsApp 0748129812, Instagram @haroonhs.2, Telegram 0702856538, IMO 0747899713, Email uu8897326@gmail.com'); return; }
  if (me.uid === HAROON_UID) { if (window.setPage) window.setPage('chat'); return; }
  openRealChat(HAROON_UID, service);
};

window.sendMsg = async function () {
  const inp = $('msginput');
  const v = inp.value.trim();
  if (!v) return;
  if (!configured || !me) {
    toast('Sign in first: Settings → Sign up / Log in');
    if (window.openSignup) window.openSignup();
    return;
  }
  if (!currentChatId) {
    await ensureFirebase();
    await resolveHaroonUid();
    if (!HAROON_UID || me.uid === HAROON_UID) {
      toast('Open a chat from the Chats list first');
      return;
    }
    await openRealChat(HAROON_UID, '');
  }
  inp.value = '';
  if (window.composerInput) window.composerInput();
  try { await sendRealMessage(v); }
  catch (e) { inp.value = v; toast('Message not sent: ' + (e.code || e.message || 'unknown')); }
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
        const url = await uploadOrDataUri(file, 'chatPhotos/' + currentChatId + '/' + me.uid + '/' + Date.now() + '-' + file.name.replace(/[^\w.-]/g, '_'));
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
    setBanner('Message Haroon on WhatsApp 0748129812, Instagram @haroonhs.2, Telegram 0702856538, IMO 0747899713, Email uu8897326@gmail.com');
    hideFakeChats();
    return;
  }
  hideSampleData();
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
    setBanner('Message Haroon on WhatsApp 0748129812, Instagram @haroonhs.2, Telegram 0702856538, IMO 0747899713, Email uu8897326@gmail.com');
    hideFakeChats();
  }
})();

/* ---------- real 1:1 voice / video calls (WebRTC, WhatsApp-style) ----------
   Signalling rides inside the chat's messages with a hidden prefix and is
   filtered out of the bubbles. Works customer<->Haroon and, inside any
   real chat, customer<->customer. Group calls stay Phase 2. */
const CALL_PREFIX = '☎CALL☎';
const callState = { pc: null, local: null, callId: null, otherUid: null, chatId: null, type: 'voice', pendingIce: [], remoteSet: false, ringTimer: null, seen: new Set(), listeners: new Map(), bootAt: Date.now() };

function callOverlay() {
  let el = $('call-overlay');
  if (el) return el;
  el = document.createElement('div');
  el.id = 'call-overlay';
  el.style.cssText = 'position:fixed;inset:0;background:#0b141a;color:#fff;z-index:9999;display:none;flex-direction:column;align-items:center;justify-content:center;gap:14px;text-align:center;padding:20px';
  el.innerHTML =
    '<video id="call-remote" autoplay playsinline style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;background:#0b141a"></video>'
    + '<video id="call-local" autoplay playsinline muted style="position:absolute;top:16px;right:16px;width:104px;height:150px;object-fit:cover;border-radius:14px;border:2px solid #fff;background:#000"></video>'
    + '<div style="position:relative;z-index:2;text-shadow:0 1px 6px #000">'
    + '<div id="call-name" style="font-size:26px;font-weight:700"></div>'
    + '<div id="call-status" style="opacity:.9;margin-top:6px"></div></div>'
    + '<div id="call-controls" style="position:absolute;z-index:3;right:12px;top:50%;transform:translateY(-50%);display:flex;flex-direction:column;align-items:center;gap:10px">'
    + '<button id="call-mute" title="Microphone on/off" style="width:46px;height:46px;border-radius:50%;border:0;background:#2a3942;color:#fff;font-size:20px">🎙️</button>'
    + '<button id="call-cam" title="My camera on/off" style="width:46px;height:46px;border-radius:50%;border:0;background:#2a3942;color:#fff;font-size:20px">📹</button>'
    + '<button id="call-sound" title="Sound / speaker" style="width:46px;height:46px;border-radius:50%;border:0;background:#2a3942;color:#fff;font-size:20px">🔊</button>'
    + '<button id="call-share" title="Share / stop sharing my screen" style="width:46px;height:46px;border-radius:50%;border:0;background:#2a3942;color:#fff;font-size:20px">🖥️</button>'
    + '<button id="call-accept" style="width:54px;height:54px;border-radius:50%;border:0;background:#25d366;color:#fff;font-size:24px;display:none">📞</button>'
    + '<button id="call-end" style="width:54px;height:54px;border-radius:50%;border:0;background:#ea0038;color:#fff;font-size:24px">📞</button>'
    + '<audio id="call-audio" autoplay playsinline></audio>'
    + '</div>';
  document.body.appendChild(el);
  $('call-end').onclick = () => endCall(true);
  $('call-mute').onclick = () => {
    const t = callState.local && callState.local.getAudioTracks()[0];
    if (t) { t.enabled = !t.enabled; $('call-mute').textContent = t.enabled ? '🎙️' : '🔇'; }
  };
  $('call-sound').onclick = () => { playRemoteSound(true); };
  $('call-share').onclick = () => {
    if (callState.screenTrack) stopScreenShare();
    else shareScreenInCall();
  };
  $('call-cam').onclick = () => { toggleMyCamera(); };
  return el;
}
function showCall(name, status, incoming) {
  const el = callOverlay();
  el.style.display = 'flex';
  $('call-name').textContent = name || 'Call';
  $('call-status').textContent = status || '';
  $('call-accept').style.display = incoming ? '' : 'none';
  const camBtn = $('call-cam'); if (camBtn) camBtn.textContent = '📹';
  const shareBtn = $('call-share'); if (shareBtn) shareBtn.textContent = callState.screenTrack ? '⏹️' : '🖥️';
  const muteBtn = $('call-mute'); if (muteBtn) muteBtn.textContent = '🎙️';
  $('call-end').style.transform = 'rotate(135deg)';
}
function hideCall() { const el = $('call-overlay'); if (el) el.style.display = 'none'; stopRing(); }
function ring() {
  stopRing();
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    callState.ringCtx = ctx;
    const beep = () => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = 880; g.gain.value = 0.14;
      if (navigator.vibrate) navigator.vibrate([400, 200, 400]);
      o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.35);
    };
    beep(); callState.ringTimer = setInterval(beep, 1400);
    if (navigator.vibrate) navigator.vibrate([300, 200, 300]);
  } catch (e) {}
}
function stopRing() {
  if (callState.ringTimer) clearInterval(callState.ringTimer);
  callState.ringTimer = null;
  if (callState.ringCtx) { callState.ringCtx.close().catch(() => {}); callState.ringCtx = null; }
  if (navigator.vibrate) navigator.vibrate(0);
}
async function sendSignal(chatId, sig) {
  const raw = JSON.stringify(sig);
  const col = fb.collection(fb.db, 'chats', chatId, 'messages');
  if (raw.length <= 3200) {
    await fb.addDoc(col, { type: 'text', text: CALL_PREFIX + raw, senderUid: me.uid, createdAt: fb.serverTimestamp() });
    return;
  }
  // Firestore rules cap message text at 4000 chars; a video-call SDP is
  // bigger, so send it in pieces and reassemble on the other phone.
  const mid = 'm' + Date.now() + Math.random().toString(36).slice(2, 8);
  const parts = [];
  for (let i = 0; i < raw.length; i += 3000) parts.push(raw.slice(i, i + 3000));
  for (let i = 0; i < parts.length; i++) {
    await fb.addDoc(col, {
      type: 'text',
      text: CALL_PREFIX + JSON.stringify({ kind: 'chunk', mid, idx: i, total: parts.length, data: parts[i], from: me.uid, ts: sig.ts || Date.now() }),
      senderUid: me.uid, createdAt: fb.serverTimestamp()
    });
  }
}
const chunkBuffer = new Map();
function waitIceComplete(pc) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const done = () => { pc.removeEventListener('icegatheringstatechange', check); resolve(); };
    const check = () => { if (pc.iceGatheringState === 'complete') done(); };
    pc.addEventListener('icegatheringstatechange', check);
    setTimeout(done, 4500);
  });
}
function playRemoteSound(fromTap) {
  const a = $('call-audio'), v = $('call-remote');
  [a, v].forEach((el) => {
    if (!el || !el.srcObject) return;
    el.muted = false; el.volume = 1;
    const pr = el.play();
    if (pr && pr.catch) pr.catch(() => {
      const st = $('call-status');
      if (st && !fromTap) st.textContent = 'Connected ✓ — tap 🔊 for sound';
    });
  });
  if (a && a.setSinkId) a.setSinkId('').catch(() => {});
}
function newPeer(chatId, callId) {
  const pc = new RTCPeerConnection({ iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'stun:stun.cloudflare.com:3478' }
  ], iceTransportPolicy: 'all', bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' });
  pc.onicecandidate = (e) => {
    if (e.candidate) sendSignal(chatId, { id: callId, kind: 'ice', from: me.uid, candidate: e.candidate.toJSON(), ts: Date.now() }).catch(() => {});
  };
  pc.ontrack = (e) => {
    const stream = e.streams[0];
    if (stream) stream.getAudioTracks().forEach((t) => { t.enabled = true; });
    if (stream) {
      const v = $('call-remote'); if (v) v.srcObject = stream;
      const a = $('call-audio'); if (a) a.srcObject = stream;
      playRemoteSound(false);
    }
    const st = $('call-status'); if (st) st.textContent = 'Connected ✓';
    stopRing();
  };
  pc.oniceconnectionstatechange = () => {
    const st = $('call-status'); if (!st) return;
    if (pc.iceConnectionState === 'checking') st.textContent = 'Connecting…';
    if (['connected','completed'].includes(pc.iceConnectionState)) { st.textContent = 'Connected ✓'; playRemoteSound(false); }
    if (pc.iceConnectionState === 'failed') st.textContent = 'Connection failed — check internet, call again';
  };
  pc.onconnectionstatechange = () => {
    const st = $('call-status');
    if (pc.connectionState === 'connected' && st) st.textContent = 'Connected ✓';
    if (['failed', 'disconnected', 'closed'].includes(pc.connectionState) && callState.pc === pc) {
      if (st) st.textContent = 'Call ended';
      setTimeout(() => endCall(false), 800);
    }
  };
  return pc;
}
const CALL_AUDIO = { echoCancellation: { ideal: true }, noiseSuppression: { ideal: true }, autoGainControl: { ideal: true }, channelCount: { ideal: 1 }, sampleRate: { ideal: 48000 }, sampleSize: { ideal: 16 }, latency: { ideal: 0.02 } };
function tuneOpusSdp(sdp) {
  try {
    const m = sdp.match(/a=rtpmap:(\d+) opus\/48000/i);
    if (!m) return sdp;
    const re = new RegExp('a=fmtp:' + m[1] + ' ([^\\r\\n]*)');
    return sdp.replace(re, (line, params) => {
      let p = params;
      if (!/maxaveragebitrate/i.test(p)) p += ';maxaveragebitrate=96000';
      if (!/useinbandfec/i.test(p)) p += ';useinbandfec=1';
      if (!/maxplaybackrate/i.test(p)) p += ';maxplaybackrate=48000';
      if (!/usedtx/i.test(p)) p += ';usedtx=0';
      if (!/stereo=/i.test(p)) p += ';stereo=0';
      return 'a=fmtp:' + m[1] + ' ' + p;
    });
  } catch (e) { return sdp; }
}
function applyCallAudioQuality(pc) {
  try {
    pc.getSenders().forEach((sender) => {
      if (!sender.track || sender.track.kind !== 'audio' || !sender.getParameters) return;
      const params = sender.getParameters();
      if (!params.encodings || !params.encodings.length) params.encodings = [{}];
      params.encodings[0].maxBitrate = 96000;
      params.encodings[0].priority = 'high';
      params.encodings[0].networkPriority = 'high';
      sender.setParameters(params).catch(() => {});
    });
  } catch (e) {}
}
async function toggleMyCamera() {
  const btn = $('call-cam');
  if (callState.screenTrack) { await stopScreenShare(); }
  let t = callState.local && callState.local.getVideoTracks()[0];
  if (!t) {
    // Voice call: the person can open their own camera mid-call.
    try {
      const cam = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 720 }, height: { ideal: 1280 } } });
      t = cam.getVideoTracks()[0];
      if (!callState.local) callState.local = new MediaStream();
      callState.local.addTrack(t);
      if (callState.pc) {
        const sender = callState.pc.getSenders().find((x) => x.track && x.track.kind === 'video');
        if (sender) await sender.replaceTrack(t);
        else {
          callState.pc.addTrack(t, callState.local);
          const offer = await callState.pc.createOffer();
          await callState.pc.setLocalDescription({ type: offer.type, sdp: tuneOpusSdp(offer.sdp) });
          await sendSignal(callState.chatId, { id: callState.callId, kind: 'reoffer', from: me.uid, sdp: callState.pc.localDescription.toJSON(), ts: Date.now() });
        }
      }
      const lv = $('call-local'); if (lv) { lv.srcObject = callState.local; lv.style.display = ''; }
      if (btn) btn.textContent = '📹';
      toast('Your camera is on 📹 — tap 📹 again to turn it off');
    } catch (e) { toast('Allow camera to turn it on'); }
    return;
  }
  t.enabled = !t.enabled;
  if (btn) btn.textContent = t.enabled ? '📹' : '🚫';
  const lv = $('call-local'); if (lv) lv.style.opacity = t.enabled ? '1' : '0.25';
  toast(t.enabled ? 'Your camera is on 📹' : 'Your camera is off 🚫');
}
async function stopScreenShare() {
  const track = callState.screenTrack;
  if (!track) return;
  callState.screenTrack = null;
  track.onended = null;
  try { track.stop(); } catch (e) {}
  const shareBtn = $('call-share'); if (shareBtn) shareBtn.textContent = '🖥️';
  try {
    let camTrack = callState.local && callState.local.getVideoTracks()[0];
    if (!camTrack) {
      const cam = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } });
      camTrack = cam.getVideoTracks()[0];
      if (!callState.local) callState.local = new MediaStream();
      callState.local.addTrack(camTrack);
    }
    const sender = callState.pc && callState.pc.getSenders().find((x) => x.track && x.track.kind === 'video');
    if (sender) await sender.replaceTrack(camTrack);
    const lv = $('call-local'); if (lv) { lv.srcObject = callState.local; lv.style.opacity = camTrack.enabled ? '1' : '0.25'; }
  } catch (e) {}
  toast('Screen sharing stopped 🖥️');
}
async function getMedia(type) {
  if (window.__nextLocalStream) { const st = window.__nextLocalStream; window.__nextLocalStream = null; return st; }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: CALL_AUDIO,
    video: type === 'video' ? { facingMode: 'user', width: { ideal: 720 }, height: { ideal: 1280 } } : false
  });
  stream.getTracks().forEach((t) => { t.enabled = true; });
  return stream;
}
async function getScreenStream() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) return null;
  const screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false });
  let mic = null;
  try { mic = await navigator.mediaDevices.getUserMedia({ audio: CALL_AUDIO }); } catch (e) {}
  const tracks = [...screen.getVideoTracks(), ...(mic ? mic.getAudioTracks() : [])];
  return new MediaStream(tracks);
}
async function startScreenShareCall() {
  if (!currentOtherUid || !currentChatId) { toast('Open a chat first, then tap 🖥️ Share screen'); return; }
  if (callState.pc) { shareScreenInCall(); return; }
  let stream = null;
  try { stream = await getScreenStream(); } catch (e) { toast('Screen share cancelled'); return; }
  if (!stream) {
    toast('This phone browser cannot capture the whole phone screen. Screen share works on computer Chrome now; on phone it needs the native app update.');
    return;
  }
  window.__nextLocalStream = stream;
  toast('Sharing your screen 🖥️ — the other side sees it when they accept');
  startRealCall('video');
}
async function shareScreenInCall() {
  if (!callState.pc) { startScreenShareCall(); return; }
  let screen = null;
  try {
    if (!navigator.mediaDevices.getDisplayMedia) throw new Error('unsupported');
    screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false });
  } catch (e) {
    toast('This phone browser cannot capture the whole phone screen. Screen share works on computer Chrome now; on phone it needs the native app update.');
    return;
  }
  const track = screen.getVideoTracks()[0];
  callState.screenTrack = track;
  const shareBtn = $('call-share'); if (shareBtn) shareBtn.textContent = '⏹️';
  const sender = callState.pc.getSenders().find((x) => x.track && x.track.kind === 'video');
  if (sender) {
    await sender.replaceTrack(track);
    const lv = $('call-local'); if (lv) lv.srcObject = screen;
    toast('You are sharing your screen 🖥️');
  } else {
    callState.pc.addTrack(track, screen);
    const offer = await callState.pc.createOffer();
    await callState.pc.setLocalDescription(offer);
    await sendSignal(callState.chatId, { id: callState.callId, kind: 'reoffer', from: me.uid, sdp: callState.pc.localDescription.toJSON(), ts: Date.now() });
    const lv = $('call-local'); if (lv) lv.srcObject = screen;
    toast('You are sharing your screen 🖥️');
  }
  track.onended = () => { stopScreenShare(); };
}
async function startRealCall(type) {
  if (!configured || !me || !currentOtherUid || !currentChatId) {
    toast('Open a chat first, then tap 📞 or 📹');
    return;
  }
  if (callState.pc) { toast('Already in a call'); return; }
  const name = currentOtherUid === HAROON_UID ? '𓆩♡𓆪 هارون 𓆩♡𓆪' : (window.__currentOtherName || 'Customer');
  try {
    callState.local = await getMedia(type);
  } catch (e) { toast('Allow microphone' + (type === 'video' ? ' and camera' : '') + ' to call'); return; }
  callState.callId = 'c' + Date.now() + Math.random().toString(36).slice(2, 8);
  callState.otherUid = currentOtherUid; callState.chatId = currentChatId;
  callState.type = type; callState.pendingIce = []; callState.remoteSet = false;
  showCall(name, type === 'video' ? 'Video calling…' : 'Calling…', false);
  const lv = $('call-local'); if (lv) lv.srcObject = type === 'video' ? callState.local : null;
  const pc = newPeer(currentChatId, callState.callId);
  callState.pc = pc;
  callState.local.getTracks().forEach((t) => pc.addTrack(t, callState.local));
  applyCallAudioQuality(pc);
  const offer = await pc.createOffer();
  await pc.setLocalDescription({ type: offer.type, sdp: tuneOpusSdp(offer.sdp) });
  await waitIceComplete(pc);
  await sendSignal(currentChatId, {
    id: callState.callId, kind: 'offer', callType: type, from: me.uid,
    name: (myProfile && myProfile.name) || 'Customer', sdp: pc.localDescription.toJSON(), ts: Date.now()
  });
  setTimeout(() => {
    if (callState.pc === pc && !callState.remoteSet) { toast('No answer'); endCall(true); }
  }, 45000);
}
async function acceptCall(sig, chatId) {
  stopRing();
  try {
    callState.local = await getMedia(sig.callType || 'voice');
  } catch (e) { toast('Allow microphone/camera to answer'); endCall(true); return; }
  callState.callId = sig.id; callState.otherUid = sig.from; callState.chatId = chatId;
  callState.type = sig.callType || 'voice'; callState.remoteSet = false;
  showCall(sig.name || 'Customer', 'Connecting…', false);
  const lv = $('call-local'); if (lv) lv.srcObject = callState.type === 'video' ? callState.local : null;
  const pc = newPeer(chatId, sig.id);
  callState.pc = pc;
  callState.local.getTracks().forEach((t) => pc.addTrack(t, callState.local));
  applyCallAudioQuality(pc);
  await pc.setRemoteDescription(sig.sdp);
  callState.remoteSet = true;
  for (const c of callState.pendingIce) { try { await pc.addIceCandidate(c); } catch (e) {} }
  callState.pendingIce = [];
  const answer = await pc.createAnswer();
  await pc.setLocalDescription({ type: answer.type, sdp: tuneOpusSdp(answer.sdp) });
  await waitIceComplete(pc);
  await sendSignal(chatId, { id: sig.id, kind: 'answer', from: me.uid, sdp: pc.localDescription.toJSON(), ts: Date.now() });
}
function endCall(notify) {
  const { chatId, callId } = callState;
  if (notify && chatId && callId && me && fb) {
    sendSignal(chatId, { id: callId, kind: 'end', from: me.uid, ts: Date.now() }).catch(() => {});
  }
  if (callState.local) callState.local.getTracks().forEach((t) => t.stop());
  if (callState.pc) { try { callState.pc.close(); } catch (e) {} }
  callState.pc = null; callState.local = null; callState.callId = null;
  callState.otherUid = null; callState.chatId = null; callState.pendingIce = []; callState.remoteSet = false;
  if (callState.screenTrack) { try { callState.screenTrack.stop(); } catch (e) {} callState.screenTrack = null; }
  const ra = $('call-audio'); if (ra) ra.srcObject = null;
  const rv = $('call-remote'); if (rv) rv.srcObject = null;
  const lv = $('call-local'); if (lv) lv.srcObject = null;
  hideCall();
}
async function handleSignal(sig, chatId) {
  if (!sig || sig.from === me.uid) return;
  if (sig.kind === 'chunk') {
    let buf = chunkBuffer.get(sig.mid);
    if (!buf) { buf = { total: sig.total, parts: new Array(sig.total), got: 0 }; chunkBuffer.set(sig.mid, buf); }
    if (buf.parts[sig.idx] === undefined) { buf.parts[sig.idx] = sig.data; buf.got++; }
    if (buf.got >= buf.total) {
      chunkBuffer.delete(sig.mid);
      try { handleSignal(JSON.parse(buf.parts.join('')), chatId); } catch (e) {}
    }
    return;
  }
  if (sig.ts && sig.ts < callState.bootAt - 5000) return;
  if (sig.kind === 'offer') {
    if (callState.pc || callState.callId) return;
    callState.callId = sig.id; callState.chatId = chatId; callState.otherUid = sig.from;
    callState.pendingIce = [];
    showCall(sig.name || 'Customer', (sig.callType === 'video' ? '📹 Video call…' : '📞 Voice call…'), true);
    ring();
    if (window.__haroonNotify) window.__haroonNotify('📞 ' + (sig.name || 'Customer'), sig.callType === 'video' ? '📹 ويډيو زنګ درته راغی' : '📞 وايس زنګ درته راغی', 'call-' + sig.id);
    $('call-accept').onclick = () => acceptCall(sig, chatId);
    setTimeout(() => { if (callState.callId === sig.id && !callState.pc) endCall(false); }, 45000);
    return;
  }
  if (!callState.callId || sig.id !== callState.callId) return;
  if (sig.kind === 'answer' && callState.pc && !callState.remoteSet) {
    await callState.pc.setRemoteDescription(sig.sdp);
    callState.remoteSet = true;
    for (const c of callState.pendingIce) { try { await callState.pc.addIceCandidate(c); } catch (e) {} }
    callState.pendingIce = [];
    const st = $('call-status'); if (st) st.textContent = 'Connecting…';
  } else if (sig.kind === 'reoffer' && callState.pc) {
    await callState.pc.setRemoteDescription(sig.sdp);
    const ans = await callState.pc.createAnswer();
    await callState.pc.setLocalDescription(ans);
    await sendSignal(chatId, { id: sig.id, kind: 'reanswer', from: me.uid, sdp: callState.pc.localDescription.toJSON(), ts: Date.now() });
    const st = $('call-status'); if (st) st.textContent = '🖥️ Screen sharing';
  } else if (sig.kind === 'reanswer' && callState.pc) {
    await callState.pc.setRemoteDescription(sig.sdp);
  } else if (sig.kind === 'ice') {
    if (callState.pc && callState.remoteSet) { try { await callState.pc.addIceCandidate(sig.candidate); } catch (e) {} }
    else callState.pendingIce.push(sig.candidate);
  } else if (sig.kind === 'end') {
    toast('Call ended');
    endCall(false);
  }
}
function watchChatSignals(chatId) {
  if (callState.listeners.has(chatId)) return;
  const q = fb.query(fb.collection(fb.db, 'chats', chatId, 'messages'), fb.orderBy('createdAt', 'desc'), fb.limit(80));
  const unsub = fb.onSnapshot(q, (snap) => {
    snap.docChanges().forEach((ch) => {
      if (ch.type !== 'added' || callState.seen.has(ch.doc.id)) return;
      callState.seen.add(ch.doc.id);
      const m = ch.doc.data();
      if (m.type === 'text' && typeof m.text === 'string' && m.text.startsWith(CALL_PREFIX)) {
        try { handleSignal(JSON.parse(m.text.slice(CALL_PREFIX.length)), chatId); } catch (e) {}
      }
    });
  }, () => {});
  callState.listeners.set(chatId, unsub);
}
const _listenChatsReal = listenChats;
listenChats = function () {
  _listenChatsReal();
  const q = fb.query(fb.collection(fb.db, 'chats'), fb.where('members', 'array-contains', me.uid));
  fb.onSnapshot(q, (snap) => { snap.forEach((d) => watchChatSignals(d.id)); }, () => {});
};
const _startCallPrev = window.startCall;
window.startCall = function (people, kind) {
  if (kind === 'share') { HaroonBackend.shareScreen(); return; }
  if (Array.isArray(people) && people.length > 1) {
    toast('Group call comes in the next update — 1-to-1 call works now');
    return;
  }
  if (configured && me && currentOtherUid) { startRealCall(kind === 'video' ? 'video' : 'voice'); return; }
  toast('Open the chat with that person first, then tap 📞 or 📹');
};


/* Delete your own message (Haroon can delete any in his chats once
   the updated Firestore rules are published). */
window.deleteOwnMessage = async function (messageId, btn) {
  if (!configured || !me || !currentChatId) return;
  if (btn && !btn.dataset.armed) {
    btn.dataset.armed = '1';
    btn.textContent = '🗑️ Tap again to delete';
    setTimeout(() => { if (btn.isConnected) { delete btn.dataset.armed; btn.textContent = '🗑️ Delete'; } }, 4000);
    return;
  }
  try {
    await fb.deleteDoc(fb.doc(fb.db, 'chats', currentChatId, 'messages', messageId));
    toast('Message deleted 🗑️');
  } catch (e) {
    toast('Delete needs the updated rules — ask Haroon');
  }
};


/* WhatsApp-style delete: tap a message -> Delete for everyone /
   Delete for me. "For me" hides it on this phone only and always
   works; "for everyone" removes it from the chat (needs the updated
   Firestore rules published by Haroon). */
function hiddenForMe() {
  try { return JSON.parse(localStorage.getItem('haroon-hidden-msgs') || '[]'); } catch (e) { return []; }
}
function messageOptions(messageId, mine) {
  let el = $('msg-options');
  if (el) el.remove();
  el = document.createElement('div');
  el.id = 'msg-options';
  el.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9998;display:flex;align-items:flex-end;justify-content:center';
  const btn = 'display:block;width:100%;padding:16px;border:0;background:#fff;font-size:16px;text-align:center;cursor:pointer';
  el.innerHTML = '<div style="background:#fff;width:100%;max-width:480px;border-radius:18px 18px 0 0;overflow:hidden;padding-bottom:env(safe-area-inset-bottom)">'
    + (mine ? '<button id="mo-everyone" style="' + btn + ';color:#ea0038;font-weight:700">🗑️ Delete for everyone</button><hr style="margin:0;border:0;border-top:1px solid #eee">' : '')
    + '<button id="mo-me" style="' + btn + '">Delete for me</button>'
    + '<hr style="margin:0;border:0;border-top:1px solid #eee">'
    + '<button id="mo-cancel" style="' + btn + ';color:#128c7e;font-weight:700">Cancel</button></div>';
  document.body.appendChild(el);
  el.onclick = (e) => { if (e.target === el) el.remove(); };
  $('mo-cancel').onclick = () => el.remove();
  $('mo-me').onclick = () => {
    const h = hiddenForMe(); h.push(messageId);
    localStorage.setItem('haroon-hidden-msgs', JSON.stringify(h.slice(-500)));
    el.remove();
    const b = document.querySelector('.bubble[data-mid="' + messageId + '"]');
    if (b) b.remove();
    toast('Deleted for you 🗑️');
  };
  const ev = $('mo-everyone');
  if (ev) ev.onclick = async () => {
    el.remove();
    try {
      await fb.deleteDoc(fb.doc(fb.db, 'chats', currentChatId, 'messages', messageId));
      toast('Deleted for everyone 🗑️');
    } catch (e) {
      toast('Delete for everyone needs Haroon to publish the updated rules');
    }
  };
}
window.messageOptions = messageOptions;

/* ---------- all chat options active: call from either side,
   voice messages, document/audio/location/contact attach ---------- */
const _startCallV74 = window.startCall;
window.startCall = async function (people, kind) {
  if (kind === 'share') { HaroonBackend.shareScreen(); return; }
  if (Array.isArray(people) && people.length > 1) {
    toast('Group call comes in the next update — 1-to-1 call works now');
    return;
  }
  if (!configured || !me) {
    toast('Sign in first: Settings → Sign up / Log in');
    if (window.openSignup) window.openSignup();
    return;
  }
  if (!currentOtherUid) {
    await ensureFirebase();
    await resolveHaroonUid();
    if (HAROON_UID && me.uid !== HAROON_UID) {
      await openRealChat(HAROON_UID, '');
    } else {
      toast('Open the customer chat first, then tap 📞 or 📹');
      return;
    }
  }
  startRealCall(kind === 'video' ? 'video' : 'voice');
};

let voiceRecorder = null, voiceChunks = [], voiceStream = null, voiceCancelled = false, voiceStartedAt = 0, voiceTimer = null;
window.sendOrMic = async function () {
  const inp = $('msginput');
  if (inp.value.trim()) { window.sendMsg(); return; }
  const btn = $('sendbtn');
  if (voiceRecorder && voiceRecorder.state === 'recording') {
    voiceRecorder.stop();
    return;
  }
  if (!configured || !me) { toast('Sign in first to send a voice message'); return; }
  if (!currentChatId) {
    await ensureFirebase(); await resolveHaroonUid();
    if (HAROON_UID && me.uid !== HAROON_UID) await openRealChat(HAROON_UID, '');
    else { toast('Open a chat first'); return; }
  }
  try {
    voiceStream = await navigator.mediaDevices.getUserMedia({ audio: CALL_AUDIO });
  } catch (e) { toast('Allow microphone to record'); return; }
  voiceChunks = []; voiceCancelled = false;
  const mime = ['audio/mp4','audio/aac','audio/webm;codecs=opus','audio/webm'].find(t => window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t));
  voiceRecorder = new MediaRecorder(voiceStream, mime ? { mimeType: mime, audioBitsPerSecond: 96000 } : { audioBitsPerSecond: 96000 });
  setTimeout(() => { if (voiceRecorder && voiceRecorder.state === 'recording') voiceRecorder.stop(); }, 60000);
  voiceRecorder.ondataavailable = (e) => { if (e.data.size) voiceChunks.push(e.data); };
  voiceRecorder.onstop = async () => {
    btn.textContent = '🎤';
    clearInterval(voiceTimer); const rb=document.getElementById('recbar'); if(rb) rb.style.display='none';
    if (voiceCancelled) { voiceStream.getTracks().forEach((t) => t.stop()); toast('Voice cancelled'); return; }
    voiceStream.getTracks().forEach((t) => t.stop());
    const blob = new Blob(voiceChunks, { type: voiceRecorder.mimeType || 'audio/webm' });
    const ext = blob.type.includes('mp4') ? 'm4a' : 'webm';
    const file = new File([blob], 'voice-' + Date.now() + '.' + ext, { type: blob.type });
    toast('Sending voice message…');
    try {
      const url = await uploadOrDataUri(file, 'chatPhotos/' + currentChatId + '/' + me.uid + '/' + file.name);
      await sendRealMessage('🎤 Voice message', url);
    } catch (e) { toast('Voice not sent: ' + (e.code || e.message || 'storage')); }
  };
  voiceRecorder.start();
  voiceStartedAt = Date.now();
  btn.textContent = '⏹️';
  const rb=document.getElementById('recbar');
  if(rb){ rb.style.display='flex';
    document.getElementById('rectime').textContent='0:00';
    document.getElementById('reccancel').onclick=()=>{ voiceCancelled=true; if(voiceRecorder&&voiceRecorder.state==='recording')voiceRecorder.stop(); };
    document.getElementById('recsend').onclick=()=>{ if(voiceRecorder&&voiceRecorder.state==='recording')voiceRecorder.stop(); };
    clearInterval(voiceTimer);
    voiceTimer=setInterval(()=>{ const el=document.getElementById('rectime'); if(el) el.textContent=fmtDur((Date.now()-voiceStartedAt)/1000); },250);
  }
};

const _attachV74 = window.attachAction;
window.attachAction = async function (kind) {
  if (window.closeSheets) window.closeSheets();
  if (!configured || !me) { toast('Sign in first'); return; }
  if (!currentChatId) {
    await ensureFirebase(); await resolveHaroonUid();
    if (HAROON_UID && me.uid !== HAROON_UID) await openRealChat(HAROON_UID, '');
    else { toast('Open a chat first'); return; }
  }
  if (kind === 'Location') {
    if (!navigator.geolocation) { toast('Location not available on this phone'); return; }
    toast('Getting your location…');
    navigator.geolocation.getCurrentPosition(async (pos) => {
      const link = 'https://maps.google.com/?q=' + pos.coords.latitude + ',' + pos.coords.longitude;
      try { await sendRealMessage('📍 My location: ' + link); }
      catch (e) { toast('Location not sent'); }
    }, () => toast('Allow location to send it'));
    return;
  }
  if (kind === 'Contact') {
    const name = (myProfile && myProfile.name) || '';
    const phone = (myProfile && myProfile.phone) || me.phone || '';
    try { await sendRealMessage('👤 ' + name + (phone ? ' — ' + phone : '')); }
    catch (e) { toast('Contact not sent'); }
    return;
  }
  if (kind === 'Poll') {
    const q = prompt('Poll question:');
    if (!q) return;
    try { await sendRealMessage('📊 Poll: ' + q + '\nReply 1️⃣ Yes or 2️⃣ No'); }
    catch (e) { toast('Poll not sent'); }
    return;
  }
  if (kind === 'Sticker') {
    const stickers = ['😀','😂','❤️','🌹','👍','🙏','🔥','✅'];
    try { await sendRealMessage(stickers[Math.floor(Math.random() * stickers.length)]); }
    catch (e) { toast('Sticker not sent'); }
    return;
  }
  if (kind === 'Document' || kind === 'Audio') {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = kind === 'Audio' ? 'audio/*' : '*/*';
    input.onchange = async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      toast('Sending ' + file.name + '…');
      try {
        const url = await uploadOrDataUri(file, 'chatPhotos/' + currentChatId + '/' + me.uid + '/' + Date.now() + '-' + file.name.replace(/[^\w.-]/g, '_'));
        await sendRealMessage((kind === 'Audio' ? '🎵 ' : '📄 ') + file.name, url);
      } catch (e) { toast('File not sent: ' + (e.code || e.message || 'storage')); }
    };
    input.click();
    return;
  }
  if (_attachV74) _attachV74(kind);
};

/* v77: real contacts only (no Ahmad/Mohammad/Omar/Yousuf samples),
   hold-to-record voice like WhatsApp, in-app camera, writing fixes. */
(function v77(){
  const st=document.createElement('style');
  st.textContent=`
  #screen-chats .chatrow:not(.real){display:none !important}
  #contacts-body .contactrow:not(.real){display:none !important}
  #contacts-body .letterhead{display:none !important}
  #msginput{font-size:16px !important}
  .composer .box{border-radius:26px !important;padding:5px 8px !important}
  .sendbtn{width:50px !important;height:50px !important;background:#00a884 !important;font-size:22px !important;touch-action:none;-webkit-user-select:none;user-select:none}
  .sendbtn.recording{transform:scale(1.35);background:#e53935 !important;transition:transform .15s}
  #camov{position:fixed;inset:0;background:#000;z-index:10000;display:none;flex-direction:column}
  #camov video{flex:1;width:100%;height:100%;object-fit:cover}
  #camov .bar{display:flex;align-items:center;justify-content:space-between;padding:18px 26px calc(18px + env(safe-area-inset-bottom));background:#000}
  #camov button{border:0;background:transparent;color:#fff;font-size:26px;cursor:pointer}
  #camshot{width:72px;height:72px;border-radius:50%;background:#fff;border:5px solid rgba(255,255,255,.45) !important;padding:0}
  `;
  document.head.appendChild(st);

  /* ---- real contacts: everyone registered in the app ---- */
  async function loadRealContacts(){
    const body=$('contacts-body'); if(!body) return;
    body.innerHTML='<div class="pad" style="color:#667781">Loading contacts…</div>';
    try{
      await ensureFirebase();
      if(!me){ body.innerHTML='<div class="pad">Sign in first 🌹</div>'; return; }
      await resolveHaroonUid();
      const snap=await fb.getDocs(fb.collection(fb.db,'users'));
      const people=[];
      snap.forEach(d=>{ if(d.id!==me.uid) people.push({uid:d.id,...d.data()}); });
      people.sort((a,b)=>{
        if(a.uid===HAROON_UID) return -1; if(b.uid===HAROON_UID) return 1;
        return String(a.name||'').localeCompare(String(b.name||''));
      });
      if(!people.length){ body.innerHTML='<div class="pad" style="color:#667781">No contacts yet. People who join the app will appear here.</div>'; return; }
      body.innerHTML='';
      people.forEach(p=>{
        const isH=p.uid===HAROON_UID;
        const name=isH?'𓆩♡𓆪 هارون 𓆩♡𓆪':(p.name||'Customer');
        const sub=isH?'@haroonhs.2':(p.tiktokUsername?('@'+String(p.tiktokUsername).replace(/^@/,'')):'Tap to chat');
        const row=document.createElement('div');
        row.className='row contactrow real';
        row.setAttribute('data-name',(name+' '+sub).toLowerCase());
        row.innerHTML='<div class="ava'+(isH?' haroon-photo':'')+'"'+(isH?'':' style="background:#128c7e"')+'>'
          +(isH?'':esc(name.charAt(0).toUpperCase()))+'</div>'
          +'<div class="mid"><div class="name">'+esc(name)+'</div>'
          +'<div class="sub">'+esc(sub)+'</div></div>';
        row.onclick=()=>openRealChat(p.uid,'',null,name);
        body.appendChild(row);
      });
    }catch(e){ body.innerHTML='<div class="pad">Contacts could not load — check internet and try again.</div>'; }
  }
  const _openContacts=window.openContacts;
  window.openContacts=function(){ if(_openContacts)_openContacts(); loadRealContacts(); };
  window.searchContacts=function(q){
    q=String(q||'').trim().toLowerCase();
    document.querySelectorAll('#contacts-body .contactrow.real').forEach(r=>{
      r.style.display=(!q||r.getAttribute('data-name').includes(q))?'':'none';
    });
  };

  /* ---- hold mic to record, release to send, slide left to cancel ---- */
  const btn=$('sendbtn');
  if(btn){
    let holdAt=0, startX=0, suppressClick=false, holdMode=false;
    btn.addEventListener('click',(e)=>{
      if(suppressClick){ e.preventDefault(); e.stopImmediatePropagation(); suppressClick=false; }
    },true);
    btn.addEventListener('pointerdown',(e)=>{
      const inp=$('msginput');
      if(inp && inp.value.trim()) return;           // text send: normal tap
      if(voiceRecorder && voiceRecorder.state==='recording') return; // tap to stop
      holdAt=Date.now(); startX=e.clientX; holdMode=true; suppressClick=true;
      btn.classList.add('recording');
      window.sendOrMic();
    });
    btn.addEventListener('pointermove',(e)=>{
      if(!holdMode) return;
      if(startX-e.clientX>90){                        // slide left = cancel
        holdMode=false; suppressClick=true; btn.classList.remove('recording');
        voiceCancelled=true;
        if(voiceRecorder && voiceRecorder.state==='recording') voiceRecorder.stop();
        toast('Voice cancelled');
      }
    });
    const release=()=>{
      if(!holdMode) return;
      holdMode=false; btn.classList.remove('recording');
      const held=Date.now()-holdAt;
      if(held>=450){                                  // held: release sends
        suppressClick=true;
        if(voiceRecorder && voiceRecorder.state==='recording') voiceRecorder.stop();
        else setTimeout(()=>{ if(voiceRecorder && voiceRecorder.state==='recording') voiceRecorder.stop(); },350);
      }
      // quick tap: keep recording, tap mic / ➤ in rec bar to send (old way)
    };
    btn.addEventListener('pointerup',release);
    btn.addEventListener('pointercancel',release);
    btn.addEventListener('contextmenu',(e)=>e.preventDefault());
  }

  /* ---- WhatsApp-style in-app camera ---- */
  let camStream=null, camFacing='environment';
  function camOverlay(){
    let ov=$('camov');
    if(ov) return ov;
    ov=document.createElement('div'); ov.id='camov';
    ov.innerHTML='<video id="camvid" autoplay playsinline muted></video>'
      +'<div class="bar"><button id="camclose">✕</button>'
      +'<button id="camshot" title="Take photo"></button>'
      +'<button id="camflip">🔄</button></div>';
    document.body.appendChild(ov);
    $('camclose').onclick=closeCam;
    $('camflip').onclick=()=>{ camFacing=(camFacing==='environment'?'user':'environment'); startCam(); };
    $('camshot').onclick=async()=>{
      const v=$('camvid'); if(!v.videoWidth) return;
      const c=document.createElement('canvas');
      const scale=Math.min(1,1280/Math.max(v.videoWidth,v.videoHeight));
      c.width=Math.round(v.videoWidth*scale); c.height=Math.round(v.videoHeight*scale);
      c.getContext('2d').drawImage(v,0,0,c.width,c.height);
      closeCam(); toast('Sending photo…');
      c.toBlob(async(blob)=>{
        try{
          const file=new File([blob],'photo-'+Date.now()+'.jpg',{type:'image/jpeg'});
          const url=await uploadOrDataUri(file,'chatPhotos/'+currentChatId+'/'+me.uid+'/'+file.name);
          await sendRealMessage('',url);
        }catch(e){ toast('Photo not sent — try again'); }
      },'image/jpeg',0.82);
    };
    return ov;
  }
  async function startCam(){
    stopCamTracks();
    camStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:camFacing},audio:false});
    $('camvid').srcObject=camStream;
  }
  function stopCamTracks(){ if(camStream){ camStream.getTracks().forEach(t=>t.stop()); camStream=null; } }
  function closeCam(){ stopCamTracks(); const ov=$('camov'); if(ov) ov.style.display='none'; }
  const _attach77=window.attachAction;
  window.attachAction=async function(kind){
    if(kind!=='Camera'){ if(_attach77) return _attach77(kind); return; }
    if(window.closeSheets) window.closeSheets();
    if(!configured||!me){ toast('Sign in first'); return; }
    if(!currentChatId){
      await ensureFirebase(); await resolveHaroonUid();
      if(HAROON_UID && me.uid!==HAROON_UID) await openRealChat(HAROON_UID,'');
      else { toast('Open a chat first'); return; }
    }
    try{
      camOverlay().style.display='flex';
      await startCam();
    }catch(e){
      closeCam();
      if(_attach77) _attach77('Camera');   // fallback: phone camera app
    }
  };
})();

/* v79: stylish Chat page with Haroon's two photos (like Services page). */
(function v79(){
  const st=document.createElement('style');
  st.textContent=`
  #chathero{position:relative;overflow:hidden;margin:10px 10px 4px;border-radius:22px;padding:18px 16px 16px;
    background:linear-gradient(135deg,#04352b 0%,#075e54 45%,#128c7e 78%,#25d366 130%);
    box-shadow:0 10px 26px rgba(4,53,43,.35),inset 0 0 0 1.5px rgba(245,197,66,.65);color:#fff}
  #chathero:before{content:"";position:absolute;inset:-40% -20% auto auto;width:220px;height:220px;border-radius:50%;
    background:radial-gradient(circle,rgba(245,197,66,.5),transparent 68%)}
  #chathero:after{content:"✦ ✦ ✦";position:absolute;right:16px;top:12px;color:rgba(245,197,66,.9);font-size:13px;letter-spacing:6px}
  #chathero .photos{display:flex;align-items:center;position:relative;z-index:1}
  #chathero .ph{width:74px;height:74px;border-radius:50%;background-size:cover;background-position:center;
    border:3px solid #f5c542;box-shadow:0 6px 18px rgba(0,0,0,.45)}
  #chathero .ph.one{background-image:var(--haroon-photo);z-index:2}
  #chathero .ph.two{background-image:var(--haroon-photo-prev);margin-left:-20px;width:64px;height:64px;border-color:#fff}
  #chathero .who{margin-left:14px;min-width:0}
  #chathero .nm{font-size:21px;font-weight:800;line-height:1.25;text-shadow:0 2px 8px rgba(0,0,0,.4)}
  #chathero .tt{display:inline-block;margin-top:4px;background:rgba(0,0,0,.32);border:1px solid rgba(245,197,66,.7);
    color:#ffe9a8;border-radius:999px;padding:2px 11px;font-size:13px;font-weight:700;text-decoration:none}
  #chathero .tag{position:relative;z-index:1;margin-top:12px;font-size:14.5px;color:#e7fff3}
  #screen-chats .search{margin:10px 10px 2px;border-radius:999px;box-shadow:0 3px 12px rgba(11,20,26,.12);border:1px solid rgba(18,140,126,.25)}
  #screen-chats .chip{border-radius:999px !important;font-weight:700}
  #screen-chats .chip.on{background:linear-gradient(135deg,#128c7e,#25d366) !important;color:#fff !important;border-color:transparent !important}
  #screen-chats .chatrow.real{margin:6px 10px;border-radius:18px;box-shadow:0 3px 12px rgba(11,20,26,.09);border:1px solid rgba(18,140,126,.14)}
  #screen-chats .chatrow.real .ava{border:2px solid rgba(245,197,66,.85)}
  .fab{background:linear-gradient(135deg,#128c7e,#25d366) !important;box-shadow:0 8px 20px rgba(18,140,126,.45) !important}
  .convhead{background:linear-gradient(90deg,#04352b,#075e54 60%,#128c7e) !important}
  `;
  document.head.appendChild(st);
  function addHero(){
    const screen=$('screen-chats');
    if(!screen || $('chathero')) return;
    const hero=document.createElement('div');
    hero.id='chathero';
    hero.innerHTML='<div class="photos"><div class="ph one" role="img" aria-label="Haroon photo"></div>'
      +'<div class="ph two" role="img" aria-label="Haroon second photo"></div>'
      +'<div class="who"><div class="nm">𓆩♡𓆪 هارون 𓆩♡𓆪</div>'
      +'<a class="tt" href="https://www.tiktok.com/@haroonhs.2" target="_blank" rel="noopener">@haroonhs.2</a></div></div>'
      +'<div class="tag">🌹 ښه راغلاست — دلته راسره مستقیم خبرې وکړه</div>';
    screen.insertBefore(hero, screen.firstChild);
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',addHero);
  else addHero();
})();


/* v80: expose call helpers for the share-screen consent sheet. */
window.__startScreenShareCall = () => startScreenShareCall();
window.__shareScreenInCall = () => shareScreenInCall();


/* v81: smaller stylish composer/call buttons, mic level meter (proves the
   mic works), camera flip in call, clearer voice-record errors. */
(function v81(){
  const st=document.createElement('style');
  st.textContent=`
  .composer{gap:5px !important;padding:6px 7px !important}
  .composer .box{border-radius:24px !important;padding:3px 5px !important;box-shadow:0 2px 8px rgba(11,20,26,.10)}
  .composer .iconbtn{width:34px !important;height:34px !important;min-width:34px;border-radius:50%;
    background:rgba(18,140,126,.10);color:#075e54 !important;font-size:18px !important;
    display:flex;align-items:center;justify-content:center;padding:0}
  .sendbtn{width:46px !important;height:46px !important;font-size:20px !important;
    background:linear-gradient(135deg,#128c7e,#25d366) !important;box-shadow:0 4px 12px rgba(18,140,126,.4)}
  .convhead .iconbtn{width:36px;height:36px;border-radius:50%;background:rgba(255,255,255,.14);
    display:flex;align-items:center;justify-content:center;font-size:17px;padding:0}
  #call-overlay button{box-shadow:0 4px 14px rgba(0,0,0,.35)}
  #call-local{border:2px solid #f5c542 !important;border-radius:16px !important;width:92px !important;height:132px !important}
  #micmeter{position:relative;z-index:2;width:150px;height:8px;border-radius:99px;background:rgba(255,255,255,.22);overflow:hidden}
  #micmeter i{display:block;height:100%;width:0;background:linear-gradient(90deg,#25d366,#f5c542);border-radius:99px;transition:width .08s}
  #miclabel{position:relative;z-index:2;font-size:12px;opacity:.85;margin-top:-8px}
  `;
  document.head.appendChild(st);

  let meterCtx=null, meterTimer=null, facing='user';
  function ensureCallExtras(){
    const ov=$('call-overlay'); if(!ov) return null;
    if(!$('micmeter')){
      const m=document.createElement('div'); m.id='micmeter'; m.innerHTML='<i></i>';
      const label=document.createElement('div'); label.id='miclabel'; label.textContent='🎙️ Mic — speak, the bar must move';
      const btns=ov.querySelector('div[style*="display:flex"]');
      ov.insertBefore(label, btns); ov.insertBefore(m, btns);
    }
    if(!$('call-flip')){
      const b=document.createElement('button'); b.id='call-flip'; b.textContent='🔄'; b.title='Flip camera';
      b.style.cssText='width:46px;height:46px;border-radius:50%;border:0;background:#2a3942;color:#fff;font-size:20px';
      b.onclick=async()=>{
        if(!callState.pc) return;
        if(callState.screenTrack){ toast('Stop screen sharing first 🖥️'); return; }
        facing=(facing==='user'?'environment':'user');
        try{
          const cam=await navigator.mediaDevices.getUserMedia({video:{facingMode:facing}});
          const track=cam.getVideoTracks()[0];
          const sender=callState.pc.getSenders().find(x=>x.track&&x.track.kind==='video');
          if(sender) await sender.replaceTrack(track);
          else { callState.pc.addTrack(track,cam);
            const offer=await callState.pc.createOffer(); await callState.pc.setLocalDescription(offer);
            await sendSignal(callState.chatId,{id:callState.callId,kind:'reoffer',from:me.uid,sdp:callState.pc.localDescription.toJSON(),ts:Date.now()});
          }
          const lv=$('call-local'); if(lv) lv.srcObject=cam;
          if(callState.local) callState.local.getVideoTracks().forEach(t=>t.stop());
          toast('Camera flipped 🔄');
        }catch(e){ toast('Camera flip not possible on this phone'); }
      };
      const share=$('call-share'); if(share) share.after(b);
    }
    return ov;
  }
  function startMeter(){
    stopMeter();
    if(!callState.local || !callState.local.getAudioTracks().length) return;
    try{
      meterCtx=new (window.AudioContext||window.webkitAudioContext)();
      if(meterCtx.state==='suspended') meterCtx.resume();
      const src=meterCtx.createMediaStreamSource(callState.local);
      const an=meterCtx.createAnalyser(); an.fftSize=256; src.connect(an);
      const data=new Uint8Array(an.frequencyBinCount);
      meterTimer=setInterval(()=>{
        an.getByteTimeDomainData(data);
        let peak=0; for(let i=0;i<data.length;i++) peak=Math.max(peak,Math.abs(data[i]-128));
        const bar=document.querySelector('#micmeter i');
        if(bar) bar.style.width=Math.min(100,peak*2.2)+'%';
      },90);
    }catch(e){}
  }
  function stopMeter(){
    if(meterTimer) clearInterval(meterTimer); meterTimer=null;
    if(meterCtx){ meterCtx.close().catch(()=>{}); meterCtx=null; }
  }
  const obs=new MutationObserver(()=>{
    const ov=ensureCallExtras(); if(!ov) return;
    if(ov.style.display!=='none' && callState.local && !meterTimer) startMeter();
    if(ov.style.display==='none') stopMeter();
  });
  obs.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['style']});
})();

/* v82: Chat tab opens at top (two-photos hero visible), real customer names
   instead of "Customer", hide our test chats and empty chats from the list. */
(function v82(){
  const nameCache=new Map();
  const obs=new MutationObserver(()=>{
    document.querySelectorAll('#screen-chats .chatrow.real').forEach(row=>{
      const nameEl=row.querySelector('.name');
      const subEl=row.querySelector('.sub');
      const name=nameEl?nameEl.textContent.trim():'';
      if(name==='Muse Test'||name==='Test2'){ row.style.display='none'; return; }
      if(subEl && subEl.textContent.trim()==='Say hello 🌹' && !row.querySelector('.badge')){
        row.style.display='none'; return;
      }
      if(name==='Customer' && !row.dataset.resolving){
        row.dataset.resolving='1';
        // find uid from row click closure is not accessible; match via chats query once
        resolveCustomerNames();
      }
    });
  });
  let resolving=false;
  async function resolveCustomerNames(){
    if(resolving||!me||!fb) return; resolving=true;
    try{
      const snap=await fb.getDocs(fb.query(fb.collection(fb.db,'chats'),fb.where('members','array-contains',me.uid)));
      for(const d of snap.docs){
        const c=d.data();
        const other=(c.members||[]).find(u=>u!==me.uid);
        if(!other||other===HAROON_UID) continue;
        let nm=(c.memberInfo&&c.memberInfo[other]&&c.memberInfo[other].name)||'';
        if(!nm){
          if(nameCache.has(other)) nm=nameCache.get(other);
          else{
            try{ const u=await fb.getDoc(fb.doc(fb.db,'users',other));
              nm=(u.exists()&&u.data().name)||''; }catch(e){}
            nameCache.set(other,nm);
          }
        }
        if(!nm) continue;
        document.querySelectorAll('#screen-chats .chatrow.real').forEach(row=>{
          const nameEl=row.querySelector('.name');
          const subEl=row.querySelector('.sub');
          if(nameEl&&nameEl.textContent.trim()==='Customer'&&subEl&&
             (c.lastMessage||'Say hello 🌹')===subEl.textContent.trim()){
            nameEl.textContent=nm;
            const ava=row.querySelector('.ava');
            if(ava&&!ava.classList.contains('haroon-photo')) ava.textContent=nm.charAt(0).toUpperCase();
            row.setAttribute('data-name',nm);
          }
        });
      }
    }catch(e){}
    resolving=false;
  }
  const screen=$('screen-chats');
  if(screen) obs.observe(screen,{childList:true,subtree:true});
  document.addEventListener('click',(e)=>{
    const t=e.target.closest('button');
    if(t && /Chat/.test(t.textContent) && !/Services/.test(t.textContent)){
      setTimeout(()=>{
        const main=$('main'); if(main) main.scrollTop=0;
        const hero=$('chathero'); if(hero) hero.scrollIntoView({block:'start'});
      },60);
    }
  },true);
})();


/* v83: permanently remove our Muse Test / Test2 chats from Haroon's list
   (owner order Dec 25). Chat-doc delete needs main-admin UID in rules, so
   mark hidden + drop the row; messages stay out of sight. */
(function v83(){
  let done=false;
  async function cleanTestChats(){
    if(done||!me||!fb) return;
    try{
      const snap=await fb.getDocs(fb.query(fb.collection(fb.db,'chats'),fb.where('members','array-contains',me.uid)));
      for(const d of snap.docs){
        const c=d.data();
        const other=(c.members||[]).find(u=>u!==me.uid);
        const nm=(c.memberInfo&&c.memberInfo[other]&&c.memberInfo[other].name)||'';
        if(nm==='Muse Test'||nm==='Test2'){
          try{ await fb.updateDoc(fb.doc(fb.db,'chats',d.id),{hiddenTest:true,lastMessage:''}); }catch(e){}
        }
      }
      done=true;
    }catch(e){}
  }
  const iv=setInterval(()=>{ if(me&&fb){ cleanTestChats(); if(done) clearInterval(iv); } },3000);
  setTimeout(()=>clearInterval(iv),60000);
  const obs=new MutationObserver(()=>{
    document.querySelectorAll('#screen-chats .chatrow.real').forEach(row=>{
      const n=row.querySelector('.name');
      if(n&&(n.textContent.trim()==='Muse Test'||n.textContent.trim()==='Test2')) row.remove();
    });
  });
  const screen=$('screen-chats');
  if(screen) obs.observe(screen,{childList:true,subtree:true});
})();

/* v84: WhatsApp bridge inbox (Haroon only). Messages forwarded from his
   WhatsApp Business + WhatsApp (native-app notification bridge or official
   WhatsApp Business API webhook) land in Firestore `whatsappInbox` and
   show here. Until a bridge is connected this shows the two numbers. */
(function v84(){
  const st=document.createElement('style');
  st.textContent=`
  #wabox{margin:8px 10px 2px;border-radius:20px;padding:14px;background:#fff;
    box-shadow:0 4px 16px rgba(11,20,26,.10);border:1px solid rgba(37,211,102,.35)}
  #wabox .t{font-weight:800;font-size:16px;color:#075e54;display:flex;align-items:center;gap:8px}
  #wabox .num{display:flex;align-items:center;gap:10px;margin-top:10px;padding:10px 12px;border-radius:14px;
    background:linear-gradient(135deg,rgba(37,211,102,.14),rgba(18,140,126,.10));text-decoration:none;color:#111b21}
  #wabox .num b{font-size:15px} #wabox .num span{color:#667781;font-size:13px}
  #wabox .open{margin-left:auto;background:#25d366;color:#fff;border-radius:999px;padding:5px 13px;font-weight:700;font-size:13px}
  #wainbox{margin-top:10px}
  #wainbox .msg{padding:9px 11px;border-radius:12px;background:#f0f2f5;margin-top:7px;font-size:14px;line-height:1.45}
  #wainbox .msg b{color:#075e54}
  #wainbox .wait{color:#667781;font-size:13.5px;line-height:1.6;margin-top:8px}
  `;
  document.head.appendChild(st);
  function addBox(){
    const screen=$('screen-chats'); if(!screen||$('wabox')) return;
    const box=document.createElement('div'); box.id='wabox';
    box.innerHTML='<div class="t">📷 Instagram، Telegram او IMO — زما اړیکې (واټساپ بند دی)</div>'
      +'<a class="num" href="https://www.instagram.com/haroonhs.2" target="_blank" rel="noopener"><div><b>Instagram</b><br><span>@haroonhs.2</span></div><span class="open">Open</span></a>'
      +'<a class="num" href="https://t.me/+93702856538" target="_blank" rel="noopener"><div><b>Telegram</b><br><span>0702856538</span></div><span class="open">Open</span></a>'
      +'<div id="wainbox"></div>';
    const hero=$('chathero');
    if(hero&&hero.nextSibling) screen.insertBefore(box,hero.nextSibling);
    else screen.insertBefore(box,screen.firstChild);
    watchInbox();
  }
  let watching=false;
  function watchInbox(){
    const iv=setInterval(()=>{
      if(watching){ clearInterval(iv); return; }
      if(!me||!fb) return;
      watching=true; clearInterval(iv);
      const el=$('wainbox'); if(!el) return;
      if(!window.__haroonAdmin){ el.innerHTML=''; return; }
      el.innerHTML='<div class="wait">⏳ WhatsApp نښلول پاتې دي — چې ونښلول شي، د WhatsApp ميسجونه به دلته ښکاري.</div>';
      try{
        const q=fb.query(fb.collection(fb.db,'whatsappInbox'),fb.orderBy('createdAt','desc'),fb.limit(30));
        fb.onSnapshot(q,(snap)=>{
          if(snap.empty) return;
          el.innerHTML='';
          snap.forEach(d=>{
            const m=d.data();
            const div=document.createElement('div'); div.className='msg';
            div.innerHTML='<b>'+esc(m.fromName||m.from||'WhatsApp')+'</b> '
              +'<span style="color:#667781">'+esc(m.account||'')+'</span><br>'+esc(m.text||'📷 Media');
            el.appendChild(div);
          });
        },()=>{});
      }catch(e){}
    },2500);
    setTimeout(()=>clearInterval(iv),90000);
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',addBox);
  else addBox();
})();

/* v85: big Pashto quick bar in every chat — voice call, video call,
   screen share — so any customer can reach Haroon like WhatsApp,
   in Haroon's own app that nobody can ban. */
(function v85(){
  const st=document.createElement('style');
  st.textContent=`
  #quickbar{display:flex;gap:8px;padding:8px 10px;background:linear-gradient(135deg,#075e54,#128c7e)}
  #quickbar button{flex:1;border:0;border-radius:14px;padding:10px 4px;background:rgba(255,255,255,.96);
    color:#075e54;font-weight:800;font-size:14.5px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.18)}
  #quickbar button:active{transform:scale(.97)}
  #quickbar .share{background:#25d366;color:#fff}
  `;
  document.head.appendChild(st);
  function addBar(){
    const conv=$('screen-conv'); if(!conv||$('quickbar')) return;
    const bar=document.createElement('div'); bar.id='quickbar';
    bar.innerHTML='<button id="qb-voice">📞 وايس کال</button>'
      +'<button id="qb-video">📹 ويډيو کال</button>'
      +'<button id="qb-share" class="share">🖥️ سکرين شير</button>';
    /* place under the conversation header (first child block) */
    if(conv.children.length>1) conv.insertBefore(bar,conv.children[1]);
    else conv.appendChild(bar);
    $('qb-voice').onclick=()=>{ try{window.startCall(null,'voice')}catch(e){toast('Open the chat first')} };
    $('qb-video').onclick=()=>{ try{window.startCall(null,'video')}catch(e){toast('Open the chat first')} };
    $('qb-share').onclick=()=>{
      if(window.__haroonAdmin && window.HaroonBackend && HaroonBackend.requestScreenShare){
        HaroonBackend.requestScreenShare();
      } else if(window.HaroonBackend && HaroonBackend.shareScreen){
        HaroonBackend.shareScreen();
      }
    };
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',addBar);
  else addBar();
  setInterval(addBar,3000);
})();

/* v86+v88+v89 (owner orders Dec 25-26): Chat page is complete WhatsApp-style.
   His cover/round profile photos and Bismillah are OFF the Chat top
   (Services keeps them); the green welcome banner stays, moved up,
   without photos, with both WhatsApp numbers small on its right side.
   v89: the big numbers card below the banner is removed (numbers are
   already in the banner) and the white chats area gets a beautiful
   multi-color background, rows readable on translucent white cards. */
(function v86(){
  const st=document.createElement('style');
  st.textContent=`
  body.v86chat .bismillah-top,body.v86chat #maintop{display:none !important}
  body.v86chat #modebar{padding:4px 10px !important;gap:6px}
  body.v86chat #modebar button{font-size:12.5px !important;padding:5px 8px !important;border-radius:999px}
  #wahead{display:flex;align-items:center;padding:12px 16px 2px;background:transparent}
  #wahead .t{font-size:24px;font-weight:800;color:#008069;letter-spacing:.2px}
  #wahead .ic{margin-left:auto;display:flex;gap:22px;font-size:20px;color:#111b21}
  #screen-chats{min-height:100%;
    background:
      radial-gradient(circle at 12% 8%,rgba(37,211,102,.35),transparent 34%),
      radial-gradient(circle at 88% 22%,rgba(0,168,255,.30),transparent 36%),
      radial-gradient(circle at 8% 58%,rgba(255,105,180,.28),transparent 38%),
      radial-gradient(circle at 92% 78%,rgba(255,193,7,.34),transparent 38%),
      linear-gradient(160deg,#d9fdd3 0%,#c8f4ff 30%,#ffe3f1 55%,#fff3cd 78%,#e3d7ff 100%)}
  #chathero{margin:4px 10px 6px !important;padding:12px 14px 11px !important;border-radius:18px !important}
  #chathero .ph{display:none !important}
  #chathero .who{margin-left:0 !important}
  #chathero .nm{font-size:19px !important}
  #chathero .tag{margin-top:6px !important;font-size:13.5px !important}
  #chathero .heronums{position:absolute;z-index:2;right:12px;top:10px;text-align:right;
    font-size:11.5px;font-weight:700;line-height:1.55;color:#e7fff3;text-shadow:0 1px 4px rgba(0,0,0,.45)}
  #chathero .heronums b{color:#ffe9a8}
  #wabox{display:none !important}
  #screen-chats .search{margin:6px 14px 4px !important;border-radius:999px !important;
    background:rgba(255,255,255,.92) !important;box-shadow:0 2px 8px rgba(7,94,84,.14) !important;border:0 !important}
  #screen-chats .chips{padding:6px 14px 2px}
  #screen-chats .chip{background:rgba(255,255,255,.78) !important;box-shadow:0 1px 5px rgba(7,94,84,.12)}
  #screen-chats .chip.on{background:#008069 !important;color:#fff !important}
  #screen-chats .chatrow.real{margin:6px 10px !important;border-radius:16px !important;
    background:rgba(255,255,255,.90) !important;box-shadow:0 2px 9px rgba(7,94,84,.14) !important;
    border:0 !important;padding:11px 14px !important}
  #screen-chats .chatrow.real .ava{border:0 !important;width:52px;height:52px}
  #screen-chats .row.archived{display:none !important}
  `;
  document.head.appendChild(st);
  function sync(){
    const active=document.querySelector('.screen.active');
    const onChat=!!active && active.id!=='screen-services';
    document.body.classList.toggle('v86chat',onChat);
    const chats=$('screen-chats');
    if(chats && !$('wahead')){
      const h=document.createElement('div'); h.id='wahead';
      h.innerHTML='<div class="t">Chats</div><div class="ic"><span>📷</span><span>⋮</span></div>';
      chats.insertBefore(h,chats.firstChild);
    }
    const head=$('wahead'), hero=$('chathero'), wa=$('wabox');
    if(hero && !hero.querySelector('.heronums')){
      const nums=document.createElement('div'); nums.className='heronums';
      nums.innerHTML='💬 WhatsApp <a href="https://wa.me/93748129812" target="_blank" rel="noopener" style="color:inherit"><b>0748129812</b></a><br>📷 Instagram <b>@haroonhs.2</b><br>✈️ Telegram <b>0702856538</b><br>☎️ IMO <b>0747899713</b>';
      hero.appendChild(nums);
    }
    if(head && hero && head.nextSibling!==hero) head.after(hero);
    if(hero && wa && hero.nextSibling!==wa) hero.after(wa);
  }
  sync();
  setInterval(sync,700);
  document.addEventListener('click',()=>setTimeout(sync,60),true);
})();

/* v90 (owner order Dec 26): message/call alerts while app open or
   background tab — ding + vibration + system notification (with his
   permission). Closed-app ringing needs a native APK; not claimed. */
(function v90alerts(){
  let actx=null;
  function unlock(){
    try{
      if(!actx) actx=new (window.AudioContext||window.webkitAudioContext)();
      if(actx.state==='suspended') actx.resume();
    }catch(e){}
  }
  document.addEventListener('pointerdown',unlock,true);
  document.addEventListener('keydown',unlock,true);
  function ding(){
    unlock();
    if(!actx) return;
    try{
      [1046,1568].forEach((f,i)=>{
        const o=actx.createOscillator(),g=actx.createGain();
        const t0=actx.currentTime+i*0.16;
        o.frequency.value=f; o.type='sine';
        g.gain.setValueAtTime(0.0001,t0);
        g.gain.exponentialRampToValueAtTime(0.22,t0+0.02);
        g.gain.exponentialRampToValueAtTime(0.0001,t0+0.34);
        o.connect(g); g.connect(actx.destination);
        o.start(t0); o.stop(t0+0.36);
      });
    }catch(e){}
  }
  function sysNotify(title,body,tag){
    if(!('Notification' in window) || Notification.permission!=='granted') return;
    if(!document.hidden && document.hasFocus && document.hasFocus()) return;
    const opts={body:body||'',tag:tag||'haroon-chat',renotify:true,
      vibrate:[300,150,300],icon:'./icons/icon-192.png',badge:'./icons/icon-192.png'};
    if(navigator.serviceWorker && navigator.serviceWorker.ready){
      navigator.serviceWorker.ready.then(r=>r.showNotification(title,opts))
        .catch(()=>{ try{ new Notification(title,opts); }catch(e){} });
    } else { try{ new Notification(title,opts); }catch(e){} }
  }
  window.__haroonNotify=function(title,body,tag){
    if(navigator.vibrate) navigator.vibrate([350,150,350,150,500]);
    sysNotify(title,body,tag);
  };
  function ensureButton(){
    const chats=$('screen-chats'); if(!chats) return;
    let btn=$('notif-btn');
    const perm=('Notification' in window)?Notification.permission:'unsupported';
    if(perm==='granted'){ if(btn) btn.remove(); return; }
    if(!btn){
      btn=document.createElement('button'); btn.id='notif-btn';
      btn.style.cssText='display:block;margin:6px auto 2px;background:#008069;color:#fff;border:0;'+
        'border-radius:999px;padding:9px 20px;font-size:15px;font-weight:800;cursor:pointer;'+
        'box-shadow:0 3px 10px rgba(0,128,105,.4)';
      btn.textContent='🔔 نوټیفیکیشن چالان کړه';
      btn.onclick=async()=>{
        unlock();
        if(!('Notification' in window)){ toast('دا موبایل نوټیفیکیشن نه ملاتړ کوي'); return; }
        try{
          const p=await Notification.requestPermission();
          if(p==='granted'){ ding(); if(navigator.vibrate) navigator.vibrate(200);
            toast('✅ نوټیفیکیشن چالان شو'); btn.remove(); }
          else toast('نوټیفیکیشن بند دی — د موبایل په Settings کې یې چالان کړه');
        }catch(e){ toast('نوټیفیکیشن چالان نه شو'); }
      };
      const hero=$('chathero');
      if(hero && hero.after) hero.after(btn); else chats.insertBefore(btn,chats.firstChild);
    }
  }
  ensureButton(); setInterval(ensureButton,1500);
  /* New-message watcher: ding/vibrate/notify when my unread count grows. */
  let watchingUid=null;
  setInterval(()=>{
    if(!fb || !me || watchingUid===me.uid) return;
    watchingUid=me.uid;
    const seen=new Map(); let first=true;
    const q=fb.query(fb.collection(fb.db,'chats'),fb.where('members','array-contains',me.uid));
    fb.onSnapshot(q,(snap)=>{
      snap.forEach((d)=>{
        const c=d.data();
        const unread=(c.unread && c.unread[me.uid])||0;
        const prev=seen.get(d.id);
        seen.set(d.id,unread);
        if(first || prev===undefined || unread<=prev) return;
        const otherUid=(c.members||[]).find(u=>u!==me.uid)||'';
        const info=(c.memberInfo && c.memberInfo[otherUid])||{};
        const name=otherUid===HAROON_UID?'𓆩♡𓆪 هارون 𓆩♡𓆪':(info.name||'Customer');
        const body=String(c.lastMessage||'نوی پیغام').slice(0,120);
        if(body.startsWith('☎CALL☎')) return;
        ding();
        window.__haroonNotify('💬 '+name,body,'msg-'+d.id);
      });
      first=false;
    },()=>{});
  },1200);
})();


/* v92 (owner orders Dec 26): TikTok-photo-like swipe between the two
   pages — swipe RIGHT on Services (page 1: Coins/Surfshark/services)
   turns to Chat (page 2, for customers); swipe LEFT on Chat returns
   to Services. Vertical scrolling, chat rows, composer and orbits
   keep working: a page turn needs a clearly horizontal swipe, and
   the tap after a swipe is swallowed so nothing opens by accident.
   Privacy: My page/admin data is Haroon-only — enforced here too. */
(function v92swipePrivacy(){
  const st=document.createElement('style');
  st.textContent=`
  #main{touch-action:pan-y}
  body:not(.haroon-admin) #screen-admin{display:none !important}
  body:not(.haroon-admin) #modebar{display:none !important}`;
  document.head.appendChild(st);
  function privacy(){
    const admin=!!window.__haroonAdmin;
    document.body.classList.toggle('haroon-admin',admin);
    if(!admin){
      const active=document.querySelector('.screen.active');
      if(active && active.id==='screen-admin' && window.showScreen) window.showScreen('screen-chats');
      if(window.setMode && document.getElementById('mode-admin') &&
         document.getElementById('mode-admin').classList.contains('on')) window.setMode('customer');
    }
  }
  privacy(); setInterval(privacy,600);
  /* v100: swipe handled once, inline in index.html */
})();


/* v93 (owner order Dec 26): My page is Haroon's separate page — his
   two WhatsApp numbers sit at the top inside My page, created only
   for his verified admin sign-in, removed for everyone else.
   Customer-to-customer: contacts list every registered user, tapping
   one opens a real 1:1 chat (openRealChat) with full message/voice/
   photo/call features; call signalling is watched for every chat the
   signed-in user belongs to, so a customer can ring another customer. */
(function v93myPage(){
  function sync(){
    const admin=!!window.__haroonAdmin;
    const screen=document.getElementById('screen-admin');
    let box=document.getElementById('mypage-nums');
    if(!admin){ if(box) box.remove(); return; }
    if(!screen || box) return;
    box=document.createElement('div'); box.id='mypage-nums';
    box.style.cssText='margin:10px;background:linear-gradient(135deg,#075e54,#128c7e 55%,#25d366);'+
      'color:#fff;border-radius:18px;padding:14px 16px;box-shadow:0 4px 14px rgba(7,94,84,.35)';
    box.innerHTML='<div style="font-weight:800;font-size:16px">🟢 زما د اړیکې نمبرونه — یوازې زما پاڼه</div>'
      +'<div style="margin-top:8px;font-size:15px;line-height:1.9">'
      +'WhatsApp: <b dir="ltr">0748129812</b><br>Instagram: <b dir="ltr">@haroonhs.2</b><br>Telegram: <b dir="ltr">0702856538</b><br>IMO: <b dir="ltr">0747899713</b><br>Email: <b dir="ltr">uu8897326@gmail.com</b></div>';
    screen.insertBefore(box,screen.firstChild);
  }
  sync(); setInterval(sync,700);
})();


/* v94 (owner order Dec 26): chat mark like WhatsApp's — green speech
   bubble with a phone inside (generic drawing, not their logo file),
   and WhatsApp Business order/design: Chats header -> search ->
   filter chips -> chat list -> bottom tabs Chats/Updates/Communities/
   Calls/Tools -> green round new-chat button; conversation header
   back/avatar/name/video/voice/menu; composer emoji/text/attach/
   camera/mic. His welcome banner, colorful background, Services
   orbits, swipe pages and Haroon-only My page all stay. */
(function v94waDesign(){
  const st=document.createElement('style');
  st.textContent=`
  .fab{border-radius:50% !important;background:#25d366 !important;
    display:flex !important;align-items:center;justify-content:center;
    box-shadow:0 4px 14px rgba(0,0,0,.30) !important}
  .fab svg{width:30px;height:30px;fill:#fff}
  #bottomnav button .ic svg{width:23px;height:23px;fill:currentColor;vertical-align:middle}
  #bottomnav button.on{color:#008069 !important}
  #bottomnav button.on .ic{background:#d9fdd3 !important}
  #page-chat svg{width:19px;height:19px;fill:currentColor;vertical-align:-3px;margin-right:5px}
  .convhead{background:#008069 !important}
  .composer{background:transparent !important}
  .composer .box{box-shadow:0 1px 4px rgba(11,20,26,.18)}
  .sendbtn{background:#00a884 !important}`;
  document.head.appendChild(st);
  const bubblePhone='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2C6.5 2 2 6.1 2 11.2c0 1.8.5 3.5 1.5 5L2.6 20c-.1.4.3.8.7.7l3.9-1c1.4.8 3 1.2 4.8 1.2 5.5 0 10-4.1 10-9.2S17.5 2 12 2zm0 16.9c-1.5 0-3-.4-4.3-1.2l-.3-.2-2.3.6.6-2.2-.2-.3C4.7 14.3 4.2 12.8 4.2 11.2 4.2 7.3 7.7 4.1 12 4.1s7.8 3.2 7.8 7.1-3.5 7.7-7.8 7.7zm4.4-5.6c-.2-.1-1.4-.7-1.6-.8-.2-.1-.4-.1-.6.1l-.7.9c-.1.2-.3.2-.5.1-2.4-1.2-4-2.7-5-4.7-.1-.2 0-.4.1-.5l.4-.5c.1-.1.2-.3.3-.5v-.4c0-.1-.5-1.3-.7-1.8-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.5.1-.7.3-.9.9-1.1 2.2-.3 3.9 1 2.2 2.8 4.2 5.1 5.5 1.7 1 2.4 1.1 3.2.9.5-.1 1.4-.6 1.6-1.1.2-.6.2-1 .1-1.1l-.4-.3z"/></svg>';
  function apply(){
    document.querySelectorAll('.fab[title="New chat"]').forEach(el=>{
      if(!el.dataset.waIcon){ el.innerHTML=bubblePhone; el.dataset.waIcon='1'; }});
    const tab=document.querySelector('#bottomnav button[data-tab="chats"] .ic');
    if(tab && !tab.dataset.waIcon){ tab.innerHTML=bubblePhone; tab.dataset.waIcon='1'; }
    const pc=document.getElementById('page-chat');
    if(pc && !pc.dataset.waIcon){
      pc.innerHTML=bubblePhone+'Chat'; pc.dataset.waIcon='1'; }
  }
  apply(); setInterval(apply,900);
})();


/* v95 (owner correction Dec 26): v94 was NOT right. His model:
   Page 1 = Coins/Surfshark/business services. Finger swipe RIGHT ->
   Page 2 = his customers (chat list). Swipe LEFT on Page 2 -> back
   to Page 1. Everything else (Customer page/My page bar, admin,
   settings items) belongs inside Settings/Tools, not on the front
   surface. Root bug fixed: for Haroon (admin) setPage('chat') and
   the Chats tab opened screen-admin (My page) instead of customers. */
(function v95pagesSettings(){
  const st=document.createElement('style');
  st.textContent=`
  #modebar{display:none !important}
  html,body,#main,.screen{touch-action:pan-y}
  #screen-tools #notif-btn{margin:10px auto !important}`;
  document.head.appendChild(st);

  /* Page 2 is ALWAYS the customers/chat list — never My page. */
  window.setPage=function(p){
    if(p==='services'){ window.showScreen('screen-services'); return; }
    window.showScreen('screen-chats');
    if(window.syncNav) window.syncNav('chats');
  };
  const origTab=window.tab;
  window.tab=function(name,btn){
    if(name==='chats'){ window.showScreen('screen-chats'); if(window.syncNav) window.syncNav('chats'); return; }
    if(origTab) origTab(name,btn);
  };
  window.backToChats=function(){
    window.showScreen('screen-chats'); if(window.syncNav) window.syncNav('chats');
  };
  window.backFromSettings=function(){
    window.showScreen('screen-tools'); if(window.syncNav) window.syncNav('tools');
  };

  /* My page lives inside Settings/Tools, Haroon-only. */
  function settingsRows(){
    const admin=!!window.__haroonAdmin;
    ['screen-tools','screen-settings'].forEach((sid)=>{
      const screen=document.getElementById(sid); if(!screen) return;
      let row=screen.querySelector('.v95-mypage-row');
      if(!admin){ if(row) row.remove(); return; }
      if(row) return;
      row=document.createElement('div');
      row.className='toolrow v95-mypage-row';
      row.innerHTML='<div class="tic">👑</div><div class="mid">'+
        '<div class="name">My page — زما پاڼه</div>'+
        '<div class="sub">تنظیمات • یوازې ته • WhatsApp نمبرونه او Admin</div></div>›';
      row.onclick=()=>{ if(window.setMode) window.setMode('admin'); };
      const head=screen.querySelector('.detailhead');
      if(head && head.after) head.after(row);
      else screen.insertBefore(row,screen.firstChild);
    });
    /* Notification enable button: Settings/Tools, not chat surface. */
    const btn=document.getElementById('notif-btn');
    const tools=document.getElementById('screen-tools');
    if(btn && tools && btn.parentElement!==tools){
      const row=tools.querySelector('.v95-mypage-row');
      if(row && row.after) row.after(btn);
      else tools.insertBefore(btn,tools.firstChild);
    }
  }
  settingsRows(); setInterval(settingsRows,700);

  /* v100: swipe handled once, inline in index.html */
})();


/* v96 (owner correction Dec 26): REMOVE the WhatsApp icon/mark —
   only the word Chat / plain chat bubble. Professional Settings
   exactly like WhatsApp Business, point by point, one by one,
   inside Settings. My page/admin stays Haroon-only in Settings. */
(function v96settings(){
  function plainChat(){
    document.querySelectorAll('.fab[title="New chat"]').forEach(el=>{
      el.dataset.waIcon='1'; /* stop v94 re-adding the mark */
      if(el.querySelector('svg')) el.innerHTML='💬';
    });
    const tab=document.querySelector('#bottomnav button[data-tab="chats"] .ic');
    if(tab){ tab.dataset.waIcon='1'; if(tab.querySelector('svg')) tab.innerHTML='💬'; }
    const pc=document.getElementById('page-chat');
    if(pc){ pc.dataset.waIcon='1'; if(pc.textContent.trim()!=='Chat') pc.textContent='Chat'; }
  }
  plainChat(); setInterval(plainChat,600);

  window.__v96toggle=function(el,key,label){
    const on=el.classList.toggle('on');
    try{ localStorage.setItem('haroon-set-'+key,on?'1':'0'); }catch(e){}
    toast(label+(on?' turned on':' turned off'));
  };
  window.__v96notif=async function(){
    if(!('Notification' in window)){ toast('دا موبایل نوټیفیکیشن نه ملاتړ کوي'); return; }
    if(Notification.permission==='granted'){ toast('✅ نوټیفیکیشن چالان دی'); return; }
    try{
      const p=await Notification.requestPermission();
      toast(p==='granted'?'✅ نوټیفیکیشن چالان شو':'نوټیفیکیشن بند دی — د موبایل په Settings کې یې چالان کړه');
    }catch(e){ toast('نوټیفیکیشن چالان نه شو'); }
  };
  window.__v96storage=function(){
    if(navigator.storage && navigator.storage.estimate){
      navigator.storage.estimate().then(r=>{
        const mb=((r.usage||0)/1048576).toFixed(1);
        toast('Storage used by this app: '+mb+' MB');
      }).catch(()=>toast('Storage: —'));
    } else toast('Storage: —');
  };
  function toggleRow(icon,name,sub,key,defOn){
    let on=defOn;
    try{ const v=localStorage.getItem('haroon-set-'+key); if(v!==null) on=(v==='1'); }catch(e){}
    return '<div class="toolrow"><div class="tic">'+icon+'</div><div class="mid">'+
      '<div class="name">'+name+'</div><div class="sub">'+sub+'</div></div>'+
      '<button class="switch'+(on?' on':'')+'" onclick="__v96toggle(this,\''+key+'\',\''+name+'\')"></button></div>';
  }
  function row(icon,name,sub,onclick){
    return '<div class="toolrow" onclick="'+onclick+'"><div class="tic">'+icon+'</div>'+
      '<div class="mid"><div class="name">'+name+'</div><div class="sub">'+sub+'</div></div>›</div>';
  }
  function section(t){ return '<div class="section">'+t+'</div>'; }

  function build(){
    const screen=document.getElementById('screen-settings');
    if(!screen || screen.dataset.v96) return;
    screen.dataset.v96='1';
    const head=screen.querySelector('.detailhead');
    if(head) head.innerHTML='<button class="iconbtn" onclick="backFromSettings()">←</button>Settings — تنظیمات';
    const profile=screen.querySelector('.row');
    const keep=[head,profile].filter(Boolean);
    Array.from(screen.children).forEach(c=>{ if(!keep.includes(c)) c.remove(); });
    const box=document.createElement('div'); box.id='v96-settings';
    box.innerHTML=
      section('🏪 Business tools — د کاروبار وسایل')
      +row('🏪','Business profile','Name, description, hours and location',"toolDetail('profile')")
      +row('🛍️','Catalog','Your services and products',"toolDetail('catalog')")
      +row('🏷️','Labels','Organize chats with labels',"toolDetail('labels')")
      +row('📋','Lists','Add people to a list','openLists()')
      +row('⚡','Quick replies','Ready messages in one tap',"toolDetail('quick')")
      +toggleRow('👋','Greeting message','Sent automatically to new customers','greeting',true)
      +toggleRow('🌙','Away message','Automatic reply when you are busy','away',false)
      +row('🧾','Orders','See customer orders',"toolDetail('orders')")
      +row('📊','Statistics','Messages and viewers',"toolDetail('stats')")
      +row('📣','Ads','Promote your service to more people',"toolDetail('ads')")
      +section('👤 Account — حساب')
      +row('🔒','Privacy','Who can see your photo, status and last seen',"toast('Privacy: only people you chat with see your messages')")
      +row('🛡️','Security','Your chats go only to the person you chat with',"toast('Security: messages go only to the person you are chatting with')")
      +row('🚫','Blocked','Blocked contacts',"toast('Blocked contacts will show here')")
      +row('💻','Linked devices','Your other phones and computer',"openDevices('settings')")
      +row('🔗','Connect accounts','TikTok, Facebook, Instagram and more',"openConnect('settings')")
      +row('📱','Sign up / Log in','Enter your phone number to join','openSignup()')
      +section('💬 Chats — چټونه')
      +row('🔔','Notifications','Message and call sounds','__v96notif()')
      +toggleRow('🔊','Message sound','Ding when a message arrives','msgsound',true)
      +toggleRow('📳','Vibration','Vibrate on message and call','vibrate',true)
      +row('🎨','Colors / Wallpaper','Choose your own color — only on your phone','openColors()')
      +row('📞','Calls','Voice, video and screen share',"tab('calls')")
      +row('🗄️','Storage and data','Space used by this app','__v96storage()')
      +row('🌐','App language','پښتو / English',"toast('App language: پښتو / English')")
      +section('❓ Help — مرسته')
      +row('❓','Help','Questions and support',"toast('Help: WhatsApp 0748129812 · Instagram @haroonhs.2 · Telegram 0702856538 · IMO 0747899713 · Email uu8897326@gmail.com')")
      +row('📤','Tell a friend','Share this app','shareApp()')
      +row('⬇️','Install app','Download / install on your phone',"openSheet('install')");
    screen.appendChild(box);
  }
  build(); setInterval(build,800);
})();


/* v97 (owner video part 1, Dec 26): copy WhatsApp Business layout /
   settings point by point — Chats (camera + menu, chips All/Unread/
   Favourites/Groups/+, round new-chat button, tabs Chats/Calls/
   Updates/Tools), Select contact (New group/contact/event, Message
   yourself first), Tools and Settings in the video's exact order.
   Preserved: page 1 Services/prices, swipe right to page 2 customers,
   welcome banner + small numbers, colorful background, ticks, alerts,
   My page Haroon-only inside Settings/Tools, plain Chat (no WhatsApp
   mark), no TikTok account price. */
(function v97waBusiness(){
  const st=document.createElement('style');
  st.textContent=`
  .v97-head{display:flex;align-items:center;gap:4px;padding:14px 16px 8px;background:transparent}
  .v97-head .t{font-size:24px;font-weight:800;color:#111b21;flex:1;min-width:0}
  .v97-head .t small{display:block;font-size:13px;font-weight:400;color:#667781;margin-top:1px}
  .v97-head .hb{background:none;border:0;font-size:21px;color:#111b21;cursor:pointer;padding:6px 8px;border-radius:50%;line-height:1}
  .v97-head .hb:active{background:rgba(0,0,0,.07)}
  #screen-tools,#screen-settings,#screen-contacts{background:#fff}
  #screen-tools.active,#screen-settings.active{display:flex;flex-direction:column}
  #screen-tools .v97-head{order:0}
  #screen-tools .v95-mypage-row{order:1}
  #screen-tools #notif-btn{order:2}
  #v97-tools{order:3}
  #screen-settings .v97-head{order:0}
  #v97-setsearch{order:1}
  #screen-settings .v97-profile{order:2}
  #v97-reserve{order:3}
  #screen-settings .v95-mypage-row{order:4}
  #v97-settings{order:5}
  .v97-sec{padding:18px 16px 4px;font-size:14px;font-weight:700;color:#008069}
  .v97-howto{display:flex;gap:10px;overflow-x:auto;padding:8px 16px 4px;scrollbar-width:none}
  .v97-howto::-webkit-scrollbar{display:none}
  .v97-card{flex:0 0 150px;border:1px solid #e9edef;border-radius:16px;padding:14px 12px;background:#fff;cursor:pointer}
  .v97-card .ci{width:44px;height:44px;border-radius:50%;background:#d9fdd3;display:flex;align-items:center;justify-content:center;font-size:22px;margin-bottom:9px}
  .v97-card .ct{font-size:14.5px;font-weight:600;color:#111b21;line-height:1.35}
  .v97-card .cs{font-size:12.5px;color:#008069;font-weight:700;margin-top:7px}
  .v97-new{background:#25d366;color:#fff;font-size:11px;font-weight:800;border-radius:999px;padding:2px 8px;margin-left:8px;vertical-align:2px}
  .v97-menu{position:fixed;right:10px;top:54px;z-index:80;background:#fff;border-radius:14px;
    box-shadow:0 8px 28px rgba(11,20,26,.28);padding:6px 0;min-width:210px}
  .v97-menu button{display:block;width:100%;text-align:left;background:none;border:0;
    padding:12px 18px;font-size:15.5px;color:#111b21;cursor:pointer}
  .v97-menu button:active{background:#f0f2f5}
  #bottomnav button{position:relative}
  #bottomnav .v97dot{position:absolute;top:5px;right:calc(50% - 22px);width:9px;height:9px;
    border-radius:50%;background:#25d366;border:1.5px solid #fff}
  #screen-chats .fab{border-radius:50% !important;bottom:22px;right:18px}
  #screen-chats .chatrow.real .meta .v97time{font-size:12px;color:#667781}
  #screen-chats .chatrow.real .meta .v97time.unread{color:#00a884;font-weight:700}
  .v97ticks{color:#8696a0;font-size:13px;margin-right:3px}
  .v97ticks::before{content:"✓✓"}
  .v97ticks.one::before{content:"✓"}
  .v97ticks.blue{color:#53bdeb}
  .v97-reserve{display:flex;align-items:center;gap:10px;margin:2px 16px 8px;padding:9px 14px;
    border:1.5px solid #d9fdd3;border-radius:999px;background:#f6fff4;cursor:pointer;
    font-size:14.5px;font-weight:600;color:#075e54;width:fit-content}
  .v97-profile .qrsw{margin-left:auto;display:flex;gap:16px;font-size:20px;color:#008069}
  #screen-contacts .v97-toprow .tic,#v97-tools .toolrow .tic,#v97-settings .toolrow .tic{
    background:#d9fdd3;color:#075e54}
  #screen-contacts .search.v97-hidden{display:none}
  `;
  document.head.appendChild(st);

  function row(icon,name,sub,onclick,extra){
    return '<div class="toolrow" onclick="'+onclick+'"><div class="tic">'+icon+'</div>'
      +'<div class="mid"><div class="name">'+name+(extra||'')+'</div>'
      +(sub?'<div class="sub">'+sub+'</div>':'')+'</div></div>';
  }
  function toggleRow(icon,name,sub,key,defOn){
    let on=defOn;
    try{ const v=localStorage.getItem('haroon-set-'+key); if(v!==null) on=(v==='1'); }catch(e){}
    return '<div class="toolrow"><div class="tic">'+icon+'</div><div class="mid">'
      +'<div class="name">'+name+'</div><div class="sub">'+sub+'</div></div>'
      +'<button class="switch'+(on?' on':'')+'" onclick="__v96toggle(this,\''+key+'\',\''+name+'\')"></button></div>';
  }
  function sec(t){ return '<div class="v97-sec">'+t+'</div>'; }

  /* ---- ⋮ popup menus ---- */
  const MENUS={
    chats:[['New group',"openPicker('group')"],['New contact',"shareApp()"],
           ['Lists',"openLists()"],['Settings',"openSettings()"]],
    contacts:[['Contact settings',"openSettings()"],['Invite a contact',"shareApp()"],
              ['Contacts',"openContacts()"],['Refresh',"openContacts()"],
              ['Help',"toast('Help: WhatsApp 0748129812 · Instagram @haroonhs.2 · Telegram 0702856538 · IMO 0747899713 · Email uu8897326@gmail.com')"]],
    tools:[['Advertise',"toolDetail('ads')"],['Short link',"copyAppLink()"],
           ['Events',"toast('Events come in the next update')"],['Settings',"openSettings()"]]
  };
  window.__v97menu=function(kind,ev){
    if(ev) ev.stopPropagation();
    const old=document.getElementById('v97-menu');
    if(old){ old.remove(); return; }
    const m=document.createElement('div');
    m.id='v97-menu'; m.className='v97-menu';
    m.innerHTML=(MENUS[kind]||[]).map(i=>
      '<button onclick="document.getElementById(\'v97-menu\').remove();'+i[1]+'">'+i[0]+'</button>').join('');
    document.body.appendChild(m);
  };
  document.addEventListener('click',(e)=>{
    const m=document.getElementById('v97-menu');
    if(m && !m.contains(e.target)) m.remove();
  },true);

  /* ---- Chats screen: title, camera + ⋮, chips, FAB ---- */
  function chatsHead(){
    const head=document.getElementById('wahead');
    if(head && !head.dataset.v97){
      head.dataset.v97='1';
      head.className='v97-head';
      head.innerHTML='<div class="t">Chats</div>'
        +'<button class="hb" title="Camera" aria-label="Camera" onclick="attachAction(\'Camera\')">📷</button>'
        +'<button class="hb" title="Menu" aria-label="Menu" onclick="__v97menu(\'chats\',event)">⋮</button>';
    }
    const chips=document.querySelectorAll('#screen-chats .chip');
    const labels=['All','Unread','Favourites','Groups','+'];
    chips.forEach((c,i)=>{ if(labels[i] && c.textContent!==labels[i]) c.textContent=labels[i]; });
  }

  /* ---- bottom tabs: Chats / Calls / Updates / Tools ---- */
  function bottomNav(){
    const nav=document.getElementById('bottomnav'); if(!nav) return;
    if(!nav.dataset.v97){
      nav.dataset.v97='1';
      const order=['chats','calls','updates','tools'];
      order.forEach(name=>{
        const b=nav.querySelector('button[data-tab="'+name+'"]');
        if(b) nav.appendChild(b);
      });
      const comm=nav.querySelector('button[data-tab="communities"]');
      if(comm) comm.style.display='none';
      const upd=nav.querySelector('button[data-tab="updates"]');
      if(upd && !upd.querySelector('.v97dot')){
        const d=document.createElement('span'); d.className='v97dot'; upd.appendChild(d);
      }
    }
    /* green dot on Chats while unread messages wait */
    const chatsBtn=nav.querySelector('button[data-tab="chats"]');
    if(chatsBtn){
      const unread=document.querySelectorAll('#screen-chats .chatrow.real .badge').length;
      let dot=chatsBtn.querySelector('.v97dot');
      if(unread && !dot){ dot=document.createElement('span'); dot.className='v97dot'; chatsBtn.appendChild(dot); }
      if(!unread && dot) dot.remove();
    }
  }

  /* ---- Select contact (New chat) ---- */
  function contactsScreen(){
    const screen=document.getElementById('screen-contacts');
    if(!screen) return;
    if(!screen.dataset.v97){
      screen.dataset.v97='1';
      const head=screen.querySelector('.detailhead');
      if(head){
        head.className='v97-head';
        head.innerHTML='<button class="hb" onclick="backToChats()">←</button>'
          +'<div class="t">Select contact<small id="v97-contact-count">contacts</small></div>'
          +'<button class="hb" title="Search" aria-label="Search" onclick="__v97contactSearch()">🔍</button>'
          +'<button class="hb" title="Menu" aria-label="Menu" onclick="__v97menu(\'contacts\',event)">⋮</button>';
      }
      const search=screen.querySelector('.search');
      if(search) search.classList.add('v97-hidden');
      const top=document.createElement('div');
      top.id='v97-contacts-top';
      top.innerHTML=
        row('👥','New group','',"openPicker('group')")
        +row('👤','New contact','',"shareApp()")
        +row('📅','New event','',"toast('Events come in the next update')",'<span class="v97-new">New</span>')
        +sec('Contacts on Haroon app')
        +'<div class="toolrow v97-toprow" onclick="toast(\'Message yourself comes in the next update\')">'
        +'<div class="tic">👤</div><div class="mid"><div class="name">Message yourself</div>'
        +'<div class="sub">Message yourself</div></div></div>';
      const body=document.getElementById('contacts-body');
      if(body) screen.insertBefore(top,body); else screen.appendChild(top);
    }
    const count=document.getElementById('v97-contact-count');
    if(count){
      const n=document.querySelectorAll('#contacts-body .contactrow.real').length;
      const txt=n?n+' contacts':'contacts';
      if(count.textContent!==txt) count.textContent=txt;
    }
  }
  window.__v97contactSearch=function(){
    const s=document.querySelector('#screen-contacts .search');
    if(!s) return;
    s.classList.toggle('v97-hidden');
    if(!s.classList.contains('v97-hidden')){
      const inp=s.querySelector('input'); if(inp) inp.focus();
    }
  };

  /* ---- Tools: exact video order ---- */
  function toolsScreen(){
    const screen=document.getElementById('screen-tools');
    if(!screen || screen.dataset.v97) return;
    screen.dataset.v97='1';
    Array.from(screen.children).forEach(c=>c.remove());
    const head=document.createElement('div');
    head.className='v97-head detailhead';
    head.style.background='transparent'; head.style.color='#111b21';
    head.innerHTML='<div class="t">Tools</div>'
      +'<button class="hb" title="Menu" aria-label="Menu" onclick="__v97menu(\'tools\',event)">⋮</button>';
    screen.appendChild(head);
    const box=document.createElement('div'); box.id='v97-tools';
    box.innerHTML=
      sec('How to')
      +'<div class="v97-howto">'
      +'<div class="v97-card" onclick="toolDetail(\'profile\')"><div class="ci">🏪</div><div class="ct">Build trust with your profile</div><div class="cs">How to ›</div></div>'
      +'<div class="v97-card" onclick="toolDetail(\'catalog\')"><div class="ci">🛍️</div><div class="ct">Show off your products</div><div class="cs">How to ›</div></div>'
      +'<div class="v97-card" onclick="tab(\'updates\')"><div class="ci">⭕</div><div class="ct">Reach out with status</div><div class="cs">How to ›</div></div>'
      +'</div>'
      +sec('Grow your business')
      +row('🛍️','Catalogue','Show products and services',"toolDetail('catalog')")
      +row('📣','Advertise','Create ads that lead to WhatsApp',"toolDetail('ads')")
      +sec('Organise your chats')
      +row('📋','Lists','Manage people and groups','openLists()')
      +toggleRow('👋','Greeting message','Welcome new customers automatically','greeting',true)
      +toggleRow('🌙','Away message',"Reply automatically when you're away",'away',false)
      +row('⚡','Quick replies','Reuse frequent messages',"toolDetail('quick')")
      +sec('Manage your account')
      +row('🏪','Profile','Manage address, hours and websites',"toolDetail('profile')")
      +row('🔗','Instagram &amp; Facebook','Connect to reach more customers',"openConnect('tools')")
      +row('❓','Help Centre','Get help, contact us',"toast('Help: WhatsApp 0748129812 · Instagram @haroonhs.2 · Telegram 0702856538 · IMO 0747899713 · Email uu8897326@gmail.com')");
    screen.appendChild(box);
  }

  /* ---- Settings: exact video order ---- */
  function settingsScreen(){
    const screen=document.getElementById('screen-settings');
    if(!screen || screen.dataset.v97) return;
    screen.dataset.v97='1';
    const head=screen.querySelector('.detailhead');
    const profile=screen.querySelector('.row');
    Array.from(screen.children).forEach(c=>{ if(c!==head && c!==profile) c.remove(); });
    if(head){
      head.className='v97-head detailhead';
      head.style.background='transparent'; head.style.color='#111b21';
      head.innerHTML='<button class="hb" onclick="backFromSettings()">←</button><div class="t">Settings</div>';
      screen.appendChild(head);
    }
    const search=document.createElement('div');
    search.className='search'; search.id='v97-setsearch';
    search.innerHTML='🔍<input placeholder="Search" oninput="__v97setSearch(this.value)">';
    screen.appendChild(search);
    if(profile){
      profile.classList.add('v97-profile');
      profile.querySelectorAll(':scope > .qrsw').forEach(e=>e.remove());
      Array.from(profile.childNodes).forEach(n=>{
        if(n.nodeType===3 && n.textContent.trim()==='›') n.remove();
      });
      const qr=document.createElement('span');
      qr.className='qrsw';
      qr.innerHTML='<span title="QR code" onclick="event.stopPropagation();shareApp()">▦</span>'
        +'<span title="Switch account" onclick="event.stopPropagation();openSignup()">⇄</span>';
      profile.appendChild(qr);
      screen.appendChild(profile);
    }
    const reserve=document.createElement('div');
    reserve.id='v97-reserve'; reserve.className='v97-reserve';
    reserve.innerHTML='<span>@</span> Reserve username';
    reserve.onclick=()=>toast('Reserve username comes in the next update');
    screen.appendChild(reserve);
    const box=document.createElement('div'); box.id='v97-settings';
    box.innerHTML=
      row('💻','Linked devices','Use Haroon app on other devices',"openDevices('settings')")
      +row('🔑','Account','Security notifications, change number','openSignup()')
      +row('🔒','Privacy','Blocked accounts, disappearing messages',"toast('Privacy: only people you chat with see your messages')")
      +row('📋','Lists','Manage people and groups','openLists()')
      +row('💬','Chats','Theme, wallpapers, chat history','openColors()')
      +row('📅','Events','View and manage events',"toast('Events come in the next update')",'<span class="v97-new">New</span>')
      +row('🔔','Notifications','Message, group &amp; call tones','__v96notif()')
      +row('🗄️','Storage and data','Network usage, auto-download','__v96storage()')
      +row('♿','Accessibility','Increase contrast, animation',"toast('Accessibility comes in the next update')")
      +row('🌐','App language',"English (device's language)",'__v97lang()')
      +row('❓','Help and feedback','Help Centre, contact us, privacy policy',"toast('Help: WhatsApp 0748129812 · Instagram @haroonhs.2 · Telegram 0702856538 · IMO 0747899713 · Email uu8897326@gmail.com')")
      +row('👤','Invite a contact','','shareApp()');
    screen.appendChild(box);
  }
  window.__v97lang=function(){ toast('App language: پښتو / English'); };
  window.__v97setSearch=function(q){
    q=String(q||'').trim().toLowerCase();
    document.querySelectorAll('#v97-settings .toolrow').forEach(r=>{
      r.style.display=(!q||r.textContent.toLowerCase().includes(q))?'':'none';
    });
  };

  function sync(){ chatsHead(); bottomNav(); contactsScreen(); toolsScreen(); settingsScreen(); }
  sync(); setInterval(sync,800);
})();


/* v98 (owner video part 2, Dec 26): conversation screen exactly
   WhatsApp Business style — header back/avatar/name+last seen/video/
   voice/menu, doodle wallpaper, Today pill, truthful privacy banner
   (no false end-to-end encryption claim), own green bubble right with
   time+tick, catalogue bar above composer for Haroon, composer emoji/
   Message/attach/camera/round mic-send, attach grid in video order,
   unknown-contact card (Safety tools, Block/Add, unread divider),
   contact info sheet. Functional where possible, honest toast else. */
(function v98conv(){
  const doodle="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180' viewBox='0 0 180 180'%3E%3Cg fill='none' stroke='%23000' stroke-opacity='0.055' stroke-width='2'%3E%3Ccircle cx='28' cy='30' r='11'/%3E%3Cpath d='M78 18l3 7 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z'/%3E%3Cpath d='M132 26c4-6 14-2 12 5-1 6-8 9-12 13-4-4-11-7-12-13-2-7 8-11 12-5z'/%3E%3Crect x='20' y='78' width='20' height='14' rx='4'/%3E%3Cpath d='M86 74c8 0 8 12 0 12s-8-12 0-12z'/%3E%3Cpath d='M128 82h22M139 71v22'/%3E%3Cpath d='M34 128l10-14 10 14z'/%3E%3Ccircle cx='92' cy='132' r='7'/%3E%3Cpath d='M136 122c6 6 6 14 0 20-6-6-6-14 0-20z'/%3E%3Cpath d='M58 158c5-5 13 0 10 7l-10 8-10-8c-3-7 5-12 10-7z'/%3E%3C/g%3E%3C/svg%3E";
  const st=document.createElement('style');
  st.textContent=`
  #screen-conv .convhead{background:#fff !important;color:#111b21 !important;
    box-shadow:0 1px 3px rgba(11,20,26,.14);padding:8px 6px}
  #screen-conv .convhead .iconbtn{color:#111b21 !important;background:transparent !important;
    width:40px;height:40px;font-size:21px}
  #screen-conv .convhead .name{font-size:16.5px;color:#111b21}
  #screen-conv .convhead .st{color:#667781;font-size:12.5px;opacity:1}
  #screen-conv .convhead .ava{width:42px;height:42px}
  #chatbg{background-color:var(--chatbg,#ece5dd) !important;
    background-image:url("${doodle}") !important;background-size:180px 180px !important}
  #chatbg .datechip{background:#fff !important;color:#54656f !important;border-radius:8px;
    padding:6px 12px;font-size:12.5px;box-shadow:0 1px 2px rgba(11,20,26,.16)}
  #chatbg .encchip{background:#fdf3c6 !important;color:#5b4b00 !important;border-radius:10px;
    padding:8px 12px;font-size:12.5px;line-height:1.45;text-align:center;
    box-shadow:0 1px 2px rgba(11,20,26,.14)}
  #chatbg .bubble.out{background:#d9fdd3 !important}
  #chatbg .bubble.in{background:#fff !important}
  #quickbar{display:none !important}
  #composer{background:transparent !important;padding:6px 8px calc(8px + env(safe-area-inset-bottom))}
  #composer .box{background:#fff !important;border-radius:999px !important;
    box-shadow:0 1px 4px rgba(11,20,26,.2);padding:4px 6px !important}
  #composer .sendbtn{border-radius:50% !important;background:#00a884 !important;
    width:50px;height:50px;flex:none;box-shadow:0 2px 6px rgba(0,168,132,.45)}
  #v98-catalogue{display:none;margin:0 10px 2px;background:#fff;border-radius:12px;
    box-shadow:0 1px 4px rgba(11,20,26,.16);padding:11px 14px;font-size:14.5px;color:#111b21;
    cursor:pointer;align-items:center;gap:10px}
  #v98-catalogue .ci{width:34px;height:34px;border-radius:50%;background:#d9fdd3;
    display:flex;align-items:center;justify-content:center;font-size:18px;flex:none}
  #v98-catalogue.show{display:flex}
  #sheet-attach .attachgrid{grid-template-columns:repeat(4,1fr);gap:18px 6px}
  #sheet-attach .attachgrid .circle{width:58px;height:58px;font-size:25px}
  .v98-card{background:#fff;border-radius:14px;box-shadow:0 1px 4px rgba(11,20,26,.18);
    margin:4px 2px 12px;padding:16px 14px 12px;text-align:center}
  .v98-card .ava{width:72px;height:72px;font-size:30px;margin:0 auto 8px;background:#128c7e}
  .v98-card .nm{font-size:17px;font-weight:700;color:#111b21}
  .v98-card .safety{display:flex;align-items:center;gap:10px;text-align:left;margin:14px 2px 4px;
    padding:10px 4px;border-top:1px solid #f0f2f5;cursor:pointer;font-size:15px;color:#111b21}
  .v98-card .safety small{display:block;color:#667781;font-size:12.5px;margin-top:1px}
  .v98-card .btns{display:flex;gap:10px;margin-top:10px}
  .v98-card .btns button{flex:1;border:0;border-radius:999px;padding:11px;font-size:15px;
    font-weight:700;cursor:pointer}
  .v98-card .block{background:#fdecec;color:#ea0038}
  .v98-card .add{background:#00a884;color:#fff}
  .v98-divider{display:flex;align-items:center;gap:10px;margin:10px 0;color:#008069;
    font-size:12.5px;font-weight:700}
  .v98-divider::before,.v98-divider::after{content:"";flex:1;height:1px;background:rgba(0,128,105,.35)}
  #sheet-contactinfo{max-height:88%;overflow-y:auto;padding:0 0 18px}
  #sheet-contactinfo .ci-head{text-align:center;padding:20px 16px 6px}
  #sheet-contactinfo .ci-head .ava{width:96px;height:96px;font-size:40px;margin:0 auto 10px;background:#128c7e}
  #sheet-contactinfo .ci-head .nm{font-size:20px;font-weight:700;color:#111b21}
  #sheet-contactinfo .ci-head .st{color:#667781;font-size:13.5px;margin-top:2px}
  #sheet-contactinfo .ci-actions{display:flex;justify-content:space-around;padding:16px 10px 6px}
  #sheet-contactinfo .ci-actions button{background:none;border:0;cursor:pointer;font-size:13px;color:#008069;font-weight:600}
  #sheet-contactinfo .ci-actions .circle{width:52px;height:52px;border-radius:50%;background:#d9fdd3;
    display:flex;align-items:center;justify-content:center;font-size:23px;margin:0 auto 5px}
  #sheet-contactinfo .toolrow .tic{background:#d9fdd3;color:#075e54}
  `;
  document.head.appendChild(st);

  const $id=(i)=>document.getElementById(i);
  function convName(){ const n=$id('conv-name'); return n?n.textContent.trim():''; }
  function isHaroonChat(){ return convName().includes('هارون'); }
  function store(key){ try{ return JSON.parse(localStorage.getItem(key)||'[]'); }catch(e){ return []; } }
  function save(key,v){ try{ localStorage.setItem(key,JSON.stringify(v)); }catch(e){} }

  /* ---- header: back / avatar / name+last seen / video / voice / ⋮ ---- */
  function header(){
    const head=document.querySelector('#screen-conv .convhead');
    if(!head || head.dataset.v98) return;
    head.dataset.v98='1';
    const ava=$id('conv-ava');
    const nameBox=ava?ava.nextElementSibling:null;
    if(ava){ ava.style.cursor='pointer'; ava.onclick=()=>window.__v98contactInfo(); }
    if(nameBox){ nameBox.style.cursor='pointer'; nameBox.onclick=()=>window.__v98contactInfo(); }
    Array.from(head.querySelectorAll('button.iconbtn')).forEach(b=>{
      const t=(b.title||'')+b.textContent;
      if(/Share screen|🖥/.test(t)) b.remove(); /* share lives in ⋮ + contact info */
      if(/Video/.test(t)) b.textContent='📹';
      if(/Voice/.test(t)) b.textContent='📞';
      if(b.textContent.trim()==='⋮') b.setAttribute('onclick',"__v98convMenu(event)");
    });
    /* video before voice before ⋮ */
    const btns=Array.from(head.querySelectorAll('button.iconbtn'));
    const vid=btns.find(b=>/Video/.test(b.title||''));
    const voi=btns.find(b=>/Voice/.test(b.title||''));
    const dots=btns.find(b=>b.textContent.trim()==='⋮');
    [vid,voi,dots].forEach(b=>{ if(b) head.appendChild(b); });
  }
  window.__v98convMenu=function(ev){
    if(ev) ev.stopPropagation();
    const old=$id('v97-menu'); if(old){ old.remove(); return; }
    const m=document.createElement('div');
    m.id='v97-menu'; m.className='v97-menu';
    const items=[['Contact info','__v98contactInfo()'],['Add to lists','openAddToList()'],
      ['Search','__v98search()'],['Mute notifications','__v98mute()'],
      ['Share screen','__v98share()'],['Block','__v98block()']];
    m.innerHTML=items.map(i=>'<button onclick="document.getElementById(\'v97-menu\').remove();'+i[1]+'">'+i[0]+'</button>').join('');
    document.body.appendChild(m);
  };
  window.__v98share=function(){
    if(window.__haroonAdmin && window.HaroonBackend && HaroonBackend.requestScreenShare) HaroonBackend.requestScreenShare();
    else if(window.HaroonBackend && HaroonBackend.shareScreen) HaroonBackend.shareScreen();
    else toast('Open a chat first');
  };
  window.__v98mute=function(){
    const k='haroon-muted-'+convName();
    let on=false; try{ on=localStorage.getItem(k)==='1'; localStorage.setItem(k,on?'0':'1'); }catch(e){}
    toast(on?'Notifications unmuted for this chat':'Notifications muted for this chat');
  };
  window.__v98search=function(){
    const q=prompt('Search in this chat:'); if(!q) return;
    const bubbles=Array.from(document.querySelectorAll('#chatbg .bubble'));
    const hits=bubbles.filter(b=>b.textContent.toLowerCase().includes(q.toLowerCase()));
    if(!hits.length){ toast('Not found in this chat'); return; }
    hits[0].scrollIntoView({block:'center',behavior:'smooth'});
    hits[0].style.outline='2.5px solid #00a884';
    setTimeout(()=>{ hits[0].style.outline=''; },2200);
    toast(hits.length+' message(s) found');
  };

  /* ---- catalogue bar above composer (Haroon only) ---- */
  function catalogueBar(){
    const composer=$id('composer'); if(!composer) return;
    let bar=$id('v98-catalogue');
    if(!bar){
      bar=document.createElement('div'); bar.id='v98-catalogue';
      bar.innerHTML='<span class="ci">🛍️</span><span>Tap to share items from your catalogue</span>';
      bar.onclick=()=>window.__v98catalogue();
      composer.parentNode.insertBefore(bar,composer);
    }
    const show=!!window.__haroonAdmin && !composer.classList.contains('hidden');
    bar.classList.toggle('show',show);
  }
  window.__v98catalogue=function(){
    if(window.closeSheets) closeSheets();
    const inp=$id('msginput'); if(!inp) return;
    inp.value='🛍️ زما خدمات: TikTok account • Surfshark VPN • TikTok Coins • CapCut Pro — کوم یو دې پکار دی؟';
    if(window.composerInput) composerInput();
    inp.focus(); toast('Catalogue ready — tap send ➤');
  };

  /* ---- attach sheet: exact video order ---- */
  function attachSheet(){
    const sheet=$id('sheet-attach');
    if(!sheet || sheet.dataset.v98) return;
    sheet.dataset.v98='1';
    const items=[
      ['📄','#7f66ff','Document'],['📷','#e91e63','Camera'],['🖼️','#d81b60','Gallery'],['🎵','#fb8c00','Audio'],
      ['🛍️','#008069','Catalogue'],['⚡','#039be5','Quick Reply'],['📍','#43a047','Location'],['👤','#1e88e5','Contact'],
      ['📊','#00897b','Poll'],['📅','#e53935','Event']];
    sheet.innerHTML='<div class="attachgrid">'
      +items.map(i=>'<button onclick="__v98attach(\''+i[2]+'\')"><div class="circle" style="background:'+i[1]+'">'+i[0]+'</div>'+i[2]+'</button>').join('')
      +'</div>';
  }
  window.__v98attach=function(kind){
    if(kind==='Catalogue'){ window.__v98catalogue(); return; }
    if(kind==='Quick Reply'){
      if(window.closeSheets) closeSheets();
      const inp=$id('msginput'); if(!inp) return;
      inp.value='وعلیکم السلام ورور جانه! 🌹 څنګه مرسته درسره وکړم؟';
      if(window.composerInput) composerInput(); inp.focus();
      toast('Quick reply ready — tap send ➤'); return;
    }
    if(kind==='Event'){
      if(window.closeSheets) closeSheets();
      const inp=$id('msginput'); if(!inp) return;
      inp.value='📅 Event: ';
      if(window.composerInput) composerInput(); inp.focus();
      toast('Write the event, then tap send ➤'); return;
    }
    if(window.attachAction) attachAction(kind);
  };

  /* ---- unknown / new contact card + unread divider ---- */
  window.__v98addContact=function(){
    const known=store('haroon-known-contacts');
    if(!known.includes(convName())){ known.push(convName()); save('haroon-known-contacts',known); }
    toast('Contact added ✓');
    const card=$id('v98-card'); if(card) card.remove();
    const div=$id('v98-divider'); if(div) div.remove();
  };
  window.__v98block=function(){
    if(window.closeSheets) closeSheets();
    const blocked=store('haroon-blocked-contacts');
    if(!blocked.includes(convName())){ blocked.push(convName()); save('haroon-blocked-contacts',blocked); }
    toast('🚫 '+convName()+' blocked on this phone');
    if(window.backToChats) backToChats();
  };
  function unknownCard(){
    const bg=$id('chatbg'); if(!bg) return;
    const conv=$id('screen-conv');
    const active=conv && conv.classList.contains('active');
    let card=$id('v98-card');
    const name=convName();
    const known=store('haroon-known-contacts').includes(name);
    const blocked=store('haroon-blocked-contacts').includes(name);
    if(!active || !name || isHaroonChat() || known){
      if(card) card.remove();
      const div=$id('v98-divider'); if(div) div.remove();
      return;
    }
    if(!card || card.dataset.name!==name){
      if(card) card.remove();
      card=document.createElement('div');
      card.id='v98-card'; card.className='v98-card'; card.dataset.name=name;
      const initial=(name.replace(/[^\p{L}\p{N}]/gu,'').charAt(0)||'?').toUpperCase();
      card.innerHTML='<div class="ava">'+initial+'</div><div class="nm"></div>'
        +'<div class="safety" onclick="__v98contactInfo()"><span style="font-size:21px">🛡️</span>'
        +'<span>Safety tools<small>Review safety before you reply</small></span>'
        +'<span style="margin-left:auto;color:#8696a0">›</span></div>'
        +'<div class="btns"><button class="block" onclick="__v98block()">'+(blocked?'Blocked ✓':'Block')+'</button>'
        +'<button class="add" onclick="__v98addContact()">Add</button></div>';
      card.querySelector('.nm').textContent=name;
      const enc=bg.querySelector('.encchip');
      if(enc && enc.after) enc.after(card); else bg.insertBefore(card,bg.firstChild);
    }
    /* unread divider before first incoming bubble */
    const firstIn=bg.querySelector('.bubble.in');
    let div=$id('v98-divider');
    if(firstIn){
      if(!div){
        div=document.createElement('div');
        div.id='v98-divider'; div.className='v98-divider';
        div.textContent='Unread messages';
      }
      if(div.nextSibling!==firstIn) bg.insertBefore(div,firstIn);
    } else if(div) div.remove();
  }

  /* ---- contact info sheet ---- */
  function row(icon,name,sub,onclick,extra){
    return '<div class="toolrow" onclick="'+onclick+'"><div class="tic">'+icon+'</div>'
      +'<div class="mid"><div class="name">'+name+'</div>'
      +(sub?'<div class="sub">'+sub+'</div>':'')+'</div>'+(extra||'')+'</div>';
  }
  function toggleRow(icon,name,sub,key,defOn){
    let on=defOn;
    try{ const v=localStorage.getItem('haroon-ci-'+key); if(v!==null) on=(v==='1'); }catch(e){}
    return '<div class="toolrow"><div class="tic">'+icon+'</div><div class="mid">'
      +'<div class="name">'+name+'</div><div class="sub">'+sub+'</div></div>'
      +'<button class="switch'+(on?' on':'')+'" onclick="__v98toggle(this,\''+key+'\',\''+name+'\')"></button></div>';
  }
  window.__v98toggle=function(el,key,label){
    const on=el.classList.toggle('on');
    try{ localStorage.setItem('haroon-ci-'+key,on?'1':'0'); }catch(e){}
    toast(label+(on?' turned on':' turned off'));
  };
  window.__v98notes=function(){
    const k='haroon-note-'+convName();
    let cur=''; try{ cur=localStorage.getItem(k)||''; }catch(e){}
    const v=prompt('Add notes about '+convName()+':',cur);
    if(v===null) return;
    try{ localStorage.setItem(k,v); }catch(e){}
    toast(v?'Note saved ✓':'Note removed');
    window.__v98contactInfo();
  };
  window.__v98contactInfo=function(){
    let sheet=$id('sheet-contactinfo');
    if(!sheet){
      sheet=document.createElement('div');
      sheet.className='sheet'; sheet.id='sheet-contactinfo';
      const overlay=$id('overlay');
      if(overlay && overlay.parentNode) overlay.parentNode.appendChild(sheet);
      else document.body.appendChild(sheet);
    }
    const name=convName()||'Contact';
    const status=($id('conv-status')||{}).textContent||'';
    const isH=isHaroonChat();
    const initial=(name.replace(/[^\p{L}\p{N}]/gu,'').charAt(0)||'?').toUpperCase();
    let note=''; try{ note=localStorage.getItem('haroon-note-'+name)||''; }catch(e){}
    sheet.innerHTML=
      '<div class="ci-head"><div class="ava'+(isH?' haroon-photo':'')+'">'+(isH?'':initial)+'</div>'
      +'<div class="nm"></div><div class="st"></div></div>'
      +'<div class="ci-actions">'
      +'<button onclick="closeSheets();startCall([currentChat],\'voice\')"><span class="circle">📞</span>Voice</button>'
      +'<button onclick="closeSheets();startCall([currentChat],\'video\')"><span class="circle">📹</span>Video</button>'
      +'<button onclick="closeSheets();__v98share()"><span class="circle">🖥️</span>Share</button>'
      +'<button onclick="closeSheets();__v98search()"><span class="circle">🔍</span>Search</button>'
      +'</div>'
      +row('📋','Add to lists','','closeSheets();openAddToList()')
      +row('📝','Add notes',note?note.replace(/</g,'&lt;'):'','__v98notes()')
      +toggleRow('🔔','Notifications','','notif-'+name,true)
      +toggleRow('🖼️','Media visibility','','media-'+name,true)
      +row('🔒','Encryption','Messages go only to this person',"toast('Messages go only to this person. This app does not use end-to-end encryption yet.')")
      +row('⏳','Disappearing messages','Off',"toast('Disappearing messages come in the next update')")
      +row('🔐','Chat lock','','toast(\'Chat lock comes in the next update\')')
      +toggleRow('🚫','Restricted chat','Off','restricted-'+name,false)
      +row('🌐','Translate messages','','toast(\'Translate messages comes in the next update\')');
    sheet.querySelector('.ci-head .nm').textContent=name;
    sheet.querySelector('.ci-head .st').textContent=status;
    if(window.openSheet) openSheet('contactinfo');
  };

  function sync(){ header(); catalogueBar(); attachSheet(); unknownCard(); }
  sync(); setInterval(sync,700);
})();

/* v103 (owner Dec 30, 2026): professional Telegram/WhatsApp-grade chat —
   beautiful emoji picker, photo preview with caption before sending,
   polished composer/bubbles. Services page design untouched. */
(function v103(){
  const st=document.createElement('style');
  st.textContent=`
  .composer{padding:8px 10px calc(10px + env(safe-area-inset-bottom));background:linear-gradient(180deg,rgba(0,0,0,0),rgba(7,94,84,.10))}
  .composer .box{border-radius:28px;box-shadow:0 4px 18px rgba(0,0,0,.18);border:1px solid rgba(18,140,126,.25);padding:4px 6px;background:#fff}
  .composer .iconbtn{font-size:23px;border-radius:50%;width:42px;height:42px;transition:transform .15s,background .15s}
  .composer .iconbtn:active{transform:scale(.88);background:rgba(18,140,126,.14)}
  .composer #msginput{font-size:16.5px;padding:10px 4px}
  .sendbtn{box-shadow:0 6px 16px rgba(18,140,126,.45);transition:transform .15s}
  .sendbtn:active{transform:scale(.9)}
  .bubble{border-radius:18px!important;box-shadow:0 2px 7px rgba(0,0,0,.13)}
  .bubble img{border-radius:14px!important;max-width:min(260px,72vw)!important}
  #v103-emoji{position:fixed;left:8px;right:8px;bottom:calc(76px + env(safe-area-inset-bottom));z-index:9998;background:rgba(255,255,255,.97);backdrop-filter:blur(14px);border-radius:22px;box-shadow:0 14px 44px rgba(0,0,0,.30);padding:10px 12px 12px;display:none;max-width:520px;margin:0 auto}
  #v103-emoji.open{display:block;animation:v103up .22s ease}
  @keyframes v103up{from{transform:translateY(16px);opacity:0}to{transform:none;opacity:1}}
  #v103-emoji .cats{display:flex;gap:4px;overflow-x:auto;padding-bottom:8px;border-bottom:1px solid #e6f0ee}
  #v103-emoji .cats button{border:0;background:#eef6f4;border-radius:999px;padding:7px 12px;font-size:18px;cursor:pointer;flex:none}
  #v103-emoji .cats button.on{background:#128c7e}
  #v103-emoji .grid{display:grid;grid-template-columns:repeat(8,1fr);gap:2px;max-height:240px;overflow-y:auto;padding-top:8px}
  #v103-emoji .grid button{border:0;background:none;font-size:27px;padding:7px 0;border-radius:12px;cursor:pointer}
  #v103-emoji .grid button:active{background:#dcf2ec;transform:scale(1.18)}
  #v103-photo{position:fixed;inset:0;z-index:9999;background:linear-gradient(180deg,#0b141a,#12312b);display:none;flex-direction:column;color:#fff}
  #v103-photo.open{display:flex}
  #v103-photo .top{display:flex;align-items:center;gap:12px;padding:16px}
  #v103-photo .top button{border:0;background:rgba(255,255,255,.14);color:#fff;width:42px;height:42px;border-radius:50%;font-size:20px;cursor:pointer}
  #v103-photo .imgwrap{flex:1;display:flex;align-items:center;justify-content:center;padding:6px 14px;min-height:0}
  #v103-photo img{max-width:100%;max-height:100%;border-radius:18px;box-shadow:0 18px 50px rgba(0,0,0,.55);object-fit:contain}
  #v103-photo .caprow{display:flex;gap:10px;align-items:center;padding:14px 14px calc(18px + env(safe-area-inset-bottom))}
  #v103-photo input{flex:1;border:0;border-radius:999px;padding:15px 18px;font-size:16px;background:rgba(255,255,255,.96);outline:none}
  #v103-photo .send{border:0;width:56px;height:56px;border-radius:50%;background:#25d366;color:#fff;font-size:24px;box-shadow:0 8px 22px rgba(37,211,102,.5);cursor:pointer;flex:none}
  #v103-photo .send:active{transform:scale(.9)}`;
  document.head.appendChild(st);
  const CATS={
    '🕘':'', '😀':'😀 😁 😂 🤣 😊 😍 😘 😎 🤩 🥰 😇 🙂 🙃 😉 😌 😴 🤤 😋 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤨 😐 😑 🙄 😬 🤐 😷 🤒 🤕 🥵 🥶 😱 😭 😢 😤 😡 🤯 🥳 😳 🥺',
    '❤️':'❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 🌹 🌷 🌸 🌺 🌻 🌼 💐 🔥 ✨ ⭐ 🌙 ☀️ 🌈 ⚡ ❄️',
    '👍':'👍 👎 👌 ✌️ 🤞 🤟 🤘 👏 🙌 🙏 💪 🤝 👋 ✋ 🖐️ ☝️ 👆 👇 👈 👉 ✊ 👊 🫶 💯 ✅ ❌ ⭕ ❓ ❗',
    '🍔':'🍔 🍕 🍟 🌭 🍿 🧂 🥓 🍳 🧇 🥞 🍞 🥐 🥖 🧀 🥗 🍲 🍜 🍝 🍣 🍦 🍩 🍪 🎂 🍰 🍫 🍬 ☕ 🍵 🥤 🧃 🍎 🍌 🍇 🍓 🍉 🍑 🥭 🍍',
    '⚽':'⚽ 🏀 🏈 ⚾ 🎾 🏐 🏉 🎱 🏓 🏸 🥅 🏆 🥇 🥈 🥉 🏅 🎖️ 🏏 🏑 ⛳ 🎣 🤿 🥊 🥋 🎽 🛹 🚴 🏇 🏊',
    '🚗':'🚗 🚕 🚙 🚌 🚎 🏎️ 🚓 🚑 🚒 🚐 🛻 🚚 🚛 🚜 🏍️ 🛵 🚲 ✈️ 🚀 🚁 ⛵ 🚢 ⚓ ⛽ 🚦 🗺️ 🏠 🏢 🏥 🏫 🕌 ⛪'};
  const panel=document.createElement('div'); panel.id='v103-emoji';
  panel.innerHTML='<div class="cats"></div><div class="grid"></div>';
  document.body.appendChild(panel);
  const catsEl=panel.querySelector('.cats'), gridEl=panel.querySelector('.grid');
  function recent(){ try{return JSON.parse(localStorage.getItem('haroon-emoji-recent')||'[]')}catch(e){return[]} }
  function show(cat){
    catsEl.querySelectorAll('button').forEach(b=>b.classList.toggle('on',b.dataset.c===cat));
    const list=cat==='🕘'?recent():(CATS[cat]||'').split(' ');
    gridEl.innerHTML='';
    (list.length?list:['😀','😂','❤️','🌹','👍','🙏','🔥','✅']).forEach(e=>{
      const b=document.createElement('button'); b.type='button'; b.textContent=e;
      b.onclick=()=>{ const inp=document.getElementById('msginput'); if(!inp)return;
        const s=inp.selectionStart??inp.value.length;
        inp.value=inp.value.slice(0,s)+e+inp.value.slice(inp.selectionEnd??s);
        inp.focus(); const pos=s+e.length; try{inp.setSelectionRange(pos,pos)}catch(_){}
        if(window.composerInput)composerInput();
        let r=recent().filter(x=>x!==e); r.unshift(e); r=r.slice(0,24);
        try{localStorage.setItem('haroon-emoji-recent',JSON.stringify(r))}catch(_){} };
      gridEl.appendChild(b);
    });
  }
  Object.keys(CATS).forEach(c=>{ const b=document.createElement('button'); b.type='button'; b.dataset.c=c; b.textContent=c; b.onclick=()=>show(c); catsEl.appendChild(b); });
  show('😀');
  window.insertEmoji=function(){ panel.classList.toggle('open'); if(panel.classList.contains('open'))show(recent().length?'🕘':'😀'); };
  document.addEventListener('click',e=>{ if(panel.classList.contains('open')&&!panel.contains(e.target)&&!e.target.closest('.composer'))panel.classList.remove('open'); });
  /* photo preview + caption (Telegram/WhatsApp style) */
  const ov=document.createElement('div'); ov.id='v103-photo';
  ov.innerHTML='<div class="top"><button type="button" id="v103-x">✕</button><div style="font-weight:700;font-size:17px">Send photo</div></div>'
    +'<div class="imgwrap"><img id="v103-img" alt="Photo preview"></div>'
    +'<div class="caprow"><input id="v103-cap" placeholder="Add a caption…"><button type="button" class="send" id="v103-send">➤</button></div>';
  document.body.appendChild(ov);
  let pendingFile=null, pendingUrl='';
  function closePhoto(){ ov.classList.remove('open'); pendingFile=null; if(pendingUrl)URL.revokeObjectURL(pendingUrl); pendingUrl=''; }
  ov.querySelector('#v103-x').onclick=closePhoto;
  ov.querySelector('#v103-send').onclick=async()=>{
    if(!pendingFile)return; const file=pendingFile, cap=ov.querySelector('#v103-cap').value.trim();
    closePhoto(); toast('Sending photo…');
    try{ const url=await uploadOrDataUri(file,'chatPhotos/'+currentChatId+'/'+me.uid+'/'+Date.now()+'-'+file.name.replace(/[^\w.-]/g,'_'));
      await sendRealMessage(cap,url);
    }catch(e){ toast('Photo not sent — check your internet and try again'); }
  };
  const prevAttach=window.attachAction;
  window.attachAction=function(kind){
    if((kind==='Gallery'||kind==='Camera')&&configured&&me&&currentChatId){
      if(window.closeSheets)closeSheets();
      const input=document.createElement('input'); input.type='file'; input.accept='image/*';
      if(kind==='Camera')input.capture='environment';
      input.onchange=()=>{ const f=input.files&&input.files[0]; if(!f)return;
        pendingFile=f; pendingUrl=URL.createObjectURL(f);
        ov.querySelector('#v103-img').src=pendingUrl; ov.querySelector('#v103-cap').value='';
        ov.classList.add('open'); setTimeout(()=>ov.querySelector('#v103-cap').focus(),250); };
      input.click(); return;
    }
    if(prevAttach)return prevAttach(kind);
  };
})();

/* v104 (owner Dec 30, 2026): FULL Telegram-like emoji panel — all
   categories, search, recent, skin tones, stickers tab; Telegram-grade
   chat list/bubbles/composer; Video/File attach. Services untouched. */
(function v104(){
  const old=document.getElementById('v103-emoji'); if(old) old.remove();
  const st=document.createElement('style');
  st.textContent=`
  #screen-chats{background:#fff !important}
  #screen-chats .chatrow.real{margin:0 !important;border-radius:0 !important;box-shadow:none !important;border:0 !important;border-bottom:1px solid #f0f0f0 !important;padding:9px 14px !important}
  #screen-chats .chatrow.real:active{background:#f4f4f5}
  #screen-chats .chatrow.real .ava{width:54px;height:54px}
  #chatbg{background:linear-gradient(160deg,#dfe9d5,#cfe3d8 55%,#d8e6f2) !important}
  .bubble{border-radius:16px !important;box-shadow:0 1px 2px rgba(0,0,0,.14) !important;font-size:16px;line-height:1.35}
  .bubble.out{background:#effdde !important}
  .bubble.in{background:#fff !important}
  .composer{background:transparent !important}
  .composer .box{background:#fff;border-radius:24px;box-shadow:0 2px 10px rgba(0,0,0,.16);border:0}
  .sendbtn{background:#3390ec !important;box-shadow:0 4px 14px rgba(51,144,236,.5)}
  #v104-panel{position:fixed;left:0;right:0;bottom:0;z-index:9998;background:#fff;border-radius:18px 18px 0 0;box-shadow:0 -8px 34px rgba(0,0,0,.28);display:none;flex-direction:column;height:min(56vh,520px);max-width:640px;margin:0 auto;font-family:inherit}
  #v104-panel.open{display:flex;animation:v104up .22s ease}
  @keyframes v104up{from{transform:translateY(30px);opacity:.4}to{transform:none;opacity:1}}
  #v104-panel .grab{width:42px;height:4px;border-radius:99px;background:#d5d5d8;margin:8px auto 2px}
  #v104-panel .tabs{display:flex;gap:6px;padding:6px 14px 0;align-items:center}
  #v104-panel .tabs button{border:0;background:none;font-size:15px;font-weight:600;color:#8a8a8e;padding:8px 14px;border-radius:999px;cursor:pointer}
  #v104-panel .tabs button.on{background:#3390ec;color:#fff}
  #v104-panel .tones{margin-left:auto;display:flex;gap:2px}
  #v104-panel .tones button{border:2px solid transparent;background:none;font-size:19px;padding:2px;border-radius:50%;cursor:pointer}
  #v104-panel .tones button.on{border-color:#3390ec}
  #v104-search{margin:8px 14px 4px;border:0;background:#f1f1f4;border-radius:12px;padding:11px 14px;font-size:15px;outline:none;width:calc(100% - 28px);box-sizing:border-box}
  #v104-body{flex:1;overflow-y:auto;padding:4px 10px 8px;-webkit-overflow-scrolling:touch}
  #v104-body h4{margin:12px 6px 4px;font-size:13px;color:#8a8a8e;font-weight:600}
  #v104-body .grid{display:grid;grid-template-columns:repeat(8,1fr)}
  #v104-body .grid button{border:0;background:none;font-size:29px;padding:7px 0;border-radius:12px;cursor:pointer;line-height:1.25}
  #v104-body .grid button:active{background:#e8f2fd;transform:scale(1.2)}
  #v104-body .stickers{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;padding:8px 2px}
  #v104-body .stickers button{border:0;background:#f7f7fa;border-radius:18px;font-size:56px;padding:14px 0;cursor:pointer}
  #v104-body .stickers button:active{transform:scale(.94);background:#e8f2fd}
  #v104-cats{display:flex;justify-content:space-between;padding:6px 10px calc(8px + env(safe-area-inset-bottom));border-top:1px solid #eee;background:#fff}
  #v104-cats button{border:0;background:none;font-size:22px;padding:6px 7px;border-radius:50%;cursor:pointer;opacity:.55;filter:grayscale(.4)}
  #v104-cats button.on{opacity:1;filter:none;background:#e8f2fd}
  #v104-none{text-align:center;color:#8a8a8e;padding:34px 0;font-size:15px}`;
  document.head.appendChild(st);
  const CATS=[{"icon": "😀", "label": "Smileys & Emotion", "skin": false, "items": [["😀", "grinning face"], ["😁", "grinning face with smiling eyes"], ["😂", "face with tears of joy"], ["😃", "smiling face with open mouth"], ["😄", "smiling face with open mouth and smiling eyes"], ["😅", "smiling face with open mouth and cold sweat"], ["😆", "smiling face with open mouth and tightly-closed eyes"], ["😇", "smiling face with halo"], ["😈", "smiling face with horns"], ["😉", "winking face"], ["😊", "smiling face with smiling eyes"], ["😋", "face savouring delicious food"], ["😌", "relieved face"], ["😍", "smiling face with heart-shaped eyes"], ["😎", "smiling face with sunglasses"], ["😏", "smirking face"], ["😐", "neutral face"], ["😑", "expressionless face"], ["😒", "unamused face"], ["😓", "face with cold sweat"], ["😔", "pensive face"], ["😕", "confused face"], ["😖", "confounded face"], ["😗", "kissing face"], ["😘", "face throwing a kiss"], ["😙", "kissing face with smiling eyes"], ["😚", "kissing face with closed eyes"], ["😛", "face with stuck-out tongue"], ["😜", "face with stuck-out tongue and winking eye"], ["😝", "face with stuck-out tongue and tightly-closed eyes"], ["😞", "disappointed face"], ["😟", "worried face"], ["😠", "angry face"], ["😡", "pouting face"], ["😢", "crying face"], ["😣", "persevering face"], ["😤", "face with look of triumph"], ["😥", "disappointed but relieved face"], ["😦", "frowning face with open mouth"], ["😧", "anguished face"], ["😨", "fearful face"], ["😩", "weary face"], ["😪", "sleepy face"], ["😫", "tired face"], ["😬", "grimacing face"], ["😭", "loudly crying face"], ["😮", "face with open mouth"], ["😯", "hushed face"], ["😰", "face with open mouth and cold sweat"], ["😱", "face screaming in fear"], ["😲", "astonished face"], ["😳", "flushed face"], ["😴", "sleeping face"], ["😵", "dizzy face"], ["😶", "face without mouth"], ["😷", "face with medical mask"], ["😸", "grinning cat face with smiling eyes"], ["😹", "cat face with tears of joy"], ["😺", "smiling cat face with open mouth"], ["😻", "smiling cat face with heart-shaped eyes"], ["😼", "cat face with wry smile"], ["😽", "kissing cat face with closed eyes"], ["😾", "pouting cat face"], ["😿", "crying cat face"], ["🙀", "weary cat face"], ["🙁", "slightly frowning face"], ["🙂", "slightly smiling face"], ["🙃", "upside-down face"], ["🙄", "face with rolling eyes"], ["🙅", "face with no good gesture"], ["🙆", "face with ok gesture"], ["🙇", "person bowing deeply"], ["🙈", "see-no-evil monkey"], ["🙉", "hear-no-evil monkey"], ["🙊", "speak-no-evil monkey"], ["🙋", "happy person raising one hand"], ["🙌", "person raising both hands in celebration"], ["🙍", "person frowning"], ["🙎", "person with pouting face"], ["🙏", "person with folded hands"], ["☺️", "white smiling face"], ["🫠", "melting face"], ["🥲", "smiling face with tear"], ["🥰", "smiling face with smiling eyes and three hearts"], ["🤩", "grinning face with star eyes"], ["🥳", "face with party horn and party hat"], ["🥺", "face with pleading eyes"], ["🥹", "face holding back tears"], ["🫡", "saluting face"], ["🤔", "thinking face"], ["🤨", "face with one eyebrow raised"], ["🤥", "lying face"], ["🫥", "dotted line face"], ["😶‍🌫️", "face without mouth"], ["😮‍💨", "face with open mouth"], ["🤯", "shocked face with exploding head"], ["🥴", "face with uneven eyes and wavy mouth"], ["🥵", "overheated face"], ["🥶", "freezing face"], ["🤢", "nauseated face"], ["🤮", "face with open mouth vomiting"], ["🤧", "sneezing face"], ["🤒", "face with thermometer"], ["🤕", "face with head-bandage"], ["🤑", "money-mouth face"], ["🤠", "face with cowboy hat"], ["👿", "imp"], ["👹", "japanese ogre"], ["👺", "japanese goblin"], ["💀", "skull"], ["☠️", "skull and crossbones"], ["👻", "ghost"], ["👽", "extraterrestrial alien"], ["👾", "alien monster"], ["🤖", "robot face"], ["🎃", "jack-o-lantern"], ["🫶", "heart hands"], ["🤲", "palms up together"], ["💘", "heart with arrow"], ["💝", "heart with ribbon"], ["💖", "sparkling heart"], ["💗", "growing heart"], ["💓", "beating heart"], ["💞", "revolving hearts"], ["💕", "two hearts"], ["💟", "heart decoration"], ["❣️", "heavy heart exclamation mark ornament"], ["💔", "broken heart"], ["❤️‍🔥", "heavy black heart"], ["❤️‍🩹", "heavy black heart"], ["❤️", "heavy black heart"], ["🧡", "orange heart"], ["💛", "yellow heart"], ["💚", "green heart"], ["💙", "blue heart"], ["💜", "purple heart"], ["🤎", "brown heart"], ["🖤", "black heart"], ["🤍", "white heart"], ["💯", "hundred points symbol"], ["💢", "anger symbol"], ["💥", "collision symbol"], ["💫", "dizzy symbol"], ["💦", "splashing sweat symbol"], ["💨", "dash symbol"], ["🕳️", "hole"], ["💬", "speech balloon"], ["👁️‍🗨️", "eye"], ["🗨️", "left speech bubble"], ["🗯️", "right anger bubble"], ["💭", "thought balloon"], ["💤", "sleeping symbol"]]}, {"icon": "🧑", "label": "People & Body", "skin": true, "items": [["👋", "waving hand sign"], ["🤚", "raised back of hand"], ["🖐️", "raised hand with fingers splayed"], ["✋", "raised hand"], ["🖖", "raised hand with part between middle and ring fingers"], ["🫱", "rightwards hand"], ["🫲", "leftwards hand"], ["🫳", "palm down hand"], ["🫴", "palm up hand"], ["👌", "ok hand sign"], ["🤌", "pinched fingers"], ["🤏", "pinching hand"], ["✌️", "victory hand"], ["🤞", "hand with index and middle fingers crossed"], ["🫰", "hand with index finger and thumb crossed"], ["🤟", "i love you hand sign"], ["🤘", "sign of the horns"], ["🤙", "call me hand"], ["👈", "white left pointing backhand index"], ["👉", "white right pointing backhand index"], ["👆", "white up pointing backhand index"], ["🖕", "reversed hand with middle finger extended"], ["👇", "white down pointing backhand index"], ["☝️", "white up pointing index"], ["🫵", "index pointing at the viewer"], ["👍", "thumbs up sign"], ["👎", "thumbs down sign"], ["✊", "raised fist"], ["👊", "fisted hand sign"], ["🤛", "left-facing fist"], ["🤜", "right-facing fist"], ["👏", "clapping hands sign"], ["🙌", "person raising both hands in celebration"], ["🫶", "heart hands"], ["👐", "open hands sign"], ["🤲", "palms up together"], ["🤝", "handshake"], ["🙏", "person with folded hands"], ["✍️", "writing hand"], ["💅", "nail polish"], ["🤳", "selfie"], ["💪", "flexed biceps"], ["🦾", "mechanical arm"], ["🦿", "mechanical leg"], ["🦵", "leg"], ["🦶", "foot"], ["👂", "ear"], ["🦻", "ear with hearing aid"], ["👃", "nose"], ["🧠", "brain"], ["🫀", "anatomical heart"], ["🫁", "lungs"], ["🦷", "tooth"], ["🦴", "bone"], ["👀", "eyes"], ["👁️", "eye"], ["👅", "tongue"], ["👄", "mouth"], ["🫦", "biting lip"], ["👶", "baby"], ["🧒", "child"], ["👦", "boy"], ["👧", "girl"], ["🧑", "adult"], ["👱", "person with blond hair"], ["👨", "man"], ["🧔", "bearded person"], ["👨‍🦰", "man"], ["👨‍🦱", "man"], ["👨‍🦳", "man"], ["👨‍🦲", "man"], ["👩", "woman"], ["👩‍🦰", "woman"], ["🧑‍🦰", "adult"], ["👩‍🦱", "woman"], ["🧑‍🦱", "adult"], ["👩‍🦳", "woman"], ["🧑‍🦳", "adult"], ["👩‍🦲", "woman"], ["🧑‍🦲", "adult"], ["👱‍♀️", "person with blond hair"], ["👱‍♂️", "person with blond hair"], ["🧓", "older adult"], ["👴", "older man"], ["👵", "older woman"], ["🙍", "person frowning"], ["🙍‍♂️", "person frowning"], ["🙍‍♀️", "person frowning"], ["🙎", "person with pouting face"], ["🙎‍♂️", "person with pouting face"], ["🙎‍♀️", "person with pouting face"], ["🙅", "face with no good gesture"], ["🙅‍♂️", "face with no good gesture"], ["🙅‍♀️", "face with no good gesture"], ["🙆", "face with ok gesture"], ["🙆‍♂️", "face with ok gesture"], ["🙆‍♀️", "face with ok gesture"], ["💁", "information desk person"], ["💁‍♂️", "information desk person"], ["💁‍♀️", "information desk person"], ["🙋", "happy person raising one hand"], ["🙋‍♂️", "happy person raising one hand"], ["🙋‍♀️", "happy person raising one hand"], ["🧏", "deaf person"], ["🧏‍♂️", "deaf person"], ["🧏‍♀️", "deaf person"], ["🙇", "person bowing deeply"], ["🙇‍♂️", "person bowing deeply"], ["🙇‍♀️", "person bowing deeply"], ["🤦", "face palm"], ["🤦‍♂️", "face palm"], ["🤦‍♀️", "face palm"], ["🤷", "shrug"], ["🤷‍♂️", "shrug"], ["🤷‍♀️", "shrug"], ["🧑‍⚕️", "adult"], ["👨‍⚕️", "man"], ["👩‍⚕️", "woman"], ["🧑‍🎓", "adult"], ["👨‍🎓", "man"], ["👩‍🎓", "woman"], ["🧑‍🏫", "adult"], ["👨‍🏫", "man"], ["👩‍🏫", "woman"], ["🧑‍⚖️", "adult"], ["👨‍⚖️", "man"], ["👩‍⚖️", "woman"], ["🧑‍🌾", "adult"], ["👨‍🌾", "man"], ["👩‍🌾", "woman"], ["🧑‍🍳", "adult"], ["👨‍🍳", "man"], ["👩‍🍳", "woman"], ["🧑‍🔧", "adult"], ["👨‍🔧", "man"], ["👩‍🔧", "woman"], ["🧑‍🏭", "adult"], ["👨‍🏭", "man"], ["👩‍🏭", "woman"], ["🧑‍💼", "adult"], ["👨‍💼", "man"], ["👩‍💼", "woman"], ["🧑‍🔬", "adult"], ["👨‍🔬", "man"], ["👩‍🔬", "woman"], ["🧑‍💻", "adult"], ["👨‍💻", "man"], ["👩‍💻", "woman"], ["🧑‍🎤", "adult"], ["👨‍🎤", "man"], ["👩‍🎤", "woman"], ["🧑‍🎨", "adult"], ["👨‍🎨", "man"], ["👩‍🎨", "woman"], ["🧑‍✈️", "adult"], ["👨‍✈️", "man"], ["👩‍✈️", "woman"], ["🧑‍🚀", "adult"], ["👨‍🚀", "man"], ["👩‍🚀", "woman"], ["🧑‍🚒", "adult"], ["👨‍🚒", "man"], ["👩‍🚒", "woman"], ["👮", "police officer"], ["👮‍♂️", "police officer"], ["👮‍♀️", "police officer"], ["🕵️", "sleuth or spy"], ["🕵️‍♂️", "sleuth or spy"], ["🕵️‍♀️", "sleuth or spy"], ["💂", "guardsman"], ["💂‍♂️", "guardsman"], ["💂‍♀️", "guardsman"], ["🥷", "ninja"], ["👷", "construction worker"], ["👷‍♂️", "construction worker"], ["👷‍♀️", "construction worker"], ["🫅", "person with crown"], ["🤴", "prince"], ["👸", "princess"], ["👳", "man with turban"], ["👳‍♂️", "man with turban"], ["👳‍♀️", "man with turban"], ["👲", "man with gua pi mao"], ["🧕", "person with headscarf"], ["🤵", "man in tuxedo"], ["🤵‍♂️", "man in tuxedo"], ["🤵‍♀️", "man in tuxedo"], ["👰", "bride with veil"], ["👰‍♂️", "bride with veil"], ["👰‍♀️", "bride with veil"], ["🤰", "pregnant woman"], ["🫃", "pregnant man"], ["🫄", "pregnant person"], ["🤱", "breast-feeding"], ["👩‍🍼", "woman"], ["👨‍🍼", "man"], ["🧑‍🍼", "adult"], ["👼", "baby angel"], ["🎅", "father christmas"], ["🤶", "mother christmas"], ["🧑‍🎄", "adult"], ["🦸", "superhero"], ["🦸‍♂️", "superhero"], ["🦸‍♀️", "superhero"], ["🦹", "supervillain"], ["🦹‍♂️", "supervillain"], ["🦹‍♀️", "supervillain"], ["🧙", "mage"], ["🧙‍♂️", "mage"], ["🧙‍♀️", "mage"], ["🧚", "fairy"], ["🧚‍♂️", "fairy"], ["🧚‍♀️", "fairy"], ["🧛", "vampire"], ["🧛‍♂️", "vampire"], ["🧛‍♀️", "vampire"], ["🧜", "merperson"], ["🧜‍♂️", "merperson"], ["🧜‍♀️", "merperson"], ["🧝", "elf"], ["🧝‍♂️", "elf"], ["🧝‍♀️", "elf"], ["🧞", "genie"], ["🧞‍♂️", "genie"], ["🧞‍♀️", "genie"], ["🧟", "zombie"], ["🧟‍♂️", "zombie"], ["🧟‍♀️", "zombie"], ["🧌", "troll"], ["💆", "face massage"], ["💆‍♂️", "face massage"], ["💆‍♀️", "face massage"], ["💇", "haircut"], ["💇‍♂️", "haircut"], ["💇‍♀️", "haircut"], ["🚶", "pedestrian"], ["🚶‍♂️", "pedestrian"], ["🚶‍♀️", "pedestrian"], ["🧍", "standing person"], ["🧍‍♂️", "standing person"], ["🧍‍♀️", "standing person"], ["🧎", "kneeling person"], ["🧎‍♂️", "kneeling person"], ["🧎‍♀️", "kneeling person"], ["🏃", "runner"], ["🏃‍♂️", "runner"], ["🏃‍♀️", "runner"], ["💃", "dancer"], ["🕺", "man dancing"], ["🕴️", "man in business suit levitating"], ["👯", "woman with bunny ears"], ["👯‍♂️", "woman with bunny ears"], ["👯‍♀️", "woman with bunny ears"], ["🧖", "person in steamy room"], ["🧖‍♂️", "person in steamy room"], ["🧖‍♀️", "person in steamy room"], ["🧗", "person climbing"], ["🧗‍♂️", "person climbing"], ["🧗‍♀️", "person climbing"], ["🤺", "fencer"], ["🏇", "horse racing"], ["⛷️", "skier"], ["🏂", "snowboarder"], ["🏌️", "golfer"], ["🏌️‍♂️", "golfer"], ["🏌️‍♀️", "golfer"], ["🏄", "surfer"], ["🏄‍♂️", "surfer"], ["🏄‍♀️", "surfer"], ["🚣", "rowboat"], ["🚣‍♂️", "rowboat"], ["🚣‍♀️", "rowboat"], ["🏊", "swimmer"], ["🏊‍♂️", "swimmer"], ["🏊‍♀️", "swimmer"], ["⛹️", "person with ball"], ["⛹️‍♂️", "person with ball"], ["⛹️‍♀️", "person with ball"], ["🏋️", "weight lifter"], ["🏋️‍♂️", "weight lifter"], ["🏋️‍♀️", "weight lifter"], ["🚴", "bicyclist"], ["🚴‍♂️", "bicyclist"], ["🚴‍♀️", "bicyclist"], ["🚵", "mountain bicyclist"], ["🚵‍♂️", "mountain bicyclist"], ["🚵‍♀️", "mountain bicyclist"], ["🤸", "person doing cartwheel"], ["🤸‍♂️", "person doing cartwheel"], ["🤸‍♀️", "person doing cartwheel"], ["🤼", "wrestlers"], ["🤼‍♂️", "wrestlers"], ["🤼‍♀️", "wrestlers"], ["🤽", "water polo"], ["🤽‍♂️", "water polo"], ["🤽‍♀️", "water polo"], ["🤾", "handball"], ["🤾‍♂️", "handball"], ["🤾‍♀️", "handball"], ["🤹", "juggling"], ["🤹‍♂️", "juggling"], ["🤹‍♀️", "juggling"], ["🧘", "person in lotus position"], ["🧘‍♂️", "person in lotus position"], ["🧘‍♀️", "person in lotus position"], ["🛀", "bath"], ["🛌", "sleeping accommodation"], ["👭", "two women holding hands"], ["👫", "man and woman holding hands"], ["👬", "two men holding hands"], ["💏", "kiss"], ["💑", "couple with heart"], ["👪", "family"], ["🗣️", "speaking head in silhouette"], ["👤", "bust in silhouette"], ["👥", "busts in silhouette"], ["🫂", "people hugging"], ["👣", "footprints"]]}, {"icon": "🐶", "label": "Animals & Nature", "skin": false, "items": [["🐀", "rat"], ["🐁", "mouse"], ["🐂", "ox"], ["🐃", "water buffalo"], ["🐄", "cow"], ["🐅", "tiger"], ["🐆", "leopard"], ["🐇", "rabbit"], ["🐈", "cat"], ["🐉", "dragon"], ["🐊", "crocodile"], ["🐋", "whale"], ["🐌", "snail"], ["🐍", "snake"], ["🐎", "horse"], ["🐏", "ram"], ["🐐", "goat"], ["🐑", "sheep"], ["🐒", "monkey"], ["🐓", "rooster"], ["🐔", "chicken"], ["🐕", "dog"], ["🐖", "pig"], ["🐗", "boar"], ["🐘", "elephant"], ["🐙", "octopus"], ["🐚", "spiral shell"], ["🐛", "bug"], ["🐜", "ant"], ["🐝", "honeybee"], ["🐞", "lady beetle"], ["🐟", "fish"], ["🐠", "tropical fish"], ["🐡", "blowfish"], ["🐢", "turtle"], ["🐣", "hatching chick"], ["🐤", "baby chick"], ["🐥", "front-facing baby chick"], ["🐦", "bird"], ["🐧", "penguin"], ["🐨", "koala"], ["🐩", "poodle"], ["🐪", "dromedary camel"], ["🐫", "bactrian camel"], ["🐬", "dolphin"], ["🐭", "mouse face"], ["🐮", "cow face"], ["🐯", "tiger face"], ["🐰", "rabbit face"], ["🐱", "cat face"], ["🐲", "dragon face"], ["🐳", "spouting whale"], ["🐴", "horse face"], ["🐵", "monkey face"], ["🐶", "dog face"], ["🐷", "pig face"], ["🐸", "frog face"], ["🐹", "hamster face"], ["🐺", "wolf face"], ["🐻", "bear face"], ["🐼", "panda face"], ["🐽", "pig nose"], ["🐾", "paw prints"], ["🐿", "chipmunk"], ["🦍", "gorilla"], ["🦧", "orangutan"], ["🦮", "guide dog"], ["🐕‍🦺", "dog"], ["🐈‍⬛", "cat"], ["🦄", "unicorn face"], ["🦓", "zebra face"], ["🦌", "deer"], ["🦬", "bison"], ["🦙", "llama"], ["🦒", "giraffe face"], ["🦣", "mammoth"], ["🦏", "rhinoceros"], ["🦛", "hippopotamus"], ["🐿️", "chipmunk"], ["🦫", "beaver"], ["🦔", "hedgehog"], ["🦇", "bat"], ["🐻‍❄️", "bear face"], ["🦥", "sloth"], ["🦦", "otter"], ["🦨", "skunk"], ["🦘", "kangaroo"], ["🦡", "badger"], ["🦃", "turkey"], ["🕊️", "dove of peace"], ["🦅", "eagle"], ["🦆", "duck"], ["🦢", "swan"], ["🦉", "owl"], ["🦤", "dodo"], ["🪶", "feather"], ["🦩", "flamingo"], ["🦚", "peacock"], ["🦜", "parrot"], ["🦎", "lizard"], ["🦕", "sauropod"], ["🦖", "t-rex"], ["🦭", "seal"], ["🦈", "shark"], ["🪸", "coral"], ["🪼", "jellyfish"], ["🦀", "crab"], ["🦞", "lobster"], ["🦐", "shrimp"], ["🦑", "squid"], ["🦪", "oyster"], ["🦋", "butterfly"], ["🪲", "beetle"], ["🦗", "cricket"], ["🪳", "cockroach"], ["🕷️", "spider"], ["🕸️", "spider web"], ["🦂", "scorpion"], ["🦟", "mosquito"], ["🪰", "fly"], ["🪱", "worm"], ["🦠", "microbe"], ["💐", "bouquet"], ["🌸", "cherry blossom"], ["💮", "white flower"], ["🪷", "lotus"], ["🏵️", "rosette"], ["🌹", "rose"], ["🥀", "wilted flower"], ["🌺", "hibiscus"], ["🌻", "sunflower"], ["🌼", "blossom"], ["🌷", "tulip"], ["🌱", "seedling"], ["🪴", "potted plant"], ["🌲", "evergreen tree"], ["🌳", "deciduous tree"], ["🌴", "palm tree"], ["🌵", "cactus"], ["🌾", "ear of rice"], ["🌿", "herb"], ["☘️", "shamrock"], ["🍀", "four leaf clover"], ["🍁", "maple leaf"], ["🍂", "fallen leaf"], ["🍃", "leaf fluttering in wind"], ["🪹", "empty nest"], ["🪺", "nest with eggs"], ["🍄", "mushroom"], ["🪨", "rock"], ["🪵", "wood"]]}, {"icon": "🍔", "label": "Food & Drink", "skin": false, "items": [["🍇", "grapes"], ["🍈", "melon"], ["🍉", "watermelon"], ["🍊", "tangerine"], ["🍋", "lemon"], ["🍌", "banana"], ["🍍", "pineapple"], ["🥭", "mango"], ["🍎", "red apple"], ["🍏", "green apple"], ["🍐", "pear"], ["🍑", "peach"], ["🍒", "cherries"], ["🍓", "strawberry"], ["🫐", "blueberries"], ["🥝", "kiwifruit"], ["🍅", "tomato"], ["🫒", "olive"], ["🥥", "coconut"], ["🥑", "avocado"], ["🍆", "aubergine"], ["🥔", "potato"], ["🥕", "carrot"], ["🌽", "ear of maize"], ["🌶️", "hot pepper"], ["🫑", "bell pepper"], ["🥒", "cucumber"], ["🥬", "leafy green"], ["🥦", "broccoli"], ["🧄", "garlic"], ["🧅", "onion"], ["🥜", "peanuts"], ["🫘", "beans"], ["🌰", "chestnut"], ["🫚", "ginger root"], ["🫛", "pea pod"], ["🍞", "bread"], ["🥐", "croissant"], ["🥖", "baguette bread"], ["🫓", "flatbread"], ["🥨", "pretzel"], ["🥯", "bagel"], ["🥞", "pancakes"], ["🧇", "waffle"], ["🧀", "cheese wedge"], ["🍖", "meat on bone"], ["🍗", "poultry leg"], ["🥩", "cut of meat"], ["🥓", "bacon"], ["🍔", "hamburger"], ["🍟", "french fries"], ["🍕", "slice of pizza"], ["🌭", "hot dog"], ["🥪", "sandwich"], ["🌮", "taco"], ["🌯", "burrito"], ["🫔", "tamale"], ["🥙", "stuffed flatbread"], ["🧆", "falafel"], ["🥚", "egg"], ["🍳", "cooking"], ["🥘", "shallow pan of food"], ["🍲", "pot of food"], ["🫕", "fondue"], ["🥣", "bowl with spoon"], ["🥗", "green salad"], ["🍿", "popcorn"], ["🧈", "butter"], ["🧂", "salt shaker"], ["🥫", "canned food"], ["🍱", "bento box"], ["🍘", "rice cracker"], ["🍙", "rice ball"], ["🍚", "cooked rice"], ["🍛", "curry and rice"], ["🍜", "steaming bowl"], ["🍝", "spaghetti"], ["🍠", "roasted sweet potato"], ["🍢", "oden"], ["🍣", "sushi"], ["🍤", "fried shrimp"], ["🍥", "fish cake with swirl design"], ["🥮", "moon cake"], ["🍡", "dango"], ["🥟", "dumpling"], ["🥠", "fortune cookie"], ["🥡", "takeout box"], ["🦀", "crab"], ["🦞", "lobster"], ["🦐", "shrimp"], ["🦑", "squid"], ["🦪", "oyster"], ["🍦", "soft ice cream"], ["🍧", "shaved ice"], ["🍨", "ice cream"], ["🍩", "doughnut"], ["🍪", "cookie"], ["🎂", "birthday cake"], ["🍰", "shortcake"], ["🧁", "cupcake"], ["🥧", "pie"], ["🍫", "chocolate bar"], ["🍬", "candy"], ["🍭", "lollipop"], ["🍮", "custard"], ["🍯", "honey pot"], ["🍼", "baby bottle"], ["🥛", "glass of milk"], ["☕", "hot beverage"], ["🫖", "teapot"], ["🍵", "teacup without handle"], ["🍶", "sake bottle and cup"], ["🍾", "bottle with popping cork"], ["🍷", "wine glass"], ["🍸", "cocktail glass"], ["🍹", "tropical drink"], ["🍺", "beer mug"], ["🍻", "clinking beer mugs"], ["🥂", "clinking glasses"], ["🥃", "tumbler glass"], ["🫗", "pouring liquid"], ["🥤", "cup with straw"], ["🧋", "bubble tea"], ["🧃", "beverage box"], ["🧉", "mate drink"], ["🧊", "ice cube"], ["🥢", "chopsticks"], ["🍽️", "fork and knife with plate"], ["🍴", "fork and knife"], ["🥄", "spoon"], ["🔪", "hocho"], ["🫙", "jar"], ["🏺", "amphora"]]}, {"icon": "✈️", "label": "Travel & Places", "skin": false, "items": [["🌍", "earth globe europe-africa"], ["🌎", "earth globe americas"], ["🌏", "earth globe asia-australia"], ["🌐", "globe with meridians"], ["🗺️", "world map"], ["🗾", "silhouette of japan"], ["🧭", "compass"], ["🏔️", "snow capped mountain"], ["⛰️", "mountain"], ["🌋", "volcano"], ["🗻", "mount fuji"], ["🏕️", "camping"], ["🏖️", "beach with umbrella"], ["🏜️", "desert"], ["🏝️", "desert island"], ["🏞️", "national park"], ["🏟️", "stadium"], ["🏛️", "classical building"], ["🏗️", "building construction"], ["🧱", "brick"], ["🪨", "rock"], ["🪵", "wood"], ["🛖", "hut"], ["🏘️", "house buildings"], ["🏚️", "derelict house building"], ["🏠", "house building"], ["🏡", "house with garden"], ["🏢", "office building"], ["🏣", "japanese post office"], ["🏤", "european post office"], ["🏥", "hospital"], ["🏦", "bank"], ["🏨", "hotel"], ["🏩", "love hotel"], ["🏪", "convenience store"], ["🏫", "school"], ["🏬", "department store"], ["🏭", "factory"], ["🏯", "japanese castle"], ["🏰", "european castle"], ["💒", "wedding"], ["🗼", "tokyo tower"], ["🗽", "statue of liberty"], ["⛪", "church"], ["🕌", "mosque"], ["🛕", "hindu temple"], ["🕍", "synagogue"], ["⛩️", "shinto shrine"], ["🕋", "kaaba"], ["⛲", "fountain"], ["⛺", "tent"], ["🌁", "foggy"], ["🌃", "night with stars"], ["🏙️", "cityscape"], ["🌄", "sunrise over mountains"], ["🌅", "sunrise"], ["🌆", "cityscape at dusk"], ["🌇", "sunset over buildings"], ["🌉", "bridge at night"], ["♨️", "hot springs"], ["🎠", "carousel horse"], ["🛝", "playground slide"], ["🎡", "ferris wheel"], ["🎢", "roller coaster"], ["💈", "barber pole"], ["🎪", "circus tent"], ["🚂", "steam locomotive"], ["🚃", "railway car"], ["🚄", "high-speed train"], ["🚅", "high-speed train with bullet nose"], ["🚆", "train"], ["🚇", "metro"], ["🚈", "light rail"], ["🚉", "station"], ["🚊", "tram"], ["🚝", "monorail"], ["🚞", "mountain railway"], ["🚋", "tram car"], ["🚌", "bus"], ["🚍", "oncoming bus"], ["🚎", "trolleybus"], ["🚐", "minibus"], ["🚑", "ambulance"], ["🚒", "fire engine"], ["🚓", "police car"], ["🚔", "oncoming police car"], ["🚕", "taxi"], ["🚖", "oncoming taxi"], ["🚗", "automobile"], ["🚘", "oncoming automobile"], ["🚙", "recreational vehicle"], ["🛻", "pickup truck"], ["🚚", "delivery truck"], ["🚛", "articulated lorry"], ["🚜", "tractor"], ["🏎️", "racing car"], ["🏍️", "racing motorcycle"], ["🛵", "motor scooter"], ["🦽", "manual wheelchair"], ["🦼", "motorized wheelchair"], ["🛺", "auto rickshaw"], ["🚲", "bicycle"], ["🛴", "scooter"], ["🛹", "skateboard"], ["🛼", "roller skate"], ["🚏", "bus stop"], ["🛣️", "motorway"], ["🛤️", "railway track"], ["🛢️", "oil drum"], ["⛽", "fuel pump"], ["🛞", "wheel"], ["🚨", "police cars revolving light"], ["🚥", "horizontal traffic light"], ["🚦", "vertical traffic light"], ["🛑", "octagonal sign"], ["🚧", "construction sign"], ["⚓", "anchor"], ["🛟", "ring buoy"], ["⛵", "sailboat"], ["🛶", "canoe"], ["🚤", "speedboat"], ["🛳️", "passenger ship"], ["⛴️", "ferry"], ["🛥️", "motor boat"], ["🚢", "ship"], ["✈️", "airplane"], ["🛩️", "small airplane"], ["🛫", "airplane departure"], ["🛬", "airplane arriving"], ["🪂", "parachute"], ["💺", "seat"], ["🚁", "helicopter"], ["🚟", "suspension railway"], ["🚠", "mountain cableway"], ["🚡", "aerial tramway"], ["🛰️", "satellite"], ["🚀", "rocket"], ["🛸", "flying saucer"], ["🛎️", "bellhop bell"], ["🧳", "luggage"], ["⌛", "hourglass"], ["⏳", "hourglass with flowing sand"], ["⌚", "watch"], ["⏰", "alarm clock"], ["⏱️", "stopwatch"], ["⏲️", "timer clock"], ["🕰️", "mantelpiece clock"], ["🕛", "clock face twelve oclock"], ["🕧", "clock face twelve-thirty"], ["🕐", "clock face one oclock"], ["🕜", "clock face one-thirty"], ["🕑", "clock face two oclock"], ["🕝", "clock face two-thirty"], ["🕒", "clock face three oclock"], ["🕞", "clock face three-thirty"], ["🕓", "clock face four oclock"], ["🕟", "clock face four-thirty"], ["🕔", "clock face five oclock"], ["🕠", "clock face five-thirty"], ["🕕", "clock face six oclock"], ["🕡", "clock face six-thirty"], ["🕖", "clock face seven oclock"], ["🕢", "clock face seven-thirty"], ["🕗", "clock face eight oclock"], ["🕣", "clock face eight-thirty"], ["🕘", "clock face nine oclock"], ["🕤", "clock face nine-thirty"], ["🕙", "clock face ten oclock"], ["🕥", "clock face ten-thirty"], ["🕚", "clock face eleven oclock"], ["🕦", "clock face eleven-thirty"], ["🌑", "new moon symbol"], ["🌒", "waxing crescent moon symbol"], ["🌓", "first quarter moon symbol"], ["🌔", "waxing gibbous moon symbol"], ["🌕", "full moon symbol"], ["🌖", "waning gibbous moon symbol"], ["🌗", "last quarter moon symbol"], ["🌘", "waning crescent moon symbol"], ["🌙", "crescent moon"], ["🌚", "new moon with face"], ["🌛", "first quarter moon with face"], ["🌜", "last quarter moon with face"], ["🌡️", "thermometer"], ["☀️", "black sun with rays"], ["🌝", "full moon with face"], ["🌞", "sun with face"], ["🪐", "ringed planet"], ["⭐", "white medium star"], ["🌟", "glowing star"], ["🌠", "shooting star"], ["🌌", "milky way"], ["☁️", "cloud"], ["⛅", "sun behind cloud"], ["⛈️", "thunder cloud and rain"], ["🌤️", "white sun with small cloud"], ["🌥️", "white sun behind cloud"], ["🌦️", "white sun behind cloud with rain"], ["🌧️", "cloud with rain"], ["🌨️", "cloud with snow"], ["🌩️", "cloud with lightning"], ["🌪️", "cloud with tornado"], ["🌫️", "fog"], ["🌬️", "wind blowing face"], ["🌀", "cyclone"], ["🌈", "rainbow"], ["🌂", "closed umbrella"], ["☂️", "umbrella"], ["☔", "umbrella with rain drops"], ["⛱️", "umbrella on ground"], ["⚡", "high voltage sign"], ["❄️", "snowflake"], ["☃️", "snowman"], ["⛄", "snowman without snow"], ["☄️", "comet"], ["🔥", "fire"], ["💧", "droplet"], ["🌊", "water wave"]]}, {"icon": "⚽", "label": "Activities", "skin": false, "items": [["⚽", "soccer ball"], ["⚾", "baseball"], ["🥎", "softball"], ["🏀", "basketball and hoop"], ["🏐", "volleyball"], ["🏈", "american football"], ["🏉", "rugby football"], ["🎾", "tennis racquet and ball"], ["🥏", "flying disc"], ["🎳", "bowling"], ["🏏", "cricket bat and ball"], ["🏑", "field hockey stick and ball"], ["🏒", "ice hockey stick and puck"], ["🥍", "lacrosse stick and ball"], ["🏓", "table tennis paddle and ball"], ["🏸", "badminton racquet and shuttlecock"], ["🥊", "boxing glove"], ["🥋", "martial arts uniform"], ["🥅", "goal net"], ["⛳", "flag in hole"], ["⛸️", "ice skate"], ["🎣", "fishing pole and fish"], ["🤿", "diving mask"], ["🎽", "running shirt with sash"], ["🎿", "ski and ski boot"], ["🛷", "sled"], ["🥌", "curling stone"], ["🎯", "direct hit"], ["🪀", "yo-yo"], ["🪁", "kite"], ["🔫", "pistol"], ["🎱", "billiards"], ["🔮", "crystal ball"], ["🪄", "magic wand"], ["🎮", "video game"], ["🕹️", "joystick"], ["🎰", "slot machine"], ["🎲", "game die"], ["🧩", "jigsaw puzzle piece"], ["🧸", "teddy bear"], ["🪅", "pinata"], ["🪩", "mirror ball"], ["🪆", "nesting dolls"], ["♠️", "black spade suit"], ["♥️", "black heart suit"], ["♦️", "black diamond suit"], ["♣️", "black club suit"], ["♟️", "black chess pawn"], ["🃏", "playing card black joker"], ["🀄", "mahjong tile red dragon"], ["🎴", "flower playing cards"], ["🎭", "performing arts"], ["🖼️", "frame with picture"], ["🎨", "artist palette"], ["🧵", "spool of thread"], ["🪡", "sewing needle"], ["🧶", "ball of yarn"], ["🪢", "knot"], ["🎼", "musical score"], ["🎵", "musical note"], ["🎶", "multiple musical notes"], ["🎙️", "studio microphone"], ["🎚️", "level slider"], ["🎛️", "control knobs"], ["🎤", "microphone"], ["🎧", "headphone"], ["📻", "radio"], ["🎷", "saxophone"], ["🪗", "accordion"], ["🎸", "guitar"], ["🎹", "musical keyboard"], ["🎺", "trumpet"], ["🎻", "violin"], ["🪕", "banjo"], ["🥁", "drum with drumsticks"], ["🪘", "long drum"], ["🪇", "maracas"], ["🪈", "flute"], ["🎬", "clapper board"], ["🎟️", "admission tickets"], ["🎫", "ticket"], ["🎖️", "military medal"], ["🏆", "trophy"], ["🏅", "sports medal"], ["🥇", "first place medal"], ["🥈", "second place medal"], ["🥉", "third place medal"]]}, {"icon": "💡", "label": "Objects", "skin": false, "items": [["👓", "eyeglasses"], ["🕶️", "dark sunglasses"], ["🥽", "goggles"], ["🥼", "lab coat"], ["🦺", "safety vest"], ["👔", "necktie"], ["👕", "t-shirt"], ["👖", "jeans"], ["🧣", "scarf"], ["🧤", "gloves"], ["🧥", "coat"], ["🧦", "socks"], ["👗", "dress"], ["👘", "kimono"], ["🥻", "sari"], ["🩱", "one-piece swimsuit"], ["🩲", "briefs"], ["🩳", "shorts"], ["👙", "bikini"], ["👚", "womans clothes"], ["🪭", "folding hand fan"], ["👛", "purse"], ["👜", "handbag"], ["👝", "pouch"], ["🛍️", "shopping bags"], ["🎒", "school satchel"], ["🩴", "thong sandal"], ["👞", "mans shoe"], ["👟", "athletic shoe"], ["🥾", "hiking boot"], ["🥿", "flat shoe"], ["👠", "high-heeled shoe"], ["👡", "womans sandal"], ["🩰", "ballet shoes"], ["👢", "womans boots"], ["🪮", "hair pick"], ["👑", "crown"], ["👒", "womans hat"], ["🎩", "top hat"], ["🎓", "graduation cap"], ["🧢", "billed cap"], ["🪖", "military helmet"], ["⛑️", "helmet with white cross"], ["📿", "prayer beads"], ["💄", "lipstick"], ["💍", "ring"], ["💎", "gem stone"], ["🔇", "speaker with cancellation stroke"], ["🔈", "speaker"], ["🔉", "speaker with one sound wave"], ["🔊", "speaker with three sound waves"], ["📢", "public address loudspeaker"], ["📣", "cheering megaphone"], ["📯", "postal horn"], ["🔔", "bell"], ["🔕", "bell with cancellation stroke"], ["🎼", "musical score"], ["🎵", "musical note"], ["🎶", "multiple musical notes"], ["🏧", "automated teller machine"], ["🚮", "put litter in its place symbol"], ["🚰", "potable water symbol"], ["♿", "wheelchair symbol"], ["🚹", "mens symbol"], ["🚺", "womens symbol"], ["🚻", "restroom"], ["🚼", "baby symbol"], ["🚾", "water closet"], ["🛂", "passport control"], ["🛃", "customs"], ["🛄", "baggage claim"], ["🛅", "left luggage"], ["⚠️", "warning sign"], ["🚸", "children crossing"], ["⛔", "no entry"], ["🚫", "no entry sign"], ["🚳", "no bicycles"], ["🚭", "no smoking symbol"], ["🚯", "do not litter symbol"], ["🚱", "non-potable water symbol"], ["🚷", "no pedestrians"], ["📵", "no mobile phones"], ["🔞", "no one under eighteen symbol"], ["☢️", "radioactive sign"], ["☣️", "biohazard sign"], ["📱", "mobile phone"], ["📲", "mobile phone with rightwards arrow at left"], ["☎️", "black telephone"], ["📞", "telephone receiver"], ["📟", "pager"], ["📠", "fax machine"], ["🔋", "battery"], ["🪫", "low battery"], ["🔌", "electric plug"], ["💻", "personal computer"], ["🖥️", "desktop computer"], ["🖨️", "printer"], ["⌨️", "keyboard"], ["🖱️", "three button mouse"], ["🖲️", "trackball"], ["💽", "minidisc"], ["💾", "floppy disk"], ["💿", "optical disc"], ["📀", "dvd"], ["🧮", "abacus"], ["🎥", "movie camera"], ["🎞️", "film frames"], ["📽️", "film projector"], ["🎬", "clapper board"], ["📺", "television"], ["📷", "camera"], ["📸", "camera with flash"], ["📹", "video camera"], ["📼", "videocassette"], ["🔍", "left-pointing magnifying glass"], ["🔎", "right-pointing magnifying glass"], ["🕯️", "candle"], ["💡", "electric light bulb"], ["🔦", "electric torch"], ["🏮", "izakaya lantern"], ["🪔", "diya lamp"], ["📔", "notebook with decorative cover"], ["📕", "closed book"], ["📖", "open book"], ["📗", "green book"], ["📘", "blue book"], ["📙", "orange book"], ["📚", "books"], ["📓", "notebook"], ["📒", "ledger"], ["📃", "page with curl"], ["📜", "scroll"], ["📄", "page facing up"], ["📰", "newspaper"], ["🗞️", "rolled-up newspaper"], ["📑", "bookmark tabs"], ["🔖", "bookmark"], ["🏷️", "label"], ["💰", "money bag"], ["🪙", "coin"], ["💴", "banknote with yen sign"], ["💵", "banknote with dollar sign"], ["💶", "banknote with euro sign"], ["💷", "banknote with pound sign"], ["💸", "money with wings"], ["💳", "credit card"], ["🧾", "receipt"], ["💹", "chart with upwards trend and yen sign"], ["✉️", "envelope"], ["📧", "e-mail symbol"], ["📨", "incoming envelope"], ["📩", "envelope with downwards arrow above"], ["📤", "outbox tray"], ["📥", "inbox tray"], ["📦", "package"], ["📫", "closed mailbox with raised flag"], ["📪", "closed mailbox with lowered flag"], ["📬", "open mailbox with raised flag"], ["📭", "open mailbox with lowered flag"], ["📮", "postbox"], ["🗳️", "ballot box with ballot"], ["✏️", "pencil"], ["✒️", "black nib"], ["🖋️", "lower left fountain pen"], ["🖊️", "lower left ballpoint pen"], ["🖌️", "lower left paintbrush"], ["🖍️", "lower left crayon"], ["📝", "memo"], ["💼", "briefcase"], ["📁", "file folder"], ["📂", "open file folder"], ["🗂️", "card index dividers"], ["📅", "calendar"], ["📆", "tear-off calendar"], ["🗒️", "spiral note pad"], ["🗓️", "spiral calendar pad"], ["📇", "card index"], ["📈", "chart with upwards trend"], ["📉", "chart with downwards trend"], ["📊", "bar chart"], ["📋", "clipboard"], ["📌", "pushpin"], ["📍", "round pushpin"], ["📎", "paperclip"], ["🖇️", "linked paperclips"], ["📏", "straight ruler"], ["📐", "triangular ruler"], ["✂️", "black scissors"], ["🗃️", "card file box"], ["🗄️", "file cabinet"], ["🗑️", "wastebasket"], ["🔒", "lock"], ["🔓", "open lock"], ["🔏", "lock with ink pen"], ["🔐", "closed lock with key"], ["🔑", "key"], ["🗝️", "old key"], ["🔨", "hammer"], ["🪓", "axe"], ["⛏️", "pick"], ["⚒️", "hammer and pick"], ["🛠️", "hammer and wrench"], ["🗡️", "dagger knife"], ["⚔️", "crossed swords"], ["💣", "bomb"], ["🪃", "boomerang"], ["🏹", "bow and arrow"], ["🛡️", "shield"], ["🪚", "carpentry saw"], ["🔧", "wrench"], ["🪛", "screwdriver"], ["🔩", "nut and bolt"], ["⚙️", "gear"], ["🗜️", "compression"], ["⚖️", "scales"], ["🦯", "probing cane"], ["🔗", "link symbol"], ["⛓️", "chains"], ["🪝", "hook"], ["🧰", "toolbox"], ["🧲", "magnet"], ["🪜", "ladder"], ["⚗️", "alembic"], ["🧪", "test tube"], ["🧫", "petri dish"], ["🧬", "dna double helix"], ["🔬", "microscope"], ["🔭", "telescope"], ["📡", "satellite antenna"], ["💉", "syringe"], ["🩸", "drop of blood"], ["💊", "pill"], ["🩹", "adhesive bandage"], ["🩼", "crutch"], ["🩺", "stethoscope"], ["🩻", "x-ray"], ["🚪", "door"], ["🛗", "elevator"], ["🪞", "mirror"], ["🪟", "window"], ["🛏️", "bed"], ["🛋️", "couch and lamp"], ["🪑", "chair"], ["🚽", "toilet"], ["🪠", "plunger"], ["🚿", "shower"], ["🛁", "bathtub"], ["🪤", "mouse trap"], ["🪒", "razor"], ["🧴", "lotion bottle"], ["🧷", "safety pin"], ["🧹", "broom"], ["🧺", "basket"], ["🧻", "roll of paper"], ["🪣", "bucket"], ["🧼", "bar of soap"], ["🫧", "bubbles"], ["🪥", "toothbrush"], ["🧽", "sponge"], ["🧯", "fire extinguisher"], ["🛒", "shopping trolley"], ["🚬", "smoking symbol"], ["⚰️", "coffin"], ["🪦", "headstone"], ["⚱️", "funeral urn"], ["🧿", "nazar amulet"], ["🪬", "hamsa"], ["🗿", "moyai"], ["🪧", "placard"], ["🪪", "identification card"]]}, {"icon": "🔣", "label": "Symbols", "skin": false, "items": [["❤️", "heavy black heart"], ["🧡", "orange heart"], ["💛", "yellow heart"], ["💚", "green heart"], ["💙", "blue heart"], ["💜", "purple heart"], ["🤎", "brown heart"], ["🖤", "black heart"], ["🤍", "white heart"], ["🩷", "pink heart"], ["🩵", "light blue heart"], ["🩶", "grey heart"], ["💔", "broken heart"], ["❣️", "heavy heart exclamation mark ornament"], ["💕", "two hearts"], ["💞", "revolving hearts"], ["💓", "beating heart"], ["💗", "growing heart"], ["💖", "sparkling heart"], ["💘", "heart with arrow"], ["💝", "heart with ribbon"], ["💟", "heart decoration"], ["☮️", "peace symbol"], ["✝️", "latin cross"], ["☪️", "star and crescent"], ["🕉️", "om symbol"], ["☸️", "wheel of dharma"], ["✡️", "star of david"], ["🔯", "six pointed star with middle dot"], ["🕎", "menorah with nine branches"], ["☯️", "yin yang"], ["☦️", "orthodox cross"], ["🛐", "place of worship"], ["⛎", "ophiuchus"], ["♈", "aries"], ["♉", "taurus"], ["♊", "gemini"], ["♋", "cancer"], ["♌", "leo"], ["♍", "virgo"], ["♎", "libra"], ["♏", "scorpius"], ["♐", "sagittarius"], ["♑", "capricorn"], ["♒", "aquarius"], ["♓", "pisces"], ["🔀", "twisted rightwards arrows"], ["🔁", "clockwise rightwards and leftwards open circle arrows"], ["🔂", "clockwise rightwards and leftwards open circle arrows with circled one overlay"], ["▶️", "black right-pointing triangle"], ["⏩", "black right-pointing double triangle"], ["⏭️", "black right-pointing double triangle with vertical bar"], ["⏯️", "black right-pointing triangle with double vertical bar"], ["◀️", "black left-pointing triangle"], ["⏪", "black left-pointing double triangle"], ["⏮️", "black left-pointing double triangle with vertical bar"], ["🔼", "up-pointing small red triangle"], ["⏫", "black up-pointing double triangle"], ["🔽", "down-pointing small red triangle"], ["⏬", "black down-pointing double triangle"], ["⏸️", "double vertical bar"], ["⏹️", "black square for stop"], ["⏺️", "black circle for record"], ["⏏️", "eject symbol"], ["🎦", "cinema"], ["🔅", "low brightness symbol"], ["🔆", "high brightness symbol"], ["📶", "antenna with bars"], ["🛜", "wireless"], ["📳", "vibration mode"], ["📴", "mobile phone off"], ["♀️", "female sign"], ["♂️", "male sign"], ["⚧️", "male with stroke and male and female sign"], ["✖️", "heavy multiplication x"], ["➕", "heavy plus sign"], ["➖", "heavy minus sign"], ["➗", "heavy division sign"], ["🟰", "heavy equals sign"], ["♾️", "permanent paper sign"], ["‼️", "double exclamation mark"], ["⁉️", "exclamation question mark"], ["❓", "black question mark ornament"], ["❔", "white question mark ornament"], ["❕", "white exclamation mark ornament"], ["❗", "heavy exclamation mark symbol"], ["〰️", "wavy dash"], ["💱", "currency exchange"], ["💲", "heavy dollar sign"], ["⚕️", "staff of aesculapius"], ["♻️", "black universal recycling symbol"], ["⚜️", "fleur-de-lis"], ["🔱", "trident emblem"], ["📛", "name badge"], ["🔰", "japanese symbol for beginner"], ["⭕", "heavy large circle"], ["✅", "white heavy check mark"], ["☑️", "ballot box with check"], ["✔️", "heavy check mark"], ["❌", "cross mark"], ["❎", "negative squared cross mark"], ["➰", "curly loop"], ["➿", "double curly loop"], ["〽️", "part alternation mark"], ["✳️", "eight spoked asterisk"], ["✴️", "eight pointed black star"], ["❇️", "sparkle"], ["©️", "copyright sign"], ["®️", "registered sign"], ["™️", "trade mark sign"], ["#️⃣", "number sign"], ["*️⃣", "asterisk"], ["0️⃣", "digit zero"], ["1️⃣", "digit one"], ["2️⃣", "digit two"], ["3️⃣", "digit three"], ["4️⃣", "digit four"], ["5️⃣", "digit five"], ["6️⃣", "digit six"], ["7️⃣", "digit seven"], ["8️⃣", "digit eight"], ["9️⃣", "digit nine"], ["🔟", "keycap ten"], ["🔠", "input symbol for latin capital letters"], ["🔡", "input symbol for latin small letters"], ["🔢", "input symbol for numbers"], ["🔣", "input symbol for symbols"], ["🔤", "input symbol for latin letters"], ["🅰️", "negative squared latin capital letter a"], ["🆎", "negative squared ab"], ["🅱️", "negative squared latin capital letter b"], ["🆑", "squared cl"], ["🆒", "squared cool"], ["🆓", "squared free"], ["ℹ️", "information source"], ["🆔", "squared id"], ["Ⓜ️", "circled latin capital letter m"], ["🆕", "squared new"], ["🆖", "squared ng"], ["🅾️", "negative squared latin capital letter o"], ["🆗", "squared ok"], ["🅿️", "negative squared latin capital letter p"], ["🆘", "squared sos"], ["🆙", "squared up with exclamation mark"], ["🆚", "squared vs"], ["🈁", "squared katakana koko"], ["🈂️", "squared katakana sa"], ["🈷️", "squared cjk unified ideograph-6708"], ["🈶", "squared cjk unified ideograph-6709"], ["🈯", "squared cjk unified ideograph-6307"], ["🉐", "circled ideograph advantage"], ["🈹", "squared cjk unified ideograph-5272"], ["🈚", "squared cjk unified ideograph-7121"], ["🈲", "squared cjk unified ideograph-7981"], ["🉑", "circled ideograph accept"], ["🈸", "squared cjk unified ideograph-7533"], ["🈴", "squared cjk unified ideograph-5408"], ["🈳", "squared cjk unified ideograph-7a7a"], ["㊗️", "circled ideograph congratulation"], ["㊙️", "circled ideograph secret"], ["🈺", "squared cjk unified ideograph-55b6"], ["🈵", "squared cjk unified ideograph-6e80"], ["🔴", "large red circle"], ["🟠", "large orange circle"], ["🟡", "large yellow circle"], ["🟢", "large green circle"], ["🔵", "large blue circle"], ["🟣", "large purple circle"], ["🟤", "large brown circle"], ["⚫", "medium black circle"], ["⚪", "medium white circle"], ["🟥", "large red square"], ["🟧", "large orange square"], ["🟨", "large yellow square"], ["🟩", "large green square"], ["🟦", "large blue square"], ["🟪", "large purple square"], ["🟫", "large brown square"], ["⬛", "black large square"], ["⬜", "white large square"], ["◼️", "black medium square"], ["◻️", "white medium square"], ["◾", "black medium small square"], ["◽", "white medium small square"], ["▪️", "black small square"], ["▫️", "white small square"], ["🔶", "large orange diamond"], ["🔷", "large blue diamond"], ["🔸", "small orange diamond"], ["🔹", "small blue diamond"], ["🔺", "up-pointing red triangle"], ["🔻", "down-pointing red triangle"], ["💠", "diamond shape with a dot inside"], ["🔘", "radio button"], ["🔳", "white square button"], ["🔲", "black square button"]]}, {"icon": "🏳️", "label": "Flags", "skin": false, "items": [["🇦🇫", "regional indicator symbol letter a"], ["🇦🇽", "regional indicator symbol letter a"], ["🇦🇱", "regional indicator symbol letter a"], ["🇩🇿", "regional indicator symbol letter d"], ["🇦🇸", "regional indicator symbol letter a"], ["🇦🇩", "regional indicator symbol letter a"], ["🇦🇴", "regional indicator symbol letter a"], ["🇦🇮", "regional indicator symbol letter a"], ["🇦🇶", "regional indicator symbol letter a"], ["🇦🇬", "regional indicator symbol letter a"], ["🇦🇷", "regional indicator symbol letter a"], ["🇦🇲", "regional indicator symbol letter a"], ["🇦🇼", "regional indicator symbol letter a"], ["🇦🇺", "regional indicator symbol letter a"], ["🇦🇹", "regional indicator symbol letter a"], ["🇦🇿", "regional indicator symbol letter a"], ["🇧🇸", "regional indicator symbol letter b"], ["🇧🇭", "regional indicator symbol letter b"], ["🇧🇩", "regional indicator symbol letter b"], ["🇧🇧", "regional indicator symbol letter b"], ["🇧🇾", "regional indicator symbol letter b"], ["🇧🇪", "regional indicator symbol letter b"], ["🇧🇿", "regional indicator symbol letter b"], ["🇧🇯", "regional indicator symbol letter b"], ["🇧🇲", "regional indicator symbol letter b"], ["🇧🇹", "regional indicator symbol letter b"], ["🇧🇴", "regional indicator symbol letter b"], ["🇧🇶", "regional indicator symbol letter b"], ["🇧🇦", "regional indicator symbol letter b"], ["🇧🇼", "regional indicator symbol letter b"], ["🇧🇻", "regional indicator symbol letter b"], ["🇧🇷", "regional indicator symbol letter b"], ["🇮🇴", "regional indicator symbol letter i"], ["🇧🇳", "regional indicator symbol letter b"], ["🇧🇬", "regional indicator symbol letter b"], ["🇧🇫", "regional indicator symbol letter b"], ["🇧🇮", "regional indicator symbol letter b"], ["🇨🇻", "regional indicator symbol letter c"], ["🇰🇭", "regional indicator symbol letter k"], ["🇨🇲", "regional indicator symbol letter c"], ["🇨🇦", "regional indicator symbol letter c"], ["🇰🇾", "regional indicator symbol letter k"], ["🇨🇫", "regional indicator symbol letter c"], ["🇹🇩", "regional indicator symbol letter t"], ["🇨🇱", "regional indicator symbol letter c"], ["🇨🇳", "regional indicator symbol letter c"], ["🇨🇽", "regional indicator symbol letter c"], ["🇨🇨", "regional indicator symbol letter c"], ["🇨🇴", "regional indicator symbol letter c"], ["🇰🇲", "regional indicator symbol letter k"], ["🇨🇬", "regional indicator symbol letter c"], ["🇨🇩", "regional indicator symbol letter c"], ["🇨🇰", "regional indicator symbol letter c"], ["🇨🇷", "regional indicator symbol letter c"], ["🇨🇮", "regional indicator symbol letter c"], ["🇭🇷", "regional indicator symbol letter h"], ["🇨🇺", "regional indicator symbol letter c"], ["🇨🇼", "regional indicator symbol letter c"], ["🇨🇾", "regional indicator symbol letter c"], ["🇨🇿", "regional indicator symbol letter c"], ["🇩🇰", "regional indicator symbol letter d"], ["🇩🇯", "regional indicator symbol letter d"], ["🇩🇲", "regional indicator symbol letter d"], ["🇩🇴", "regional indicator symbol letter d"], ["🇪🇨", "regional indicator symbol letter e"], ["🇪🇬", "regional indicator symbol letter e"], ["🇸🇻", "regional indicator symbol letter s"], ["🇬🇶", "regional indicator symbol letter g"], ["🇪🇷", "regional indicator symbol letter e"], ["🇪🇪", "regional indicator symbol letter e"], ["🇪🇹", "regional indicator symbol letter e"], ["🇫🇰", "regional indicator symbol letter f"], ["🇫🇴", "regional indicator symbol letter f"], ["🇫🇯", "regional indicator symbol letter f"], ["🇫🇮", "regional indicator symbol letter f"], ["🇫🇷", "regional indicator symbol letter f"], ["🇬🇫", "regional indicator symbol letter g"], ["🇵🇫", "regional indicator symbol letter p"], ["🇹🇫", "regional indicator symbol letter t"], ["🇬🇦", "regional indicator symbol letter g"], ["🇬🇲", "regional indicator symbol letter g"], ["🇬🇪", "regional indicator symbol letter g"], ["🇩🇪", "regional indicator symbol letter d"], ["🇬🇭", "regional indicator symbol letter g"], ["🇬🇮", "regional indicator symbol letter g"], ["🇬🇷", "regional indicator symbol letter g"], ["🇬🇱", "regional indicator symbol letter g"], ["🇬🇩", "regional indicator symbol letter g"], ["🇬🇵", "regional indicator symbol letter g"], ["🇬🇺", "regional indicator symbol letter g"], ["🇬🇹", "regional indicator symbol letter g"], ["🇬🇬", "regional indicator symbol letter g"], ["🇬🇳", "regional indicator symbol letter g"], ["🇬🇼", "regional indicator symbol letter g"], ["🇬🇾", "regional indicator symbol letter g"], ["🇭🇹", "regional indicator symbol letter h"], ["🇭🇲", "regional indicator symbol letter h"], ["🇻🇦", "regional indicator symbol letter v"], ["🇭🇳", "regional indicator symbol letter h"], ["🇭🇰", "regional indicator symbol letter h"], ["🇭🇺", "regional indicator symbol letter h"], ["🇮🇸", "regional indicator symbol letter i"], ["🇮🇳", "regional indicator symbol letter i"], ["🇮🇩", "regional indicator symbol letter i"], ["🇮🇷", "regional indicator symbol letter i"], ["🇮🇶", "regional indicator symbol letter i"], ["🇮🇪", "regional indicator symbol letter i"], ["🇮🇲", "regional indicator symbol letter i"], ["🇮🇱", "regional indicator symbol letter i"], ["🇮🇹", "regional indicator symbol letter i"], ["🇯🇲", "regional indicator symbol letter j"], ["🇯🇵", "regional indicator symbol letter j"], ["🇯🇪", "regional indicator symbol letter j"], ["🇯🇴", "regional indicator symbol letter j"], ["🇰🇿", "regional indicator symbol letter k"], ["🇰🇪", "regional indicator symbol letter k"], ["🇰🇮", "regional indicator symbol letter k"], ["🇰🇵", "regional indicator symbol letter k"], ["🇰🇷", "regional indicator symbol letter k"], ["🇰🇼", "regional indicator symbol letter k"], ["🇰🇬", "regional indicator symbol letter k"], ["🇱🇦", "regional indicator symbol letter l"], ["🇱🇻", "regional indicator symbol letter l"], ["🇱🇧", "regional indicator symbol letter l"], ["🇱🇸", "regional indicator symbol letter l"], ["🇱🇷", "regional indicator symbol letter l"], ["🇱🇾", "regional indicator symbol letter l"], ["🇱🇮", "regional indicator symbol letter l"], ["🇱🇹", "regional indicator symbol letter l"], ["🇱🇺", "regional indicator symbol letter l"], ["🇲🇴", "regional indicator symbol letter m"], ["🇲🇬", "regional indicator symbol letter m"], ["🇲🇼", "regional indicator symbol letter m"], ["🇲🇾", "regional indicator symbol letter m"], ["🇲🇻", "regional indicator symbol letter m"], ["🇲🇱", "regional indicator symbol letter m"], ["🇲🇹", "regional indicator symbol letter m"], ["🇲🇭", "regional indicator symbol letter m"], ["🇲🇶", "regional indicator symbol letter m"], ["🇲🇷", "regional indicator symbol letter m"], ["🇲🇺", "regional indicator symbol letter m"], ["🇾🇹", "regional indicator symbol letter y"], ["🇲🇽", "regional indicator symbol letter m"], ["🇫🇲", "regional indicator symbol letter f"], ["🇲🇩", "regional indicator symbol letter m"], ["🇲🇨", "regional indicator symbol letter m"], ["🇲🇳", "regional indicator symbol letter m"], ["🇲🇪", "regional indicator symbol letter m"], ["🇲🇸", "regional indicator symbol letter m"], ["🇲🇦", "regional indicator symbol letter m"], ["🇲🇿", "regional indicator symbol letter m"], ["🇲🇲", "regional indicator symbol letter m"], ["🇳🇦", "regional indicator symbol letter n"], ["🇳🇷", "regional indicator symbol letter n"], ["🇳🇵", "regional indicator symbol letter n"], ["🇳🇱", "regional indicator symbol letter n"], ["🇳🇨", "regional indicator symbol letter n"], ["🇳🇿", "regional indicator symbol letter n"], ["🇳🇮", "regional indicator symbol letter n"], ["🇳🇪", "regional indicator symbol letter n"], ["🇳🇬", "regional indicator symbol letter n"], ["🇳🇺", "regional indicator symbol letter n"], ["🇳🇫", "regional indicator symbol letter n"], ["🇲🇵", "regional indicator symbol letter m"], ["🇳🇴", "regional indicator symbol letter n"], ["🇴🇲", "regional indicator symbol letter o"], ["🇵🇰", "regional indicator symbol letter p"], ["🇵🇼", "regional indicator symbol letter p"], ["🇵🇸", "regional indicator symbol letter p"], ["🇵🇦", "regional indicator symbol letter p"], ["🇵🇬", "regional indicator symbol letter p"], ["🇵🇾", "regional indicator symbol letter p"], ["🇵🇪", "regional indicator symbol letter p"], ["🇵🇭", "regional indicator symbol letter p"], ["🇵🇳", "regional indicator symbol letter p"], ["🇵🇱", "regional indicator symbol letter p"], ["🇵🇹", "regional indicator symbol letter p"], ["🇵🇷", "regional indicator symbol letter p"], ["🇶🇦", "regional indicator symbol letter q"], ["🇷🇪", "regional indicator symbol letter r"], ["🇷🇴", "regional indicator symbol letter r"], ["🇷🇺", "regional indicator symbol letter r"], ["🇷🇼", "regional indicator symbol letter r"], ["🇧🇱", "regional indicator symbol letter b"], ["🇸🇭", "regional indicator symbol letter s"], ["🇰🇳", "regional indicator symbol letter k"], ["🇱🇨", "regional indicator symbol letter l"], ["🇲🇫", "regional indicator symbol letter m"], ["🇵🇲", "regional indicator symbol letter p"], ["🇻🇨", "regional indicator symbol letter v"], ["🇼🇸", "regional indicator symbol letter w"], ["🇸🇲", "regional indicator symbol letter s"], ["🇸🇹", "regional indicator symbol letter s"], ["🇸🇦", "regional indicator symbol letter s"], ["🇸🇳", "regional indicator symbol letter s"], ["🇷🇸", "regional indicator symbol letter r"], ["🇸🇨", "regional indicator symbol letter s"], ["🇸🇱", "regional indicator symbol letter s"], ["🇸🇬", "regional indicator symbol letter s"], ["🇸🇽", "regional indicator symbol letter s"], ["🇸🇰", "regional indicator symbol letter s"], ["🇸🇮", "regional indicator symbol letter s"], ["🇸🇧", "regional indicator symbol letter s"], ["🇸🇴", "regional indicator symbol letter s"], ["🇿🇦", "regional indicator symbol letter z"], ["🇬🇸", "regional indicator symbol letter g"], ["🇸🇸", "regional indicator symbol letter s"], ["🇪🇸", "regional indicator symbol letter e"], ["🇱🇰", "regional indicator symbol letter l"], ["🇸🇩", "regional indicator symbol letter s"], ["🇸🇷", "regional indicator symbol letter s"], ["🇸🇯", "regional indicator symbol letter s"], ["🇸🇿", "regional indicator symbol letter s"], ["🇸🇪", "regional indicator symbol letter s"], ["🇨🇭", "regional indicator symbol letter c"], ["🇸🇾", "regional indicator symbol letter s"], ["🇹🇼", "regional indicator symbol letter t"], ["🇹🇯", "regional indicator symbol letter t"], ["🇹🇿", "regional indicator symbol letter t"], ["🇹🇭", "regional indicator symbol letter t"], ["🇹🇱", "regional indicator symbol letter t"], ["🇹🇬", "regional indicator symbol letter t"], ["🇹🇰", "regional indicator symbol letter t"], ["🇹🇴", "regional indicator symbol letter t"], ["🇹🇹", "regional indicator symbol letter t"], ["🇹🇳", "regional indicator symbol letter t"], ["🇹🇷", "regional indicator symbol letter t"], ["🇹🇲", "regional indicator symbol letter t"], ["🇹🇨", "regional indicator symbol letter t"], ["🇹🇻", "regional indicator symbol letter t"], ["🇺🇬", "regional indicator symbol letter u"], ["🇺🇦", "regional indicator symbol letter u"], ["🇦🇪", "regional indicator symbol letter a"], ["🇬🇧", "regional indicator symbol letter g"], ["🇺🇸", "regional indicator symbol letter u"], ["🇺🇲", "regional indicator symbol letter u"], ["🇺🇾", "regional indicator symbol letter u"], ["🇺🇿", "regional indicator symbol letter u"], ["🇻🇺", "regional indicator symbol letter v"], ["🇻🇪", "regional indicator symbol letter v"], ["🇻🇳", "regional indicator symbol letter v"], ["🇻🇬", "regional indicator symbol letter v"], ["🇻🇮", "regional indicator symbol letter v"], ["🇼🇫", "regional indicator symbol letter w"], ["🇪🇭", "regional indicator symbol letter e"], ["🇾🇪", "regional indicator symbol letter y"], ["🇿🇲", "regional indicator symbol letter z"], ["🇿🇼", "regional indicator symbol letter z"], ["🏁", "chequered flag"], ["🚩", "triangular flag on post"], ["🎌", "crossed flags"], ["🏴", "waving black flag"], ["🏳️", "waving white flag"], ["🏳️‍🌈", "waving white flag"], ["🏳️‍⚧️", "waving white flag"], ["🏴‍☠️", "waving black flag"]]}];
  const TONES=['','\u{1F3FB}','\u{1F3FC}','\u{1F3FD}','\u{1F3FE}','\u{1F3FF}'];
  let tone=''; try{tone=localStorage.getItem('haroon-emoji-tone')||''}catch(e){}
  let tab='emoji', query='';
  const panel=document.createElement('div'); panel.id='v104-panel';
  panel.innerHTML='<div class="grab"></div>'
    +'<div class="tabs"><button type="button" data-tab="emoji" class="on">Emoji</button>'
    +'<button type="button" data-tab="stickers">Stickers</button>'
    +'<div class="tones"></div></div>'
    +'<input id="v104-search" placeholder="Search emoji" autocomplete="off">'
    +'<div id="v104-body"></div><div id="v104-cats"></div>';
  document.body.appendChild(panel);
  const body=panel.querySelector('#v104-body'), catsEl=panel.querySelector('#v104-cats'),
        search=panel.querySelector('#v104-search'), tonesEl=panel.querySelector('.tones');
  function recent(){try{return JSON.parse(localStorage.getItem('haroon-emoji-recent')||'[]')}catch(e){return[]}}
  function saveRecent(e){let r=recent().filter(x=>x!==e);r.unshift(e);r=r.slice(0,32);
    try{localStorage.setItem('haroon-emoji-recent',JSON.stringify(r))}catch(_){}}
  function applyTone(e,skin){
    if(!tone||!skin) return e;
    /* insert modifier after first code point (skip ZWJ sequences' base only) */
    const cp=[...e]; if(cp.length>1&&cp[1]==='\uFE0F') cp.splice(1,1);
    cp.splice(1,0,tone); return cp.join('');
  }
  function insert(e){
    const inp=document.getElementById('msginput'); if(!inp)return;
    const s=(inp.selectionStart==null?inp.value.length:inp.selectionStart);
    const en=(inp.selectionEnd==null?s:inp.selectionEnd);
    inp.value=inp.value.slice(0,s)+e+inp.value.slice(en);
    inp.focus(); const p=s+e.length; try{inp.setSelectionRange(p,p)}catch(_){}
    if(window.composerInput)composerInput(); saveRecent(e);
  }
  async function sendSticker(e){
    saveRecent(e); panel.classList.remove('open');
    try{ if(typeof sendRealMessage==='function'&&me&&currentChatId){await sendRealMessage(e);return;} }catch(_){}
    insert(e);
  }
  function grid(items,skin){
    const g=document.createElement('div'); g.className='grid';
    items.forEach(it=>{const e=typeof it==='string'?it:it[0];
      const shown=applyTone(e,skin);
      const b=document.createElement('button'); b.type='button'; b.textContent=shown;
      b.title=(it[1]||''); b.onclick=()=>insert(shown); g.appendChild(b);});
    return g;
  }
  function render(){
    panel.querySelectorAll('.tabs button[data-tab]').forEach(b=>b.classList.toggle('on',b.dataset.tab===tab));
    body.innerHTML='';
    if(tab==='stickers'){
      const picks=['😂','❤️','🌹','👍','🙏','🔥','😍','🥳','😭','🤣','👏','💯','🎉','😎','🥰','🤲','⭐','✅','💪','🫶'];
      const g=document.createElement('div'); g.className='stickers';
      picks.forEach(e=>{const b=document.createElement('button');b.type='button';b.textContent=e;
        b.onclick=()=>sendSticker(e);g.appendChild(b);});
      body.appendChild(g); catsEl.style.display='none'; return;
    }
    catsEl.style.display='flex';
    const q=query.trim().toLowerCase();
    if(q){
      const hits=[];
      CATS.forEach(c=>c.items.forEach(it=>{if(it[1].includes(q))hits.push([it[0],it[1],c.skin]);}));
      if(!hits.length){body.innerHTML='<div id="v104-none">No emoji found</div>';return;}
      const h=document.createElement('h4');h.textContent='Results';body.appendChild(h);
      const g=document.createElement('div');g.className='grid';
      hits.slice(0,240).forEach(it=>{const shown=applyTone(it[0],it[2]);
        const b=document.createElement('button');b.type='button';b.textContent=shown;b.title=it[1];
        b.onclick=()=>insert(shown);g.appendChild(b);});
      body.appendChild(g); return;
    }
    const r=recent();
    if(r.length){const h=document.createElement('h4');h.textContent='Recent';h.id='v104-sec-recent';
      body.appendChild(h); body.appendChild(grid(r,false));}
    CATS.forEach((c,i)=>{
      const h=document.createElement('h4');h.textContent=c.label;h.id='v104-sec-'+i;
      body.appendChild(h); body.appendChild(grid(c.items,c.skin));
    });
  }
  /* category bar: recent + all categories, tap = scroll to section */
  const catBtns=[];
  function addCat(icon,secId,label){
    const b=document.createElement('button');b.type='button';b.textContent=icon;b.title=label;
    b.onclick=()=>{tab='emoji';query='';search.value='';render();
      const t=document.getElementById(secId); if(t)body.scrollTop=t.offsetTop-body.offsetTop-4;
      catBtns.forEach(x=>x.classList.toggle('on',x===b));};
    catsEl.appendChild(b);catBtns.push(b);return b;
  }
  addCat('🕘','v104-sec-recent','Recent');
  CATS.forEach((c,i)=>addCat(c.icon,'v104-sec-'+i,c.label));
  if(catBtns[1])catBtns[1].classList.add('on');
  /* skin tones */
  TONES.forEach(t=>{const b=document.createElement('button');b.type='button';
    b.textContent='✋'+t; b.title='Skin tone';
    if(t===tone)b.classList.add('on');
    b.onclick=()=>{tone=t;try{localStorage.setItem('haroon-emoji-tone',t)}catch(_){}
      tonesEl.querySelectorAll('button').forEach(x=>x.classList.toggle('on',x===b));render();};
    tonesEl.appendChild(b);});
  panel.querySelectorAll('.tabs button[data-tab]').forEach(b=>{
    b.onclick=()=>{tab=b.dataset.tab;render();};});
  search.addEventListener('input',()=>{query=search.value;tab='emoji';render();});
  window.insertEmoji=function(){
    panel.classList.toggle('open');
    if(panel.classList.contains('open')){render();body.scrollTop=0;}
  };
  document.addEventListener('click',e=>{
    if(panel.classList.contains('open')&&!panel.contains(e.target)&&!e.target.closest('.composer'))
      panel.classList.remove('open');});
  /* attach sheet: add Video + File like Telegram */
  const sheet=document.getElementById('sheet-attach');
  if(sheet&&!sheet.dataset.v104){sheet.dataset.v104='1';
    const gridEl=sheet.querySelector('.attachgrid');
    if(gridEl){
      const mk=(label,icon,color,kind)=>{const b=document.createElement('button');
        b.innerHTML='<div class="circle" style="background:'+color+'">'+icon+'</div>'+label;
        b.onclick=()=>window.attachAction(kind);gridEl.appendChild(b);};
      mk('Video','🎥','#e53935','Video'); mk('File','📁','#5e35b1','File');
    }
  }
  const prevAttach=window.attachAction;
  window.attachAction=function(kind){
    if(kind==='Sticker'){if(window.closeSheets)closeSheets();tab='stickers';
      panel.classList.add('open');render();return;}
    if((kind==='Video'||kind==='File')&&typeof configured!=='undefined'&&configured&&me&&currentChatId){
      if(window.closeSheets)closeSheets();
      const input=document.createElement('input');input.type='file';
      input.accept=kind==='Video'?'video/*':'*/*';
      input.onchange=async()=>{const f=input.files&&input.files[0];if(!f)return;
        toast('Sending '+f.name+'…');
        try{const url=await uploadOrDataUri(f,'chatPhotos/'+currentChatId+'/'+me.uid+'/'+Date.now()+'-'+f.name.replace(/[^\w.-]/g,'_'));
          await sendRealMessage('📄 '+f.name,url);}
        catch(e){toast('File not sent — check your internet and try again');}};
      input.click();return;
    }
    if(prevAttach)return prevAttach(kind);
  };
  window.__v104={cats:CATS.length,total:CATS.reduce((a,c)=>a+c.items.length,0)};
})();

/* v105 (owner Dec 30, 2026 + reference screenshot): Telegram exact —
   green patterned chat background, white pill header (back circle /
   avatar+name+last seen pill / call+dots pill), white bubbles left,
   light-green right, voice bubble green play circle + waveform +
   duration, composer white pill (emoji left, Message, paperclip
   right inside), separate round blue mic morphing to send plane,
   press-hold recording: waveform, timer, slide-to-cancel, lock.
   Beautiful SVG icons, no emoji icons. Services untouched. */
(function v105(){
  const MIC='<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 15.2a3.4 3.4 0 0 0 3.4-3.4V6.1a3.4 3.4 0 1 0-6.8 0v5.7A3.4 3.4 0 0 0 12 15.2z"/><path d="M18.6 11.4a.9.9 0 0 0-1.8 0 4.8 4.8 0 0 1-9.6 0 .9.9 0 1 0-1.8 0 6.6 6.6 0 0 0 5.7 6.55v2.15H8.4a.9.9 0 1 0 0 1.8h7.2a.9.9 0 1 0 0-1.8h-2.7v-2.15a6.6 6.6 0 0 0 5.7-6.55z"/></svg>';
  const SEND='<svg viewBox="0 0 24 24" fill="currentColor"><path d="M21.9 3.3c.3-1-.7-1.9-1.7-1.5L2.6 9.1c-1 .4-1 1.9.1 2.2l4.4 1.4 1.7 5.3c.3.9 1.5 1.1 2.1.4l2.4-2.6 4.9 3.6c.8.6 2 .2 2.2-.8l1.5-15.3zM8.4 11.9l9.7-6.1-8.2 7.4-.6 2.9-.9-4.2z"/></svg>';
  const CAM='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h1.7l1.6-2.2a1 1 0 0 1 .8-.4h4.8a1 1 0 0 1 .8.4L16.8 7h1.7A1.5 1.5 0 0 1 20 8.5v8A1.5 1.5 0 0 1 18.5 18h-13A1.5 1.5 0 0 1 4 16.5v-8z"/><circle cx="12" cy="12.6" r="3.4"/></svg>';
  const PHONE='<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6.6 3.2c.5-.5 1.3-.5 1.8 0l1.9 2c.5.5.5 1.2.1 1.7L9.1 8.5a12.6 12.6 0 0 0 6.4 6.4l1.6-1.3c.5-.4 1.2-.4 1.7.1l2 1.9c.5.5.5 1.3 0 1.8l-1.2 1.2c-.6.6-1.5.9-2.3.6C11.6 17.3 6.7 12.4 4.8 6.7c-.3-.8 0-1.7.6-2.3l1.2-1.2z"/></svg>';
  const VIDEO='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="12" height="10" rx="2.5"/><path d="M15 10.6l5.2-3.1c.5-.3 1.3 0 1.3.7v7.6c0 .7-.8 1-1.3.7L15 13.4"/></svg>';
  const DOTS='<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="12" cy="19" r="1.9"/></svg>';
  const BACK='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12H5.5M11 5.5L4.5 12l6.5 6.5"/></svg>';
  const LOCK='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="5.5" y="10.5" width="13" height="9.5" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/><circle cx="12" cy="15.2" r="1.4" fill="currentColor" stroke="none"/></svg>';
  const TRASH='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6h15M9.5 6V4.8A.8.8 0 0 1 10.3 4h3.4a.8.8 0 0 1 .8.8V6M6.5 6l.8 13a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-13M10 10.5v6M14 10.5v6"/></svg>';
  const doodle="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='220' height='220' viewBox='0 0 220 220'%3E%3Cg fill='none' stroke='%234a6b3f' stroke-opacity='0.16' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='30' cy='34' r='13'/%3E%3Cpath d='M24 32h.1M36 32h.1M25 39c2 2.4 8 2.4 10 0'/%3E%3Cpath d='M86 22l3.2 7 7.4.8-5.5 5 1.5 7.3L86 38.5l-6.6 3.6 1.5-7.3-5.5-5 7.4-.8z'/%3E%3Cpath d='M150 30c3-6 13-6 15 1 1.6 6-4 10-7.5 14C154 41 148 37 150 30z'/%3E%3Cpath d='M196 70c-8 2-12 10-10 18M186 88c8-2 12-10 10-18'/%3E%3Cpath d='M40 96c7-8 20-6 24 3-7 8-20 6-24-3zM52 99c4-3 8-4 12 0'/%3E%3Cpath d='M112 92v22M112 92c4-3 9-3 13 0M99 114a6 5 0 1 0 .1 0M125 114a6 5 0 1 0 .1 0'/%3E%3Crect x='158' y='104' width='26' height='20' rx='4'/%3E%3Cpath d='M171 104v20M158 112h26'/%3E%3Cpath d='M28 156l16-18 16 18zM44 150v14'/%3E%3Ccircle cx='104' cy='162' r='14'/%3E%3Cpath d='M96 158c3 5 13 5 16 0M98 152h.1M110 152h.1'/%3E%3Cpath d='M158 150c10 0 16 7 16 16 0 4-2 8-5 10l2 8-9-5c-6 1-13-2-16-8'/%3E%3Cpath d='M66 196c6-7 18-7 24 0-6 7-18 7-24 0z'/%3E%3C/g%3E%3C/svg%3E";
  const st=document.createElement('style'); st.id='v105-style';
  st.textContent=`
  #screen-conv{background:linear-gradient(165deg,#c4dfa4 0%,#a8d29b 34%,#8fc79f 68%,#7fbfae 100%) !important}
  #chatbg{background-color:transparent !important;background-image:url("${doodle}") !important;background-size:220px 220px !important;padding:10px 10px 14px !important}
  #screen-conv .convhead{background:transparent !important;box-shadow:none !important;padding:10px 10px 6px !important;gap:8px !important;align-items:center}
  #screen-conv .convhead .v105-back{width:52px !important;height:52px !important;flex:none;background:rgba(255,255,255,.94) !important;border-radius:50% !important;box-shadow:0 2px 10px rgba(60,90,50,.22);color:#1c2b33 !important;display:flex;align-items:center;justify-content:center;padding:0}
  #screen-conv .convhead .v105-back svg{width:26px;height:26px}
  #screen-conv .v105-pill{flex:1;min-width:0;display:flex;align-items:center;gap:10px;background:rgba(255,255,255,.94);border-radius:999px;padding:6px 16px 6px 6px;box-shadow:0 2px 10px rgba(60,90,50,.20);cursor:pointer}
  #screen-conv .v105-pill .ava{width:42px !important;height:42px !important;flex:none;font-size:16px}
  #screen-conv .v105-pill .name{font-size:17px !important;font-weight:700;color:#16232b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #screen-conv .v105-pill .st{font-size:13px !important;color:#7d8b93 !important;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #screen-conv .v105-actions{flex:none;display:flex;align-items:center;gap:2px;background:rgba(255,255,255,.94);border-radius:999px;padding:6px 8px;box-shadow:0 2px 10px rgba(60,90,50,.20)}
  #screen-conv .v105-actions .iconbtn{width:42px !important;height:42px !important;background:transparent !important;color:#1c2b33 !important;display:flex;align-items:center;justify-content:center;padding:0;border-radius:50%}
  #screen-conv .v105-actions .iconbtn:active{background:rgba(51,144,236,.14) !important}
  #screen-conv .v105-actions svg{width:25px;height:25px}
  #chatbg .bubble{border-radius:18px !important;box-shadow:0 1px 3px rgba(60,90,50,.20) !important;padding:8px 12px 6px !important;font-size:16px !important;max-width:82% !important}
  #chatbg .bubble.in{background:#fff !important;border-bottom-left-radius:6px !important}
  #chatbg .bubble.out{background:#effdde !important;border-bottom-right-radius:6px !important}
  #chatbg .bubble .time{color:#7fae72 !important;font-size:12px !important}
  #chatbg .bubble.in .time{color:#a3adb3 !important}
  #chatbg .bubble .ticks{color:#5aa469 !important}
  #chatbg .vplayer{min-width:250px;gap:11px;padding:2px 0}
  #chatbg .vplay{flex:0 0 50px !important;width:50px !important;height:50px !important;border-radius:50% !important;background:#66bb3a !important;color:#fff !important;font-size:19px !important;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(102,187,58,.45)}
  #chatbg .bubble.in .vplay{background:#66bb3a !important}
  #chatbg .vwave{height:30px;gap:2.5px}
  #chatbg .vwave i{background:rgba(102,187,58,.35) !important;width:3px;flex-basis:3px}
  #chatbg .vwave i.on{background:#66bb3a !important}
  #chatbg .vmeta{font-size:12.5px;color:#6d9c5f}
  #chatbg .vavatar{display:none !important}
  #chatbg .vspeed{background:rgba(102,187,58,.18);color:#4c7a3d;border-radius:8px;padding:2px 8px}
  #composer{background:transparent !important;padding:6px 10px calc(10px + env(safe-area-inset-bottom)) !important;gap:8px !important;align-items:center !important}
  #composer .box{background:rgba(255,255,255,.97) !important;border-radius:999px !important;box-shadow:0 2px 12px rgba(60,90,50,.25) !important;border:0 !important;padding:4px 8px !important;align-items:center}
  #composer .iconbtn{width:42px !important;height:42px !important;min-width:42px;background:transparent !important;color:#8a9aa5 !important;border-radius:50%;display:flex;align-items:center;justify-content:center;padding:0;transition:color .15s,transform .15s}
  #composer .iconbtn:active{color:#3390ec !important;transform:scale(.9)}
  #composer .iconbtn svg{width:27px;height:27px}
  #composer #msginput{font-size:17px !important;padding:10px 4px !important;color:#16232b}
  #composer #msginput::placeholder{color:#9aa7ae}
  #composer .sendbtn{width:52px !important;height:52px !important;flex:none;border-radius:50% !important;background:linear-gradient(145deg,#37a5f5,#1f8ef0) !important;color:#fff !important;box-shadow:0 4px 16px rgba(31,142,240,.5) !important;display:flex;align-items:center;justify-content:center;padding:0;touch-action:none;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;transition:transform .18s cubic-bezier(.34,1.56,.64,1),box-shadow .18s}
  #composer .sendbtn svg{width:27px;height:27px;pointer-events:none}
  #composer .sendbtn.has-text svg{margin-left:3px}
  #composer .sendbtn.recording{transform:scale(1.45);box-shadow:0 0 0 10px rgba(51,144,236,.22),0 8px 26px rgba(31,142,240,.6) !important}
  #recbar{display:none !important}
  #v105-rec{position:fixed;left:10px;right:78px;bottom:calc(10px + env(safe-area-inset-bottom));z-index:9999;background:rgba(255,255,255,.98);border-radius:999px;box-shadow:0 4px 20px rgba(60,90,50,.35);display:none;align-items:center;gap:10px;padding:8px 16px;min-height:52px;box-sizing:border-box}
  #v105-rec.open{display:flex}
  #v105-rec .dot{width:11px;height:11px;flex:none;border-radius:50%;background:#e53935;animation:recblink 1s infinite}
  #v105-rec .time{font-size:16px;font-weight:600;color:#16232b;min-width:38px;font-variant-numeric:tabular-nums}
  #v105-rec .wave{flex:1;display:flex;align-items:center;gap:2.5px;height:30px;overflow:hidden}
  #v105-rec .wave i{flex:0 0 3px;width:3px;border-radius:2px;background:#66bb3a;min-height:4px}
  #v105-rec .slide{flex:none;display:flex;align-items:center;gap:3px;color:#8a9aa5;font-size:14.5px;animation:v105slide 1.4s ease-in-out infinite}
  @keyframes v105slide{50%{transform:translateX(-7px)}}
  #v105-rec .trash{flex:none;border:0;background:transparent;color:#e53935;width:40px;height:40px;display:none;align-items:center;justify-content:center;cursor:pointer;padding:0}
  #v105-rec .trash svg{width:25px;height:25px}
  #v105-rec.locked .slide{display:none}
  #v105-rec.locked .trash{display:flex}
  #v105-lock{position:fixed;right:14px;bottom:calc(84px + env(safe-area-inset-bottom));z-index:9999;width:44px;height:64px;background:rgba(255,255,255,.98);border-radius:999px;box-shadow:0 4px 18px rgba(60,90,50,.35);display:none;flex-direction:column;align-items:center;justify-content:center;gap:2px;color:#8a9aa5;transition:transform .15s,color .15s}
  #v105-lock.open{display:flex}
  #v105-lock svg{width:23px;height:23px}
  #v105-lock .chev{font-size:15px;line-height:1;animation:v105up2 1.2s ease-in-out infinite}
  @keyframes v105up2{50%{transform:translateY(-4px)}}
  #v105-lock.near{color:#3390ec;transform:scale(1.14)}
  #sheet-attach .attachgrid .circle svg{width:28px;height:28px}
  `;
  document.head.appendChild(st);

  /* header pills + SVG icons (reference exact) */
  function header(){
    const head=document.querySelector('#screen-conv .convhead');
    if(!head||head.dataset.v105) return; head.dataset.v105='1';
    const btns=Array.from(head.querySelectorAll('button.iconbtn'));
    const back=btns[0];
    if(back){ back.classList.add('v105-back'); back.innerHTML=BACK; back.setAttribute('aria-label','Back'); }
    const ava=document.getElementById('conv-ava');
    const nameBox=ava?ava.nextElementSibling:null;
    if(ava&&nameBox){
      const pill=document.createElement('div'); pill.className='v105-pill';
      head.insertBefore(pill,ava); pill.appendChild(ava); pill.appendChild(nameBox);
      pill.onclick=()=>{ if(window.__v98contactInfo) __v98contactInfo(); };
    }
    const actions=document.createElement('div'); actions.className='v105-actions';
    btns.slice(1).forEach(b=>{
      const t=(b.title||'')+' '+b.textContent;
      if(/Video|📹/.test(t)){ b.innerHTML=VIDEO; b.setAttribute('aria-label','Video call'); actions.appendChild(b); }
      else if(/Voice|📞/.test(t)){ b.innerHTML=PHONE; b.setAttribute('aria-label','Voice call'); actions.appendChild(b); }
      else if(/⋮/.test(t)){ b.innerHTML=DOTS; b.setAttribute('aria-label','More'); actions.appendChild(b); }
      else b.remove();
    });
    /* call + dots last, video first inside the pill */
    head.appendChild(actions);
  }
  /* attach sheet camera: beautiful SVG instead of emoji */
  function attachCam(){
    document.querySelectorAll('#sheet-attach .attachgrid button').forEach(b=>{
      if(/Camera/.test(b.textContent)&&!b.dataset.v105){
        b.dataset.v105='1';
        const c=b.querySelector('.circle'); if(c) c.innerHTML=CAM;
      }
    });
  }
  header(); attachCam();
  new MutationObserver(()=>{ header(); attachCam(); })
    .observe(document.getElementById('screen-conv')||document.body,{childList:true,subtree:true});

  /* mic <-> send morph */
  const inp=document.getElementById('msginput'), btn=document.getElementById('sendbtn');
  window.__v105Morph=function(){
    if(!inp||!btn) return;
    const has=!!inp.value.trim();
    if(btn.classList.contains('has-text')!==has||!btn.querySelector('svg')){
      btn.classList.toggle('has-text',has);
      btn.innerHTML=has?SEND:MIC;
      btn.setAttribute('aria-label',has?'Send message':'Voice message — hold to record');
    }
  };
  if(inp) inp.addEventListener('input',window.__v105Morph);
  window.__v105Morph();

  /* recording UI */
  const rec=document.createElement('div'); rec.id='v105-rec';
  rec.innerHTML='<span class="dot"></span><span class="time">0:00</span><div class="wave"></div>'
    +'<span class="slide">‹ Slide to cancel</span>'
    +'<button type="button" class="trash" aria-label="Delete voice message">'+TRASH+'</button>';
  document.body.appendChild(rec);
  const lock=document.createElement('div'); lock.id='v105-lock';
  lock.innerHTML='<span class="chev">⌃</span>'+LOCK;
  document.body.appendChild(lock);
  const waveEl=rec.querySelector('.wave'), timeEl=rec.querySelector('.time');
  const bars=[]; for(let i=0;i<26;i++){ const b=document.createElement('i'); b.style.height='5px'; waveEl.appendChild(b); bars.push(b); }

  let holding=false, locked=false, startX=0, startY=0, startedAt=0, analyser=null, audioCtx=null, waveTimer=null, recTimer=null, suppressClick=false;
  function setWave(level){
    bars.shift(); const b=document.createElement('i');
    b.style.height=Math.max(4,Math.min(28,4+level*30))+'px';
    waveEl.appendChild(b); bars.push(b);
  }
  function showRec(on){
    rec.classList.toggle('open',on);
    lock.classList.toggle('open',on&&!locked);
    rec.classList.toggle('locked',locked);
    if(btn) btn.classList.toggle('recording',on&&!locked);
    if(on){ timeEl.textContent='0:00'; bars.forEach(b=>b.style.height='5px'); }
  }
  async function startRec(){
    if(voiceRecorder&&voiceRecorder.state==='recording') return true;
    if(!configured||!me){ toast('Sign in first to send a voice message'); return false; }
    if(!currentChatId){
      await ensureFirebase(); await resolveHaroonUid();
      if(HAROON_UID&&me.uid!==HAROON_UID) await openRealChat(HAROON_UID,'');
      else { toast('Open a chat first'); return false; }
    }
    try{ voiceStream=await navigator.mediaDevices.getUserMedia({audio:CALL_AUDIO}); }
    catch(e){ toast('Allow microphone to record'); return false; }
    voiceChunks=[]; voiceCancelled=false;
    const mime=['audio/mp4','audio/aac','audio/webm;codecs=opus','audio/webm']
      .find(t=>window.MediaRecorder&&MediaRecorder.isTypeSupported&&MediaRecorder.isTypeSupported(t));
    voiceRecorder=new MediaRecorder(voiceStream,mime?{mimeType:mime,audioBitsPerSecond:96000}:{audioBitsPerSecond:96000});
    voiceRecorder.ondataavailable=e=>{ if(e.data.size) voiceChunks.push(e.data); };
    voiceRecorder.onstop=async()=>{
      clearInterval(recTimer); clearInterval(waveTimer);
      if(audioCtx){ try{audioCtx.close();}catch(e){} audioCtx=null; analyser=null; }
      locked=false; holding=false; showRec(false); window.__v105Morph();
      if(voiceStream) voiceStream.getTracks().forEach(t=>t.stop());
      if(voiceCancelled){ toast('Voice cancelled'); return; }
      const blob=new Blob(voiceChunks,{type:voiceRecorder.mimeType||'audio/webm'});
      if(blob.size<800){ toast('Hold the mic to record a voice message'); return; }
      const ext=blob.type.includes('mp4')?'m4a':'webm';
      const file=new File([blob],'voice-'+Date.now()+'.'+ext,{type:blob.type});
      toast('Sending voice message…');
      try{
        const url=await uploadOrDataUri(file,'chatPhotos/'+currentChatId+'/'+me.uid+'/'+file.name);
        await sendRealMessage('🎤 Voice message',url);
      }catch(e){ toast('Voice not sent: '+(e.code||e.message||'storage')); }
    };
    voiceRecorder.start();
    startedAt=Date.now(); showRec(true);
    if(navigator.vibrate) navigator.vibrate(35);
    recTimer=setInterval(()=>{
      const s=(Date.now()-startedAt)/1000;
      timeEl.textContent=fmtDur(s);
      if(s>=60) stopRec(false);
    },200);
    try{
      audioCtx=new (window.AudioContext||window.webkitAudioContext)();
      const src=audioCtx.createMediaStreamSource(voiceStream);
      analyser=audioCtx.createAnalyser(); analyser.fftSize=256; src.connect(analyser);
      const data=new Uint8Array(analyser.frequencyBinCount);
      waveTimer=setInterval(()=>{
        analyser.getByteTimeDomainData(data);
        let peak=0; for(let i=0;i<data.length;i++) peak=Math.max(peak,Math.abs(data[i]-128));
        setWave(peak/128);
      },90);
    }catch(e){ waveTimer=setInterval(()=>setWave(.25+Math.random()*.5),120); }
    return true;
  }
  function stopRec(cancel){
    voiceCancelled=!!cancel;
    if(voiceRecorder&&voiceRecorder.state==='recording') voiceRecorder.stop();
    else { locked=false; holding=false; showRec(false); }
  }
  rec.querySelector('.trash').onclick=()=>stopRec(true);

  if(btn){
    btn.onclick=null; btn.removeAttribute('onclick');
    btn.addEventListener('contextmenu',e=>e.preventDefault());
    btn.addEventListener('pointerdown',async e=>{
      if(inp&&inp.value.trim()) return; /* text: click sends */
      e.preventDefault();
      if(locked) return;
      holding=true; startX=e.clientX; startY=e.clientY;
      try{ btn.setPointerCapture(e.pointerId); }catch(err){}
      const ok=await startRec();
      if(!ok){ holding=false; return; }
      if(!holding&&!locked) stopRec(true); /* released while mic was opening */
    });
    btn.addEventListener('pointermove',e=>{
      if(!holding||locked) return;
      const dx=e.clientX-startX, dy=e.clientY-startY;
      lock.classList.toggle('near',dy<-45);
      if(dx<-75){ holding=false; suppressClick=true; if(navigator.vibrate)navigator.vibrate(60); stopRec(true); }
      else if(dy<-75){
        locked=true; holding=false; suppressClick=true;
        showRec(true); if(navigator.vibrate)navigator.vibrate(45);
        toast('Recording locked — tap send when done');
      }
    });
    const release=e=>{
      if(locked) return;
      if(!holding) return;
      holding=false; suppressClick=true;
      const dur=Date.now()-startedAt;
      if(voiceRecorder&&voiceRecorder.state==='recording'){
        if(dur<600){ stopRec(true); toast('Hold the mic to record a voice message'); }
        else stopRec(false);
      }
    };
    btn.addEventListener('pointerup',release);
    btn.addEventListener('pointercancel',release);
    btn.addEventListener('click',e=>{
      if(suppressClick){ suppressClick=false; e.preventDefault(); return; }
      if(locked){ stopRec(false); return; }
      if(inp&&inp.value.trim()){ window.sendMsg(); window.__v105Morph(); }
    });
  }
  window.__v105={version:105};
})();

/* v105b (owner reference 2): emoji panel exact — top category icons
   clock/smile/cat/apple/ball/car/bulb + gear, Search pill, 9-column
   large grid, "Emoji & People" section, bottom floating pill
   Emoji/GIFs/Stickers + backspace circle. */
(function v105b(){
  const panel=document.getElementById('v104-panel'); if(!panel) return;
  const S=(p)=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'+p+'</svg>';
  const ICONS=[
    S('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>'), /* clock recent */
    S('<circle cx="12" cy="12" r="9"/><path d="M8.2 14.2c.9 1.3 2.2 2 3.8 2s2.9-.7 3.8-2"/><circle cx="9" cy="9.6" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="9.6" r="1" fill="currentColor" stroke="none"/>'), /* smile */
    S('<circle cx="12" cy="13.5" r="6.5"/><path d="M7 9.5L5.8 4.8 10 7M17 9.5l1.2-4.7L14 7"/><circle cx="9.6" cy="13" r=".9" fill="currentColor" stroke="none"/><circle cx="14.4" cy="13" r=".9" fill="currentColor" stroke="none"/><path d="M11 16c.6.5 1.4.5 2 0M4.5 14.5h3M16.5 14.5h3"/>'), /* cat */
    S('<path d="M12 7.5c1-2 3-3 5-2.7-.2 2-1.4 3.6-3.4 4.2M12 8c-1.2-1-3-1.4-4.6-.8C4.8 8.2 3.8 11.4 5 15c1 3.1 2.8 5.5 4.4 5.5 1 0 1.5-.4 2.6-.4s1.6.4 2.6.4c1.6 0 3.4-2.4 4.4-5.5 1.2-3.6.2-6.8-2.4-7.8C15 6.6 13.2 7 12 8z"/>'), /* apple */
    S('<circle cx="12" cy="12" r="9"/><path d="M5 5.5c3.5 3 3.5 10 0 13M19 5.5c-3.5 3-3.5 10 0 13"/>'), /* ball */
    S('<path d="M5 16l1.6-5.2A2 2 0 0 1 8.5 9.4h7a2 2 0 0 1 1.9 1.4L19 16M4 16h16v3.2h-2.4M4 19.2h2.4M7.5 19.2h9"/><circle cx="7.5" cy="19.4" r="1.7"/><circle cx="16.5" cy="19.4" r="1.7"/>'), /* car */
    S('<path d="M9.5 18.5h5M10.5 21h3M12 3.5a6 6 0 0 1 3.6 10.8c-.7.6-1.1 1.3-1.1 2.2h-5c0-.9-.4-1.6-1.1-2.2A6 6 0 0 1 12 3.5z"/>'), /* bulb */
    S('<path d="M12 3l2.2 5.3L20 9l-4.2 3.9 1.1 5.8L12 15.9l-4.9 2.8 1.1-5.8L4 9l5.8-.7z"/>'), /* symbols star */
    S('<path d="M5.5 21V4M5.5 4.5c4-2 7 2 12 0v8c-5 2-8-2-12 0"/>'), /* flag */
    S('<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19.5c.7-3 2.8-4.5 5.5-4.5s4.8 1.5 5.5 4.5M16 5.6a3.2 3.2 0 0 1 0 5.8M17.8 15.3c1.5.7 2.4 2 2.8 4.2"/>') /* people */
  ];
  const GEAR=S('<circle cx="12" cy="12" r="3.2"/><path d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3M6 6l2.1 2.1M15.9 15.9L18 18M18 6l-2.1 2.1M8.1 15.9L6 18"/>');
  const SEARCH=S('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l5 5"/>');
  const BACKSPACE=S('<path d="M9.5 5.5H20a1.5 1.5 0 0 1 1.5 1.5v10A1.5 1.5 0 0 1 20 18.5H9.5L3 12z"/><path d="M12.5 9.5l5 5M17.5 9.5l-5 5"/>');
  const KEYBOARD=S('<rect x="3" y="6.5" width="18" height="11" rx="2"/><path d="M6.5 10h.1M10 10h.1M13.5 10h.1M17 10h.1M6.5 13.5h.1M17 13.5h.1M9.5 13.5h5"/>');
  const EMOJI_BTN=document.querySelector('#composer .v105-emoji');
  const EMOJI_SVG=EMOJI_BTN?EMOJI_BTN.innerHTML:'';
  const st=document.createElement('style'); st.id='v105b-style';
  st.textContent=`
  #v104-panel{background:#fbfbf9 !important;border-radius:24px 24px 0 0 !important;height:min(58vh,540px) !important;box-shadow:0 -10px 40px rgba(60,90,50,.35) !important}
  #v104-panel .grab{display:none !important}
  #v104-cats{order:-3;display:flex !important;justify-content:flex-start !important;gap:2px;padding:10px 12px 4px !important;border:0 !important;background:transparent !important;overflow-x:auto;scrollbar-width:none}
  #v104-cats::-webkit-scrollbar{display:none}
  #v104-cats button{flex:none;width:44px;height:44px;padding:0 !important;color:#9aa3ab;opacity:1 !important;filter:none !important;display:flex;align-items:center;justify-content:center;border-radius:50%}
  #v104-cats button svg{width:27px;height:27px}
  #v104-cats button.on{background:transparent !important;color:#2b3a42}
  #v104-cats .gear{margin-left:auto;color:#9aa3ab}
  #v105-searchwrap{order:-2;margin:6px 14px 2px;background:#efefec;border-radius:999px;display:flex;align-items:center;gap:8px;padding:0 16px;color:#9aa3ab}
  #v105-searchwrap svg{width:21px;height:21px;flex:none}
  #v104-search{margin:0 !important;background:transparent !important;border-radius:999px !important;padding:12px 0 !important;font-size:16.5px !important;width:100% !important}
  #v104-search::placeholder{color:#9aa3ab}
  #v104-body{padding:2px 8px 86px !important}
  #v104-body h4{font-size:15.5px !important;color:#7d8b93 !important;font-weight:600;margin:14px 8px 6px !important}
  #v104-body .grid{grid-template-columns:repeat(9,1fr) !important}
  #v104-body .grid button{font-size:33px !important;padding:6px 0 !important;border-radius:14px}
  #v104-panel .tabs{position:absolute;left:50%;transform:translateX(-50%);bottom:calc(12px + env(safe-area-inset-bottom));z-index:5;background:rgba(255,255,255,.96);border-radius:999px;box-shadow:0 6px 24px rgba(0,0,0,.22);padding:5px !important;gap:2px !important;align-items:center}
  #v104-panel .tabs button{font-size:16px !important;font-weight:600;color:#7d8b93 !important;padding:9px 20px !important;border-radius:999px}
  #v104-panel .tabs button.on{background:#efefec !important;color:#16232b !important}
  #v104-panel .tones{display:none !important}
  #v105-backspace{position:absolute;right:14px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:5;width:52px;height:52px;border:0;border-radius:50%;background:rgba(255,255,255,.96);box-shadow:0 6px 24px rgba(0,0,0,.22);color:#7d8b93;display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0}
  #v105-backspace svg{width:27px;height:27px}
  #v105-backspace:active{transform:scale(.92);color:#16232b}
  `;
  document.head.appendChild(st);
  /* reorder: cats top, search pill, body, floating tabs */
  const cats=panel.querySelector('#v104-cats');
  const search=panel.querySelector('#v104-search');
  const body=panel.querySelector('#v104-body');
  const tabs=panel.querySelector('.tabs');
  if(cats) panel.insertBefore(cats,panel.firstChild);
  if(search){
    search.placeholder='Search';
    const wrap=document.createElement('div'); wrap.id='v105-searchwrap';
    wrap.innerHTML=SEARCH;
    search.parentNode.insertBefore(wrap,search); wrap.appendChild(search);
    if(cats) cats.after(wrap);
  }
  /* category icons in reference order: clock smile cat apple ball car bulb
     (existing buttons: recent, smileys, people, animals, food, travel,
      activities, objects, symbols, flags) */
  if(cats){
    const btns=Array.from(cats.querySelectorAll('button'));
    const order=[0,1,3,4,6,5,7,8,9,2]; /* recent,smile,animals,food,activities,travel,objects,symbols,flags,people */
    const iconFor={0:0,1:1,3:2,4:3,6:4,5:5,7:6,8:7,9:8,2:9};
    order.forEach(i=>{ const b=btns[i]; if(!b)return; b.innerHTML=ICONS[iconFor[i]]; cats.appendChild(b); });
    const gear=document.createElement('button'); gear.type='button'; gear.className='gear';
    gear.innerHTML=GEAR; gear.title='Emoji settings';
    gear.onclick=()=>toast('Skin tone: long-press an emoji in People');
    cats.appendChild(gear);
  }
  /* bottom floating pill: Emoji GIFs Stickers */
  if(tabs&&!tabs.querySelector('[data-tab="gifs"]')){
    const g=document.createElement('button'); g.type='button'; g.dataset.tab='gifs'; g.textContent='GIFs';
    g.onclick=()=>toast('GIFs come in the next update — Emoji and Stickers work now');
    const stickers=tabs.querySelector('[data-tab="stickers"]');
    tabs.insertBefore(g,stickers);
  }
  /* backspace circle */
  const bs=document.createElement('button'); bs.type='button'; bs.id='v105-backspace';
  bs.setAttribute('aria-label','Delete'); bs.innerHTML=BACKSPACE;
  bs.onclick=()=>{
    const inp=document.getElementById('msginput'); if(!inp||!inp.value) return;
    const seg=(window.Intl&&Intl.Segmenter)?Array.from(new Intl.Segmenter().segment(inp.value)):null;
    inp.value=seg?seg.slice(0,-1).map(s=>s.segment).join(''):inp.value.slice(0,-1);
    if(window.composerInput)composerInput();
  };
  panel.appendChild(bs);
  /* section labels like reference */
  function relabel(){
    if(!body) return;
    body.querySelectorAll('h4').forEach(h=>{
      if(h.textContent==='Recent') h.style.display='none';
      if(h.textContent==='Smileys & Emotion') h.textContent='Emoji & People';
      if(h.textContent==='People & Body') h.style.display='none';
    });
    /* cats stay visible on stickers tab too, like reference */
    if(cats) cats.style.display='flex';
  }
  if(body) new MutationObserver(relabel).observe(body,{childList:true});
  relabel();
  /* composer emoji button -> keyboard icon while panel open */
  new MutationObserver(()=>{
    if(!EMOJI_BTN) return;
    EMOJI_BTN.innerHTML=panel.classList.contains('open')?KEYBOARD:EMOJI_SVG;
  }).observe(panel,{attributes:true,attributeFilter:['class']});
})();
