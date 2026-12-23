import express from "express";
import path from "path";
import fs from "fs";
import { createServer as createViteServer } from "vite";
import nodemailer from "nodemailer";
import ExcelJS from "exceljs";
import { initializeApp, getApps, getApp, App, applicationDefault } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import puppeteer from 'puppeteer';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { UserManualContent } from './src/components/UserManualContent';

import { fileURLToPath } from "url";
import { initializeServerClientFirebase } from "./src/lib/serverFirebase";
import { signInWithEmailAndPassword, createUserWithEmailAndPassword } from "firebase/auth";

// Load Firebase Config for Admin SDK
function getFirebaseConfig() {
  const configPath = path.join(process.cwd(), "firebase-applet-config.json");
  if (fs.existsSync(configPath)) {
    try {
      const config = JSON.parse(fs.readFileSync(configPath, "utf-8"));
      return config;
    } catch (e) {
      console.error("Error reading firebase-applet-config.json:", e);
    }
  }
  return {};
}

let _dbAdmin: any = null;
let _authAdmin: any = null;
let _wrappedDbAdmin: any = null;

function getFirebaseAdmin() {
  if (_wrappedDbAdmin) {
    if (!_authAdmin) {
      const config = getFirebaseConfig();
      let app;
      if (!getApps().length) {
        try {
          app = initializeApp({
            credential: applicationDefault(),
            projectId: config.projectId
          });
        } catch (e) {
          try {
            app = initializeApp({ projectId: config.projectId });
          } catch (e2) {
            app = getApp();
          }
        }
      } else {
        app = getApp();
      }
      _authAdmin = getAuth(app);
    }
    return { dbAdmin: _wrappedDbAdmin, authAdmin: _authAdmin };
  }

  let app: App;
  
  if (!getApps().length) {
    const config = getFirebaseConfig();
    try {
      const options: any = {
        credential: applicationDefault()
      };
      if (config.projectId) {
        options.projectId = config.projectId;
      } else if (process.env.GOOGLE_CLOUD_PROJECT) {
        options.projectId = process.env.GOOGLE_CLOUD_PROJECT;
      }
      
      // Write diagnostics to local JSON file for inspection
      try {
        const diag = {
          GOOGLE_CLOUD_PROJECT: process.env.GOOGLE_CLOUD_PROJECT || "not_set",
          GOOGLE_APPLICATION_CREDENTIALS: process.env.GOOGLE_APPLICATION_CREDENTIALS || "not_set",
          config_projectId: config.projectId || "not_set",
          config_databaseId: config.firestoreDatabaseId || "not_set",
          env_vars: Object.keys(process.env).filter(k => !k.toLowerCase().includes("pass") && !k.toLowerCase().includes("key") && !k.toLowerCase().includes("secret"))
        };
        fs.writeFileSync(path.join(process.cwd(), "debug_env.json"), JSON.stringify(diag, null, 2), "utf-8");
        console.log("[DIAG] Wrote debug_env.json successfully.");
      } catch (diagErr: any) {
        console.error("[DIAG] Error writing debug_env.json:", diagErr.message);
      }
      
      // Use standard application default credentials if no config provided
      app = initializeApp(options);
      console.log(`[FIREBASE] Admin initialized for project: ${app.options.projectId || "default"}`);
    } catch (e) {
      console.error("[FIREBASE] Initialization error:", e);
      throw e; // Server must fail to start if Firebase fails
    }
  } else {
    app = getApp();
  }
  
  if (!_dbAdmin) {
    const config = getFirebaseConfig();
    const dbId = config.firestoreDatabaseId && config.firestoreDatabaseId !== "(default)" 
      ? config.firestoreDatabaseId 
      : undefined;
      
    try {
      console.log(`[FIREBASE] Connecting to Firestore - Project: ${app.options.projectId || "default"}, Database: ${dbId || "(default)"}`);
      
      // Use the Firestore instance from the admin namespace directly if the modular one fails
      // This is often more compatible
      _dbAdmin = getFirestore(app, dbId);
    } catch (err: any) {
      console.error("[FIREBASE] Firestore modular setup error, trying fallback:", err.message);
      try {
        // Fallback: This gets the default DB
        _dbAdmin = getFirestore(app);
      } catch (err2: any) {
        console.error("[FIREBASE] Fatal Firestore setup error:", err2.message);
        throw err2;
      }
    }
  }
  
  if (!_authAdmin) {
    _authAdmin = getAuth(app);
  }
  
  return { dbAdmin: _dbAdmin, authAdmin: _authAdmin };
}

// No additional re-exports needed since we use modular imports now


// Resilient path resolution for hybrid ESM/CJS environments
const getDirname = () => {
  // Check if we are in ESM
  try {
    if (typeof import.meta !== 'undefined' && import.meta.url) {
      return path.dirname(fileURLToPath(import.meta.url));
    }
  } catch (e) {
    // Ignore error and fall through to CJS fallback
  }
  
  // Fallback for CJS (bundled)
  if (typeof __dirname !== 'undefined') {
    return __dirname;
  }
  
  // Fallback for other cases
  return path.join(process.cwd(), 'dist');
};

