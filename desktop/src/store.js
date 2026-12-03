// Cloud task list shared with the phone: users/{account}/tasks/{uid}. Firestore keeps an offline copy,
// so the widget still shows tasks without internet and edits are sent when it comes back.
import { initializeApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, sendPasswordResetEmail, signOut as fbSignOut } from 'firebase/auth';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, setDoc, deleteDoc, onSnapshot, writeBatch, getDocs, query, where } from 'firebase/firestore';
import { blankTask, newUid, nextOf, firstNotPast, today, draftToTask, applyDraft, summary } from './logic.js';

const app = initializeApp({
  apiKey: 'AIzaSyDNPl7BkAT5f7Ulz6dFJlCgv3dF9de4f24',
  authDomain: 'dictask-hr.firebaseapp.com',
  projectId: 'dictask-hr',
  storageBucket: 'dictask-hr.firebasestorage.app',
  messagingSenderId: '259736723544',
  appId: '1:259736723544:web:3808263a22e550ac056a2d',
});
const auth = getAuth(app);
const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });

const FIELDS = ['title', 'notes', 'dueEpochDay', 'dueMinute', 'priority', 'listName', 'recurrence', 'remindBefore', 'done', 'completedAt', 'createdAt', 'spokenText', 'updatedAt'];

let user = null;
let unsub = null;
export let tasks = []; // every task, done ones included
export let ready = false;
const listeners = new Set();
const emit = () => listeners.forEach((f) => f());
export const subscribe = (f) => { listeners.add(f); return () => listeners.delete(f); };
export const account = () => user;
export let authKnown = false;

const col = () => collection(db, 'users', user.uid, 'tasks');

onAuthStateChanged(auth, (u) => {
  user = u; authKnown = true;
  unsub?.(); unsub = null; tasks = []; ready = false;
  if (u) {
    unsub = onSnapshot(col(), (snap) => {
      tasks = snap.docs.map((d) => ({ ...blankTask(), ...d.data(), uid: d.id }));
      ready = true; emit();
    }, (e) => console.warn('sync', e));
  }
  emit();
});

export async function signIn(email, password, create) {
  if (create) await createUserWithEmailAndPassword(auth, email.trim(), password);
  else await signInWithEmailAndPassword(auth, email.trim(), password);
}
export const signOut = () => fbSignOut(auth);
/** Emails a link to set a new password (Firebase sends it and hosts the reset page). */
export const resetPassword = (email) => sendPasswordResetEmail(auth, email.trim());

export function authMessage(e) {
  const c = e?.code || '';
  if (c.includes('invalid-credential') || c.includes('wrong-password') || c.includes('user-not-found')) return 'Wrong email or password. Forgot it? Click Forgot password. New here? Click Create account.';
  if (c.includes('email-already-in-use')) return 'That email already has an account. Click Sign in.';
  if (c.includes('weak-password')) return 'Use a password of at least 6 characters.';
  if (c.includes('invalid-email')) return "That email address doesn't look right.";
  if (c.includes('network')) return 'No internet. Try again when you are online.';
  return e?.message || "Couldn't sign in.";
}

const clean = (t) => Object.fromEntries(FIELDS.map((k) => [k, t[k] ?? (k === 'notes' || k === 'title' ? '' : k === 'done' ? false : k === 'priority' ? 0 : k === 'recurrence' ? 'NONE' : null)]));

// Writes don't wait for the server: Firestore applies them locally at once and syncs in the background.
export function save(t) {
  const s = { ...t, updatedAt: Date.now() };
  setDoc(doc(col(), s.uid), clean(s)).catch((e) => console.warn('save', e));
  return s;
}
export const add = (fields) => save(blankTask(fields));
export const remove = (uid) => deleteDoc(doc(col(), uid)).catch((e) => console.warn('delete', e));
export const get = (uid) => tasks.find((t) => t.uid === uid);
export const open = () => tasks.filter((t) => !t.done);

/** Ticking a repeating task completes it and creates the next occurrence, exactly like the phone. */
export function setDone(t, done) {
  if (!!t.done === done) return;
  save({ ...t, done, completedAt: done ? Date.now() : null });
  if (done && t.recurrence && t.recurrence !== 'NONE') {
    const base = t.dueEpochDay ?? today();
    const next = firstNotPast(t.recurrence, nextOf(t.recurrence, base), t.dueMinute);
    save({ ...t, uid: newUid(), done: false, completedAt: null, createdAt: Date.now(), dueEpochDay: next });
  }
}

export function clearDone() {
  const b = writeBatch(db);
  tasks.filter((t) => t.done).forEach((t) => b.delete(doc(col(), t.uid)));
  return b.commit();
}

export function applyDrafts(drafts, spoken, defaultRemind) {
  const c = { added: 0, changed: 0, done: 0, deleted: 0 };
  for (const d of drafts) {
    const t = d.target && get(d.target);
    if (d.kind === 'ADD') { save(draftToTask(d, spoken, defaultRemind)); c.added++; }
    else if (!t) continue;
    else if (d.kind === 'UPDATE') { save(applyDraft(d, t, defaultRemind)); c.changed++; }
    else if (d.kind === 'DONE') { setDone(t, true); c.done++; }
    else if (d.kind === 'DELETE') { remove(t.uid); c.deleted++; }
  }
  return summary(c);
}

// ---- developer API keys (Settings → Developer API). Only the SHA-256 of a key is stored; the key is shown once. ----
export const API_URL = 'https://dictask-api.itshemanth01.workers.dev';
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64u = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function listApiKeys() {
  const snap = await getDocs(query(collection(db, 'api_keys'), where('uid', '==', user.uid)));
  return snap.docs.map((d) => ({ hash: d.id, ...d.data() })).sort((a, b) => b.createdAt - a.createdAt);
}

/** Makes a key, saves its hash, and returns the key text (the only time it exists in full). */
export async function createApiKey(name, test) {
  const key = (test ? 'dk_test_' : 'dk_live_') + b64u(crypto.getRandomValues(new Uint8Array(24)));
  const hash = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
  await setDoc(doc(db, 'api_keys', hash), {
    uid: user.uid, name: name.trim().slice(0, 60) || 'My key', prefix: key.slice(0, 13) + '…', scopes: ['parse', 'tasks'],
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone, createdAt: Date.now(),
  });
  return key;
}
export const revokeApiKey = (hash) => deleteDoc(doc(db, 'api_keys', hash));

/** The API parses with your own Groq key (same one this app uses); this copies it where only your account can read it. */
export const saveGroqForApi = (groqKey) => setDoc(doc(db, 'users', user.uid, 'api_config', 'groq'), { groqKey });
