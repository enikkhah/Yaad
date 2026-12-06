import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { FirebaseApp, getApp, getApps, initializeApp } from 'firebase/app';
import { Auth, getAuth, signInAnonymously } from 'firebase/auth';
import {
  doc,
  Firestore,
  getDoc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  runTransaction,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import {
  isOfficialStoreInstall,
  LAUNCH_BATCH_1_MAX,
  LAUNCH_BATCH_2_MAX,
  LaunchOfferBatch,
} from '../config/billingConfig';
import { isValidFirebaseApiKey } from './googleSync';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export interface LaunchOfferAssignment {
  version: number;
  uid?: string;
  userNumber?: number; // Present only when batch is 1 or 2 (1..730)
  batch: LaunchOfferBatch; // 1 = users 1..365 (100% off Lifetime), 2 = users 366..730 (100% off 1Y), 0 = closed/regular
  status?: 'assigned' | 'closed';
  assignedAt: number;
  claimedGift?: boolean;
  recoveryCode?: string; // Format: YAAD-XXXX-XXXX-XXXX (stored locally & in JSON backup; only SHA-256 hash stored in Firestore)
  recoverySyncedToServer?: boolean; // True once /launch_recovery/{hash} is confirmed present in Firestore
  isGiftRecipient?: boolean; // True when activated via a pioneer's one-time gift invite (cannot re-gift)
  redeemedGiftHash?: string; // SHA-256 hex digest of consumed /gift_invites/{hash}
  giftIssuedCode?: string; // Format: YAAD-GIFT-XXXX-XXXX-XXXX (only for pioneer who issued 1 friend gift)
  giftIssuedHash?: string; // SHA-256 hex digest of issued /gift_invites/{hash}
  giftRedeemedByOther?: boolean; // True once the pioneer's friend has redeemed the gift
}

export type LaunchOfferStatus =
  | 'assigned'
  | 'closed'
  | 'pending_network'
  | 'unconfigured'
  | 'store_only';

export interface LaunchOfferSyncResult {
  status: LaunchOfferStatus;
  assignment: LaunchOfferAssignment | null;
  errorCode?: 'TIMEOUT' | 'PERMISSION_DENIED' | 'NETWORK_ERROR' | 'UNCONFIGURED';
  errorDetail?: string;
}

const LAUNCH_OFFER_STORAGE_KEY = 'yaad_launch_offer_v1';
const LAUNCH_OFFER_DATA_FILE_PATH = 'YAAD/yaad_launch_offer_v1.json';
const FIREBASE_NETWORK_TIMEOUT_MS = 15000;
const FIREBASE_USER_ACTION_TIMEOUT_MS = 15000;
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

let cachedFirebaseServices: {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
} | null = null;
let connectionTested = false;
let inFlightSyncPromise: Promise<LaunchOfferSyncResult> | null = null;

const isNative = (): boolean => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
};

export function computeBatchFromUserNumber(userNumber: number): LaunchOfferBatch {
  if (userNumber >= 1 && userNumber <= LAUNCH_BATCH_1_MAX) return 1;
  if (userNumber > LAUNCH_BATCH_1_MAX && userNumber <= LAUNCH_BATCH_2_MAX) return 2;
  return 0;
}

/**
 * Generates a high-entropy 12-character unambiguous recovery code: YAAD-XXXX-XXXX-XXXX
 * Excludes O, 0, I, 1, L to avoid human reading errors.
 */
