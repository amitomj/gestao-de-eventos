import { initializeApp, getApps, getApp } from "firebase/app";
import { 
  getFirestore, doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, 
  query, where, addDoc, writeBatch, limit, orderBy, initializeFirestore, Firestore
} from "firebase/firestore";
import { getAuth, signInWithEmailAndPassword, createUserWithEmailAndPassword, Auth } from "firebase/auth";
import fs from "fs";
import path from "path";

// Load Firebase Config for Client SDK initialization on the server
function getFirebaseConfig() {
  const configPath = path.join(process.cwd(), "firebase-applet-config.json");
  if (fs.existsSync(configPath)) {
    try {
      return JSON.parse(fs.readFileSync(configPath, "utf-8"));
    } catch (e) {
      console.error("[SERVER_FB] Error reading firebase-applet-config.json:", e);
    }
  }
  return {};
}

const firebaseConfig = getFirebaseConfig();

// Helper to recursively remove undefined values to prevent Firestore Web SDK errors
function cleanUndefined(obj: any): any {
  if (obj === null || obj === undefined) return null;
  if (Array.isArray(obj)) {
    return obj.map(cleanUndefined);
  }
  if (obj instanceof Date) {
    return obj;
  }
  if (typeof obj === 'object') {
    const proto = Object.getPrototypeOf(obj);
    if (proto && proto !== Object.prototype) {
      return obj;
    }
    const cleaned: any = {};
    for (const key of Object.keys(obj)) {
      const val = obj[key];
      if (val !== undefined) {
        cleaned[key] = cleanUndefined(val);
      }
    }
    return cleaned;
  }
  return obj;
}

// Wrapper Classes to mimic Firebase Admin SDK Firestore API
export class AdminDocRef {
  constructor(private clientDb: Firestore, public colPath: string, public docId: string) {}

  get id() {
    return this.docId;
  }

  get path() {
    return `${this.colPath}/${this.docId}`;
  }

  async get() {
    const snap = await getDoc(doc(this.clientDb, this.colPath, this.docId));
    return {
      id: this.docId,
      ref: this,
      exists: snap.exists(),
      data: () => snap.data(),
    };
  }

  async set(data: any, options?: any) {
    const cleanedData = cleanUndefined(data);
    await setDoc(doc(this.clientDb, this.colPath, this.docId), cleanedData, options);
    return { writeTime: Date.now() };
  }

  async update(data: any) {
    const cleanedData = cleanUndefined(data);
    await updateDoc(doc(this.clientDb, this.colPath, this.docId), cleanedData);
    return { writeTime: Date.now() };
  }

  async delete() {
    await deleteDoc(doc(this.clientDb, this.colPath, this.docId));
    return { writeTime: Date.now() };
  }
}

export class AdminQuery {
  constructor(protected clientDb: Firestore, public colPath: string, protected constraints: any[] = []) {}

  where(fieldPath: string, opStr: any, value: any) {
    return new AdminQuery(this.clientDb, this.colPath, [...this.constraints, where(fieldPath, opStr, value)]);
  }

  limit(num: number) {
    return new AdminQuery(this.clientDb, this.colPath, [...this.constraints, limit(num)]);
  }

  orderBy(field: string, direction?: any) {
    return new AdminQuery(this.clientDb, this.colPath, [...this.constraints, orderBy(field, direction)]);
  }

  async get() {
    const q = query(collection(this.clientDb, this.colPath), ...this.constraints);
    const snap = await getDocs(q);
    const docs = snap.docs.map(d => new AdminDocRef(this.clientDb, this.colPath, d.id));
    
    // Admin-style array of snapshots with data() methods
    const snapshotDocs = snap.docs.map(d => ({
      id: d.id,
      ref: new AdminDocRef(this.clientDb, this.colPath, d.id),
      data: () => d.data(),
    }));

    return {
      size: snap.size,
      empty: snap.empty,
      docs: snapshotDocs,
      forEach: (callback: any) => snapshotDocs.forEach(callback)
    };
  }
}

export class AdminColRef extends AdminQuery {
  constructor(clientDb: Firestore, colPath: string) {
    super(clientDb, colPath, []);
  }

  doc(docId?: string) {
    const realId = docId || doc(collection(this.clientDb, this.colPath)).id;
    return new AdminDocRef(this.clientDb, this.colPath, realId);
  }

  async add(data: any) {
    const cleanedData = cleanUndefined(data);
    const ref = await addDoc(collection(this.clientDb, this.colPath), cleanedData);
    return new AdminDocRef(this.clientDb, this.colPath, ref.id);
  }
}

export class AdminBatch {
  private batchInstance: any;
  constructor(private clientDb: Firestore) {
    this.batchInstance = writeBatch(clientDb);
  }