const _dirname = getDirname();

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Initialize Server Client-side Firebase bypass early to avoid race conditions in API routes and intervals
  try {
    const { db } = await initializeServerClientFirebase();
    _wrappedDbAdmin = db;
    console.log("[SERVER] Client-side Firebase bypass initialized successfully.");
    
    // Quick verification of our wrapped dbAdmin
    console.log("[SERVER_FB] Verifying wrapped db connection...");
    const testDoc = await db.collection("emails").limit(1).get();
    console.log("[SERVER_FB] Wrapped connection test successful! Size:", testDoc.size);
    fs.writeFileSync(path.join(process.cwd(), "debug_run.json"), JSON.stringify({ 
      success: true, 
      testMarker: "bypass_success",
      size: testDoc.size
    }, null, 2), "utf-8");
  } catch (err: any) {
    console.error("[SERVER] Failed to initialize Client-side Firebase bypass:", err.message);
    fs.writeFileSync(path.join(process.cwd(), "debug_run.json"), JSON.stringify({ 
      success: false, 
      error: err.message, 
      stack: err.stack 
    }, null, 2), "utf-8");
  }

  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ limit: '50mb', extended: true }));

  // Custom request logging middleware to debug API requests and responses
  app.use((req, res, next) => {
    const originalSend = res.send;
    res.send = function (body) {
      try {
        const logEntry = {
          timestamp: new Date().toISOString(),
          method: req.method,
          url: req.url,
          status: res.statusCode,
          requestBody: req.body,
          responseBody: typeof body === "string" && (body.startsWith("{") || body.startsWith("[")) ? JSON.parse(body) : (typeof body === "string" ? body.substring(0, 500) : "[Non-string body]")
        };
        fs.appendFileSync(path.join(process.cwd(), "requests.log"), JSON.stringify(logEntry) + "\n", "utf-8");
      } catch (e) {
        // ignore log error
      }
      return originalSend.apply(this, arguments as any);
    };
    next();
  });

  // Explicitly serve public folder
  app.use(express.static(path.join(process.cwd(), 'public')));

  // Helper to get SMTP transporter and options from Client, Firestore or Environment
  const getMailConfig = async (clientConfig?: any) => {
    let host = process.env.SMTP_HOST || "smtp.office365.com";
    let port = parseInt(process.env.SMTP_PORT || "587");
    let secure = false;
    let user = process.env.SMTP_USER || "no_reply@csm.org.pt";
    let pass = process.env.SMTP_PASS || "26*fhidxos";
    let fromAddress = process.env.SMTP_FROM || '"Conselho Superior da Magistratura" <no_reply@csm.org.pt>';

    if (clientConfig && clientConfig.host) {
      host = clientConfig.host;
      port = parseInt(clientConfig.port) || 587;
      secure = clientConfig.secure ?? false;
      user = clientConfig.user || "";
      pass = clientConfig.pass || "";
      fromAddress = clientConfig.from || "";
      console.log("[SMTP] Using configuration supplied in the request body.");
    } else {
      try {
        const { dbAdmin } = getFirebaseAdmin();
        const smtpDoc = await dbAdmin.collection("settings").doc("smtp").get();
        if (smtpDoc.exists) {
          const data = smtpDoc.data();
          if (data) {
            if (data.host) host = data.host;
            if (data.port) port = parseInt(data.port);
            if (data.secure !== undefined) secure = !!data.secure;
            if (data.user) user = data.user;
            if (data.pass) pass = data.pass;
            if (data.from) fromAddress = data.from;
            console.log("[SMTP] Loaded Firestore credentials successfully.");
          }
        }
      } catch (e: any) {
        console.warn("[SMTP] Quieted Firestore config check. Falling back to environment defaults. Reason:", e.message || e);
      }
    }

    // Force secure=false for STARTTLS ports (like 587 or 25) to prevent SSL handshake errors on plaintext ports
    if (port === 587 || port === 25) {
      secure = false;
    }

    const transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: {
        user,
        pass,
      },
      tls: {
        ciphers: "TLSv1.2",
        rejectUnauthorized: false
      }
    });

    return { transporter, fromAddress };
  };

  let isProcessingQueue = false;

  async function processSingleEmail(docSnap: any) {
    const data = docSnap.data();
    const id = docSnap.id;
    const { dbAdmin } = getFirebaseAdmin();
    
    console.log(`[QUEUE] Processing email ${id} to ${data.to} (attempt ${data.attempts + 1})...`);
    
    try {
      const { transporter, fromAddress } = await getMailConfig();
      
      let updatedText = data.text || "";
      const finalizedAttachments: any[] = [];

      if (data.attachments && Array.isArray(data.attachments)) {
        for (const a of data.attachments) {
          if (a.content) {
            finalizedAttachments.push({
              filename: a.filename,
              content: Buffer.from(a.content, 'base64')
            });
          } else if (a.path && (a.path.startsWith("http://") || a.path.startsWith("https://"))) {
            try {
              console.log(`[QUEUE] Fetching attachment ${a.filename} from ${a.path}...`);
              const controller = new AbortController();
              const timeoutId = setTimeout(() => controller.abort(), 8000); // 8s timeout
              
              const response = await fetch(a.path, { signal: controller.signal });
              clearTimeout(timeoutId);

              if (response.ok) {
                const arrayBuffer = await response.arrayBuffer();
                finalizedAttachments.push({
                  filename: a.filename,
                  content: Buffer.from(arrayBuffer)
                });
                console.log(`[QUEUE] Successfully downloaded and attached ${a.filename}.`);
              } else {
                console.warn(`[QUEUE] Attachment fetch returned status ${response.status} for ${a.filename}`);
                updatedText += `\n\n[Nota: O anexo "${a.filename}" não pôde ser incluído neste email porque o servidor respondeu com o Código HTTP ${response.status}. Poderá aceder a este ficheiro diretamente no portal.]`;
                finalizedAttachments.push({
                  filename: `Aviso_Anexo_Nao_Incluido_${a.filename}.txt`,
                  content: Buffer.from(`Não foi possível carregar o anexo original de forma automática do link.\nErro HTTP: ${response.status}\nURL original: ${a.path}`)
                });
              }
            } catch (fetchErr: any) {
              console.error(`[QUEUE] Failed fetching attachment ${a.filename}:`, fetchErr.message || fetchErr);
              updatedText += `\n\n[Nota: O anexo "${a.filename}" não pôde ser incluído no email devido a erro de rede. URL original: ${a.path}]`;
              finalizedAttachments.push({
                filename: `Aviso_Anexo_Erro_Rede_${a.filename}.txt`,
                content: Buffer.from(`Não foi possível carregar o anexo original devido a erro de rede.\nErro: ${fetchErr.message || fetchErr}\nURL original: ${a.path}`)
              });
            }
          } else if (a.path) {
            finalizedAttachments.push({
              filename: a.filename,
              path: a.path
            });
          }
        }
      }

      const mailOptions: any = {
        from: fromAddress,
        to: data.to,
        subject: data.subject,
        text: updatedText,
        attachments: finalizedAttachments,
      };
      
      await transporter.sendMail(mailOptions);
      
      await dbAdmin.collection("emails").doc(id).update({
        status: "sent",
        lastAttemptAt: Date.now(),
        attempts: data.attempts + 1,
        error: null
      });
      console.log(`[QUEUE] Email ${id} sent successfully.`);
    } catch (err: any) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      console.error(`[QUEUE] Failed to send email ${id}:`, errorMessage);
      
      const nextAttempts = data.attempts + 1;
      let newStatus = "pending";
      let nextAttemptAt = Date.now();
      
      if (nextAttempts >= 5) {
        newStatus = "failed"; // Permanent failure
        console.error(`[QUEUE] Email ${id} reached max attempts and is marked as failed.`);
      } else {
        // Exponential backoff
        const backoffMinutes = [0.25, 1, 5, 15]; // 15s, 1m, 5m, 15m
        const delayMs = backoffMinutes[nextAttempts - 1] * 60 * 1000;
        nextAttemptAt = Date.now() + delayMs;
        console.log(`[QUEUE] Email ${id} will retry in ${backoffMinutes[nextAttempts - 1]}m (at ${new Date(nextAttemptAt).toISOString()}).`);
      }
      
      await dbAdmin.collection("emails").doc(id).update({
        status: newStatus,
        attempts: nextAttempts,
        lastAttemptAt: Date.now(),
        nextAttemptAt,
        error: errorMessage
      });
    }
  }

  async function processEmailQueue() {
    if (isProcessingQueue) return;
    isProcessingQueue = true;

    try {
      const { dbAdmin } = getFirebaseAdmin();
      const now = Date.now();

      // Query for emails in "pending" status
      const snapshot = await dbAdmin.collection("emails").where("status", "==", "pending").get();
      if (snapshot.empty) {
        isProcessingQueue = false;
        return;
      }

      // Filter in-memory by nextAttemptAt to handle exponential backoff schedules
      const eligibleDocs = snapshot.docs.filter((docSnap: any) => {
        const docData = docSnap.data();
        return (docData.nextAttemptAt || 0) <= now && (docData.attempts || 0) < 5;
      });

      if (eligibleDocs.length === 0) {
        isProcessingQueue = false;
        return;
      }

      // Sort by nextAttemptAt to preserve sequence
      eligibleDocs.sort((a: any, b: any) => (a.data().nextAttemptAt || 0) - (b.data().nextAttemptAt || 0));

      console.log(`[QUEUE] Found ${eligibleDocs.length} eligible pending email(s) to process.`);

      // Process at most 10 emails per tick sequentially to respect low concurrency & SMTP limits
      const chunk = eligibleDocs.slice(0, 10);
      for (const docSnap of chunk) {
        await processSingleEmail(docSnap);
        // Wait 150ms between sends to avoid rate-limiting or concurrency limits on SMTP
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    } catch (error) {
      console.error("[QUEUE] Error processing email queue:", error);
    } finally {
      isProcessingQueue = false;
    }
  }

  async function queueEmail(to: string, subject: string, text: string, attachments?: any[], fullName?: string, metadata?: any): Promise<string> {
    const { dbAdmin } = getFirebaseAdmin();
    
    const processedAttachments = attachments ? attachments.map((a: any) => {
      const item: any = { filename: a.filename || a.name };
      if (a.path) item.path = a.path;
      if (a.url) item.path = a.url;
      if (a.content) {
        if (Buffer.isBuffer(a.content)) {
          item.content = a.content.toString("base64");
        } else if (typeof a.content === "string") {
          item.content = a.content;
        }
      }
      return item;
    }) : [];

    const docRef = await dbAdmin.collection("emails").add({
      to,
      fullName: fullName || null,
      subject,
      text,
      attachments: processedAttachments,
      status: "pending",
      attempts: 0,
      nextAttemptAt: Date.now(),
      createdAt: Date.now(),
      metadata: metadata || null,
      error: null
    });

    console.log(`[QUEUE] Email queued with ID: ${docRef.id} to ${to}`);
    
    // Trigger immediate background process
    processEmailQueue().catch(err => console.error("Error in direct trigger of email queue:", err));

    return docRef.id;
  }

  // Bootstrap background email processing interval every 15 seconds
  setInterval(() => {
    processEmailQueue().catch(err => console.error("[QUEUE] Error in cron interval:", err));
  }, 15000);

  // API Route: Download Manual
  app.get("/api/download-manual", async (req, res) => {
    try {
      const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
      const page = await browser.newPage();
      
      const htmlContent = `
        <!DOCTYPE html>
        <html>
          <head>
            <script src="https://cdn.tailwindcss.com"></script>
            <style>
              body { font-family: sans-serif; padding: 40px; color: #1f2937; }
            </style>
          </head>
          <body>
            <h1 class="text-3xl font-bold mb-6">Manual de Utilizador</h1>
            ${renderToString(React.createElement(UserManualContent))}
          </body>
        </html>
      `;
      
      await page.setContent(htmlContent, { waitUntil: 'domcontentloaded' });
      const pdfBuffer = await page.pdf({ format: 'A4', printBackground: true });
      await browser.close();
      
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="manual.pdf"');
      res.send(pdfBuffer);
    } catch (error) {
      console.error("PDF generation failed:", error);
      res.status(500).json({ error: "PDF generation failed" });
    }
  });

  // API Route: Health Check with Diagnostic Info
  app.get("/api/health", async (req, res) => {
    const config = getFirebaseConfig();
    let dbStatus = "not_initialized";
    let authStatus = "not_initialized";
    let firebaseProject = "unknown";

    try {
      const { dbAdmin, authAdmin } = getFirebaseAdmin();
      dbStatus = dbAdmin ? "ready" : "failed";
      authStatus = authAdmin ? "ready" : "failed";
      firebaseProject = getApp().options.projectId || "default";
      
      // Simple connectivity test
      if (dbAdmin) {
        await dbAdmin.collection("health_check").limit(1).get().catch(() => {});
      }
    } catch (e: any) {
      dbStatus = `error: ${e.message}`;
    }

    res.json({ 
      status: "ok", 
      env: process.env.NODE_ENV,
      envProject: process.env.GOOGLE_CLOUD_PROJECT,
      configProject: config.projectId,
      dbId: config.firestoreDatabaseId,
      firebase: {
        project: firebaseProject,
        db: dbStatus,
        auth: authStatus
      },
      hasServiceAccount: !!process.env.GOOGLE_APPLICATION_CREDENTIALS,
      timestamp: new Date().toISOString()
    });
  });

  app.post("/api/test-smtp", async (req, res) => {
    try {
      // Allow testing configuration from the sent JSON body (unsaved/live settings)
      const { transporter } = await getMailConfig(req.body);
      await transporter.verify();
      res.json({ success: true, message: "SMTP connection verified successfully" });
    } catch (error) {
      console.error("SMTP verification failed:", error);
      res.status(500).json({ 
        success: false, 
        error: "SMTP verification failed", 
        details: error instanceof Error ? error.message : String(error) 
      });
    }
  });

  app.post("/api/send-confirmation", async (req, res) => {
    const { email, userName, eventName, eventDate, startTime, endTime, attachments, meetingLink, meetingType } = req.body;

    if (!email || !userName || !eventDate) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    const typeLabel = meetingType === "à distância" ? "À Distância" : "Presencial";
    const statusText = meetingType === "à distância" ? "à distância" : "presencialmente";

    try {
      const text = `Bom dia, ${userName}\n\nEste email serve para confirmar a sua inscrição na ação de formação ${eventName || ""} agendada para o dia ${eventDate}, entre as ${startTime || "--:--"} e as ${endTime || "--:--"}.\nEsta sessão decorrerá ${statusText}.\nO link da reunião é o seguinte: ${meetingLink || "Link indisponível"}`;
      const subject = `Confirmação de Inscrição (${typeLabel}) - GESTÃO DE EVENTOS`;

      const attachmentsList = attachments && Array.isArray(attachments)
        ? attachments.map((a: any) => ({ filename: a.name, path: a.url }))
        : [];

      await queueEmail(email, subject, text, attachmentsList, userName, { type: "confirmation", eventName });
      res.json({ success: true, queued: true });
    } catch (error) {
      console.error("Email confirmation error details:", error);
      res.status(500).json({ error: "Failed to queue email", details: error instanceof Error ? error.message : String(error) });
    }
  });

  // API Route: Send Registration Code
  app.post("/api/send-registration-code", async (req, res) => {
    const { email, code } = req.body;

    if (!email || !code) {
      return res.status(400).json({ error: "Missing email or code" });
    }

    try {
      const text = `Bom dia,\n\nO seu código de registo na plataforma GESTÃO DE EVENTOS é: ${code}\n\nUtilize este código para completar o seu registo.\n\nMelhores cumprimentos,\nConselho Superior da Magistratura`;
      const subject = "Código de Registo - GESTÃO DE EVENTOS";

      await queueEmail(email, subject, text, [], undefined, { type: "registration_code" });
      res.json({ success: true, queued: true });
    } catch (error) {
      console.error("Registration code email error:", error);
      res.status(500).json({ error: "Failed to queue info Email", details: error instanceof Error ? error.message : String(error) });
    }
  });

  // API Route: Delete User
  app.post("/api/delete-user", async (req, res) => {
    const { uid, email, userName } = req.body;
    console.log(`[DELETE_USER] Request received for UID: ${uid}, Email: ${email}`);
    
    if (!uid || !email) {
      console.error(`[DELETE_USER] Missing UID or Email`);
      return res.status(400).json({ error: "Missing uid or email" });
    }

    try {
      const { dbAdmin, authAdmin } = getFirebaseAdmin();
      
      // 1. Get registrations to archive and then delete
      console.log(`[DELETE_USER] Step 1: Fetching registrations for user ${uid}...`);
      let regsSnapshot;
      try {
        regsSnapshot = await dbAdmin.collection("registrations").where("userId", "==", uid).get();
      } catch (err: any) {
        console.error(`[DELETE_USER] Step 1 Failed (Query registrations):`, err.message);
        throw err;
      }
      
      const registrations = regsSnapshot.docs.map((doc: any) => ({ id: doc.id, ...doc.data() }));
      console.log(`[DELETE_USER] Found ${registrations.length} registrations to clean up.`);

      // 2. Save to deleted_accounts for recovery (4 days)
      console.log(`[DELETE_USER] Step 2: Archiving account info for ${email}...`);
      try {
        await dbAdmin.collection("deleted_accounts").doc(email).set({
          email,
          userName,
          originalUid: uid,
          registrations,
          deletedAt: FieldValue.serverTimestamp()
        });
      } catch (err: any) {
        console.error(`[DELETE_USER] Step 2 Failed (Archive account):`, err.message);
        throw err;
      }

      // 3. Prepare deletion of registrations and update event counts
      if (registrations.length > 0) {
        console.log(`[DELETE_USER] Step 3: Starting batch cleanup of registrations...`);
        const batch = dbAdmin.batch();
        for (const reg of registrations as any[]) {
          // Delete registration doc
          batch.delete(dbAdmin.collection("registrations").doc(reg.id));
          
          // Decrement currentInscriptions in the respective event date
          if (reg.eventId && reg.dateId) {
            const dateRef = dbAdmin.collection("events").doc(reg.eventId).collection("dates").doc(reg.dateId);
            try {
              const dateSnap = await dateRef.get();
              if (dateSnap.exists) {
                batch.update(dateRef, {
                  currentInscriptions: FieldValue.increment(-1)
                });
              }
            } catch (err: any) {
              console.warn(`[DELETE_USER] Step 3 Warning (Fetch event date ${reg.dateId}):`, err.message);
            }
          }
        }
        
        try {
          await batch.commit();
          console.log(`[DELETE_USER] Step 3 Success: Batch commit completed.`);
        } catch (err: any) {
          console.error(`[DELETE_USER] Step 3 Failed (Batch commit):`, err.message);
          throw err;
        }
      }

      // 4. Delete from Auth (if possible)
      try {
        console.log(`[DELETE_USER] Step 4: Attempting to delete user ${uid} from Firebase Auth...`);
        await authAdmin.deleteUser(uid);
        console.log(`[DELETE_USER] Step 4 Success: Deleted user ${uid} from Auth.`);
      } catch (authErr: any) {
        console.log(`[DELETE_USER] Step 4: Auth deletion skipped (handled locally in database).`);
      }

      // 5. Delete from Users collection
      console.log(`[DELETE_USER] Step 5: Deleting user document ${uid} from Firestore...`);
      try {
        await dbAdmin.collection("users").doc(uid).delete();
        console.log(`[DELETE_USER] Step 5 Success: Deleted user document ${uid} from Firestore.`);
      } catch (err: any) {
        console.error(`[DELETE_USER] Step 5 Failed (Delete user doc):`, err.message);
        // Not fatal if the doc was already gone
      }

      // 6. Send Email (Queue)
      try {
        console.log(`[DELETE_USER] Step 6: Queueing deletion email to ${email}...`);
        const text = `Bom dia, ${userName}\nEste email serve para o informar que a sua conta foi eliminada.\nSe o desejar, pode efetuar novo registo.`;
        const subject = "Conta Eliminada - GESTÃO DE EVENTOS";
        await queueEmail(email, subject, text, [], userName, { type: "account_deleted" });
        console.log(`[DELETE_USER] Step 6 Success: Deletion email queued.`);
      } catch (mailErr: any) {
        console.warn(`[DELETE_USER] Step 6 Warning: Could not queue email:`, mailErr.message);
      }

      res.json({ success: true });
    } catch (error: any) {
      console.error("[DELETE_USER] FATAL ERROR:", error);
      res.status(500).json({ 
        error: "Failed to delete user and clean up data", 
        details: error instanceof Error ? error.message : String(error),
        code: error.code || "unknown"
      });
    }
  });

  // API Route: Check and Recover Registrations
  app.post("/api/recover-registrations", async (req, res) => {
    const { email, newUid } = req.body;

    if (!email || !newUid) {
      return res.status(400).json({ error: "Missing email or newUid" });
    }

    try {
      const { dbAdmin } = getFirebaseAdmin();
      const docRef = dbAdmin.collection("deleted_accounts").doc(email);
      const docSnap = await docRef.get();

      if (!docSnap.exists) {
        return res.json({ recovered: false });
      }

      const data = docSnap.data();
      if (!data) return res.json({ recovered: false });

      const deletedAt = data.deletedAt.toDate();
      const now = new Date();
      const diffDays = (now.getTime() - deletedAt.getTime()) / (1000 * 3600 * 24);

      if (diffDays <= 4) {
        const registrations = data.registrations || [];
        const batch = dbAdmin.batch();

        registrations.forEach((reg: any) => {
          const newRegRef = dbAdmin.collection("registrations").doc();
          const { id, ...regData } = reg;
          batch.set(newRegRef, {
            ...regData,
            userId: newUid,
            id: newRegRef.id,
            recoveredFrom: email,
            recoveredAt: FieldValue.serverTimestamp()
          });
        });

        await batch.commit();
        // Remove from deleted_accounts after successful recovery
        await docRef.delete();

        return res.json({ recovered: true, count: registrations.length });
      } else {
        // Expired
        await docRef.delete();
        return res.json({ recovered: false, message: "Recovery window expired" });
      }
    } catch (error) {
      console.error("Error recovering registrations:", error);
      res.status(500).json({ error: "Failed to recover registrations" });
    }
  });

  // API Route: Download Excel Report for an event
  app.post("/api/download-excel", async (req, res) => {
    const { eventName, participants, userEmail, eventDocuments, userName } = req.body; // participants: [{ fullName, email, eventDate }]

    if (!participants) {
      return res.status(400).json({ error: "Missing data" });
    }

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet("Relatório");

    worksheet.columns = [
      { header: "Evento", key: "eventName", width: 40 },
      { header: "Data", key: "eventDate", width: 20 },
      { header: "Nome", key: "fullName", width: 40 },
      { header: "Email", key: "email", width: 40 },
      { header: "Cargo", key: "jobRole", width: 30 },
      { header: "Tribunal/Instância", key: "workplace", width: 40 },
      { header: "Confirmou que participou", key: "confirmedParticipationText", width: 25 },
    ];

    participants.forEach((p: any) => {
      worksheet.addRow({
        ...p,
        eventName: p.eventName || eventName,
        confirmedParticipationText: p.confirmedParticipation ? "Sim" : "Não"
      });
    });

    try {
      const buffer = await workbook.xlsx.writeBuffer();

      // Set headers for file download
      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      );
      res.setHeader(
        "Content-Disposition",
        `attachment; filename=relatorio-${Date.now()}.xlsx`
      );

      // If userEmail is provided, queue email in background (or attempt before responding)
      if (userEmail) {
        try {
          const attachmentsList = [
            {
              filename: `${eventName || "Relatorio"}.xlsx`,
              content: buffer as Buffer
            },
            ...(eventDocuments || []).map((doc: any) => ({
              filename: doc.name,
              path: doc.url
            }))
          ];

          const subject = `Exportação de Participantes: ${eventName || "Geral"}`;
          const text = `Bom dia, ${userName || ""}\n\nEm anexo enviamos um ficheiro excel com o registo de participação nos eventos.\n\nEnviamos também os documentos associados a cada um dos eventos constante do registo.\n\nMelhores cumprimentos,\nConselho Superior da Magistratura`;

          await queueEmail(userEmail, subject, text, attachmentsList, userName, { type: "excel_export", eventName });
          console.log(`Excel export email queued for ${userEmail}`);
        } catch (emailError) {
          console.error("Failed to queue export email (but will still send file):", emailError);
          // We don't fail the whole request because the file is ready
        }
      }

      // Always send the buffer as the response
      res.send(buffer);
    } catch (error) {
      console.error("Error in excel export processing:", error);
      if (!res.headersSent) {
        res.status(500).json({ error: "Failed to process export" });
      }
    }
  });

  // API Route: Download User Participations History
  app.post("/api/download-history", async (req, res) => {
    const { userName, userEmail, history, eventDocuments } = req.body; 

    if (!history) {
      return res.status(400).json({ error: "Missing history data" });
    }

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet("Participações");

    worksheet.columns = [
      { header: "Evento / Reunião", key: "label", width: 50 },
      { header: "Data", key: "date", width: 25 },
      { header: "Estado", key: "status", width: 20 },
      { header: "Validado em", key: "confirmedAt", width: 25 },
    ];

    history.forEach((h: any) => {
      const headerRow = worksheet.addRow({
        label: h.eventName,
        date: h.eventDateRange,
        status: "EVENTO",
        confirmedAt: ""
      });
      headerRow.font = { bold: true };
      headerRow.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFF0F0F0' }
      };

      h.meetings.forEach((m: any) => {
        worksheet.addRow({
          label: "  ↳ Reunião/Sessão",
          date: m.date,
          status: m.confirmedStatus,
          confirmedAt: m.confirmedAt || ""
        });
      });
      
      worksheet.addRow({});
    });

    try {
      const buffer = await workbook.xlsx.writeBuffer();
      
      // Set headers for download
      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      );
      res.setHeader(
        "Content-Disposition",
        `attachment; filename=participacoes-${(userName || "Utilizador").replace(/\s+/g, '-')}.xlsx`
      );

      // Queue email to user if provided
      if (userEmail) {
        try {
          const attachmentsList = [
            {
               filename: `Participacoes-${(userName || "Utilizador").replace(/\s+/g, '-')}.xlsx`,
               content: buffer as Buffer
            },
            ...(eventDocuments || []).map((doc: any) => ({
               filename: doc.name,
               path: doc.url
            }))
          ];

          const subject = "Exportação de Participações";
          const text = `Bom dia, ${userName || ""}\n\nEm anexo enviamos um ficheiro excel com o registo de participação nos eventos.\n\nEnviamos também os documentos associados a cada um dos eventos constante do registo.\n\nMelhores cumprimentos,\nConselho Superior da Magistratura`;

          await queueEmail(userEmail, subject, text, attachmentsList, userName, { type: "history_export" });
          console.log(`History export email queued for ${userEmail}`);
        } catch (emailError) {
          console.error("Failed to queue history email (but will still send file):", emailError);
        }
      }

      res.send(buffer);
    } catch (err) {
      console.error("Error in history export processing:", err);
      if (!res.headersSent) {
        res.status(500).json({ error: "Failed to process history export" });
      }
    }
  });

  // API Route: Notify Cancellation
  app.post("/api/notify-cancellation", async (req, res) => {
    const { recipients, eventName, eventDate } = req.body; 

    if (!recipients || !eventName) {
      return res.status(400).json({ error: "Missing required fields: recipients and eventName are required" });
    }

    try {
      let successCount = 0;

      for (const user of recipients) {
        if (!user || !user.email) continue;
        try {
          const dateSuffix = eventDate ? `, agendado para ${eventDate},` : "";
          const subject = `Cancelamento de Evento: ${eventName}`;
          const text = `Bom dia, ${user.fullName || ""}\n\nInformamos que o evento "${eventName}"${dateSuffix} foi cancelado.\n\nMelhores cumprimentos,\nConselho Superior da Magistratura`;

          await queueEmail(user.email, subject, text, [], user.fullName, { type: "cancellation", eventName });
          successCount++;
        } catch (err) {
          console.error(`Failed to queue cancellation email to ${user.email}:`, err);
        }
      }

      res.json({ success: true, count: successCount, queued: true });
    } catch (error) {
      console.error("Cancellation email helper error details:", error);
      res.status(500).json({ error: "Failed to queue cancellation emails" });
    }
  });

  // API Route: Change user password by Administrator
  app.post("/api/admin/change-password", async (req, res) => {
    const adminUid = req.headers["x-admin-uid"];
    const { targetUid, newPassword } = req.body;

    if (!adminUid || typeof adminUid !== "string") {
      return res.status(401).json({ error: "Missing or invalid admin UID" });
    }

    if (!targetUid || !newPassword) {
      return res.status(400).json({ error: "Missing targetUid or newPassword" });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({ error: "A palavra-passe deve ter pelo menos 6 caracteres." });
    }

    try {
      const { dbAdmin, authAdmin } = getFirebaseAdmin();
      
      // Verify requester is indeed an Administrator
      const userDoc = await dbAdmin.collection("users").doc(adminUid).get();
      if (!userDoc.exists || userDoc.data()?.role !== "Administrador") {
        return res.status(403).json({ error: "Access denied: Administrator privileges required" });
      }

      // Update the user's password directly in Firebase Authentication
      console.log(`[CHANGE_PASSWORD] Attempting to update password directly in Auth for target UID: ${targetUid}`);
      let updatedDirectly = false;
      try {
        await authAdmin.updateUser(targetUid, { password: newPassword });
        updatedDirectly = true;
        console.log(`[CHANGE_PASSWORD] Updated password directly in Auth for target UID: ${targetUid}`);
      } catch (authErr: any) {
        console.log(`[CHANGE_PASSWORD] Direct Auth update bypassed (Compatibility Mode).`);
      }

      // Update the user's password in Firestore as a temporary/forced password.
      // This serves as our robust, smart bypass when Admin API is disabled.
      await dbAdmin.collection("users").doc(targetUid).update({
        tempPassword: newPassword,
        mustChangePassword: true
      });

      res.json({ 
        success: true, 
        message: updatedDirectly 
          ? "Palavra-passe alterada com sucesso directamente no Auth." 
          : "Palavra-passe temporária atribuída com sucesso em base de dados (Modo de Compatibilidade)." 
      });
    } catch (error) {
      console.error("Change password admin error:", error);
      res.status(500).json({ 
        error: "Falha ao alterar a palavra-passe do utilizador.", 
        details: error instanceof Error ? error.message : String(error) 
      });
    }
  });

  // API Route: Temporary login using the administrator-assigned password
  app.post("/api/auth/temp-login", async (req, res) => {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: "Missing email or password" });
    }

    try {
      const { dbAdmin, authAdmin } = getFirebaseAdmin();
      
      // Find the user with this email in Firestore
      const usersSnapshot = await dbAdmin.collection("users").where("email", "==", email.trim()).limit(1).get();
      if (usersSnapshot.empty) {
        return res.status(404).json({ error: "Utilizador não encontrado" });
      }

      const userDoc = usersSnapshot.docs[0];
      const userData = userDoc.data();
      const uid = userDoc.id;

      // Verify if the temporary password exists and matches
      if (!userData.tempPassword || userData.tempPassword !== password) {
        return res.status(401).json({ error: "Palavra-passe incorreta" });
      }

      console.log(`[TEMP_LOGIN] Validated temporary password for UID: ${uid}. Synchronizing to Auth if possible...`);
      try {
        await authAdmin.updateUser(uid, { password: password });
        console.log(`[TEMP_LOGIN] Successfully updated user in Auth via Admin SDK`);
      } catch (authErr: any) {
        if (authErr.code === "auth/user-not-found") {
          try {
            await authAdmin.createUser({
              uid: uid,
              email: email.trim(),
              password: password
            });
            console.log(`[TEMP_LOGIN] Successfully created user in Auth via Admin SDK`);
          } catch (createErr: any) {
            console.log(`[TEMP_LOGIN] Admin SDK createUser bypassed/failed: ${createErr.message}`);
          }
        } else {
          console.log(`[TEMP_LOGIN] Admin SDK updateUser bypassed/failed: ${authErr.message}`);
        }
      }

      // Generate a Firebase Auth Custom Token for this user UID
      console.log(`[TEMP_LOGIN] Generating Custom Token for UID: ${uid}...`);
      let customToken: string;
      try {
        customToken = await authAdmin.createCustomToken(uid);
        console.log(`[TEMP_LOGIN] Custom Token generated successfully!`);
      } catch (tokenErr: any) {
        console.error(`[TEMP_LOGIN] Failed to generate Custom Token (GCP Application Default credential limitation):`, tokenErr.message);
        return res.status(403).json({
          error: "auth/requires-recovery",
          details: "A sua conta já se encontra registada no sistema. No entanto, devido a restrições de segurança nas APIs do Google Cloud (Modo de Compatibilidade), a sua palavra-passe temporária necessita de ser definida de forma segura. Por favor, utilize a opção 'Recuperar password' abaixo para definir a sua senha pessoal e aceder de imediato."
        });
      }

      // Clear the temporary fields from Firestore
      try {
        await dbAdmin.collection("users").doc(uid).update({
          tempPassword: "",
          mustChangePassword: false
        });
      } catch (dbErr) {
        console.warn("Could not clear Firestore tempPassword fields:", dbErr);
      }

      res.json({ success: true, customToken, uid });
    } catch (error: any) {
      console.error("[TEMP_LOGIN] Error:", error);
      res.status(500).json({ 
        error: "Erro no início de sessão temporário.", 
        details: error.message || String(error) 
      });
    }
  });

  // API Route: Clear temporary password after client successfully updates it
  app.post("/api/auth/clear-temp-password", async (req, res) => {
    const { uid } = req.body;
    if (!uid) {
      return res.status(400).json({ error: "Missing uid" });
    }

    try {
      const { dbAdmin } = getFirebaseAdmin();
      
      // Clear the temp fields from Firestore
      await dbAdmin.collection("users").doc(uid).update({
        tempPassword: FieldValue.delete(),
        mustChangePassword: FieldValue.delete()
      });

      res.json({ success: true, message: "Campos de palavra-passe temporária limpos." });
    } catch (error: any) {
      console.error("[CLEAR_TEMP] Error:", error);
      res.status(500).json({ 
        error: "Erro ao limpar palavra-passe temporária.", 
        details: error.message || String(error) 
      });
    }
  });

  // API Route: List administrative e-mails queue logs
  app.get("/api/admin/emails", async (req, res) => {
    try {
      const adminUid = req.headers["x-admin-uid"] || req.query.adminUid;
      if (!adminUid || typeof adminUid !== "string") {
        return res.status(401).json({ error: "Missing or invalid admin UID" });
      }
      
      const { dbAdmin } = getFirebaseAdmin();
      const userDoc = await dbAdmin.collection("users").doc(adminUid).get();
      if (!userDoc.exists || userDoc.data()?.role !== "Administrador") {
        return res.status(403).json({ error: "Access denied: Administrator privileges required" });
      }

      const snapshot = await dbAdmin.collection("emails")
        .orderBy("createdAt", "desc")
        .limit(200)
        .get();

      const emails = snapshot.docs.map((docSnap: any) => ({
        id: docSnap.id,
        ...docSnap.data()
      }));

      res.json({ success: true, emails });
    } catch (error) {
      console.error("[API_ADMIN] Failed to query email queue:", error);
      res.status(500).json({ error: "Failed to load email queue" });
    }
  });

  // API Route: Retry a failed email
  app.post("/api/admin/emails/retry", async (req, res) => {
    try {
      const adminUid = req.headers["x-admin-uid"] || req.body.adminUid;
      if (!adminUid) {
        return res.status(401).json({ error: "Access denied: Missing credentials" });
      }

      const { dbAdmin } = getFirebaseAdmin();
      const userDoc = await dbAdmin.collection("users").doc(adminUid).get();
      if (!userDoc.exists || userDoc.data()?.role !== "Administrador") {
        return res.status(403).json({ error: "Access denied: Administrators only" });
      }

      const { id } = req.body;
      if (!id) {
        return res.status(400).json({ error: "Missing email document ID" });
      }

      await dbAdmin.collection("emails").doc(id).update({
        status: "pending",
        attempts: 0,
        nextAttemptAt: Date.now(),
        error: null
      });

      // Trigger queue process immediately
      processEmailQueue().catch(err => console.error("[QUEUE] Error in manual retry trigger:", err));

      res.json({ success: true });
    } catch (error) {
      console.error("[API_ADMIN] Failed to retry email:", error);
      res.status(500).json({ error: "Failed to schedule retry" });
    }
  });

  // API Route: Retry all failed emails
  app.post("/api/admin/emails/retry-failed", async (req, res) => {
    try {
      const adminUid = req.headers["x-admin-uid"] || req.body.adminUid;
      if (!adminUid) {
        return res.status(401).json({ error: "Access denied: Missing credentials" });
      }

      const { dbAdmin } = getFirebaseAdmin();
      const userDoc = await dbAdmin.collection("users").doc(adminUid).get();
      if (!userDoc.exists || userDoc.data()?.role !== "Administrador") {
        return res.status(403).json({ error: "Access denied: Administrators only" });
      }

      const snapshot = await dbAdmin.collection("emails").where("status", "==", "failed").get();
      if (snapshot.empty) {
        return res.json({ success: true, count: 0 });
      }

      const batch = dbAdmin.batch();
      snapshot.docs.forEach((docSnap: any) => {
        batch.update(docSnap.ref, {
          status: "pending",
          attempts: 0,
          nextAttemptAt: Date.now(),
          error: null
        });
      });

      await batch.commit();

      // Trigger queue process immediately
      processEmailQueue().catch(err => console.error("[QUEUE] Error in manual bulk retry trigger:", err));

      res.json({ success: true, count: snapshot.size });
    } catch (error) {
      console.error("[API_ADMIN] Failed to bulk retry failed emails:", error);
      res.status(500).json({ error: "Failed to schedule total retry" });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    // In production, server.cjs is located INSIDE the dist folder.
    // Therefore, _dirname refers to the dist folder itself.
    const distPath = path.resolve(_dirname);
    
    console.log(`Production mode: serving static files from ${distPath}`);
    
    // Log requests in production for debugging
    app.use((req, res, next) => {
      console.log(`[PROD] ${req.method} ${req.url}`);
      next();
    });

    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      const indexPath = path.join(distPath, "index.html");
      res.sendFile(indexPath, (err) => {
        if (err) {
          console.error(`Error sending index.html from ${indexPath}:`, err);
          // Fallback to searching in process.cwd()/dist if __dirname failed
          const fallbackPath = path.join(process.cwd(), "dist", "index.html");
          res.sendFile(fallbackPath, (err2) => {
             if (err2) {
               res.status(404).send("Aplicação em manutenção ou ficheiro principal não encontrado.");
             }
          });
        }
      });
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