export function generateLaunchRecoveryCode(): string {
  const bytes = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 12; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let chars = '';
  for (let i = 0; i < 12; i++) {
    chars += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
  }
  return `YAAD-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

/**
 * Normalizes user-entered recovery code to canonical `YAAD-XXXX-XXXX-XXXX`.
 * Returns null if the code does not contain 12 valid unambiguous characters.
 */
export function normalizeRecoveryCode(rawInput: string): string | null {
  if (!rawInput || typeof rawInput !== 'string') return null;
  const persian = '۰۱۲۳۴۵۶۷۸۹';
  const arabic = '٠١٢٣٤٥٦٧٨٩';
  let normalized = rawInput.trim().toUpperCase();
  for (let i = 0; i < 10; i++) {
    normalized = normalized
      .replace(new RegExp(persian[i], 'g'), String(i))
      .replace(new RegExp(arabic[i], 'g'), String(i));
  }
  normalized = normalized.replace(/[\s\-_]+/g, '');
  if (normalized.startsWith('YAAD')) {
    normalized = normalized.slice(4);
  }
  if (!/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{12}$/.test(normalized)) {
    return null;
  }
  return `YAAD-${normalized.slice(0, 4)}-${normalized.slice(4, 8)}-${normalized.slice(8, 12)}`;
}

/**
 * Generates a high-entropy 12-character one-time friend gift code: YAAD-GIFT-XXXX-XXXX-XXXX
 */
export function generateLaunchGiftCode(): string {
  const bytes = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 12; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let chars = '';
  for (let i = 0; i < 12; i++) {
    chars += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
  }
  return `YAAD-GIFT-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

/**
 * Extracts and normalizes a friend gift code (or full gift link) to canonical `YAAD-GIFT-XXXX-XXXX-XXXX`.
 */
export function normalizeGiftCode(rawInput: string): string | null {
  if (!rawInput || typeof rawInput !== 'string') return null;
  let candidate = rawInput.trim();
  // Extract code if user pasted a full URL/deep-link like yaad://gift?code=... or https://.../?gift=...
  const linkMatch = candidate.match(/[?&](?:code|gift)=([^&#\s]+)/i);
  if (linkMatch && linkMatch[1]) {
    try {
      candidate = decodeURIComponent(linkMatch[1]);
    } catch {
      candidate = linkMatch[1];
    }
  }

  const persian = '۰۱۲۳۴۵۶۷۸۹';
  const arabic = '٠١٢٣٤٥٦٧٨٩';
  let normalized = candidate.trim().toUpperCase();
  for (let i = 0; i < 10; i++) {
    normalized = normalized
      .replace(new RegExp(persian[i], 'g'), String(i))
      .replace(new RegExp(arabic[i], 'g'), String(i));
  }
  normalized = normalized.replace(/[\s\-_]+/g, '');
  if (normalized.startsWith('YAADGIFT')) {
    normalized = normalized.slice(8);
  } else if (normalized.startsWith('GIFT')) {
    normalized = normalized.slice(4);
  } else if (normalized.startsWith('YAAD')) {
    normalized = normalized.slice(4);
  }
  if (!/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{12}$/.test(normalized)) {
    return null;
  }
  return `YAAD-GIFT-${normalized.slice(0, 4)}-${normalized.slice(4, 8)}-${normalized.slice(8, 12)}`;
}

export function buildGiftDeepLink(giftCode: string): string {
  return `yaad://gift?code=${encodeURIComponent(giftCode)}`;
}

/**
 * Pure-JS SHA-256 fallback in case WebCrypto subtle is unavailable.
 */
function sha256FallbackHex(ascii: string): string {
  const rightRotate = (value: number, amount: number) =>
    (value >>> amount) | (value << (32 - amount));
  const mathPow = Math.pow;
  const maxWord = mathPow(2, 32);
  let result = '';

  const words: number[] = [];
  const asciiBitLength = ascii.length * 8;

  let hash: number[] = [];
  const k: number[] = [];
  let primeCounter = 0;

  const isComposite: Record<number, number> = {};
  for (let candidate = 2; primeCounter < 64; candidate++) {
    if (!isComposite[candidate]) {
      for (let i = 0; i < 313; i += candidate) {
        isComposite[i] = candidate;
      }
      hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
      k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
    }
  }

  ascii += '\x80';
  while ((ascii.length % 64) - 56) ascii += '\x00';
  for (let i = 0; i < ascii.length; i++) {
    const j = ascii.charCodeAt(i);
    words[i >> 2] |= j << (((3 - i) % 4) * 8);
  }
  words[words.length] = (asciiBitLength / maxWord) | 0;
  words[words.length] = asciiBitLength;

  for (let j = 0; j < words.length; ) {
    const w = words.slice(j, (j += 16));
    const oldHash = hash.slice(0);
    hash = hash.slice(0, 8);

    for (let i = 0; i < 64; i++) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];

      const a = hash[0];
      const e = hash[4];
      const temp1 =
        hash[7] +
        (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) +
        ((e & hash[5]) ^ (~e & hash[6])) +
        k[i] +
        (w[i] =
          i < 16
            ? w[i]
            : (w[i - 16] +
                (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) +
                w[i - 7] +
                (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) |
              0);
      const temp2 =
        (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) +
        ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));

      hash = [(temp1 + temp2) | 0].concat(hash);
      hash[4] = (hash[4] + temp1) | 0;
      hash.pop();
    }

    for (let i = 0; i < 8; i++) {
      hash[i] = (hash[i] + oldHash[i]) | 0;
    }
  }

  for (let i = 0; i < 8; i++) {
    for (let j = 3; j + 1; j--) {
      const b = (hash[i] >> (j * 8)) & 255;
      result += (b < 16 ? '0' : '') + b.toString(16);
    }
  }
  return result.toLowerCase();
}

export async function sha256Hex(input: string): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
      const data = new TextEncoder().encode(input);
      const hashBuffer = await crypto.subtle.digest('SHA-256', data);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('').toLowerCase();
    }
  } catch {
    // Fall back to deterministic pure-JS SHA-256
  }
  return sha256FallbackHex(input);
}

function isValidAssignment(raw: any): raw is LaunchOfferAssignment {
  if (!raw || typeof raw !== 'object' || typeof raw.assignedAt !== 'number') {
    return false;
  }
  // Closed state when cap >= 730 (no userNumber stored)
  if (raw.status === 'closed' && raw.batch === 0) {
    return true;
  }
  // Eligible assigned slot (1..730, batch 1 or 2)
  return Boolean(
    typeof raw.uid === 'string' &&
      raw.uid.length > 0 &&
      typeof raw.userNumber === 'number' &&
      Number.isInteger(raw.userNumber) &&
      raw.userNumber >= 1 &&
      raw.userNumber <= LAUNCH_BATCH_2_MAX &&
      (raw.batch === 1 || raw.batch === 2)
  );
}

export function readLocalLaunchOfferSync(): LaunchOfferAssignment | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(LAUNCH_OFFER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return isValidAssignment(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeLocalLaunchOffer(assignment: LaunchOfferAssignment): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(LAUNCH_OFFER_STORAGE_KEY, JSON.stringify(assignment));
  } catch {
    // ignore
  }
}