  set(docRef: AdminDocRef, data: any, options?: any) {
    const cleanedData = cleanUndefined(data);
    this.batchInstance.set(doc(this.clientDb, docRef.colPath, docRef.docId), cleanedData, options);
    return this;
  }

  update(docRef: AdminDocRef, data: any) {
    const cleanedData = cleanUndefined(data);
    this.batchInstance.update(doc(this.clientDb, docRef.colPath, docRef.docId), cleanedData);
    return this;
  }

  delete(docRef: AdminDocRef) {
    this.batchInstance.delete(doc(this.clientDb, docRef.colPath, docRef.docId));
    return this;
  }

  async commit() {
    await this.batchInstance.commit();
  }
}

class ClientDbWrapper {
  constructor(private clientDb: Firestore) {}

  collection(colPath: string) {
    return new AdminColRef(this.clientDb, colPath);
  }

  batch() {
    return new AdminBatch(this.clientDb);
  }
}

let clientAppInstance: any = null;
let clientDbInstance: ClientDbWrapper | null = null;
let clientAuthInstance: Auth | null = null;

export async function initializeServerClientFirebase() {
  if (clientDbInstance) {
    return { db: clientDbInstance, auth: clientAuthInstance };
  }

  console.log("[SERVER_FB] Initializing Server Client Firebase Connection...");
  
  if (!getApps().length) {
    clientAppInstance = initializeApp(firebaseConfig);
  } else {
    clientAppInstance = getApp();
  }

  clientAuthInstance = getAuth(clientAppInstance);

  const email = "csm-backend-worker@juizes-csm.org.pt";
  const password = "WorkerSuperSecurePassword123!_";
  const steps: string[] = [];

  try {
    steps.push(`Attempting login for ${email}`);
    console.log(`[SERVER_FB] Logging in backend authentication worker (${email})...`);
    const cred = await signInWithEmailAndPassword(clientAuthInstance, email, password);
    steps.push(`Login successful: uid=${cred.user.uid}, email=${cred.user.email}`);
    console.log("[SERVER_FB] Backend authentication worker logged in successfully.");
  } catch (loginErr: any) {
    steps.push(`Login failed: ${loginErr.code} - ${loginErr.message}`);
    if (loginErr.code === "auth/user-not-found" || loginErr.code === "auth/invalid-credential" || loginErr.code === "auth/invalid-email") {
      steps.push("User not found or invalid credential. Attempting to register...");
      console.log("[SERVER_FB] Backend worker user not found or password mismatched. Attempting to create user...");
      try {
        const cred = await createUserWithEmailAndPassword(clientAuthInstance, email, password);
        steps.push(`Registration successful: uid=${cred.user.uid}`);
        console.log("[SERVER_FB] Backend authentication worker registered successfully.");
        steps.push("Attempting re-login...");
        await signInWithEmailAndPassword(clientAuthInstance, email, password);
        steps.push("Re-login successful.");
      } catch (createErr: any) {
        steps.push(`Registration failed: ${createErr.message || createErr}`);
        console.error("[SERVER_FB] Failed to register backend worker:", createErr.message || createErr);
        fs.writeFileSync(path.join(process.cwd(), "debug_worker.json"), JSON.stringify({ success: false, steps, error: createErr.message }, null, 2), "utf-8");
        throw createErr;
      }
    } else {
      console.error("[SERVER_FB] Authentication worker login error:", loginErr.message || loginErr);
      fs.writeFileSync(path.join(process.cwd(), "debug_worker.json"), JSON.stringify({ success: false, steps, error: loginErr.message }, null, 2), "utf-8");
      throw loginErr;
    }
  }

  const rawDb = initializeFirestore(clientAppInstance, {
    experimentalForceLongPolling: true,
  }, firebaseConfig.firestoreDatabaseId);

  clientDbInstance = new ClientDbWrapper(rawDb);
  
  let decodedToken: any = null;
  try {
    if (clientAuthInstance.currentUser) {
      const idToken = await clientAuthInstance.currentUser.getIdToken();
      decodedToken = JSON.parse(Buffer.from(idToken.split(".")[1], "base64").toString("utf-8"));
      console.log("[SERVER_FB] Decoded current user ID token successfully:", decodedToken);
    }
  } catch (tokenErr: any) {
    console.error("[SERVER_FB] Failed to decode user ID token:", tokenErr.message);
  }

  fs.writeFileSync(path.join(process.cwd(), "debug_worker.json"), JSON.stringify({ 
    success: true, 
    steps,
    currentUser: {
      uid: clientAuthInstance.currentUser?.uid,
      email: clientAuthInstance.currentUser?.email
    },
    decodedToken
  }, null, 2), "utf-8");
  return { db: clientDbInstance, auth: clientAuthInstance };
}
