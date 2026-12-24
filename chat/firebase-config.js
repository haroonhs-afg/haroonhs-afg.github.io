// ============================================================
//  HAROON APP — Firebase connection settings
// ============================================================
//  Haroon: after creating the free Firebase project (see
//  SETUP-PASHTO.md), Muse pastes your project values here.
//
//  These values are NOT passwords. They are the public address
//  of the project, like a shop sign. The real protection is
//  the security rules (firestore.rules / storage.rules).
//  NEVER put your Google password anywhere in this app.
//
//  While apiKey is empty, the app runs in "being connected"
//  mode: Services page works fully, chat shows a notice with
//  Haroon's WhatsApp number. Fill these in and real phone
//  sign-in + messaging turn on automatically.
// ============================================================

export const firebaseConfig = {
  apiKey: "AIzaSyBpY7Y1KkoL6j05-2DPM6vfxERV3T8OYi8",
  authDomain: "haroon-chat-fc341.firebaseapp.com",
  projectId: "haroon-chat-fc341",
  storageBucket: "haroon-chat-fc341.firebasestorage.app",
  messagingSenderId: "657649567839",
  appId: "1:657649567839:web:e92e64a10ca183ebe633ea",
  measurementId: "G-LED96BM7ES"
};

// Haroon's own user ID inside the app. Muse fills this in once
// Haroon signs in with his number the first time and we can see
// his UID in Firebase console -> Authentication -> Users.
// Until then, "Chat with Haroon" shows the WhatsApp notice.
export const HAROON_UID = "";

// Haroon himself: when this number signs in, the app fills his
// TikTok name + username automatically — he types nothing.
export const HAROON_PHONE = "+93700204637";
export const HAROON_NAME = "𓆩♡𓆪 هارون 𓆩♡𓆪";
export const HAROON_TIKTOK = "haroonhs.2";

// Shown to customers while chat is being connected.
export const WHATSAPP_FALLBACK = "0747899713";