async function readNativeLaunchOffer(): Promise<LaunchOfferAssignment | null> {
  if (!isNative()) return null;
  try {
    const res = await Filesystem.readFile({
      path: LAUNCH_OFFER_DATA_FILE_PATH,
      directory: Directory.Data,
      encoding: Encoding.UTF8,
    });
    if (!res?.data) return null;
    const parsed = JSON.parse(typeof res.data === 'string' ? res.data : String(res.data));
    return isValidAssignment(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function writeNativeLaunchOffer(assignment: LaunchOfferAssignment): Promise<void> {
  if (!isNative()) return;
  try {
    await Filesystem.mkdir({
      path: 'YAAD',
      directory: Directory.Data,
      recursive: true,
    }).catch(() => {});
    await Filesystem.writeFile({
      path: LAUNCH_OFFER_DATA_FILE_PATH,
      data: JSON.stringify(assignment),
      directory: Directory.Data,
      encoding: Encoding.UTF8,
    });
  } catch {
    // ignore
  }
}

function resolveFirebaseConfig(): {
  apiKey: string;
  projectId: string;
  authDomain?: string;
  appId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
  firestoreDatabaseId?: string;
} | null {
  try {
    const envKey = String((import.meta as any).env?.VITE_FIREBASE_API_KEY || '').trim();
    const envProjectId = String((import.meta as any).env?.VITE_FIREBASE_PROJECT_ID || '').trim();
    if (isValidFirebaseApiKey(envKey) && envProjectId) {
      return {
        apiKey: envKey,
        projectId: envProjectId,
        authDomain:
          String((import.meta as any).env?.VITE_FIREBASE_AUTH_DOMAIN || '').trim() ||
          `${envProjectId}.firebaseapp.com`,
        appId: String((import.meta as any).env?.VITE_FIREBASE_APP_ID || '').trim() || undefined,
        storageBucket:
          String((import.meta as any).env?.VITE_FIREBASE_STORAGE_BUCKET || '').trim() ||
          `${envProjectId}.firebasestorage.app`,
        messagingSenderId:
          String((import.meta as any).env?.VITE_FIREBASE_MESSAGING_SENDER_ID || '').trim() ||
          undefined,
        firestoreDatabaseId:
          String((import.meta as any).env?.VITE_FIREBASE_FIRESTORE_DATABASE_ID || '').trim() ||
          undefined,
      };
    }

    const localConfigs = (import.meta as any).glob?.('/firebase-applet-config.json', {
      eager: true,
    });
    if (localConfigs) {
      const firstMod: any = Object.values(localConfigs)[0];
      const cfg = firstMod?.default || firstMod;
      if (isValidFirebaseApiKey(cfg?.apiKey) && cfg?.projectId) {
        return {
          apiKey: String(cfg.apiKey).trim(),
          projectId: String(cfg.projectId).trim(),
          authDomain: cfg.authDomain || `${cfg.projectId}.firebaseapp.com`,
          appId: cfg.appId,
          storageBucket: cfg.storageBucket,
          messagingSenderId: cfg.messagingSenderId,
          firestoreDatabaseId: cfg.firestoreDatabaseId,
        };
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function initFirebaseServicesFromConfig(cfg: {
  apiKey: string;
  projectId: string;
  authDomain?: string;
  appId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
  firestoreDatabaseId?: string;
}): {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
} | null {
  try {
    const app = getApps().length > 0 ? getApp() : initializeApp(cfg);
    const auth = getAuth(app);
    let db: Firestore;
    try {
      db = cfg.firestoreDatabaseId
        ? initializeFirestore(
            app,
            { experimentalAutoDetectLongPolling: true },
            cfg.firestoreDatabaseId
          )
        : initializeFirestore(app, { experimentalAutoDetectLongPolling: true });
    } catch {
      db = cfg.firestoreDatabaseId
        ? getFirestore(app, cfg.firestoreDatabaseId)
        : getFirestore(app);
    }
    cachedFirebaseServices = { app, auth, db };
    return cachedFirebaseServices;
  } catch {
    return null;
  }
}

function getFirebaseLaunchServices(): {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
} | null {
  if (cachedFirebaseServices) return cachedFirebaseServices;
  const cfg = resolveFirebaseConfig();
  if (!cfg) return null;
  return initFirebaseServicesFromConfig(cfg);
}

async function getFirebaseLaunchServicesAsync(): Promise<{
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
} | null> {
  const syncServices = getFirebaseLaunchServices();
  if (syncServices) return syncServices;

  // On web hosting (Node/Express server), fall back to /api/firebase-config if Vite env vars were not bundled
  if (isNative() || typeof window === 'undefined' || typeof fetch !== 'function') {
    return null;
  }
  try {
    const res = await withTimeout(fetch('/api/firebase-config'), 3500);
    if (!res.ok) return null;
    const data = await res.json();
    const cfg = data?.config;
    if (data?.ok && isValidFirebaseApiKey(cfg?.apiKey) && cfg?.projectId) {
      return initFirebaseServicesFromConfig({
        apiKey: String(cfg.apiKey).trim(),
        projectId: String(cfg.projectId).trim(),
        authDomain: cfg.authDomain || `${cfg.projectId}.firebaseapp.com`,
        appId: cfg.appId,
        storageBucket: cfg.storageBucket,
        messagingSenderId: cfg.messagingSenderId,
        firestoreDatabaseId: cfg.firestoreDatabaseId,
      });
    }
  } catch {
    // ignore
  }
  return null;
}

function extractFirebaseErrorInfo(error: unknown): {
  code: string;
  message: string;
  isTimeout: boolean;
  isPermissionDenied: boolean;
} {
  const anyErr = error as { code?: unknown; message?: unknown } | null;
  const rawCode = typeof anyErr?.code === 'string' ? anyErr.code.trim() : '';
  const msg = error instanceof Error ? error.message : String(error || '');
  const lower = `${rawCode} ${msg}`.toLowerCase();
  const isTimeout = msg.includes('FIREBASE_NETWORK_TIMEOUT') || lower.includes('deadline-exceeded');
  const isPermissionDenied =
    lower.includes('permission-denied') ||
    lower.includes('missing or insufficient permissions') ||
    lower.includes('unauthenticated') ||
    lower.includes('auth/operation-not-allowed');
  const detailCode = rawCode || (isTimeout ? 'timeout' : isPermissionDenied ? 'permission-denied' : '');
  return {
    code: detailCode,
    message: msg,
    isTimeout,
    isPermissionDenied,
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const services = getFirebaseLaunchServices();
  const currentUser = services?.auth.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: currentUser?.uid ?? null,
      email: currentUser?.email ?? null,
      emailVerified: currentUser?.emailVerified ?? null,
      isAnonymous: currentUser?.isAnonymous ?? null,
      tenantId: currentUser?.tenantId ?? null,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('FIREBASE_NETWORK_TIMEOUT'));
    }, timeoutMs);
    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

async function testConnectionNonBlocking(db: Firestore): Promise<void> {
  if (connectionTested) return;
  connectionTested = true;
  try {
    await withTimeout(getDocFromServer(doc(db, 'test', 'connection')), 3000);
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn('[YAAD LaunchOffer] Firestore client is currently offline.');
    }
  }
}

async function registerRecoveryCodeOnServer(
  assignment: LaunchOfferAssignment,
  recoveryCode: string,
  timeoutMs: number = FIREBASE_USER_ACTION_TIMEOUT_MS
): Promise<boolean> {
  if ((assignment.batch !== 1 && assignment.batch !== 2) || !assignment.userNumber) {
    return false;
  }
  const services = await getFirebaseLaunchServicesAsync();
  if (!services) return false;

  try {
    const { auth, db } = services;
    let currentUser = auth.currentUser;
    if (!currentUser) {
      const cred = await withTimeout(signInAnonymously(auth), timeoutMs);
      currentUser = cred.user;
    }
    if (!currentUser?.uid) return false;

    const codeHash = await sha256Hex(recoveryCode);
    const recoveryRef = doc(db, 'launch_recovery', codeHash);

    // Check if already stored on server first so idempotent retries succeed cleanly
    try {
      const existingSnap = await withTimeout(getDoc(recoveryRef), timeoutMs);
      if (existingSnap.exists()) {
        return true;
      }
    } catch {
      // Proceed to attempt creation
    }

    await withTimeout(
      setDoc(recoveryRef, {
        uid: currentUser.uid,
        userNumber: assignment.userNumber,
        batch: assignment.batch,
        ...(assignment.isGiftRecipient ? { isGiftRecipient: true } : {}),
        ...(assignment.giftIssuedHash ? { giftIssuedHash: assignment.giftIssuedHash } : {}),
        createdAt: serverTimestamp(),
      }),
      timeoutMs
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Marks the Launch Offer gift as claimed AND registers a one-time SHA-256 recovery code
 * in `/launch_recovery/{hash}` so the user can restore their gift after uninstall or phone change.
 */
export async function markLaunchOfferGiftClaimed(): Promise<LaunchOfferAssignment | null> {
  const local = readLocalLaunchOfferSync();
  const native = await readNativeLaunchOffer();
  const current = local || native;
  if (!current || (current.batch !== 1 && current.batch !== 2) || !current.userNumber) {
    return null;
  }

  const recoveryCode =
    (current.recoveryCode && normalizeRecoveryCode(current.recoveryCode)) ||
    generateLaunchRecoveryCode();

  let synced = Boolean(current.recoveryCode === recoveryCode && current.recoverySyncedToServer);
  if (!synced) {
    synced = await registerRecoveryCodeOnServer(current, recoveryCode, FIREBASE_USER_ACTION_TIMEOUT_MS);
  }

  const updated: LaunchOfferAssignment = {
    ...current,
    status: 'assigned',
    claimedGift: true,
    recoveryCode,
    recoverySyncedToServer: synced,
  };
  writeLocalLaunchOffer(updated);
  await writeNativeLaunchOffer(updated);
  return updated;
}

/**
 * Retries registering an unsynced local recovery code in Firestore `/launch_recovery/{hash}`.
 */
export async function ensureRecoveryCodeSyncedToServer(): Promise<LaunchOfferAssignment | null> {
  const local = readLocalLaunchOfferSync();
  const native = await readNativeLaunchOffer();
  const current = local || native;
  if (!current || !current.claimedGift || !current.recoveryCode) {
    return current;
  }
  if (current.recoverySyncedToServer) {
    return current;
  }
  const normalized = normalizeRecoveryCode(current.recoveryCode);
  if (!normalized) return current;

  const synced = await registerRecoveryCodeOnServer(current, normalized, FIREBASE_USER_ACTION_TIMEOUT_MS);
  if (!synced) return current;

  const updated: LaunchOfferAssignment = {
    ...current,
    recoveryCode: normalized,
    recoverySyncedToServer: true,
  };
  writeLocalLaunchOffer(updated);
  await writeNativeLaunchOffer(updated);
  return updated;
}

/**
 * Recovers a previously claimed Launch Offer gift using a one-time recovery code (`YAAD-XXXX-XXXX-XXXX`).
 * Preserves `isGiftRecipient` and `giftIssuedHash` across device recovery so recipients cannot re-gift
 * and pioneers cannot generate a second gift invite.
 */
export async function recoverLaunchOfferWithCode(
  rawCodeInput: string
): Promise<{
  ok: boolean;
  errorCode?:
    | 'INVALID_FORMAT'
    | 'UNCONFIGURED'
    | 'NOT_FOUND_OR_USED'
    | 'PERMISSION_DENIED'
    | 'TIMEOUT'
    | 'NETWORK_ERROR';
  errorDetail?: string;
  assignment?: LaunchOfferAssignment;
}> {
  const normalizedOldCode = normalizeRecoveryCode(rawCodeInput);
  if (!normalizedOldCode) {
    return { ok: false, errorCode: 'INVALID_FORMAT' };
  }

  const services = await getFirebaseLaunchServicesAsync();
  if (!services) {
    return { ok: false, errorCode: 'UNCONFIGURED' };
  }

  try {
    const { auth, db } = services;
    let currentUser = auth.currentUser;
    if (!currentUser) {
      const cred = await withTimeout(signInAnonymously(auth), FIREBASE_USER_ACTION_TIMEOUT_MS);
      currentUser = cred.user;
    }
    if (!currentUser?.uid) {
      return { ok: false, errorCode: 'NETWORK_ERROR', errorDetail: 'auth-uid-missing' };
    }

    const newUid = currentUser.uid;
    const oldHash = await sha256Hex(normalizedOldCode);

    let newCode = generateLaunchRecoveryCode();
    while (newCode === normalizedOldCode) {
      newCode = generateLaunchRecoveryCode();
    }
    const newHash = await sha256Hex(newCode);

    const oldRecoveryRef = doc(db, 'launch_recovery', oldHash);
    const newRecoveryRef = doc(db, 'launch_recovery', newHash);
    const claimRef = doc(db, 'launch_claims', newUid);

    const recoveredAssignment = await withTimeout(
      runTransaction(db, async (tx) => {
        const oldRecoverySnap = await tx.get(oldRecoveryRef);
        if (!oldRecoverySnap.exists()) {
          throw new Error('RECOVERY_NOT_FOUND_OR_USED');
        }
        const recData = oldRecoverySnap.data();
        const userNumber = Number(recData?.userNumber || 0);
        const batch = computeBatchFromUserNumber(userNumber);
        if (userNumber < 1 || userNumber > LAUNCH_BATCH_2_MAX || (batch !== 1 && batch !== 2)) {
          throw new Error('RECOVERY_NOT_FOUND_OR_USED');
        }
        const isGiftRecipient = Boolean(recData?.isGiftRecipient);
        const giftIssuedHash =
          typeof recData?.giftIssuedHash === 'string' && /^[a-f0-9]{64}$/.test(recData.giftIssuedHash)
            ? recData.giftIssuedHash
            : undefined;

        tx.set(claimRef, {
          uid: newUid,
          userNumber,
          batch,
          claimedAt: serverTimestamp(),
          recoveredFromHash: oldHash,
          ...(isGiftRecipient ? { isGiftRecipient: true } : {}),
          ...(giftIssuedHash ? { giftIssuedHash } : {}),
        });

        tx.delete(oldRecoveryRef);

        tx.set(newRecoveryRef, {
          uid: newUid,
          userNumber,
          batch,
          ...(isGiftRecipient ? { isGiftRecipient: true } : {}),
          ...(giftIssuedHash ? { giftIssuedHash } : {}),
          createdAt: serverTimestamp(),
        });

        return {
          version: 1,
          status: 'assigned' as const,
          uid: newUid,
          userNumber,
          batch,
          assignedAt: Date.now(),
          claimedGift: true,
          recoveryCode: newCode,
          recoverySyncedToServer: true,
          ...(isGiftRecipient ? { isGiftRecipient: true } : {}),
          ...(giftIssuedHash ? { giftIssuedHash } : {}),
        } satisfies LaunchOfferAssignment;
      }),
      FIREBASE_USER_ACTION_TIMEOUT_MS
    );

    writeLocalLaunchOffer(recoveredAssignment);
    await writeNativeLaunchOffer(recoveredAssignment);

    return {
      ok: true,
      assignment: recoveredAssignment,
    };
  } catch (error) {
    const info = extractFirebaseErrorInfo(error);
    if (info.message.includes('RECOVERY_NOT_FOUND_OR_USED')) {
      return { ok: false, errorCode: 'NOT_FOUND_OR_USED' };
    }
    if (info.isPermissionDenied) {
      return { ok: false, errorCode: 'PERMISSION_DENIED', errorDetail: info.code || undefined };
    }
    if (info.isTimeout) {
      return { ok: false, errorCode: 'TIMEOUT', errorDetail: info.code || 'timeout' };
    }
    return { ok: false, errorCode: 'NETWORK_ERROR', errorDetail: info.code || undefined };
  }
}

/**
 * Generates (at most once) a one-time friend gift invite (`YAAD-GIFT-XXXX-XXXX-XXXX`)
 * for an eligible Pioneer user (Batch 1 -> Lifetime, Batch 2 -> 1-Year).
 * Strictly blocked for gift recipients (`isGiftRecipient === true`) and after 1 gift is issued.
 */
export async function issuePioneerGiftInvite(): Promise<{
  ok: boolean;
  giftCode?: string;
  alreadyIssued?: boolean;
  errorCode?:
    | 'NOT_PIONEER'
    | 'PIONEER_CLAIM_MISSING'
    | 'RECIPIENT_CANNOT_GIFT'
    | 'ALREADY_ISSUED_ELSEWHERE'
    | 'UNCONFIGURED'
    | 'PERMISSION_DENIED'
    | 'TIMEOUT'
    | 'NETWORK_ERROR';
  errorDetail?: string;
  assignment?: LaunchOfferAssignment;
}> {
  const local = readLocalLaunchOfferSync();
  const native = await readNativeLaunchOffer();
  const current = local || native;

  if (!current || (current.batch !== 1 && current.batch !== 2) || !current.userNumber) {
    return { ok: false, errorCode: 'NOT_PIONEER' };
  }
  if (current.isGiftRecipient) {
    return { ok: false, errorCode: 'RECIPIENT_CANNOT_GIFT' };
  }
  if (current.giftIssuedCode) {
    const normalized = normalizeGiftCode(current.giftIssuedCode);
    if (normalized) {
      return {
        ok: true,
        giftCode: normalized,
        alreadyIssued: true,
        assignment: current,
      };
    }
  }
  if (current.giftIssuedHash) {
    return { ok: false, errorCode: 'ALREADY_ISSUED_ELSEWHERE', assignment: current };
  }

  const services = await getFirebaseLaunchServicesAsync();
  if (!services) {
    return { ok: false, errorCode: 'UNCONFIGURED' };
  }

  try {
    const { auth, db } = services;
    let currentUser = auth.currentUser;
    if (!currentUser) {
      const cred = await withTimeout(signInAnonymously(auth), FIREBASE_USER_ACTION_TIMEOUT_MS);
      currentUser = cred.user;
    }
    if (!currentUser?.uid) {
      return { ok: false, errorCode: 'NETWORK_ERROR', errorDetail: 'auth-uid-missing' };
    }

    const uid = currentUser.uid;
    const giftCode = generateLaunchGiftCode();
    const giftHash = await sha256Hex(giftCode);
    const claimRef = doc(db, 'launch_claims', uid);
    const inviteRef = doc(db, 'gift_invites', giftHash);

    await withTimeout(
      runTransaction(db, async (tx) => {
        const claimSnap = await tx.get(claimRef);
        if (!claimSnap.exists()) {
          throw new Error('PIONEER_CLAIM_MISSING');
        }
        const claimData = claimSnap.data();
        if (claimData?.isGiftRecipient === true) {
          throw new Error('RECIPIENT_CANNOT_GIFT');
        }
        if (claimData?.giftIssuedHash) {
          throw new Error('ALREADY_ISSUED_ELSEWHERE');
        }
        const userNumber = Number(claimData?.userNumber || current.userNumber || 0);
        const batch = computeBatchFromUserNumber(userNumber);
        if (batch !== 1 && batch !== 2) {
          throw new Error('NOT_PIONEER');
        }

        tx.set(inviteRef, {
          issuerUid: uid,
          issuerUserNumber: userNumber,
          batch,
          status: 'available',
          createdAt: serverTimestamp(),
        });

        tx.update(claimRef, {
          giftIssuedHash: giftHash,
          giftIssuedAt: serverTimestamp(),
        });
      }),
      FIREBASE_USER_ACTION_TIMEOUT_MS
    );

    const updated: LaunchOfferAssignment = {
      ...current,
      uid,
      status: 'assigned',
      claimedGift: true,
      giftIssuedCode: giftCode,
      giftIssuedHash: giftHash,
      giftRedeemedByOther: false,
    };
    writeLocalLaunchOffer(updated);
    await writeNativeLaunchOffer(updated);

    return {
      ok: true,
      giftCode,
      alreadyIssued: false,
      assignment: updated,
    };
  } catch (error) {
    const info = extractFirebaseErrorInfo(error);
    if (info.message.includes('RECIPIENT_CANNOT_GIFT')) {
      return { ok: false, errorCode: 'RECIPIENT_CANNOT_GIFT' };
    }
    if (info.message.includes('ALREADY_ISSUED_ELSEWHERE')) {
      return { ok: false, errorCode: 'ALREADY_ISSUED_ELSEWHERE' };
    }
    if (info.message.includes('PIONEER_CLAIM_MISSING')) {
      return { ok: false, errorCode: 'PIONEER_CLAIM_MISSING' };
    }
    if (info.message.includes('NOT_PIONEER')) {
      return { ok: false, errorCode: 'NOT_PIONEER' };
    }
    if (info.isPermissionDenied) {
      return { ok: false, errorCode: 'PERMISSION_DENIED', errorDetail: info.code || undefined };
    }
    if (info.isTimeout) {
      return { ok: false, errorCode: 'TIMEOUT', errorDetail: info.code || 'timeout' };
    }
    return { ok: false, errorCode: 'NETWORK_ERROR', errorDetail: info.code || undefined };
  }
}

/**
 * Checks Firestore to see if the pioneer's issued gift invite has been redeemed by their friend.
 */
export async function refreshPioneerGiftStatus(): Promise<LaunchOfferAssignment | null> {
  const local = readLocalLaunchOfferSync();
  const native = await readNativeLaunchOffer();
  const current = local || native;
  if (!current || current.isGiftRecipient || !current.giftIssuedHash) {
    return current;
  }

  const services = getFirebaseLaunchServices();
  if (!services) return current;

  try {
    const { auth, db } = services;
    if (!auth.currentUser) {
      await withTimeout(signInAnonymously(auth), FIREBASE_NETWORK_TIMEOUT_MS);
    }
    const inviteSnap = await withTimeout(
      getDoc(doc(db, 'gift_invites', current.giftIssuedHash)),
      FIREBASE_NETWORK_TIMEOUT_MS
    );
    if (inviteSnap.exists()) {
      const redeemed = inviteSnap.data()?.status === 'redeemed';
      if (Boolean(current.giftRedeemedByOther) !== redeemed) {
        const updated: LaunchOfferAssignment = {
          ...current,
          giftRedeemedByOther: redeemed,
        };
        writeLocalLaunchOffer(updated);
        await writeNativeLaunchOffer(updated);
        return updated;
      }
    }
  } catch {
    // Non-fatal offline check
  }
  return current;
}

/**
 * Redeems a one-time pioneer gift code/link (`YAAD-GIFT-XXXX-XXXX-XXXX`) on a friend's device.
 * Atomically marks `/gift_invites/{hash}` as `redeemed` and creates `/launch_claims/{uid}` with `isGiftRecipient: true`.
 */
export async function redeemGiftInviteCode(
  rawCodeInput: string
): Promise<{
  ok: boolean;
  errorCode?:
    | 'INVALID_FORMAT'
    | 'UNCONFIGURED'
    | 'NOT_FOUND_OR_USED'
    | 'SELF_REDEEM'
    | 'ALREADY_HAS_GIFT_OR_PIONEER'
    | 'PERMISSION_DENIED'
    | 'TIMEOUT'
    | 'NETWORK_ERROR';
  errorDetail?: string;
  assignment?: LaunchOfferAssignment;
}> {
  const normalizedCode = normalizeGiftCode(rawCodeInput);
  if (!normalizedCode) {
    return { ok: false, errorCode: 'INVALID_FORMAT' };
  }

  const local = readLocalLaunchOfferSync();
  const native = await readNativeLaunchOffer();
  const current = local || native;
  if (current && (current.batch === 1 || current.batch === 2) && current.claimedGift) {
    return { ok: false, errorCode: 'ALREADY_HAS_GIFT_OR_PIONEER' };
  }

  const services = await getFirebaseLaunchServicesAsync();
  if (!services) {
    return { ok: false, errorCode: 'UNCONFIGURED' };
  }

  try {
    const { auth, db } = services;
    let currentUser = auth.currentUser;
    if (!currentUser) {
      const cred = await withTimeout(signInAnonymously(auth), FIREBASE_USER_ACTION_TIMEOUT_MS);
      currentUser = cred.user;
    }
    if (!currentUser?.uid) {
      return { ok: false, errorCode: 'NETWORK_ERROR', errorDetail: 'auth-uid-missing' };
    }

    const uid = currentUser.uid;
    const giftHash = await sha256Hex(normalizedCode);
    const inviteRef = doc(db, 'gift_invites', giftHash);
    const claimRef = doc(db, 'launch_claims', uid);

    const recoveryCode = generateLaunchRecoveryCode();
    const recoveryHash = await sha256Hex(recoveryCode);
    const recoveryRef = doc(db, 'launch_recovery', recoveryHash);

    const redeemedAssignment = await withTimeout(
      runTransaction(db, async (tx) => {
        const existingClaimSnap = await tx.get(claimRef);
        if (existingClaimSnap.exists()) {
          throw new Error('ALREADY_HAS_GIFT_OR_PIONEER');
        }

        const inviteSnap = await tx.get(inviteRef);
        if (!inviteSnap.exists()) {
          throw new Error('GIFT_NOT_FOUND_OR_USED');
        }
        const inv = inviteSnap.data();
        if (inv?.status !== 'available') {
          throw new Error('GIFT_NOT_FOUND_OR_USED');
        }
        if (inv?.issuerUid === uid) {
          throw new Error('GIFT_SELF_REDEEM');
        }
        const issuerUserNumber = Number(inv?.issuerUserNumber || 0);
        const batch = computeBatchFromUserNumber(issuerUserNumber);
        if ((batch !== 1 && batch !== 2) || inv?.batch !== batch) {
          throw new Error('GIFT_NOT_FOUND_OR_USED');
        }

        tx.update(inviteRef, {
          status: 'redeemed',
          redeemedByUid: uid,
          redeemedAt: serverTimestamp(),
        });

        tx.set(claimRef, {
          uid,
          userNumber: issuerUserNumber,
          batch,
          claimedAt: serverTimestamp(),
          isGiftRecipient: true,
          redeemedGiftHash: giftHash,
        });

        tx.set(recoveryRef, {
          uid,
          userNumber: issuerUserNumber,
          batch,
          isGiftRecipient: true,
          createdAt: serverTimestamp(),
        });

        return {
          version: 1,
          status: 'assigned' as const,
          uid,
          userNumber: issuerUserNumber,
          batch,
          assignedAt: Date.now(),
          claimedGift: true,
          isGiftRecipient: true,
          redeemedGiftHash: giftHash,
          recoveryCode,
          recoverySyncedToServer: true,
        } satisfies LaunchOfferAssignment;
      }),
      FIREBASE_USER_ACTION_TIMEOUT_MS
    );

    writeLocalLaunchOffer(redeemedAssignment);
    await writeNativeLaunchOffer(redeemedAssignment);

    return {
      ok: true,
      assignment: redeemedAssignment,
    };
  } catch (error) {
    const info = extractFirebaseErrorInfo(error);
    if (info.message.includes('GIFT_NOT_FOUND_OR_USED')) {
      return { ok: false, errorCode: 'NOT_FOUND_OR_USED' };
    }
    if (info.message.includes('GIFT_SELF_REDEEM')) {
      return { ok: false, errorCode: 'SELF_REDEEM' };
    }
    if (info.message.includes('ALREADY_HAS_GIFT_OR_PIONEER')) {
      return { ok: false, errorCode: 'ALREADY_HAS_GIFT_OR_PIONEER' };
    }
    if (info.isPermissionDenied) {
      return { ok: false, errorCode: 'PERMISSION_DENIED', errorDetail: info.code || undefined };
    }
    if (info.isTimeout) {
      return { ok: false, errorCode: 'TIMEOUT', errorDetail: info.code || 'timeout' };
    }
    return { ok: false, errorCode: 'NETWORK_ERROR', errorDetail: info.code || undefined };
  }
}

export function getSavedLaunchRecoveryCodeSync(): string | null {
  const local = readLocalLaunchOfferSync();
  if (local?.recoveryCode) {
    return normalizeRecoveryCode(local.recoveryCode);
  }
  return null;
}

export function getSavedLaunchGiftIssuedCodeSync(): string | null {
  const local = readLocalLaunchOfferSync();
  if (local?.giftIssuedCode && !local?.isGiftRecipient) {
    return normalizeGiftCode(local.giftIssuedCode);
  }
  return null;
}

/**
 * Assigns or retrieves this installation's 365-user Launch Offer batch.
 * - Uses local cache (`Directory.Data` + `localStorage`) so each installation claims at most once.
 * - Pre-checks `/launch_offer/counter` with `getDoc`: if `count >= 730`, caches `{ status: 'closed', batch: 0 }`
 *   locally without `userNumber` and performs zero Firestore writes.
 * - Resilient on Iran networks without VPN: bounded by a 4.5s timeout and never blocks or throws.
 */
export async function syncLaunchOfferAssignment(): Promise<LaunchOfferSyncResult> {
  // 1. Check persisted local/native assignment first so recovered/gifted/claimed installs stay intact
  const localCached = readLocalLaunchOfferSync();
  const nativeCached = await readNativeLaunchOffer();
  let existing = localCached || nativeCached;
  if (existing) {
    if (existing.claimedGift && existing.recoveryCode && existing.recoverySyncedToServer === false) {
      const normalized = normalizeRecoveryCode(existing.recoveryCode);
      if (normalized) {
        const synced = await registerRecoveryCodeOnServer(existing, normalized, FIREBASE_NETWORK_TIMEOUT_MS);
        if (synced) {
          existing = {
            ...existing,
            recoveryCode: normalized,
            recoverySyncedToServer: true,
          };
        }
      }
    }
    writeLocalLaunchOffer(existing);
    await writeNativeLaunchOffer(existing);
    return {
      status: existing.status === 'closed' || existing.batch === 0 ? 'closed' : 'assigned',
      assignment: existing,
    };
  }

  // 2. Strict store gate: Automatic 730-user pioneer quota is ONLY allocated for genuine
  //    Cafe Bazaar or Myket store installations (never sideloaded APKs or Web builds).
  if (!isOfficialStoreInstall()) {
    return {
      status: 'store_only',
      assignment: null,
    };
  }

  const services = getFirebaseLaunchServices();
  if (!services) {
    return {
      status: 'unconfigured',
      assignment: null,
      errorCode: 'UNCONFIGURED',
    };
  }

  if (inFlightSyncPromise) {
    return inFlightSyncPromise;
  }

  inFlightSyncPromise = (async (): Promise<LaunchOfferSyncResult> => {
    try {
      const { auth, db } = services;
      void testConnectionNonBlocking(db);

      // 2. Ensure Anonymous Auth session (with timeout suitable for mobile networks)
      let currentUser = auth.currentUser;
      if (!currentUser) {
        const cred = await withTimeout(signInAnonymously(auth), FIREBASE_NETWORK_TIMEOUT_MS);
        currentUser = cred.user;
      }
      if (!currentUser?.uid) {
        return {
          status: 'pending_network',
          assignment: null,
          errorCode: 'NETWORK_ERROR',
          errorDetail: 'auth-uid-missing',
        };
      }

      const uid = currentUser.uid;
      const counterRef = doc(db, 'launch_offer', 'counter');
      const claimRef = doc(db, 'launch_claims', uid);

      // 3. Read existing claim or counter BEFORE any write transaction (Part 1a)
      const [existingClaimSnap, preCounterSnap] = await withTimeout(
        Promise.all([getDoc(claimRef), getDoc(counterRef)]),
        FIREBASE_NETWORK_TIMEOUT_MS
      );

      if (existingClaimSnap.exists()) {
        const claimData = existingClaimSnap.data();
        const existingNum = Number(claimData?.userNumber || 0);
        const existingBatch = computeBatchFromUserNumber(existingNum);
        if (existingNum >= 1 && existingNum <= LAUNCH_BATCH_2_MAX && (existingBatch === 1 || existingBatch === 2)) {
          const isGiftRecipient = Boolean(claimData?.isGiftRecipient);
          const giftIssuedHash =
            typeof claimData?.giftIssuedHash === 'string' && /^[a-f0-9]{64}$/.test(claimData.giftIssuedHash)
              ? claimData.giftIssuedHash
              : undefined;
          const restoredClaim: LaunchOfferAssignment = {
            version: 1,
            status: 'assigned',
            uid,
            userNumber: existingNum,
            batch: existingBatch,
            assignedAt: Date.now(),
            ...(isGiftRecipient ? { isGiftRecipient: true, claimedGift: true } : {}),
            ...(giftIssuedHash ? { giftIssuedHash } : {}),
          };
          writeLocalLaunchOffer(restoredClaim);
          await writeNativeLaunchOffer(restoredClaim);
          return {
            status: 'assigned',
            assignment: restoredClaim,
          };
        }
      }

      const preCount = preCounterSnap.exists() ? Number(preCounterSnap.data()?.count || 0) : 0;
      if (preCount >= LAUNCH_BATCH_2_MAX) {
        // Cap of 730 reached: do NOT run any write transaction; cache { status: 'closed', batch: 0 } without userNumber
        const closedAssignment: LaunchOfferAssignment = {
          version: 1,
          status: 'closed',
          batch: 0,
          assignedAt: Date.now(),
        };
        writeLocalLaunchOffer(closedAssignment);
        await writeNativeLaunchOffer(closedAssignment);
        return {
          status: 'closed',
          assignment: closedAssignment,
        };
      }

      // 4. Atomic transaction: increment counter by +1 only if count < 730
      const assigned = await withTimeout(
        runTransaction(db, async (tx) => {
          const txClaimSnap = await tx.get(claimRef);
          if (txClaimSnap.exists()) {
            const claimData = txClaimSnap.data();
            const existingNum = Number(claimData?.userNumber || 0);
            const existingBatch = computeBatchFromUserNumber(existingNum);
            if (existingNum >= 1 && existingNum <= LAUNCH_BATCH_2_MAX && (existingBatch === 1 || existingBatch === 2)) {
              const isGiftRecipient = Boolean(claimData?.isGiftRecipient);
              const giftIssuedHash =
                typeof claimData?.giftIssuedHash === 'string' && /^[a-f0-9]{64}$/.test(claimData.giftIssuedHash)
                  ? claimData.giftIssuedHash
                  : undefined;
              return {
                version: 1,
                status: 'assigned' as const,
                uid,
                userNumber: existingNum,
                batch: existingBatch,
                assignedAt: Date.now(),
                ...(isGiftRecipient ? { isGiftRecipient: true, claimedGift: true } : {}),
                ...(giftIssuedHash ? { giftIssuedHash } : {}),
              } satisfies LaunchOfferAssignment;
            }
          }

          const counterSnap = await tx.get(counterRef);
          const prevCount = counterSnap.exists() ? Number(counterSnap.data()?.count || 0) : 0;
          if (prevCount >= LAUNCH_BATCH_2_MAX) {
            return {
              version: 1,
              status: 'closed' as const,
              batch: 0 as const,
              assignedAt: Date.now(),
            } satisfies LaunchOfferAssignment;
          }

          const nextCount = Math.max(1, prevCount + 1);
          const assignedBatch = computeBatchFromUserNumber(nextCount);

          tx.set(counterRef, {
            count: nextCount,
            lastUid: uid,
            updatedAt: serverTimestamp(),
          });

          tx.set(claimRef, {
            uid,
            userNumber: nextCount,
            batch: assignedBatch,
            claimedAt: serverTimestamp(),
          });

          return {
            version: 1,
            status: 'assigned' as const,
            uid,
            userNumber: nextCount,
            batch: assignedBatch,
            assignedAt: Date.now(),
          } satisfies LaunchOfferAssignment;
        }),
        FIREBASE_NETWORK_TIMEOUT_MS
      );

      writeLocalLaunchOffer(assigned);
      await writeNativeLaunchOffer(assigned);

      return {
        status: assigned.status === 'closed' || assigned.batch === 0 ? 'closed' : 'assigned',
        assignment: assigned,
      };
    } catch (error) {
      const info = extractFirebaseErrorInfo(error);
      if (info.isPermissionDenied) {
        try {
          handleFirestoreError(error, OperationType.WRITE, 'launch_offer/counter');
        } catch {
          // Logged structured FirestoreErrorInfo; swallow so UI never crashes
        }
        return {
          status: 'pending_network',
          assignment: null,
          errorCode: 'PERMISSION_DENIED',
          errorDetail: info.code || undefined,
        };
      }
      if (info.isTimeout) {
        return {
          status: 'pending_network',
          assignment: null,
          errorCode: 'TIMEOUT',
          errorDetail: info.code || 'timeout',
        };
      }
      // Network error or Firebase unreachable without VPN: fall back cleanly and report detail
      return {
        status: 'pending_network',
        assignment: null,
        errorCode: 'NETWORK_ERROR',
        errorDetail: info.code || undefined,
      };
    } finally {
      inFlightSyncPromise = null;
    }
  })();

  return inFlightSyncPromise;
}
