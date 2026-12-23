/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo } from "react";
import { 
  onAuthStateChanged, 
  signInWithEmailAndPassword, 
  createUserWithEmailAndPassword,
  signOut,
  deleteUser,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithCustomToken,
  updatePassword,
  UserCredential
} from "firebase/auth";
import { 
  doc, 
  getDoc,
  getDocFromServer, 
  setDoc, 
  updateDoc, 
  deleteDoc,
  collection,
  query,
  getDocs,
  where,
  runTransaction,
  writeBatch,
  onSnapshot,
  serverTimestamp,
  orderBy,
  increment,
  limit,
  deleteField
} from "firebase/firestore";
import { ref, uploadBytes, getDownloadURL, deleteObject } from "firebase/storage";
import { auth, db, storage, handleFirestoreError, OperationType } from "./lib/firebase";
import { UserProfile, JobRole, UserRole, JOB_ROLES, ALLOWED_DOMAINS, AppEvent, EventDate, EventDocument, WORKPLACES_BY_ROLE, GlobalDocument, MeetingType } from "./types";
import { cn } from "./lib/utils";
import { 
  Plus, 
  Trash2, 
  Edit2, 
  LogOut, 
  Calendar, 
  Link as LinkIcon, 
  Users, 
  Download,
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  ArrowLeft,
  XCircle,
  X,
  Menu,
  FileText,
  Paperclip,
  Home,
  Upload,
  RefreshCw,
  ChevronDown,
  BookOpen,
  ExternalLink,
  Mail,
  Clock,
  Search,
  HelpCircle,
  AlertTriangle
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { UserManualModal } from './components/UserManual';
import { UserManualContent } from './components/UserManualContent';

const cleanupRegistrations = async (eventId: string, dateId?: string) => {
  const usersRef = collection(db, "users");
  const q = dateId 
    ? query(usersRef, where("registeredDateId", "==", dateId))
    : query(usersRef, where("registeredEventId", "==", eventId));
  
  const snap = await getDocs(q);
  
  // Also cleanup "registrations" collection entries
  const regRef = collection(db, "registrations");
  const regQ = dateId
    ? query(regRef, where("dateId", "==", dateId))
    : query(regRef, where("eventId", "==", eventId));
  const regSnap = await getDocs(regQ);

  const batch = writeBatch(db);
  
  if (!snap.empty) {
    snap.docs.forEach(d => {
      batch.update(d.ref, { registeredEventId: "", registeredDateId: "" });
    });
  }

  if (!regSnap.empty) {
    regSnap.docs.forEach(d => {
      batch.delete(d.ref);
    });
  }

  if (!snap.empty || !regSnap.empty) {
    await batch.commit();
  }
};

const notifyCancellation = async (eventName: string, eventDate: string, recipients: { fullName: string, email: string }[]) => {
  if (recipients.length === 0) return;
  try {
    await fetch("/api/notify-cancellation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recipients, eventName, eventDate }),
    });
  } catch (error) {
    console.error("Error calling notify-cancellation API:", error);
  }
};

interface Registration {
  id: string;
  userId: string;
  eventId: string;
  dateId: string;
  createdAt: number;
  confirmedParticipation?: boolean;
  confirmedAt?: number;
}

interface Feedback {
  message: string;
  type: "success" | "error" | "info";
}

export default function App() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"admin" | "user" | "history" | "templates" | "manual">("user");
  const [descriptionModal, setDescriptionModal] = useState<{ title: string, content: string } | null>(null);
  const [showParticipationModal, setShowParticipationModal] = useState(false);
  const [allEventDates, setAllEventDates] = useState<Record<string, EventDate[]>>({});
  const [events, setEvents] = useState<AppEvent[]>([]);
  const [registrations, setRegistrations] = useState<Registration[]>([]);

  const [currentUser, setCurrentUser] = useState<any>(undefined);
  const [homeKey, setHomeKey] = useState(0);

  const handleGoHome = () => {
    if (user) {
      // Default to "user" view so anyone can register/view their dashboard
      setViewMode(user.role === "Administrador" ? "admin" : "user");
      setHomeKey(prev => prev + 1);
      
      const today = new Date().toLocaleDateString("pt-PT");
      const pendingMeeting = registrations.find(reg => {
        if (reg.confirmedParticipation) return false;
        const eventDates = allEventDates[reg.eventId] || [];
        const dateObj = eventDates.find(d => d.id === reg.dateId);
        return dateObj && new Date(dateObj.date).toLocaleDateString("pt-PT") === today;
      });

      if (pendingMeeting) {
        setShowParticipationModal(true);
      }
    }
  };

  const handleConfirmParticipation = async (registrationId: string) => {
    try {
      const regRef = doc(db, "registrations", registrationId);
      await updateDoc(regRef, {
        confirmedParticipation: true,
        confirmedAt: Date.now()
      });
      showFeedback("Presença confirmada com sucesso!", "success");
    } catch (err: any) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      if (errorMessage.includes("insufficient permissions")) {
         showFeedback("Erro de permissões ao confirmar presença. Por favor, contacte o administrador.", "error");
      } else {
         showFeedback(`Erro ao confirmar presença: ${errorMessage}`, "error");
      }
      try {
        handleFirestoreError(err, OperationType.UPDATE, `registrations/${registrationId}`);
      } catch (e) {}
    }
  };

  const showFeedback = (message: string, type: "success" | "error" | "info" = "info") => {
    setFeedback({ message, type });
    setTimeout(() => setFeedback(null), 5000);
  };

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      // Only set loading on initial boot to avoid unmounting components during internal auth transitions
      if (currentUser === undefined) setLoading(true); 
      
      setCurrentUser(firebaseUser);
      
      if (firebaseUser) {
        try {
          console.log(`[AUTH] Fetching profile for UID: ${firebaseUser.uid}`);
          const userDoc = await getDocFromServer(doc(db, "users", firebaseUser.uid));
          if (userDoc.exists()) {
            const profile = userDoc.data() as UserProfile;
            console.log(`[AUTH] Profile found for ${profile.email}`);
            setUser(profile);
            setViewMode(profile.role === "Administrador" ? "admin" : "user");
          } else {
            console.warn("[AUTH] Profile not found in Firestore for UID:", firebaseUser.uid);
            // Don't call setUser(null) immediately if we might be in the middle of a registration
            // Let the registration logic call setUser(profile) when ready
            if (user && user.uid === firebaseUser.uid) {
               // already have a profile for this user, don't clear it
            } else {
               setUser(null);
            }
          }
        } catch (err) {
          console.error("[AUTH] Error fetching profile:", err);
          setUser(null);
        }
      } else {
        setUser(null);
      }
      setLoading(false);
    });
    return unsubscribe;
  }, [user?.uid]);

  useEffect(() => {
    if (!user) return;

    const dateUnsubs = new Map<string, () => void>();

    const unsubEvents = onSnapshot(query(collection(db, "events"), orderBy("createdAt", "desc")), (snap) => {
      const evts = snap.docs.map(d => ({ id: d.id, ...d.data() } as AppEvent));
      setEvents(evts);
      
      // Fetch dates for each event
      // Clean up unsubs for events that are no longer in the list (if any)
      const currentEvtIds = new Set(evts.map(e => e.id));
      dateUnsubs.forEach((unsub, id) => {
        if (!currentEvtIds.has(id)) {
          unsub();
          dateUnsubs.delete(id);
        }
      });

      evts.forEach(event => {
        // Only sub if we don't already have a subscription
        if (!dateUnsubs.has(event.id)) {
          const unsub = onSnapshot(query(collection(db, "events", event.id, "dates"), orderBy("date", "asc")), (dateSnap) => {
            setAllEventDates(prev => ({
              ...prev,
              [event.id]: dateSnap.docs.map(d => ({ id: d.id, ...d.data() } as EventDate))
            }));
          }, (error: any) => {
            // Only report error if we are still signed in and it's not a permission error from deletion
            if (auth.currentUser && error.code !== 'permission-denied') {
              handleFirestoreError(error, OperationType.LIST, `events/${event.id}/dates`);
            }
          });
          dateUnsubs.set(event.id, unsub);
        }
      });
    }, (error) => {
      if (auth.currentUser) {
        handleFirestoreError(error, OperationType.LIST, "events");
      }
    });

    const unsubRegs = onSnapshot(query(collection(db, "registrations"), where("userId", "==", user.uid)), (snap) => {
      const regs = snap.docs.map(d => ({ id: d.id, ...d.data() } as Registration));
      setRegistrations(regs);

      // Auto-trigger participation modal on first load if pending today
      const today = new Date().toLocaleDateString("pt-PT");
      const hasPendingToday = regs.some(reg => {
        if (reg.confirmedParticipation) return false;
        const eventDates = allEventDates[reg.eventId] || [];
        const dateObj = eventDates.find(d => d.id === reg.dateId);
        return dateObj && new Date(dateObj.date).toLocaleDateString("pt-PT") === today;
      });
      
      if (hasPendingToday) setShowParticipationModal(true);
    }, (error) => {
      if (auth.currentUser) {
        handleFirestoreError(error, OperationType.LIST, "registrations");
      }
    });

    return () => {
      unsubEvents();
      unsubRegs();
      dateUnsubs.forEach(unsub => unsub());
      dateUnsubs.clear();
    };
  }, [user?.uid]);

  const handleLogout = async () => {
    await signOut(auth);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-brand-bg flex items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-dark"></div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-brand-bg text-brand-dark font-sans selection:bg-brand-dark selection:text-white">
      <AnimatePresence>
        {feedback && (
          <motion.div 
            initial={{ y: -100, opacity: 0 }}
            animate={{ y: 20, opacity: 1 }}
            exit={{ y: -100, opacity: 0 }}
            className={cn(
              "fixed top-0 left-1/2 -translate-x-1/2 z-[100] px-6 py-3 shadow-2xl flex items-center gap-3 border min-w-[320px]",
              feedback.type === "success" ? "bg-green-50 border-green-200 text-green-700" :
              feedback.type === "error" ? "bg-red-50 border-red-200 text-red-700" :
              "bg-brand-dark border-brand-dark text-white"
            )}
          >
            {feedback.type === "success" ? <CheckCircle2 size={18} /> : 
             feedback.type === "error" ? <AlertCircle size={18} /> : 
             <AlertCircle size={18} />}
            <span className="text-xs font-bold uppercase tracking-widest">{feedback.message}</span>
            <button onClick={() => setFeedback(null)} className="ml-auto p-1 hover:opacity-50 transition-opacity">
              <XCircle size={14} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {user ? (
        <div className="flex h-[100dvh] md:h-screen overflow-hidden border-0 md:border-8 border-white shadow-2xl relative">
          <AnimatePresence>
            {isSidebarOpen && (
              <motion.div 
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setIsSidebarOpen(false)}
                className="fixed inset-0 bg-brand-dark/60 backdrop-blur-sm z-[60] md:hidden"
              />
            )}
          </AnimatePresence>

          <div className={cn(
            "fixed inset-y-0 left-0 z-[70] transform md:relative md:translate-x-0 transition-transform duration-500 ease-in-out md:flex",
            isSidebarOpen ? "translate-x-0" : "-translate-x-full"
          )}>
            <Sidebar 
              user={user} 
              onLogout={handleLogout} 
              viewMode={viewMode} 
              setViewMode={(m) => {
                setViewMode(m);
                setIsSidebarOpen(false);
              }} 
              onHome={() => {
                handleGoHome();
                setIsSidebarOpen(false);
              }}
            />
          </div>

          <main className="flex-1 flex flex-col overflow-hidden relative">
            <div className="md:hidden flex items-center justify-between px-6 py-4 bg-white border-b border-brand-border h-20 shrink-0 sticky top-0 z-50">
               <button 
                 onClick={() => setIsSidebarOpen(true)} 
                 className="p-3 -ml-2 text-brand-dark bg-brand-bg rounded-full hover:bg-brand-border transition-colors active:scale-95"
               >
                 <Menu size={24} />
               </button>
               <div className="cursor-pointer" onClick={handleGoHome}>
                  <CSMLogo size="sm" variant="horizontal" />
               </div>
               <div className="w-10" />
            </div>

            {viewMode === "admin" && user.role === "Administrador" ? (
              <AdminDashboard key={`admin-${homeKey}`} user={user} onLogout={handleLogout} showFeedback={showFeedback} setDescriptionModal={setDescriptionModal} allEventDates={allEventDates} />
            ) : viewMode === "templates" && user.role === "Administrador" ? (
              <AdminDashboard key={`templates-${homeKey}`} user={user} onLogout={handleLogout} showFeedback={showFeedback} setDescriptionModal={setDescriptionModal} initialView="templates" allEventDates={allEventDates} />
            ) : viewMode === "history" ? (
              <ParticipationHistory user={user} registrations={registrations} events={events} dates={allEventDates} onConfirm={handleConfirmParticipation} />
            ) : viewMode === "manual" ? (
              <div className="flex-1 overflow-y-auto p-4 md:p-10 bg-brand-bg custom-scrollbar">
                <div className="max-w-7xl mx-auto">
                   <div className="bg-white p-8 md:p-12 border border-brand-border shadow-sm">
                      <div className="flex justify-between items-center border-b border-brand-border pb-6 mb-10">
                        <div className="space-y-1">
                          <h2 className="text-4xl md:text-5xl font-serif italic tracking-tighter leading-none">Manual de Utilização</h2>
                          <p className="text-[10px] md:text-xs uppercase font-bold tracking-[0.2em] text-brand-text-soft mt-2 italic">Guia completo de funcionalidades da plataforma</p>
                        </div>
                        <button onClick={() => setViewMode(user.role === "Administrador" ? "admin" : "user")} className="text-brand-text-soft hover:text-black transition-colors flex items-center gap-2 text-[10px] uppercase font-bold tracking-widest"><ArrowLeft size={16}/> Voltar</button>
                      </div>
                      <UserManualContent />
                   </div>
                </div>
              </div>
            ) : (
              <UserDashboard 
            key={`user-${homeKey}`} 
            user={user} 
            registrations={registrations} 
            events={events} 
            allDates={allEventDates} 
            showFeedback={showFeedback} 
            setDescriptionModal={setDescriptionModal} 
            onConfirmParticipation={handleConfirmParticipation}
            onUpdateProfile={(u) => setUser(u)}
          />
            )}
            {/* Bottom Navigation for Mobile */}
            <div className="md:hidden fixed bottom-6 left-6 right-6 z-40 flex items-center justify-around bg-brand-dark text-white p-4 shadow-2xl border border-white/10 backdrop-blur-md">
              <button onClick={handleGoHome} className={cn("p-2 transition-all", (viewMode === "user" || viewMode === "admin") ? "text-brand-accent scale-110" : "text-white/60")}>
                <Home size={20} />
              </button>
              <button onClick={() => setViewMode("history")} className={cn("p-2 transition-all", viewMode === "history" ? "text-brand-accent scale-110" : "text-white/60")}>
                <Calendar size={20} />
              </button>
              <button onClick={() => setViewMode("manual")} className={cn("p-2 transition-all", viewMode === "manual" ? "text-brand-accent scale-110" : "text-white/60")}>
                <BookOpen size={20} />
              </button>
              <button onClick={() => setIsSidebarOpen(true)} className="p-2 text-white/60">
                <Users size={20} />
              </button>
            </div>
          </main>
        </div>
      ) : (
        <AuthScreen 
          isGhostAccount={!!currentUser} 
          onProfileCreated={(profile) => setUser(profile)} 
          showFeedback={showFeedback} 
        />
      )}

      <AnimatePresence>
        {descriptionModal && (
          <DescriptionModal 
            title={descriptionModal.title} 
            content={descriptionModal.content} 
            onClose={() => setDescriptionModal(null)} 
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showParticipationModal && user && (
          <ParticipationModal 
            user={user} 
            registrations={registrations} 
            events={events} 
            allDates={allEventDates} 
            onConfirm={async (regId) => {
              await handleConfirmParticipation(regId);
              setShowParticipationModal(false);
            }} 
            onClose={() => setShowParticipationModal(false)} 
          />
        )}
      </AnimatePresence>
    </div>
  );
}

function DescriptionModal({ title, content, onClose }: { title: string, content: string, onClose: () => void }) {
  return (
    <motion.div 
      initial={{ opacity: 0 }} 
      animate={{ opacity: 1 }} 
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-brand-dark/40 backdrop-blur-sm"
      onClick={onClose}
    >
      <motion.div 
        initial={{ scale: 0.95, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0.95, opacity: 0 }}
        className="bg-white w-full max-w-lg shadow-2xl overflow-hidden relative border border-brand-border"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="absolute top-0 left-0 w-full h-1 bg-brand-accent" />
        <div className="p-8 space-y-6">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <p className="text-[10px] uppercase font-bold tracking-widest text-brand-text-soft">Informação Adicional</p>
              <h4 className="text-2xl font-serif italic">{title}</h4>
            </div>
            <button onClick={onClose} className="text-brand-text-soft hover:text-black transition-colors"><XCircle size={24}/></button>
          </div>
          <div className="text-sm leading-relaxed text-brand-dark italic whitespace-pre-wrap font-serif border-l-2 border-brand-bg pl-4 py-2">
            {content}
          </div>
          <button 
            onClick={onClose} 
            className="w-full py-3 bg-brand-dark text-white text-[10px] font-bold uppercase tracking-widest hover:bg-brand-accent transition-all"
          >
            Fechar Janela
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}

function ParticipationModal({ user, registrations, events, allDates, onConfirm, onClose }: { user: UserProfile, registrations: Registration[], events: AppEvent[], allDates: Record<string, EventDate[]>, onConfirm: (id: string) => Promise<void>, onClose: () => void }) {
  const [todayMeeting, setTodayMeeting] = useState<any>(null);

  useEffect(() => {
    const today = new Date().toLocaleDateString("pt-PT");
    let found = false;
    for (const reg of registrations) {
      if (reg.confirmedParticipation) continue;
      const eventDates = allDates[reg.eventId] || [];
      const dateObj = eventDates.find(d => d.id === reg.dateId);
      if (dateObj && new Date(dateObj.date).toLocaleDateString("pt-PT") === today) {
        const event = events.find(e => e.id === reg.eventId);
        setTodayMeeting({ regId: reg.id, eventName: event?.name, dateObj });
        found = true;
        break;
      }
    }
    if (!found) setTodayMeeting(null);
  }, [registrations, allDates, events]);

  if (!todayMeeting) return null;

  return (
    <motion.div 
      initial={{ opacity: 0 }} 
      animate={{ opacity: 1 }} 
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-brand-dark/40 backdrop-blur-sm"
    >
      <motion.div 
        initial={{ y: 20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 20, opacity: 0 }}
        className="bg-white w-full max-w-md shadow-2xl overflow-hidden relative border border-brand-border"
      >
        <div className="absolute top-0 left-0 w-full h-1 bg-green-600" />
        <div className="p-8 text-center space-y-6">
          <div className="inline-flex items-center justify-center w-16 h-16 bg-green-50 text-green-600 rounded-full mb-2">
            <Calendar size={32} />
          </div>
          <div className="space-y-2">
            <p className="text-[10px] uppercase font-bold tracking-widest text-brand-text-soft">Sessão agendada para hoje</p>
            <h4 className="text-3xl font-serif italic leading-tight text-brand-dark">{todayMeeting.eventName}</h4>
            <div className="inline-block px-4 py-1 bg-brand-bg border border-brand-border text-[10px] font-bold uppercase tracking-widest mt-2">
              {todayMeeting.dateObj.startTime ? `${todayMeeting.dateObj.startTime}h` : `--:--h`} 
              {todayMeeting.dateObj.endTime && ` – ${todayMeeting.dateObj.endTime}h`} 
              {` – Sessão ${(todayMeeting.dateObj.meetingType || events.find(e => e.id === todayMeeting.dateObj.eventId)?.defaultMeetingType || "presencial") === 'à distância' ? 'À Distância' : 'Presencial'}`}
            </div>
          </div>
          <p className="text-xs text-brand-text-soft leading-relaxed">Pode confirmar a sua presença agora para o registo institucional de participação.</p>
          <div className="flex flex-col gap-3 pt-2">
            <button 
              onClick={() => onConfirm(todayMeeting.regId)}
              className="w-full py-4 bg-brand-dark text-white text-[11px] font-bold uppercase tracking-[0.2em] hover:bg-brand-accent shadow-xl transition-all"
            >
              Confirmar Minha Presença
            </button>
            <button 
              onClick={onClose}
              className="text-[9px] uppercase font-bold tracking-widest text-brand-text-soft hover:text-brand-dark transition-all"
            >
              Confirmar mais tarde
            </button>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}

function CSMLogo({ className, variant = "vertical", size = "md" }: { className?: string, variant?: "vertical" | "horizontal", size?: "sm" | "md" | "lg" }) {
  const logoSize = size === "sm" ? "h-8" : size === "md" ? "h-16 md:h-20" : "h-24 md:h-32";
  const titleSize = size === "sm" ? "text-[10px]" : size === "md" ? "text-xl" : "text-2xl md:text-3xl";

  return (
    <div className={cn(
      "flex items-center", 
      variant === "vertical" ? "flex-col text-center" : "gap-4",
      className
    )}>
      <img 
        src={`/logo.png?v=${Date.now()}`} 
        alt="CSM Unidade de Formação" 
        className={cn(logoSize, "w-auto object-contain")} 
        referrerPolicy="no-referrer" 
      />
      <div className={variant === "vertical" ? "mt-2" : ""}>
        <h2 className={cn("font-serif italic text-brand-dark leading-tight whitespace-nowrap", titleSize)}>
          Portal de Inscrição
        </h2>
      </div>
    </div>
  );
}

function Sidebar({ user, onLogout, viewMode, setViewMode, onHome }: { user: UserProfile, onLogout: () => void, viewMode?: "admin" | "user" | "history" | "templates" | "manual", setViewMode?: (m: "admin" | "user" | "history" | "templates" | "manual") => void, onHome: () => void }) {
  const [isManualOpen, setIsManualOpen] = useState(false);
  const [isManualModalOpen, setIsManualModalOpen] = useState(false);

  return (
    <aside className="w-[280px] md:w-64 h-full border-r border-brand-border flex flex-col p-8 space-y-12 bg-white shrink-0">
      <CSMLogo />
      
      <UserManualModal isOpen={isManualModalOpen} onClose={() => setIsManualModalOpen(false)} />
      
      <nav className="flex flex-col space-y-6">
        <div className="space-y-3">
          <p className="text-[11px] uppercase tracking-widest text-brand-text-soft border-b border-brand-border pb-2">Menu Principal</p>
          <ul className="space-y-4 text-sm font-medium">
             <li 
                onClick={() => setViewMode?.("user")}
                className={cn(
                  "flex items-center space-x-3 cursor-pointer transition-colors",
                  viewMode === "user" ? "text-brand-accent" : "text-gray-500 hover:text-brand-accent"
                )}
              >
                <Home size={16} />
                <span>Portal do Utilizador</span>
              </li>
              <li 
                onClick={() => setViewMode?.("history")}
                className={cn(
                  "flex items-center space-x-3 cursor-pointer transition-colors",
                  viewMode === "history" ? "text-brand-accent" : "text-gray-500 hover:text-brand-accent"
                )}
              >
                <CheckCircle2 size={16} />
                <span>Minhas Participações</span>
              </li>
              <li 
                onClick={() => setViewMode?.("manual")}
                className={cn(
                  "flex items-center space-x-3 cursor-pointer transition-colors",
                  viewMode === "manual" ? "text-brand-accent" : "text-gray-500 hover:text-brand-accent"
                )}
              >
                <BookOpen size={16} />
                <span>Manual do Utilizador</span>
              </li>
          </ul>
        </div>

        {user.role === "Administrador" && (
          <div className="space-y-3">
            <p className="text-[11px] uppercase tracking-widest text-brand-text-soft border-b border-brand-border pb-2">Administração</p>
            <ul className="space-y-4 text-sm font-medium">
              <li 
                onClick={() => setViewMode?.("admin")}
                className={cn(
                  "flex items-center space-x-3 cursor-pointer transition-colors",
                  viewMode === "admin" ? "text-brand-accent" : "text-gray-500 hover:text-brand-accent"
                )}
              >
                <Users size={16} />
                <span>Portal de Inscrição</span>
              </li>
              <li 
                onClick={() => setViewMode?.("templates")}
                className={cn(
                  "flex items-center space-x-3 cursor-pointer transition-colors",
                  viewMode === "templates" ? "text-brand-accent" : "text-gray-500 hover:text-brand-accent"
                )}
              >
                <FileText size={16} />
                <span>Modelos (Templates)</span>
              </li>
            </ul>
          </div>
        )}
        <div className="space-y-3">
          <button 
            onClick={() => setIsManualOpen(!isManualOpen)}
            className="flex items-center justify-between w-full text-[11px] uppercase tracking-widest text-brand-text-soft border-b border-brand-border pb-2"
          >
            Manual <ChevronDown size={14} className={cn("transition-transform", isManualOpen ? "rotate-180" : "")} />
          </button>
          <AnimatePresence>
            {isManualOpen && (
              <motion.div 
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="pl-4 space-y-2 overflow-hidden text-sm font-medium"
              >
                <button onClick={() => setViewMode?.("manual")} className="flex items-center gap-2 text-gray-500 hover:text-brand-accent transition-colors">
                  <ExternalLink size={14} /> Abrir na App
                </button>
                <button onClick={() => window.open('/api/download-manual', '_blank')} className="flex items-center gap-2 text-gray-500 hover:text-brand-accent transition-colors">
                  <Download size={14} /> Descarregar PDF
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </nav>
...
        <div className="mt-auto pt-8 border-t border-brand-border">
          <div className="flex items-center space-x-3 mb-6">
            <div className="w-10 h-10 bg-brand-dark rounded-full flex items-center justify-center text-white font-serif italic shrink-0">
              {user.fullName.charAt(0)}
            </div>
            <div className="overflow-hidden">
              <p className="text-xs font-bold truncate">{user.fullName}</p>
              <p className="text-[10px] text-brand-text-soft truncate">{user.email}</p>
            </div>
          </div>
          <button 
            onClick={onLogout}
            className="flex items-center gap-2 text-[10px] uppercase font-bold tracking-widest text-red-600 hover:text-red-800 transition-colors"
          >
            Sair <LogOut size={14} />
          </button>
        </div>
      </aside>
  );
}

function AuthScreen({ isGhostAccount = false, onProfileCreated, showFeedback }: { isGhostAccount?: boolean, onProfileCreated?: (p: UserProfile) => void, showFeedback: (m: string, t?: any) => void }) {
  const [isLogin, setIsLogin] = useState(!isGhostAccount);
  const [email, setEmail] = useState(auth.currentUser?.email || "");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [jobRole, setJobRole] = useState<JobRole>("Juiz de Direito");
  const [workplace, setWorkplace] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [verificationCode, setVerificationCode] = useState("");
  const [generatedCode, setGeneratedCode] = useState("");
  const [isResettingPassword, setIsResettingPassword] = useState(false);

  // Sync state if props change (e.g. during auth transition)
  useEffect(() => {
    if (isGhostAccount) {
      setIsLogin(false);
      if (!email && auth.currentUser?.email) {
        setEmail(auth.currentUser.email);
      }
    }
  }, [isGhostAccount, auth.currentUser?.email]);

  // Debug remounts 
  useEffect(() => {
    console.log("[AUTH_SCREEN] Mounted/Updated. isGhostAccount:", isGhostAccount);
  }, [isGhostAccount]);

  // Sync workplace if jobRole changes
  useEffect(() => {
    const options = WORKPLACES_BY_ROLE[jobRole] || [];
    if (options.length === 1) {
      setWorkplace(options[0]);
    } else if (options.length > 0 && !options.includes(workplace)) {
      setWorkplace("");
    }
  }, [jobRole]);

  const validateEmail = (email: string) => {
    const lowercaseEmail = email.toLowerCase().trim();
    return ALLOWED_DOMAINS.some(domain => lowercaseEmail.endsWith(`@${domain}`));
  };

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const trimmedEmail = email.trim();
      let firebaseUser = auth.currentUser;

      if (!isGhostAccount) {
        if (!isLogin && !validateEmail(trimmedEmail)) {
          throw new Error("O registo requer um email institucional (@juizes-csm.org.pt, @stj.pt ou @csm.org.pt)");
        }

        if (isLogin) {
          let firebaseCred;
          let tempLoginBypass = false;
          try {
            firebaseCred = await signInWithEmailAndPassword(auth, trimmedEmail, password);
            firebaseUser = firebaseCred.user;
          } catch (loginErr: any) {
            console.log("[AUTH] Standard login failed, checking for administrator-assigned temporary password...", loginErr.message);
            try {
              const tempResp = await fetch("/api/auth/temp-login", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email: trimmedEmail, password })
              });
              
              if (tempResp.ok) {
                let tempData;
                try {
                  tempData = await tempResp.json();
                } catch (jsonErr) {
                  throw new Error("O servidor de autenticação respondeu num formato inesperado. Por favor, tente novamente.");
                }

                if (tempData.success && tempData.customToken) {
                  console.log("[AUTH] Temporary password validated. Logging in with custom token...");
                  const tokenCred = await signInWithCustomToken(auth, tempData.customToken);
                  firebaseUser = tokenCred.user;
                  tempLoginBypass = true;
                } else if (tempData.success && tempData.passwordUpdated) {
                  console.log("[AUTH] Temporary password synchronized directly to Auth. Performing login...");
                  firebaseCred = await signInWithEmailAndPassword(auth, trimmedEmail, password);
                  firebaseUser = firebaseCred.user;
                  tempLoginBypass = true;
                } else {
                  throw loginErr;
                }
              } else {
                let errData;
                try {
                  errData = await tempResp.json();
                } catch (jsonErr) {
                  throw new Error("O servidor encontra-se temporariamente indisponível ou a reiniciar. Por favor, tente de novo dentro de instantes.");
                }

                if (errData && errData.error && errData.details) {
                  throw new Error(errData.details);
                } else if (errData && errData.error) {
                  throw new Error(errData.error);
                }
                throw loginErr;
              }
            } catch (tempErr: any) {
              console.error("[AUTH] Temporary login check failed:", tempErr);
              throw tempErr;
            }
          }

          const userDoc = await getDocFromServer(doc(db, "users", firebaseUser.uid));
          if (!userDoc.exists()) {
            setError("Perfil não encontrado. Por favor, preencha os seus dados para completar o registo.");
            setIsLogin(false);
            setLoading(false);
            return;
          }

          // If we logged in via temporary password bypass, update the user's password in Firebase Auth now
          if (tempLoginBypass && auth.currentUser) {
            try {
              console.log("[AUTH] Updating Firebase Auth password to match the temporary password...");
              await updatePassword(auth.currentUser, password);
              console.log("[AUTH] Password updated successfully in Firebase Auth. Clearing temporary password...");
              
              // Clear the temporary password on the backend
              await fetch("/api/auth/clear-temp-password", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ uid: firebaseUser.uid })
              });
              
              showFeedback("Palavra-passe atualizada com sucesso. Use a mesma password nos próximos acessos.", "success");
            } catch (updateErr: any) {
              console.error("[AUTH] Failed to update Firebase Auth password:", updateErr.message);
            }
          }
        } else {
          if (!isVerifying) {
            // Generate and send code
            const code = Math.floor(100000 + Math.random() * 900000).toString();
            setGeneratedCode(code);
            
            try {
              const resp = await fetch("/api/send-registration-code", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email: trimmedEmail, code })
              });
              if (!resp.ok) throw new Error("Falha ao enviar código por email.");
              
              setIsVerifying(true);
              setLoading(false);
              showFeedback("Código enviado para o seu email institucional.", "info");
              return;
            } catch (emailErr: any) {
              throw new Error("Erro ao enviar email de verificação. Por favor, verifique se o email é válido.");
            }
          } else {
            // Check code
            if (verificationCode !== generatedCode) {
              throw new Error("Código de verificação incorreto.");
            }
            
            const cred = await createUserWithEmailAndPassword(auth, trimmedEmail, password);
            firebaseUser = cred.user;

            // Attempt to recover registrations from a previously deleted account (4-day window handled by server)
            try {
              await fetch("/api/recover-registrations", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email: trimmedEmail, newUid: firebaseUser.uid })
              });
            } catch (recoveryErr) {
              console.error("Recovery check failed:", recoveryErr);
            }

            showFeedback("Conta verificada e criada com sucesso!", "success");
            setIsVerifying(false);
          }
        }
      } else {
        if (!validateEmail(firebaseUser?.email || "")) {
          throw new Error(`A conta ${firebaseUser?.email} não tem um domínio institucional permitido. Por favor, utilize outra conta.`);
        }
      }

      if (firebaseUser && (!isLogin || isGhostAccount)) {
        let assignedRole: UserRole = "Utilizador";
        let finalizedProfile: UserProfile | null = null;
        
        try {
          console.log(`[AUTH] Creating profile for UID: ${firebaseUser.uid}...`);
          await runTransaction(db, async (transaction) => {
            const configRef = doc(db, "config", "global");
            const configSnap = await transaction.get(configRef);
            
            if (!configSnap.exists() || !configSnap.data().firstAdminId) {
              assignedRole = "Administrador";
              transaction.set(configRef, { firstAdminId: firebaseUser.uid }, { merge: true });
            }
            
            finalizedProfile = {
              uid: firebaseUser.uid,
              fullName: fullName.trim(),
              jobRole,
              workplace: workplace.trim(),
              email: (firebaseUser.email || trimmedEmail).toLowerCase(),
              role: assignedRole,
              createdAt: Date.now(),
            };
            
            transaction.set(doc(db, "users", firebaseUser.uid), finalizedProfile);
          });
          
          console.log("[AUTH] Profile created successfully.");
          if (finalizedProfile && onProfileCreated) {
            onProfileCreated(finalizedProfile);
          }
        } catch (transactionErr: any) {
          console.error("[AUTH] Transaction error:", transactionErr);
          throw new Error(`Erro ao guardar perfil: ${transactionErr.message}`);
        }
      }
    } catch (err: any) {
      let message = "Ocorreu um erro inesperado";
      if (err.code === "auth/email-already-in-use") {
        message = "Este email já se encontra registado. Por favor, utilize a aba 'Autenticação'.";
        setIsLogin(true);
      } else if (err.code === "auth/invalid-credential" || err.code === "auth/user-not-found" || err.code === "auth/wrong-password") {
        message = "Credenciais inválidas. Verifique o email e a palavra-passe.";
      } else if (err.code === "auth/weak-password") {
        message = "A palavra-passe deve ter pelo menos 6 caracteres.";
      } else {
        message = err.message || message;
      }
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const trimmedEmail = email.trim();
      if (!trimmedEmail) {
        throw new Error("Por favor, introduza o seu email profissional.");
      }
      if (!validateEmail(trimmedEmail)) {
        throw new Error("Por favor, utilize um email profissional válido.");
      }
      await sendPasswordResetEmail(auth, trimmedEmail);
      showFeedback("O link para recuperar a palavra-passe foi enviado para o seu email.", "success");
      setIsResettingPassword(false);
    } catch (err: any) {
      let message = "Ocorreu um erro ao enviar o email de recuperação.";
      if (err.code === "auth/user-not-found") {
        message = "Não existe nenhuma conta associada a este email.";
      } else {
        message = err.message || message;
      }
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  const currentWorkplaces = WORKPLACES_BY_ROLE[jobRole] || [];

  return (
    <div className="min-h-screen flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-[500px] bg-white shadow-2xl p-6 md:p-14 border border-brand-border">
        <div className="flex justify-center mb-8 md:mb-12">
          <CSMLogo size="lg" />
        </div>

        {isGhostAccount ? (
          <div className="mb-8 md:mb-12 p-4 md:p-6 bg-brand-bg border border-brand-border text-center">
            <p className="text-xs font-serif italic text-brand-dark mb-2">Conta identificada: {email}</p>
            <p className="text-[10px] uppercase font-bold tracking-widest text-brand-text-soft">Complete o seu perfil institucional para continuar</p>
          </div>
        ) : !isResettingPassword ? (
          <div className="flex border-b border-brand-border mb-8 md:mb-12">
            <button 
              onClick={() => setIsLogin(true)}
              className={cn(
                "flex-1 pb-4 text-[10px] font-serif uppercase tracking-[0.2em] transition-all",
                isLogin ? "border-b-2 border-brand-dark text-black" : "text-brand-text-soft"
              )}
            >
              Autenticação
            </button>
            <button 
              onClick={() => setIsLogin(false)}
              className={cn(
                "flex-1 pb-4 text-[10px] font-serif uppercase tracking-[0.2em] transition-all",
                !isLogin ? "border-b-2 border-brand-dark text-black" : "text-brand-text-soft"
              )}
            >
              Novo Registo
            </button>
          </div>
        ) : null}

        {isResettingPassword ? (
          <form onSubmit={handlePasswordReset} className="space-y-6 md:space-y-8 animate-fade-in">
            <div className="space-y-2 text-center">
              <h3 className="text-[10px] uppercase font-bold tracking-widest text-brand-dark">Recuperar Palavra-passe</h3>
              <p className="text-[11px] text-brand-text-soft italic leading-relaxed">
                Introduza o seu email institucional para receber um link de recuperação.
              </p>
            </div>

            <div>
              <label className="block text-[10px] tracking-widest font-bold uppercase text-brand-text-soft mb-1">Email Profissional</label>
              <input 
                type="email" required value={email} onChange={e => setEmail(e.target.value)}
                className="w-full border-b border-brand-border py-2 focus:border-brand-accent outline-none bg-transparent italic text-sm"
                placeholder="exemplo@csm.org.pt"
              />
            </div>

            {error && (
              <div className="text-red-500 text-[10px] uppercase font-bold tracking-widest mt-2 flex items-center gap-1 leading-normal">
                <AlertCircle size={14} className="shrink-0" />
                {error}
              </div>
            )}

            <div className="space-y-4">
              <button 
                type="submit"
                disabled={loading}
                className="w-full border-2 border-brand-dark bg-brand-dark text-white py-3 md:py-4 uppercase text-xs font-bold tracking-[0.2em] flex items-center justify-center gap-2 hover:bg-brand-accent hover:border-brand-accent transition-all disabled:opacity-50"
              >
                {loading ? "A processar..." : "Enviar link de recuperação"}
                {!loading && <ChevronRight size={14} />}
              </button>
              
              <button 
                type="button"
                onClick={() => {
                  setIsResettingPassword(false);
                  setError(null);
                }}
                className="w-full text-center text-[10px] uppercase font-bold tracking-widest text-brand-text-soft hover:text-brand-dark transition-colors py-2"
              >
                Voltar
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleAuth} className="space-y-6 md:space-y-8">
            {!isLogin || isGhostAccount ? (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:gap-6">
                  <div>
                    <label className="block text-[10px] tracking-widest font-bold uppercase text-brand-text-soft mb-1">Nome Completo</label>
                    <input 
                      type="text" required value={fullName} onChange={e => setFullName(e.target.value)}
                      className="w-full border-b border-brand-border py-2 focus:border-brand-accent outline-none bg-transparent italic text-sm"
                      placeholder="Ex: Dr. José Silva"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] tracking-widest font-bold uppercase text-brand-text-soft mb-1">Cargo</label>
                    <select 
                      value={jobRole} onChange={e => setJobRole(e.target.value as JobRole)}
                      className="w-full border-b border-brand-border py-2 focus:border-brand-accent outline-none bg-transparent italic text-sm"
                    >
                      {JOB_ROLES.map(role => <option key={role} value={role}>{role}</option>)}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-[10px] tracking-widest font-bold uppercase text-brand-text-soft mb-1">Local de Trabalho</label>
                  <select 
                    required 
                    value={workplace} 
                    onChange={e => setWorkplace(e.target.value)}
                    className="w-full border-b border-brand-border py-2 focus:border-brand-accent outline-none bg-transparent italic text-sm"
                  >
                    <option value="" disabled>Selecione o local de trabalho...</option>
                    {[...currentWorkplaces].sort().map(w => <option key={w} value={w}>{w}</option>)}
                  </select>
                </div>
              </>
            ) : null}

            {!isGhostAccount && (
              <>
                <div>
                  <label className="block text-[10px] tracking-widest font-bold uppercase text-brand-text-soft mb-1">Email Profissional</label>
                  <input 
                    type="email" required value={email} onChange={e => setEmail(e.target.value)}
                    className="w-full border-b border-brand-border py-2 focus:border-brand-accent outline-none bg-transparent italic text-sm"
                    placeholder="exemplo@csm.org.pt"
                  />
                </div>

                <div>
                  <label className="block text-[10px] tracking-widest font-bold uppercase text-brand-text-soft mb-1">Palavra-Passe</label>
                  <input 
                    type="password" required value={password} onChange={e => setPassword(e.target.value)}
                    className="w-full border-b border-brand-border py-2 focus:border-brand-accent outline-none bg-transparent italic text-sm"
                    placeholder="Introduza a sua senha"
                  />
                  {isLogin && (
                    <div className="text-right mt-2">
                      <button 
                        type="button"
                        onClick={() => {
                          setIsResettingPassword(true);
                          setError(null);
                        }}
                        className="text-[9px] uppercase font-bold tracking-widest text-brand-text-soft hover:text-brand-dark hover:underline transition-colors"
                      >
                        Recuperar Password?
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}

            {isVerifying && (
              <motion.div 
                initial={{ opacity: 0, y: 5 }}
                animate={{ opacity: 1, y: 0 }}
                className="p-6 bg-brand-bg border border-brand-accent space-y-4"
              >
                <label className="block text-[10px] tracking-widest font-bold uppercase text-brand-accent mb-1">Código de Verificação</label>
                <input 
                  type="text" required value={verificationCode} onChange={e => setVerificationCode(e.target.value)}
                  className="w-full border-b-2 border-brand-accent py-2 focus:border-brand-dark outline-none bg-transparent font-mono text-center text-2xl tracking-[0.5em]"
                  placeholder="000000"
                  maxLength={6}
                />
                <p className="text-[10px] text-brand-text-soft italic text-center">Insira o código de 6 dígitos enviado para o seu email.</p>
                <button 
                  type="button" 
                  onClick={() => setIsVerifying(false)}
                  className="w-full text-[10px] uppercase font-bold tracking-widest text-brand-text-soft hover:text-brand-dark transition-colors"
                >
                  Voltar atrás
                </button>
              </motion.div>
            )}

            {error && (
              <div className="text-red-500 text-[10px] uppercase font-bold tracking-widest mt-2 flex items-center gap-1 leading-normal">
                <AlertCircle size={14} className="shrink-0" />
                {error}
              </div>
            )}

            <button 
              type="submit"
              disabled={loading}
              className="w-full border-2 border-brand-dark bg-brand-dark text-white py-3 md:py-4 uppercase text-xs font-bold tracking-[0.2em] flex items-center justify-center gap-2 hover:bg-brand-accent hover:border-brand-accent transition-all disabled:opacity-50"
            >
              {loading ? "Processando..." : (isVerifying ? "Verificar Código" : (isLogin ? "Aceder ao Portal" : (isGhostAccount ? "Completar Registo" : "Criar Conta")))}
              {!loading && <ChevronRight size={14} />}
            </button>
            
            {isGhostAccount && (
              <button 
                type="button"
                onClick={() => signOut(auth)}
                className="w-full text-center text-[10px] uppercase font-bold tracking-widest text-brand-text-soft hover:text-red-500 transition-colors"
              >
                Utilizar outra conta
              </button>
            )}
          </form>
        )}

        <p className="text-center text-[10px] tracking-[0.3em] uppercase text-brand-text-soft mt-8 md:mt-12 font-medium">
          Unidade de Formação • CSM
        </p>
      </div>
    </div>
  );
}

// --- Document Management Helpers ---
const handleDecRefAndClean = async (docRef: EventDocument) => {
  if (!docRef.id) return;
  let shouldDeleteFile = false;
  let storagePath = "";
  
  try {
    await runTransaction(db, async (transaction) => {
      const gDocRef = doc(db, "documents", docRef.id);
      const snap = await transaction.get(gDocRef);
      if (!snap.exists()) return;
      const data = snap.data() as GlobalDocument;
      const newCount = (data.refCount || 1) - 1;
      if (newCount <= 0) {
        transaction.delete(gDocRef);
        shouldDeleteFile = true;
        storagePath = data.storagePath;
      } else {
        transaction.update(gDocRef, { refCount: newCount });
      }
    });
    
    if (shouldDeleteFile && storagePath && storage) {
      await deleteObject(ref(storage, storagePath)).catch(e => console.warn("Storage deletion failed:", e));
    }
  } catch (err) {
    console.error("Cleanup error:", err);
  }
};

// --- Admin Trash / Recycle Bin Component ---

function AdminTrash({ 
  user, 
  events, 
  allEventDates, 
  showFeedback 
}: { 
  user: UserProfile, 
  events: AppEvent[], 
  allEventDates: Record<string, EventDate[]>, 
  showFeedback: (m: string, t?: any) => void 
}) {
  const [confirmDeleteEventId, setConfirmDeleteEventId] = useState<string | null>(null);
  const [confirmDeleteDate, setConfirmDeleteDate] = useState<{ eventId: string, dateId: string, label: string } | null>(null);

  const cancelledEvents = events.filter(e => e.isCancelled);

  const cancelledDates: { dateObj: EventDate, event: AppEvent }[] = [];
  events.forEach(evt => {
    const datesOfEvt = allEventDates[evt.id] || [];
    datesOfEvt.forEach(dt => {
      if (dt.isCancelled) {
        cancelledDates.push({ dateObj: dt, event: evt });
      }
    });
  });

  const handleRestoreEvent = async (id: string, name: string) => {
    try {
      await updateDoc(doc(db, "events", id), { isCancelled: false });
      showFeedback(`Evento "${name}" recuperado com sucesso!`, "success");
    } catch (err: any) {
      showFeedback(`Erro ao recuperar evento: ${err.message}`, "error");
    }
  };

  const handleRestoreDate = async (eventId: string, id: string, label: string) => {
    try {
      await updateDoc(doc(db, "events", eventId, "dates", id), { isCancelled: false });
      showFeedback(`Sessão de ${label} recuperada com sucesso!`, "success");
    } catch (err: any) {
      showFeedback(`Erro ao recuperar sessão: ${err.message}`, "error");
    }
  };

  const handleRemoveEventPermanent = async (id: string, name: string) => {
    try {
      const datesSnap = await getDocs(collection(db, "events", id, "dates"));
      const batch = writeBatch(db);
      datesSnap.docs.forEach(dateDoc => {
        batch.delete(dateDoc.ref);
      });
      await batch.commit();

      await deleteDoc(doc(db, "events", id));
      await cleanupRegistrations(id);
      setConfirmDeleteEventId(null);
      showFeedback(`Evento "${name}" foi permanentemente eliminado`, "success");
    } catch (err: any) {
      showFeedback(`Erro ao eliminar permanentemente: ${err.message}`, "error");
    }
  };

  const handleRemoveDatePermanent = async (eventId: string, id: string, label: string) => {
    try {
      await deleteDoc(doc(db, "events", eventId, "dates", id));
      await cleanupRegistrations(eventId, id);
      setConfirmDeleteDate(null);
      showFeedback(`Sessão de ${label} foi permanentemente eliminada`, "success");
    } catch (err: any) {
      showFeedback(`Erro ao eliminar permanentemente: ${err.message}`, "error");
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-10">
      <div>
        <h2 className="text-5xl font-serif tracking-tighter leading-none">Lixeira / Cancelados</h2>
        <p className="text-xs text-brand-text-soft mt-2 uppercase tracking-widest font-bold">Recuperação e Eliminação Permanente de Registos</p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-10">
        {/* Left Column: Cancelled Events */}
        <div className="bg-white p-8 border border-brand-border space-y-6">
          <div className="flex justify-between items-center border-b border-brand-border pb-4">
            <h3 className="text-lg font-bold uppercase tracking-widest text-brand-dark flex items-center gap-2">
              <Calendar size={18} className="text-red-500" /> Eventos Cancelados ({cancelledEvents.length})
            </h3>
          </div>

          {cancelledEvents.length === 0 ? (
            <p className="text-xs italic text-brand-text-soft p-6 text-center">Nenhum evento na lixeira.</p>
          ) : (
            <div className="space-y-4 max-h-[500px] overflow-y-auto pr-2">
              {cancelledEvents.map(evt => (
                <div key={evt.id} className="p-4 bg-brand-bg border border-brand-border space-y-3">
                  <div>
                    <span className="text-[8px] font-bold uppercase tracking-widest px-2 py-0.5 bg-red-50 text-red-600 border border-red-200">
                      {evt.isTemplate ? "Modelo" : "Ciclo / Evento"}
                    </span>
                    <h4 className="text-sm font-bold text-brand-dark mt-1">{evt.name}</h4>
                    <p className="text-[10px] text-brand-text-soft mt-0.5">Criado em {new Date(evt.createdAt).toLocaleDateString("pt-PT")}</p>
                  </div>
                  <div className="flex gap-2 pt-2 border-t border-brand-border/40">
                    <button
                      onClick={() => handleRestoreEvent(evt.id, evt.name)}
                      className="flex-1 bg-white border border-brand-border hover:border-brand-accent text-brand-dark text-[9px] font-bold uppercase tracking-widest py-2 transition-colors flex items-center justify-center gap-1"
                    >
                      <RefreshCw size={10} /> Recuperar
                    </button>
                    <button
                      onClick={() => setConfirmDeleteEventId(evt.id)}
                      className="flex-1 bg-red-50 hover:bg-red-100 text-red-600 text-[9px] font-bold uppercase tracking-widest py-2 transition-colors flex items-center justify-center gap-1 border border-red-200"
                    >
                      <Trash2 size={10} /> Eliminar
                    </button>
                  </div>

                  {confirmDeleteEventId === evt.id && (
                    <div className="mt-3 p-3 bg-red-50 border border-red-200 text-xs text-red-700 space-y-2">
                      <p className="font-semibold">Tem a certeza que deseja eliminar permanentemente este evento e todas as suas sessões? Esta ação é irreversível.</p>
                      <div className="flex gap-2">
                        <button
                          onClick={() => handleRemoveEventPermanent(evt.id, evt.name)}
                          className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white font-bold text-[9px] uppercase tracking-widest"
                        >
                          Sim, Eliminar permanentemente
                        </button>
                        <button
                          onClick={() => setConfirmDeleteEventId(null)}
                          className="px-3 py-1.5 bg-white border border-brand-border text-brand-dark font-bold text-[9px] uppercase tracking-widest"
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right Column: Cancelled Dates */}
        <div className="bg-white p-8 border border-brand-border space-y-6">
          <div className="flex justify-between items-center border-b border-brand-border pb-4">
            <h3 className="text-lg font-bold uppercase tracking-widest text-brand-dark flex items-center gap-2">
              <Clock size={18} className="text-red-500" /> Sessões Canceladas ({cancelledDates.length})
            </h3>
          </div>

          {cancelledDates.length === 0 ? (
            <p className="text-xs italic text-brand-text-soft p-6 text-center">Nenhuma sessão individual na lixeira.</p>
          ) : (
            <div className="space-y-4 max-h-[500px] overflow-y-auto pr-2">
              {cancelledDates.map(({ dateObj, event }) => {
                const formattedDLabel = dateObj.date 
                  ? new Date(dateObj.date).toLocaleDateString("pt-PT") 
                  : "Sem Data";
                const scheduleLabel = `${formattedDLabel} ${dateObj.startTime ? `(${dateObj.startTime}` : ""}${dateObj.endTime ? ` - ${dateObj.endTime})` : ")"}`;

                return (
                  <div key={dateObj.id} className="p-4 bg-brand-bg border border-brand-border space-y-3">
                    <div>
                      <h4 className="text-sm font-bold text-brand-dark">{scheduleLabel}</h4>
                      {dateObj.description && <p className="text-xs italic text-brand-text-soft">{dateObj.description}</p>}
                      <p className="text-[9px] uppercase font-bold tracking-widest text-brand-accent mt-1">
                        Evento Parent: {event.name}
                      </p>
                    </div>
                    <div className="flex gap-2 pt-2 border-t border-brand-border/40">
                      <button
                        onClick={() => handleRestoreDate(event.id, dateObj.id, formattedDLabel)}
                        className="flex-1 bg-white border border-brand-border hover:border-brand-accent text-brand-dark text-[9px] font-bold uppercase tracking-widest py-2 transition-colors flex items-center justify-center gap-1"
                      >
                        <RefreshCw size={10} /> Recuperar
                      </button>
                      <button
                        onClick={() => setConfirmDeleteDate({ eventId: event.id, dateId: dateObj.id, label: formattedDLabel })}
                        className="flex-1 bg-red-50 hover:bg-red-100 text-red-600 text-[9px] font-bold uppercase tracking-widest py-2 transition-colors flex items-center justify-center gap-1 border border-red-200"
                      >
                        <Trash2 size={10} /> Eliminar
                      </button>
                    </div>

                    {confirmDeleteDate?.dateId === dateObj.id && (
                      <div className="mt-3 p-3 bg-red-50 border border-red-200 text-xs text-red-700 space-y-2">
                        <p className="font-semibold">Tem a certeza que deseja eliminar permanentemente esta sessão e todas as suas inscrições correspondentes? Esta ação é irreversível.</p>
                        <div className="flex gap-2">
                          <button
                            onClick={() => handleRemoveDatePermanent(event.id, dateObj.id, formattedDLabel)}
                            className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white font-bold text-[9px] uppercase tracking-widest"
                          >
                            Sim, Eliminar permanentemente
                          </button>
                          <button
                            onClick={() => setConfirmDeleteDate(null)}
                            className="px-3 py-1.5 bg-white border border-brand-border text-brand-dark font-bold text-[9px] uppercase tracking-widest"
                          >
                            Cancelar
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// --- Admin Dashboard Components ---

function AdminDashboard({ 
  user, 
  onLogout, 
  showFeedback, 
  setDescriptionModal, 
  initialView = "events",
  allEventDates = {}
}: { 
  user: UserProfile, 
  onLogout: () => Promise<void>, 
  showFeedback: (m: string, t?: any) => void, 
  setDescriptionModal: (val: { title: string, content: string } | null) => void, 
  key?: string, 
  initialView?: "events" | "users" | "templates" | "archived" | "settings" | "emails" | "trash",
  allEventDates?: Record<string, EventDate[]>
}) {
  const [view, setView] = useState<"events" | "users" | "templates" | "archived" | "settings" | "emails" | "trash">(initialView as any);
  const [events, setEvents] = useState<AppEvent[]>([]);
  const [loading, setLoading] = useState(true);

  const hasSettingsAccess = user?.email?.toLowerCase() === "antonio.j.gomes@juizes-csm.org.pt" || user?.email?.toLowerCase() === "amitomj@gmail.com";

  useEffect(() => {
    const q = query(collection(db, "events"), orderBy("createdAt", "desc"));
    const unsubscribe = onSnapshot(q, async (snap) => {
      const allEvents = snap.docs.map(d => ({ id: d.id, ...d.data() } as AppEvent));
      setEvents(allEvents);
      setLoading(false);

      // Check for auto-archiving
      const now = Date.now();
      const twoDaysInMs = 2 * 24 * 60 * 60 * 1000;
      
      for (const event of allEvents) {
        if (!event.isArchived && !event.isTemplate && event.autoArchiveAfterLastDate) {
          // Get event dates to check the last one
          const datesSnap = await getDocs(query(collection(db, "events", event.id, "dates"), orderBy("date", "desc"), limit(1)));
          if (!datesSnap.empty) {
            const lastDateObj = datesSnap.docs[0].data() as EventDate;
            if (lastDateObj.date) {
              const lastDateMs = new Date(lastDateObj.date).getTime();
              if (now > (lastDateMs + twoDaysInMs)) {
                console.log(`Auto-archiving event: ${event.name}`);
                await updateDoc(doc(db, "events", event.id), { isArchived: true });
              }
            }
          }
        }
      }
    }, (error) => {
      if (auth.currentUser) {
        handleFirestoreError(error, OperationType.LIST, "events");
      }
    });
    
    return () => unsubscribe();
  }, []);

  return (
    <div className="flex-1 flex flex-col h-full bg-brand-bg bg-brand-bg">
      <header className="h-20 border-b border-brand-border px-10 flex items-center justify-between bg-white/50 backdrop-blur-sm sticky top-0 z-10">
        <div className="flex space-x-8 text-xs font-bold uppercase tracking-widest overflow-x-auto no-scrollbar w-full">
          <span className="whitespace-nowrap">Total: {events.length} Eventos</span>
          <span className="text-brand-text-soft">|</span>
          <div className="flex gap-4">
            <button 
              onClick={() => setView("events")}
              className={cn("hover:text-brand-accent transition-colors whitespace-nowrap", view === "events" ? "text-brand-dark underline underline-offset-8" : "text-brand-text-soft")}
            >
              Eventos Ativos
            </button>
            <button 
              onClick={() => setView("templates")}
              className={cn("hover:text-brand-accent transition-colors whitespace-nowrap", view === "templates" ? "text-brand-dark underline underline-offset-8" : "text-brand-text-soft")}
            >
              Modelos (Templates)
            </button>
            <button 
              onClick={() => setView("archived")}
              className={cn("hover:text-brand-accent transition-colors whitespace-nowrap", view === "archived" ? "text-brand-dark underline underline-offset-8" : "text-brand-text-soft")}
            >
              Arquivados
            </button>
            <button 
              onClick={() => setView("users")}
              className={cn("hover:text-brand-accent transition-colors whitespace-nowrap", view === "users" ? "text-brand-dark underline underline-offset-8" : "text-brand-text-soft")}
            >
              Utilizadores
            </button>
            <button 
              onClick={() => setView("emails")}
              className={cn("hover:text-brand-accent transition-colors whitespace-nowrap flex items-center gap-1.5", view === "emails" ? "text-brand-dark underline underline-offset-8" : "text-brand-text-soft")}
            >
              Fila de Envios
            </button>
            {hasSettingsAccess && (
              <button 
                onClick={() => setView("settings")}
                className={cn("hover:text-brand-accent transition-colors whitespace-nowrap flex items-center gap-1.5", view === "settings" ? "text-brand-dark underline underline-offset-8" : "text-brand-text-soft")}
              >
                Definições de Email
              </button>
            )}
            <button 
              onClick={() => setView("trash")}
              className={cn("hover:text-brand-accent transition-colors whitespace-nowrap flex items-center gap-1.5 text-red-600", view === "trash" ? "text-red-700 underline underline-offset-8" : "text-red-500")}
            >
              <Trash2 size={13} /> Lixeira
            </button>
          </div>
        </div>
      </header>
      
      <div className="p-10 flex-1 overflow-y-auto">
        {view === "events" ? (
          <AdminEvents user={user} events={events.filter(e => !e.isTemplate && !e.isArchived && !e.isCancelled)} setEvents={setEvents} showFeedback={showFeedback} setDescriptionModal={setDescriptionModal} />
        ) : view === "templates" ? (
          <AdminEvents user={user} events={events.filter(e => e.isTemplate && !e.isCancelled)} setEvents={setEvents} showFeedback={showFeedback} setDescriptionModal={setDescriptionModal} isTemplateView={true} />
        ) : view === "archived" ? (
          <AdminEvents user={user} events={events.filter(e => !e.isTemplate && e.isArchived && !e.isCancelled)} setEvents={setEvents} showFeedback={showFeedback} setDescriptionModal={setDescriptionModal} isArchivedView={true} />
        ) : view === "emails" ? (
          <AdminEmailQueue user={user} showFeedback={showFeedback} />
        ) : (view === "settings" && hasSettingsAccess) ? (
          <AdminSettings showFeedback={showFeedback} />
        ) : view === "trash" ? (
          <AdminTrash user={user} events={events} allEventDates={allEventDates} showFeedback={showFeedback} />
        ) : (
          <AdminUsers showFeedback={showFeedback} />
        )}
      </div>
    </div>
  );
}

function AdminEvents({ user, events, setEvents, showFeedback, setDescriptionModal, isTemplateView = false, isArchivedView = false }: { user: UserProfile, events: AppEvent[], setEvents: React.Dispatch<React.SetStateAction<AppEvent[]>>, showFeedback: (m: string, t?: any) => void, setDescriptionModal: (val: { title: string, content: string } | null) => void, isTemplateView?: boolean, isArchivedView?: boolean }) {
  const [isAdding, setIsAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newRegType, setNewRegType] = useState<"single" | "multiple">("single");
  const [newMeetingType, setNewMeetingType] = useState<MeetingType | "">("");
  const [isTemplate, setIsTemplate] = useState(isTemplateView);
  const [autoArchive, setAutoArchive] = useState(false);
  const [sessionCount, setSessionCount] = useState(1);
  const [newSameSchedule, setNewSameSchedule] = useState(false);
  const [newStartTime, setNewStartTime] = useState("");
  const [newEndTime, setNewEndTime] = useState("");
  const [newEventDate, setNewEventDate] = useState(isTemplateView ? "" : new Date().toISOString().split("T")[0]);
  const [newDocs, setNewDocs] = useState<EventDocument[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsUploading(true);
    try {
      const storageRef = ref(storage, `documents/${Date.now()}_${file.name}`);
      const uploadTask = await uploadBytes(storageRef, file);
      const url = await getDownloadURL(uploadTask.ref);
      const docId = doc(collection(db, "documents")).id;
      const newDoc: EventDocument = {
        id: docId,
        name: file.name,
        url,
        type: file.name.toLowerCase().endsWith(".pdf") ? "pdf" : "word",
        storagePath: storageRef.fullPath
      };

      await setDoc(doc(db, "documents", docId), { ...newDoc, refCount: 1 });
      setNewDocs(prev => [...prev, newDoc]);
      showFeedback(`Documento "${file.name}" preparado`, "success");
    } catch (err: any) {
      showFeedback(`Erro no upload: ${err.message}`, "error");
    } finally {
      setIsUploading(false);
    }
  };

  const handleAdd = async () => {
    if (!newName || loading) return;
    setLoading(true);
    try {
      const docRef = doc(collection(db, "events"));
      const eventData: Partial<AppEvent> = { 
        name: newName, 
        description: newDesc || "",
        registrationType: newRegType || "single",
        isTemplate: isTemplate,
        autoArchiveAfterLastDate: autoArchive,
        documents: newDocs,
        createdAt: Date.now() 
      };
      if (newMeetingType) {
        eventData.defaultMeetingType = newMeetingType;
      }
      await setDoc(docRef, eventData);

      // Create initial sessions if requested
      if (newRegType === "multiple" && sessionCount > 1) {
        const initialDate = isTemplate ? "" : (newEventDate || new Date().toISOString().split("T")[0]);
        for (let i = 1; i <= sessionCount; i++) {
          const dateRef = doc(collection(db, "events", docRef.id, "dates"));
          const d: any = {
            id: dateRef.id,
            eventId: docRef.id,
            date: initialDate,
            startTime: newSameSchedule ? newStartTime : "",
            endTime: newSameSchedule ? newEndTime : "",
            description: `Sessão ${i}`,
            maxInscriptions: 20,
            currentInscriptions: 0
          };
          if (newMeetingType) d.meetingType = newMeetingType;
          await setDoc(dateRef, d);
        }
      } else if (newRegType === "single" || sessionCount === 1) {
         // Create at least one session record
         const dateRef = doc(collection(db, "events", docRef.id, "dates"));
          const d: any = {
            id: dateRef.id,
            eventId: docRef.id,
            date: isTemplate ? "" : (newEventDate || new Date().toISOString().split("T")[0]),
            startTime: newStartTime || "",
            endTime: newEndTime || "",
            description: "Sessão Única",
            maxInscriptions: 20,
            currentInscriptions: 0
          };
          if (newMeetingType) d.meetingType = newMeetingType;
          await setDoc(dateRef, d);
      }

      setNewName("");
      setNewDesc("");
      setNewRegType("single");
      setSessionCount(1);
      setNewSameSchedule(false);
      setNewStartTime("");
      setNewEndTime("");
      setNewEventDate(isTemplateView ? "" : new Date().toISOString().split("T")[0]);
      setNewDocs([]);
      setAutoArchive(false);
      setIsTemplate(isTemplateView);
      setIsAdding(false);
      showFeedback(isTemplate ? "Modelo criado com sucesso" : "Evento criado com sucesso", "success");
    } catch (err: any) {
      showFeedback(`Erro ao criar: ${err.message}`, "error");
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const event = events.find(e => e.id === id);
      if (event) {
        const notifyProcess = async () => {
          try {
            const datesSnap = await getDocs(collection(db, "events", id, "dates"));
            const eventDates = datesSnap.docs.map(doc => ({ id: doc.id, date: doc.data().date }));
            
            const regQ = query(collection(db, "registrations"), where("eventId", "==", id));
            const regSnap = await getDocs(regQ);
            const eventRegistrations = regSnap.docs.map(doc => doc.data());
            const userIds = Array.from(new Set(eventRegistrations.map(r => r.userId)));
            
            const usersMap: Record<string, { fullName: string; email: string }> = {};
            if (userIds.length > 0) {
              await Promise.all(userIds.map(async (uid) => {
                const userSnap = await getDoc(doc(db, "users", uid));
                if (userSnap.exists()) {
                  const uData = userSnap.data();
                  if (uData.email) {
                    usersMap[uid] = {
                      fullName: uData.fullName || "Utilizador",
                      email: uData.email
                    };
                  }
                }
              }));
            }
            
            for (const d of eventDates) {
              const dateRegs = eventRegistrations.filter(r => r.dateId === d.id);
              const recipients = dateRegs
                .map(r => usersMap[r.userId])
                .filter(Boolean);
              
              if (recipients.length > 0) {
                let formattedDate = "";
                if (d.date) {
                  try {
                    const parsedDate = new Date(d.date);
                    if (!isNaN(parsedDate.getTime())) {
                      formattedDate = parsedDate.toLocaleDateString("pt-PT");
                    }
                  } catch (err) {
                    console.error("Error parsing date in handleDelete:", err);
                  }
                }
                await notifyCancellation(event.name, formattedDate, recipients); 
              }
            }

          } catch (e) { console.error("Notification process failed:", e); }
        };
        await notifyProcess(); // Await this to ensure notifications are sent first
      }

      await updateDoc(doc(db, "events", id), { isCancelled: true, cancelledAt: Date.now() });
      showFeedback("Evento movido para a Lixeira com sucesso", "success");
    } catch (err: any) {
      showFeedback(`Erro ao cancelar: ${err.message}`, "error");
      handleFirestoreError(err, OperationType.DELETE, `events/${id}`);
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-10">
      <div className="flex justify-between items-end">
        <div>
          <h2 className="text-5xl font-serif tracking-tighter leading-none">
            {isTemplateView ? "Modelos de Eventos" : isArchivedView ? "Arquivo de Eventos" : "Portal de Inscrição"}
          </h2>
          <p className="text-xs text-brand-text-soft mt-2 uppercase tracking-widest font-bold">Unidade de Formação • CSM</p>
        </div>
        <div className="flex gap-4">
          <button 
            onClick={() => setShowExportModal(true)}
            className="border-2 border-brand-dark text-brand-dark px-6 py-3 text-xs font-bold uppercase tracking-widest hover:bg-brand-dark hover:text-white transition-all shadow-sm flex items-center gap-2"
          >
            <Download size={16} /> Exportação Avançada
          </button>
          {!isArchivedView && (
            <button 
              onClick={() => setIsAdding(true)}
              className="bg-brand-dark text-white px-8 py-3 text-xs font-bold uppercase tracking-widest hover:bg-brand-accent transition-all shadow-lg"
            >
              + {isTemplateView ? "Criar Novo Modelo" : "Criar Novo Evento"}
            </button>
          )}
        </div>
      </div>

      <AnimatePresence>
        {showExportModal && (
          <AdminExportModal 
            user={user}
            events={events} 
            showFeedback={showFeedback} 
            onClose={() => setShowExportModal(false)} 
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {isAdding && (
          <motion.div 
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            className="overflow-hidden"
          >
            <div className="bg-white border border-brand-accent/30 p-10 flex flex-col space-y-8 shadow-xl">
              <div className="space-y-1">
                <h4 className="text-xl font-serif italic">Configuração de Novo Evento</h4>
                <p className="text-xs text-brand-text-soft">Preencha os campos abaixo para disponibilizar um novo evento.</p>
              </div>

              <form onSubmit={(e) => { e.preventDefault(); handleAdd(); }} className="grid grid-cols-1 md:grid-cols-2 gap-8">
                <div className="space-y-6">
                  <div>
                    <label className="text-[10px] uppercase font-bold text-brand-text-soft block mb-1 tracking-widest">Nome do Evento</label>
                    <input 
                      type="text" required value={newName} onChange={e => setNewName(e.target.value)}
                      placeholder="Nome oficial..." 
                      className="w-full border-b border-brand-border py-2 text-sm focus:outline-none focus:border-brand-accent bg-transparent italic"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] uppercase font-bold text-brand-text-soft block mb-1 tracking-widest">Descrição detalhada</label>
                    <textarea 
                      value={newDesc} onChange={e => setNewDesc(e.target.value)}
                      placeholder="Informação completa..." 
                      className="w-full border border-brand-border p-3 text-sm focus:outline-none focus:border-brand-accent bg-transparent italic min-h-[120px]"
                    />
                  </div>
                </div>
                
                <div className="space-y-6">
                  <div>
                    <label className="text-[10px] uppercase font-bold text-brand-text-soft block mb-1 tracking-widest">Tipo de Sessão (Opcional)</label>
                    <div className="flex gap-4">
                      <button type="button" onClick={() => setNewMeetingType(newMeetingType === "presencial" ? "" : "presencial")} className={cn("flex-1 py-3 text-[10px] font-bold uppercase border tracking-widest transition-all", newMeetingType === "presencial" ? "bg-brand-dark text-white border-brand-dark" : "bg-white text-brand-text-soft border-brand-border")}>Presencial</button>
                      <button type="button" onClick={() => setNewMeetingType(newMeetingType === "à distância" ? "" : "à distância")} className={cn("flex-1 py-3 text-[10px] font-bold uppercase border tracking-widest transition-all", newMeetingType === "à distância" ? "bg-brand-dark text-white border-brand-dark" : "bg-white text-brand-text-soft border-brand-border")}>À Distância</button>
                    </div>
                  </div>
                  <div>
                    <label className="text-[10px] uppercase font-bold text-brand-text-soft block mb-1 tracking-widest">Tipo de Inscrição</label>
                    <div className="flex gap-4">
                      <button type="button" onClick={() => setNewRegType("single")} className={cn("flex-1 py-3 text-[10px] font-bold uppercase border tracking-widest transition-all", newRegType === "single" ? "bg-brand-dark text-white border-brand-dark" : "bg-white text-brand-text-soft border-brand-border")}>Apenas 1 Data</button>
                      <button type="button" onClick={() => setNewRegType("multiple")} className={cn("flex-1 py-3 text-[10px] font-bold uppercase border tracking-widest transition-all", newRegType === "multiple" ? "bg-brand-dark text-white border-brand-dark" : "bg-white text-brand-text-soft border-brand-border")}>Múltiplas Datas</button>
                    </div>
                  </div>
                  {newRegType === "single" && (
                    <div className="bg-brand-bg p-4 border border-brand-border space-y-4">
                      {!isTemplate && (
                        <div>
                          <label className="text-[10px] uppercase font-bold text-brand-text-soft block mb-1 tracking-widest">Data do Evento</label>
                          <input 
                            type="date" 
                            required={!isTemplate}
                            value={newEventDate} 
                            onChange={e => setNewEventDate(e.target.value)} 
                            className="w-full border-b border-brand-border py-2 text-sm focus:outline-none focus:border-brand-accent bg-transparent italic"
                          />
                        </div>
                      )}
                      <div className="flex gap-4">
                        <div className="flex-1">
                          <label className="text-[10px] uppercase font-bold text-brand-text-soft block mb-1 tracking-widest">Hora de Início</label>
                          <input 
                            type="time" 
                            value={newStartTime} 
                            onChange={e => setNewStartTime(e.target.value)} 
                            className="w-full border-b border-brand-border py-2 text-sm focus:outline-none focus:border-brand-accent bg-transparent italic"
                          />
                        </div>
                        <div className="flex-1">
                          <label className="text-[10px] uppercase font-bold text-brand-text-soft block mb-1 tracking-widest">Hora de Fim</label>
                          <input 
                            type="time" 
                            value={newEndTime} 
                            onChange={e => setNewEndTime(e.target.value)} 
                            className="w-full border-b border-brand-border py-2 text-sm focus:outline-none focus:border-brand-accent bg-transparent italic"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                  {newRegType === "multiple" && (
                    <div className="space-y-4">
                      <div>
                        <label className="text-[10px] uppercase font-bold text-brand-text-soft block mb-1 tracking-widest">Número de Sessões/Datas</label>
                        <input 
                          type="number" min="1" max="20" value={sessionCount} onChange={e => setSessionCount(parseInt(e.target.value) || 1)}
                          className="w-full border-b border-brand-border py-2 text-sm focus:outline-none focus:border-brand-accent bg-transparent italic"
                        />
                      </div>
                      {!isTemplate && (
                        <div>
                          <label className="text-[10px] uppercase font-bold text-brand-text-soft block mb-1 tracking-widest">Data da 1ª Sessão</label>
                          <input 
                            type="date" 
                            required={!isTemplate}
                            value={newEventDate} 
                            onChange={e => setNewEventDate(e.target.value)} 
                            className="w-full border-b border-brand-border py-2 text-sm focus:outline-none focus:border-brand-accent bg-transparent italic"
                          />
                        </div>
                      )}
                      <div className="bg-brand-bg p-4 border border-brand-border space-y-4">
                        <label className="flex items-center gap-2 cursor-pointer group">
                          <input 
                            type="checkbox" 
                            checked={newSameSchedule}
                            onChange={() => setNewSameSchedule(!newSameSchedule)}
                            className="w-4 h-4 accent-brand-dark"
                          />
                          <span className="text-[10px] uppercase font-bold text-brand-text-soft tracking-widest">Horário igual em todas as datas?</span>
                        </label>
                        {newSameSchedule && (
                          <div className="flex gap-4">
                            <div className="flex-1">
                              <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Início</label>
                              <input type="time" value={newStartTime} onChange={e => setNewStartTime(e.target.value)} className="w-full border-b border-brand-border bg-transparent outline-none py-1 text-xs" />
                            </div>
                            <div className="flex-1">
                              <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Fim</label>
                              <input type="time" value={newEndTime} onChange={e => setNewEndTime(e.target.value)} className="w-full border-b border-brand-border bg-transparent outline-none py-1 text-xs" />
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="flex items-center gap-2 cursor-pointer group mt-2">
                       <input 
                        type="checkbox" 
                        checked={isTemplate}
                        onChange={() => setIsTemplate(!isTemplate)}
                        className="w-4 h-4 accent-brand-dark"
                      />
                      <span className="text-[10px] uppercase font-bold text-brand-text-soft tracking-widest">Definir como Modelo</span>
                    </label>
                    {!isTemplate && (
                      <label className="flex items-center gap-2 cursor-pointer group">
                        <input 
                          type="checkbox" 
                          checked={autoArchive} 
                          onChange={e => setAutoArchive(e.target.checked)}
                          className="w-4 h-4 rounded-none border-brand-border text-brand-accent focus:ring-0"
                        />
                        <span className="text-[10px] uppercase font-bold text-brand-text-soft tracking-widest">Auto-arquivar 2 dias após última data</span>
                      </label>
                    )}
                  </div>
                  <div className="space-y-6">
                    <label className="text-[10px] uppercase font-bold text-brand-text-soft block mb-1 tracking-widest text-center">Documentação (PDF/Word)</label>
                    <div className="flex flex-wrap gap-2 mb-4">
                      {newDocs.map(doc => (
                        <div key={doc.id} className="bg-brand-bg px-3 py-1 border border-brand-border flex items-center gap-2 group">
                          <span className="text-[10px] font-medium">{doc.name}</span>
                          <button type="button" onClick={() => setNewDocs(prev => prev.filter(d => d.id !== doc.id))} className="text-red-400 opacity-0 group-hover:opacity-100 transition-opacity">
                            <X size={10} />
                          </button>
                        </div>
                      ))}
                    </div>
                    <label className="flex items-center justify-center border-2 border-dashed border-brand-border py-4 cursor-pointer hover:bg-brand-bg transition-all">
                      <input type="file" multiple accept=".pdf,.doc,.docx" onChange={handleFileChange} className="hidden" />
                      <div className="text-center">
                        <Upload size={20} className="mx-auto text-brand-text-soft mb-1" />
                        <span className="text-[9px] uppercase font-bold tracking-widest text-brand-text-soft">{isUploading ? "A carregar..." : "Anexar ficheiros"}</span>
                      </div>
                    </label>
                  </div>

                  <div className="pt-4 flex gap-4">
                    <button type="submit" disabled={loading} className="flex-1 bg-brand-dark text-white py-4 text-xs font-bold uppercase tracking-[0.2em] hover:bg-brand-accent shadow-md">{loading ? "A Salvar..." : "Criar Evento"}</button>
                    <button type="button" onClick={() => setIsAdding(false)} className="flex-1 border-2 border-brand-border py-4 text-xs font-bold uppercase tracking-[0.2em] hover:bg-gray-50">Cancelar</button>
                  </div>
                </div>
              </form>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="grid grid-cols-1 gap-6">
        {events.map((event) => (
          <AdminEventCard 
            key={event.id} 
            event={event} 
            user={user}
            showFeedback={showFeedback}
            onDelete={() => handleDelete(event.id)} 
            setDescriptionModal={setDescriptionModal}
          />
        ))}
        {events.length === 0 && !isAdding && (
          <div className="p-20 border border-dashed border-brand-border text-center bg-white">
            <Calendar className="mx-auto text-brand-text-soft mb-4 opacity-20" size={48} />
            <p className="text-xs uppercase tracking-widest text-brand-text-soft italic">A lista de eventos está vazia</p>
            <button onClick={() => setIsAdding(true)} className="mt-4 text-brand-accent text-[10px] font-bold uppercase tracking-widest hover:underline">Começar agora</button>
          </div>
        )}
      </div>
    </div>
  );
}

interface AdminEventCardProps {
  event: AppEvent;
  user: UserProfile;
  showFeedback: (m: string, t?: any) => void;
  onDelete: () => void | Promise<void>;
  setDescriptionModal: (val: { title: string, content: string } | null) => void;
  key?: any;
}

function AdminEventCard({ event, user, onDelete, showFeedback, setDescriptionModal }: AdminEventCardProps) {
  const [dates, setDates] = useState<EventDate[]>([]);
  const [isAddingDate, setIsAddingDate] = useState(false);
  const [isAddingDateLoading, setIsAddingDateLoading] = useState(false);
  const [newDate, setNewDate] = useState("");
  const [newStartTime, setNewStartTime] = useState("");
  const [newEndTime, setNewEndTime] = useState("");
  const [newMax, setNewMax] = useState(20);
  const [newLink, setNewLink] = useState("");
  const [newDateDesc, setNewDateDesc] = useState("");
  const [newMeetingType, setNewMeetingType] = useState<MeetingType | "">("");

  const [editingDateId, setEditingDateId] = useState<string | null>(null);
  const [editDate, setEditDate] = useState("");
  const [editStartTime, setEditStartTime] = useState("");
  const [editEndTime, setEditEndTime] = useState("");
  const [editMax, setEditMax] = useState(20);
  const [editLink, setEditLink] = useState("");
  const [editDateDesc, setEditDateDesc] = useState("");
  const [editMeetingType, setEditMeetingType] = useState<MeetingType | "">("");

  const [cloningNameInput, setCloningNameInput] = useState(event.name);
  const [isCloningLoading, setIsCloningLoading] = useState(false);

  const [editSameSchedule, setEditSameSchedule] = useState(false);
  const [editGlobalStartTime, setEditGlobalStartTime] = useState("");
  const [editGlobalEndTime, setEditGlobalEndTime] = useState("");

  const [editDateRoles, setEditDateRoles] = useState<JobRole[]>([]);
  const [editDateWorkplaces, setEditDateWorkplaces] = useState<string[]>([]);
  const [editDateDocs, setEditDateDocs] = useState<EventDocument[]>([]);

  const [dateDocName, setDateDocName] = useState("");
  const [dateDocUrl, setDateDocUrl] = useState("");

  const [isEditingName, setIsEditingName] = useState(false);
  const [tempName, setTempName] = useState(event.name);
  const [tempDesc, setTempDesc] = useState(event.description || "");
  const [tempRegType, setTempRegType] = useState<"single" | "multiple">(event.registrationType || "single");
  const [tempAutoArchive, setTempAutoArchive] = useState(event.autoArchiveAfterLastDate || false);
  const [tempMeetingType, setTempMeetingType] = useState<MeetingType | "">((event.defaultMeetingType as MeetingType) || "");

  const [isEditingEventDetails, setIsEditingEventDetails] = useState(false);
  const [isDatesExpanded, setIsDatesExpanded] = useState(false);
  
  const [isConvertingToTemplate, setIsConvertingToTemplate] = useState(false);
  const [templateNameInput, setTemplateNameInput] = useState(`Modelo: ${event.name}`);
  const [isConversionLoading, setIsConversionLoading] = useState(false);

  const [isCloning, setIsCloning] = useState(false);

  const [eventRoles, setEventRoles] = useState<JobRole[]>(event.restrictedJobRoles || []);
  const [eventWorkplaces, setEventWorkplaces] = useState<string[]>(event.restrictedWorkplaces || []);
  const [eventDocs, setEventDocs] = useState<EventDocument[]>(event.documents || []);

  const [docName, setDocName] = useState("");
  const [docUrl, setDocUrl] = useState("");
  const [isUploading, setIsUploading] = useState(false);

  const [globalDocs, setGlobalDocs] = useState<GlobalDocument[]>([]);
  const [showGlobalDocPicker, setShowGlobalDocPicker] = useState<"event" | "date" | null>(null);

  useEffect(() => {
    const q = query(collection(db, "documents"), orderBy("name", "asc"));
    const unsubscribe = onSnapshot(q, (snap) => {
      setGlobalDocs(snap.docs.map(d => ({ ...d.data(), id: d.id } as GlobalDocument)));
    }, (error) => {
      if (auth.currentUser) {
        handleFirestoreError(error, OperationType.LIST, "documents");
      }
    });
    return () => unsubscribe();
  }, []);

  const handleAssociateExisting = async (docToLink: GlobalDocument, target: "event" | "date") => {
    try {
      await updateDoc(doc(db, "documents", docToLink.id), {
        refCount: increment(1)
      });
      const newDoc: EventDocument = {
        id: docToLink.id,
        name: docToLink.name,
        url: docToLink.url,
        type: docToLink.type,
        storagePath: docToLink.storagePath
      };

      if (target === "event") {
        setEventDocs(prev => [...prev, newDoc]);
      } else {
        setEditDateDocs(prev => [...prev, newDoc]);
      }
      setShowGlobalDocPicker(null);
      showFeedback(`Documento "${docToLink.name}" associado`, "success");
    } catch (err: any) {
      showFeedback(`Erro ao associar: ${err.message}`, "error");
    }
  };

  const handleFileUpload = async (file: File, target: "event" | "date") => {
    if (!file) return;
    
    // Size check - limit to 10MB
    if (file.size > 10 * 1024 * 1024) {
      showFeedback("O ficheiro é demasiado grande. Limite de 10MB.", "error");
      return;
    }

    setIsUploading(true);
    try {
      console.log("Iniciando upload...", { fileName: file.name, fileSize: file.size, fileType: file.type });
      
      if (!storage) {
        throw new Error("Firebase Storage não está inicializado.");
      }

      const docId = doc(collection(db, "documents")).id;
      const storageRef = ref(storage, `documents/${event.id}/${docId}_${file.name}`);
      console.log("Referência de storage criada:", storageRef.fullPath);
      
      const metadata = {
        contentType: file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream'),
      };

      const snapshot = await uploadBytes(storageRef, file, metadata);
      console.log("Upload concluído com sucesso.");
      const url = await getDownloadURL(snapshot.ref);
      
      const newDoc: EventDocument = {
        id: docId,
        name: file.name,
        url,
        type: file.name.toLowerCase().endsWith(".pdf") ? "pdf" : "word",
        storagePath: storageRef.fullPath
      };

      // Create global entry
      await setDoc(doc(db, "documents", docId), {
        ...newDoc,
        refCount: 1
      });

      if (target === "event") {
        setEventDocs(prev => [...prev, newDoc]);
      } else {
        setEditDateDocs(prev => [...prev, newDoc]);
      }
      showFeedback(`Documento "${file.name}" carregado e associado`, "success");
    } catch (err: any) {
      console.error("Erro detalhado no upload:", err);
      let errorMsg = err.message;
      if (err.code === 'storage/unauthorized') {
        errorMsg = "Sem permissão para carregar ficheiros. Por favor, verifique as regras do Firebase Storage no console.";
      } else if (err.code === 'storage/retry-limit-exceeded') {
        errorMsg = "O tempo limite de upload foi excedido. Tente novamente.";
      } else if (err.code === 'storage/no-default-bucket') {
        errorMsg = "O balde (bucket) de storage não está configurado corretamente.";
      }
      showFeedback(`Erro no upload: ${errorMsg}`, "error");
    } finally {
      setIsUploading(false);
    }
  };

  const [confirmDeleteEvent, setConfirmDeleteEvent] = useState(false);
  const [confirmDeleteDateId, setConfirmDeleteDateId] = useState<string | null>(null);

  useEffect(() => {
    const q = query(collection(db, "events", event.id, "dates"), orderBy("date", "asc"));
    const unsubscribe = onSnapshot(q, (snap) => {
      setDates(snap.docs.map(d => ({ id: d.id, ...d.data() } as EventDate)).filter(d => !d.isCancelled));
    }, (error: any) => {
      if (auth.currentUser && error.code !== 'permission-denied') {
        handleFirestoreError(error, OperationType.LIST, `events/${event.id}/dates`);
      }
    });
    return () => unsubscribe();
  }, [event.id]);

  const handleUpdateEventDetails = async () => {
    try {
      const updatedData: Record<string, any> = {
        description: tempDesc || "",
        registrationType: tempRegType || "single",
        autoArchiveAfterLastDate: tempAutoArchive || false,
        restrictedJobRoles: eventRoles || [],
        restrictedWorkplaces: eventWorkplaces || [],
        documents: eventDocs || []
      };
      if (tempMeetingType) {
        updatedData.defaultMeetingType = tempMeetingType;
      } else {
        updatedData.defaultMeetingType = deleteField();
      }
      await updateDoc(doc(db, "events", event.id), updatedData);
      event.description = tempDesc;
      event.registrationType = tempRegType;
      event.autoArchiveAfterLastDate = tempAutoArchive;
      event.defaultMeetingType = tempMeetingType || undefined;
      event.restrictedJobRoles = eventRoles;
      event.restrictedWorkplaces = eventWorkplaces;
      event.documents = eventDocs;

      if (editSameSchedule && (editGlobalStartTime || editGlobalEndTime)) {
        const batch = writeBatch(db);
        dates.forEach(d => {
          batch.update(doc(db, "events", event.id, "dates", d.id), {
            startTime: editGlobalStartTime || "",
            endTime: editGlobalEndTime || ""
          });
        });
        await batch.commit();
      }

      setIsEditingEventDetails(false);
      showFeedback("Detalhes do evento atualizados", "success");
    } catch (err: any) {
      showFeedback(`Erro ao atualizar detalhes: ${err.message}`, "error");
    }
  };

  const allWorkplaces = Object.values(WORKPLACES_BY_ROLE).flat().sort();

  const handleUpdateName = async () => {
    if (!tempName || tempName === event.name) {
      setIsEditingName(false);
      return;
    }
    try {
      await updateDoc(doc(db, "events", event.id), { name: tempName });
      event.name = tempName;
      setIsEditingName(false);
      showFeedback("Nome do evento atualizado", "success");
    } catch (err: any) {
      showFeedback(`Erro ao atualizar nome: ${err.message}`, "error");
    }
  };

  const handleConvertToTemplate = async () => {
    if (!templateNameInput || isConversionLoading) return;
    setIsConversionLoading(true);
    try {
      const docRef = doc(collection(db, "events"));
      const templateData: Partial<AppEvent> = { 
        name: templateNameInput, 
        description: event.description || "",
        registrationType: event.registrationType || "single",
        restrictedJobRoles: event.restrictedJobRoles || [],
        restrictedWorkplaces: event.restrictedWorkplaces || [],
        documents: event.documents || [],
        isTemplate: true,
        createdAt: Date.now() 
      };
      await setDoc(docRef, templateData);

      // Clone Dates but with blank date values
      const datesSnap = await getDocs(collection(db, "events", event.id, "dates"));
      for (const dDoc of datesSnap.docs) {
        const dData = dDoc.data();
        const newDateRef = doc(collection(db, "events", docRef.id, "dates"));
        await setDoc(newDateRef, {
          id: newDateRef.id,
          eventId: docRef.id,
          date: "", // Reset dates to blank for template
          startTime: dData.startTime || "",
          endTime: dData.endTime || "",
          description: dData.description || "",
          maxInscriptions: dData.maxInscriptions || 20,
          meetingLink: dData.meetingLink || "",
          restrictedJobRoles: dData.restrictedJobRoles || [],
          restrictedWorkplaces: dData.restrictedWorkplaces || [],
          documents: dData.documents || [],
          currentInscriptions: 0 
        });
      }

      setIsConvertingToTemplate(false);
      showFeedback("Evento convertido em modelo com sucesso! Disponível no menu 'Modelos'.", "success");
    } catch (err: any) {
      showFeedback(`Erro ao converter para modelo: ${err.message}`, "error");
    } finally {
      setIsConversionLoading(false);
    }
  };

  const handleClone = async () => {
    if (!cloningNameInput || isCloningLoading) return;
    setIsCloningLoading(true);
    try {
      const docRef = doc(collection(db, "events"));
      const clonedData: Partial<AppEvent> = { 
        name: cloningNameInput, 
        description: event.description || "",
        registrationType: event.registrationType || "single",
        restrictedJobRoles: event.restrictedJobRoles || [],
        restrictedWorkplaces: event.restrictedWorkplaces || [],
        documents: event.documents || [],
        isTemplate: false,
        createdAt: Date.now() 
      };
      await setDoc(docRef, clonedData);

      // Clone Dates
      const datesSnap = await getDocs(collection(db, "events", event.id, "dates"));
      for (const dDoc of datesSnap.docs) {
        const dData = dDoc.data();
        const newDateRef = doc(collection(db, "events", docRef.id, "dates"));
        await setDoc(newDateRef, {
          id: newDateRef.id,
          eventId: docRef.id,
          date: dData.date || "",
          startTime: dData.startTime || "",
          endTime: dData.endTime || "",
          description: dData.description || "",
          maxInscriptions: dData.maxInscriptions || 20,
          meetingLink: dData.meetingLink || "",
          restrictedJobRoles: dData.restrictedJobRoles || [],
          restrictedWorkplaces: dData.restrictedWorkplaces || [],
          documents: dData.documents || [],
          currentInscriptions: 0 // Reset inscriptions for the new event
        });
      }

      setIsCloning(false);
      showFeedback("Evento criado a partir do modelo! Agora pode editá-lo na lista de Eventos Ativos.", "success");
    } catch (err: any) {
      showFeedback(`Erro ao clonar modelo: ${err.message}`, "error");
    } finally {
      setIsCloningLoading(false);
    }
  };

  const handleAddDate = async () => {
    if (!newDate || isAddingDateLoading) return;
    setIsAddingDateLoading(true);
    try {
      const dateRef = doc(collection(db, "events", event.id, "dates"));
      const d: EventDate = {
        id: dateRef.id,
        eventId: event.id,
        date: newDate,
        startTime: newStartTime || "",
        endTime: newEndTime || "",
        description: newDateDesc || "",
        maxInscriptions: newMax,
        meetingLink: newLink || "",
        currentInscriptions: 0
      };
      if (newMeetingType) {
        d.meetingType = newMeetingType;
      }
      await setDoc(dateRef, d);
      setIsAddingDate(false);
      setNewDate("");
      setNewStartTime("");
      setNewEndTime("");
      setNewDateDesc("");
      setNewMax(20);
      setNewLink("");
      showFeedback("Data adicionada com sucesso", "success");
    } catch (err: any) {
      showFeedback(`Erro ao adicionar data: ${err.message}`, "error");
    } finally {
      setIsAddingDateLoading(false);
    }
  };

  const handleUpdateDate = async (id: string) => {
    try {
      const dateRef = doc(db, "events", event.id, "dates", id);
      const updatedData = {
        date: editDate || "",
        startTime: editStartTime || "",
        endTime: editEndTime || "",
        description: editDateDesc || "",
        maxInscriptions: editMax || 20,
        meetingLink: editLink || "",
        restrictedJobRoles: editDateRoles || [],
        restrictedWorkplaces: editDateWorkplaces || [],
        documents: editDateDocs || [],
        meetingType: editMeetingType || ""
      };
      await updateDoc(dateRef, updatedData);
      setEditingDateId(null);
      showFeedback("Data atualizada com sucesso", "success");
    } catch (err: any) {
      showFeedback(`Erro ao atualizar data: ${err.message}`, "error");
    }
  };

  const handleDeleteDate = async (id: string) => {
    try {
      const dateObj = dates.find(d => d.id === id);

      if (dateObj) {
        const notifyDateProcess = async () => {
          try {
            const regQ = query(collection(db, "registrations"), where("dateId", "==", id));
            const regSnap = await getDocs(regQ);
            const userIds = Array.from(new Set(regSnap.docs.map(doc => doc.data().userId)));
            
            const recipients: { fullName: string; email: string }[] = [];
            if (userIds.length > 0) {
              await Promise.all(userIds.map(async (uid) => {
                const userSnap = await getDoc(doc(db, "users", uid));
                if (userSnap.exists()) {
                  const uData = userSnap.data();
                  if (uData.email) {
                    recipients.push({
                      fullName: uData.fullName || "Utilizador",
                      email: uData.email
                    });
                  }
                }
              }));
            }
            
            if (recipients.length > 0) {
              let formattedDate = "";
              if (dateObj.date) {
                try {
                  const cleanedDate = new Date(dateObj.date);
                  if (!isNaN(cleanedDate.getTime())) {
                    formattedDate = cleanedDate.toLocaleDateString("pt-PT");
                  }
                } catch (e) {
                  console.error("Error parsing date in notifyDateProcess:", e);
                }
              }
              await notifyCancellation(event.name, formattedDate, recipients);
            }
          } catch (e) { console.error("Notification process failed (date):", e); }
        };
        await notifyDateProcess();
      }

      await updateDoc(doc(db, "events", event.id, "dates", id), { isCancelled: true, cancelledAt: Date.now() });
      showFeedback("Sessão movida para a Lixeira com sucesso", "success");
    } catch (err: any) {
      showFeedback(`Erro ao cancelar data: ${err.message}`, "error");
      handleFirestoreError(err, OperationType.DELETE, `events/${event.id}/dates/${id}`);
    }
  };

  const handleDownloadExcel = async () => {
    try {
      console.log("Starting Excel export for event:", event.id);
      const q = query(collection(db, "registrations"), where("eventId", "==", event.id));
      const snap = await getDocs(q);
      
      if (snap.empty) {
        showFeedback("Não existem participantes inscritos neste evento para exportar.", "info");
        return;
      }

      console.log(`Found ${snap.docs.length} registrations. Fetching user details...`);

      // Get unique userIds
      const userIds = Array.from(new Set(snap.docs.map(d => d.data().userId)));
      
      // Fetch user data for all involved users
      const usersMap: Record<string, any> = {};
      await Promise.all(userIds.map(async (uid) => {
        const uSnap = await getDoc(doc(db, "users", uid));
        if (uSnap.exists()) {
          usersMap[uid] = uSnap.data();
        }
      }));

      const participants = snap.docs.map(regDoc => {
        const reg = regDoc.data();
        const userData = usersMap[reg.userId];
        if (userData) {
          const dateObj = dates.find(d => d.id === reg.dateId);
          return {
            fullName: userData.fullName,
            email: userData.email,
            jobRole: userData.jobRole,
            workplace: userData.workplace,
            eventDate: dateObj ? (new Date(dateObj.date).toLocaleDateString("pt-PT")) : "N/A",
            confirmedParticipation: reg.confirmedParticipation || false
          };
        }
        return null;
      }).filter(p => p !== null);

      console.log(`Sending ${participants.length} participants to server for Excel generation.`);

      if (participants.length === 0) {
        showFeedback("Erro: Não foi possível obter dados dos utilizadores inscritos.", "error");
        return;
      }

      // Collect all document URLs associated with the event and its dates
      const eventDocuments = [...(event.documents || [])];
      dates.forEach(d => {
        if (d.documents) {
          eventDocuments.push(...d.documents);
        }
      });

      const response = await fetch("/api/download-excel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ 
          eventName: event.name, 
          participants,
          userEmail: user.email,
          userName: user.fullName,
          eventDocuments: eventDocuments.map(doc => ({ name: doc.name, url: doc.url }))
        }),
      });

      if (response.ok) {
        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${event.name.replace(/[/\\?%*:|"<>]/g, "-")}.xlsx`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(url);
        showFeedback("Ficheiro exportado com sucesso", "success");
      } else {
        const errorData = await response.json().catch(() => ({ error: "Unknown error" }));
        console.error("Server error generating Excel:", errorData);
        showFeedback(`Erro ao gerar Excel: ${errorData.error || response.statusText}`, "error");
      }
    } catch (err: any) {
      console.error("Excel download error:", err);
      showFeedback(`Erro ao exportar Excel: ${err.message}`, "error");
      handleFirestoreError(err, OperationType.GET, "registrations/users");
    }
  };

  const formatDate = (dateStr: string) => {
    if (!dateStr) return "Data por definir";
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return "Data Inválida";
    return d.toLocaleDateString("pt-PT");
  };

  const firstDate = dates.length > 0 ? formatDate(dates[0].date) : "N/A";
  const lastDate = dates.length > 0 ? formatDate(dates[dates.length - 1].date) : "N/A";

  return (
    <div className="p-8 border border-brand-border bg-white hover:border-brand-accent transition-all relative flex flex-col shadow-sm">
      <div className="flex justify-between items-start mb-6">
        <div className="space-y-1">
          <span className="text-[9px] font-bold uppercase bg-brand-bg border border-brand-border px-2 py-1 tracking-widest text-brand-text-soft">ID: {event.id.slice(-4)}</span>
          {isEditingName ? (
            <div className="flex flex-col gap-2 mt-2 w-full">
              <input 
                type="text" 
                value={tempName} 
                onChange={e => setTempName(e.target.value)}
                autoFocus
                className="w-full border-b border-brand-accent bg-transparent py-1 text-2xl font-serif italic focus:outline-none"
              />
              <textarea
                value={tempDesc}
                onChange={e => setTempDesc(e.target.value)}
                placeholder="Descrição do evento..."
                className="w-full border border-brand-border p-2 text-sm italic min-h-[80px] focus:outline-none focus:border-brand-accent"
              />
              <div className="flex items-center gap-4 py-2">
                <p className="text-[10px] font-bold uppercase tracking-widest text-brand-text-soft">Inscrição:</p>
                <button 
                  onClick={() => setTempRegType("single")}
                  className={cn("px-3 py-1 text-[9px] font-bold uppercase border tracking-widest", tempRegType === "single" ? "bg-brand-dark text-white border-brand-dark" : "bg-white text-brand-text-soft border-brand-border")}
                >Uma Data</button>
                <button 
                  onClick={() => setTempRegType("multiple")}
                  className={cn("px-3 py-1 text-[9px] font-bold uppercase border tracking-widest", tempRegType === "multiple" ? "bg-brand-dark text-white border-brand-dark" : "bg-white text-brand-text-soft border-brand-border")}
                >Várias Datas</button>
              </div>

              <div className="bg-brand-bg p-4 border border-brand-border space-y-4">
                <div>
                   <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Tipo de Sessão (Opcional)</label>
                   <div className="flex gap-4">
                     <button type="button" onClick={() => setTempMeetingType(tempMeetingType === "presencial" ? "" : "presencial")} className={cn("flex-1 py-1 px-3 text-[9px] font-bold uppercase border tracking-widest transition-all", tempMeetingType === "presencial" ? "bg-brand-dark text-white border-brand-dark" : "bg-white text-brand-text-soft border-brand-border")}>Presencial</button>
                     <button type="button" onClick={() => setTempMeetingType(tempMeetingType === "à distância" ? "" : "à distância")} className={cn("flex-1 py-1 px-3 text-[9px] font-bold uppercase border tracking-widest transition-all", tempMeetingType === "à distância" ? "bg-brand-dark text-white border-brand-dark" : "bg-white text-brand-text-soft border-brand-border")}>À Distância</button>
                   </div>
                </div>
                <label className="flex items-center gap-2 cursor-pointer group">
                  <input 
                    type="checkbox" 
                    checked={editSameSchedule}
                    onChange={() => setEditSameSchedule(!editSameSchedule)}
                    className="w-4 h-4 accent-brand-dark"
                  />
                  <span className="text-[10px] uppercase font-bold text-brand-text-soft tracking-widest">Definir Horário Global?</span>
                </label>
                {editSameSchedule && (
                  <div className="flex gap-4 animate-in fade-in slide-in-from-top-1 duration-200">
                    <div className="flex-1">
                      <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Início</label>
                      <input type="time" value={editGlobalStartTime} onChange={e => setEditGlobalStartTime(e.target.value)} className="w-full border-b border-brand-border bg-white outline-none py-1 text-xs px-2" />
                    </div>
                    <div className="flex-1">
                      <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Fim</label>
                      <input type="time" value={editGlobalEndTime} onChange={e => setEditGlobalEndTime(e.target.value)} className="w-full border-b border-brand-border bg-white outline-none py-1 text-xs px-2" />
                    </div>
                  </div>
                )}
              </div>

              <div className="flex gap-2">
                <button 
                  onClick={async () => {
                    await handleUpdateName();
                    await handleUpdateEventDetails();
                  }}
                  className="bg-brand-dark text-white px-4 py-2 text-[10px] font-bold uppercase tracking-widest hover:bg-brand-accent transition-colors flex items-center gap-2"
                >
                  <CheckCircle2 size={14} /> Guardar Alterações
                </button>
                <button 
                  onClick={() => { 
                    setIsEditingName(false); 
                    setTempName(event.name); 
                    setTempDesc(event.description || ""); 
                    setTempRegType(event.registrationType || "single"); 
                    setIsEditingEventDetails(false);
                    setTempMeetingType((event.defaultMeetingType as MeetingType) || "");
                  }}
                  className="border border-brand-border px-4 py-2 text-[10px] font-bold uppercase tracking-widest hover:bg-gray-50 transition-colors"
                >
                  Sair
                </button>
              </div>
            </div>
          ) : (
            <>
              <h3 className="text-2xl font-serif leading-tight mt-2">{event.name}</h3>
              <p className="text-[10px] font-bold uppercase tracking-widest text-brand-dark mt-1">
                {firstDate} – {lastDate}
              </p>
              <p className="text-[9px] text-brand-text-soft uppercase tracking-widest font-bold mt-1">Inscrição: {event.registrationType === "multiple" ? "Múltiplas Datas" : "Apenas 1 Data"}</p>
            </>
          )}
        </div>
        
        <div className="flex gap-2">
          {!isEditingName && (
            <button 
              onClick={() => {
                setTempName(event.name);
                setTempDesc(event.description || "");
                setTempRegType(event.registrationType || "single");
                setTempAutoArchive(event.autoArchiveAfterLastDate || false);
                setTempMeetingType((event.defaultMeetingType as MeetingType) || "");
                setEventRoles(event.restrictedJobRoles || []);
                setEventWorkplaces(event.restrictedWorkplaces || []);
                setEventDocs(event.documents || []);
                setEditSameSchedule(false);
                setEditGlobalStartTime("");
                setEditGlobalEndTime("");
                setIsEditingName(true);
              }} 
              className="text-brand-text-soft hover:text-brand-dark transition-colors p-2"
              title="Editar Nome"
            >
              <Edit2 size={16} />
            </button>
          )}
          
          {confirmDeleteEvent ? (
            <div className="flex items-center gap-1 bg-red-50 p-1 rounded-md border border-red-100">
               <button 
                onClick={async () => {
                  setConfirmDeleteEvent(false);
                  await onDelete();
                }}
                className="bg-red-600 text-white text-[9px] font-bold px-2 py-1.5 uppercase tracking-widest rounded"
              >
                Apagar
              </button>
              <button 
                onClick={() => setConfirmDeleteEvent(false)}
                className="text-[9px] font-bold px-2 py-1.5 text-brand-text-soft hover:text-brand-dark"
              >
                Sair
              </button>
            </div>
          ) : (
            <button 
              type="button"
              onClick={() => setConfirmDeleteEvent(true)} 
              className="text-red-400 hover:text-red-600 transition-colors p-2 cursor-pointer bg-red-50 hover:bg-red-100 rounded"
              title="Eliminar Evento"
            >
              <Trash2 size={16} />
            </button>
          )}
        </div>
      </div>

      <div className="space-y-4 mb-6">
        <div className="flex flex-wrap gap-4 items-center">
           {event.description && (
             <button 
               onClick={() => setDescriptionModal({ title: event.name, content: event.description! })}
               className="text-[10px] uppercase font-bold tracking-widest text-brand-accent hover:underline flex items-center gap-1"
             >
               <FileText size={12} /> Ver Descrição do Evento
             </button>
           )}
            {!event.isTemplate && (
              <button 
                onClick={() => {
                  setTemplateNameInput(`Modelo: ${event.name}`);
                  setIsConvertingToTemplate(true);
                }}
                className="text-[10px] uppercase font-bold tracking-widest text-blue-600 hover:underline flex items-center gap-1"
              >
                <RefreshCw size={12} /> Converter em Modelo
              </button>
            )}
            {event.isTemplate && (
              <button 
                onClick={() => {
                  setCloningNameInput(event.name);
                  setIsCloning(true);
                }}
                className="bg-green-600 text-white px-6 py-2 text-[10px] font-bold uppercase tracking-widest hover:bg-green-700 transition-all flex items-center gap-2 shadow-sm"
              >
                <Plus size={14} /> Criar Evento deste Modelo
              </button>
            )}
            <button onClick={handleDownloadExcel} className="text-[10px] uppercase font-bold tracking-widest text-brand-accent hover:underline flex items-center gap-1">
              <Download size={12} /> Exportar Lista
            </button>
            <button 
              onClick={async () => {
                try {
                  await updateDoc(doc(db, "events", event.id), { isArchived: !event.isArchived });
                  showFeedback(event.isArchived ? "Evento restaurado para ativos" : "Evento arquivado com sucesso", "success");
                } catch (err: any) {
                  showFeedback(`Erro ao alterar estado de arquivo: ${err.message}`, "error");
                }
              }} 
              className={cn("text-[10px] uppercase font-bold tracking-widest hover:underline flex items-center gap-1", event.isArchived ? "text-green-600" : "text-brand-text-soft")}
            >
              <RefreshCw size={12} /> {event.isArchived ? "Restaurar Evento" : "Arquivar Evento"}
            </button>
            <button onClick={() => { setIsAddingDate(true); setIsDatesExpanded(true); }} className="text-[10px] uppercase font-bold tracking-widest text-brand-dark hover:underline flex items-center gap-1">
             <Plus size={12} /> Adicionar Data
           </button>
           <button onClick={() => {
              if (!isEditingEventDetails) {
                setTempDesc(event.description || "");
                setTempRegType(event.registrationType || "single");
                setTempAutoArchive(event.autoArchiveAfterLastDate || false);
                setTempMeetingType((event.defaultMeetingType as MeetingType) || "");
                setEventRoles(event.restrictedJobRoles || []);
                setEventWorkplaces(event.restrictedWorkplaces || []);
                setEventDocs(event.documents || []);
                setEditSameSchedule(false);
                setEditGlobalStartTime("");
                setEditGlobalEndTime("");
              }
              setIsEditingEventDetails(!isEditingEventDetails);
            }} className="text-[10px] uppercase font-bold tracking-widest text-brand-text-soft hover:text-brand-dark hover:underline flex items-center gap-1">
             {isEditingEventDetails ? <ChevronRight size={12} className="rotate-90" /> : <Edit2 size={12} />}
             Horários, Restrições & Docs
           </button>
           <button 
             onClick={() => setIsDatesExpanded(!isDatesExpanded)}
             className="text-[10px] uppercase font-bold tracking-widest text-brand-dark bg-brand-bg px-3 py-1 border border-brand-border hover:border-brand-dark transition-all flex items-center gap-2"
           >
             {isDatesExpanded ? <ChevronDown size={12} className="rotate-180" /> : <ChevronDown size={12} />}
             Consultar Sessões ({dates.length})
           </button>
        </div>

        <AnimatePresence>
          {isCloning && (
            <motion.div 
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              className="overflow-hidden border border-green-200 bg-green-50 p-4 space-y-4"
            >
              <div className="space-y-1">
                <p className="text-[10px] uppercase font-bold tracking-widest text-green-600">Criar Novo Evento do Modelo</p>
                <p className="text-[9px] text-green-500 italic">O novo evento herdará todas as configurações do modelo. Poderá definir as datas específicas logo a seguir.</p>
              </div>
              <div className="flex flex-col gap-2">
                <label className="text-[10px] uppercase font-bold text-gray-500">Nome do Novo Evento</label>
                <input 
                  type="text" 
                  value={cloningNameInput} 
                  onChange={e => setCloningNameInput(e.target.value)}
                  className="w-full border-b border-green-300 bg-transparent py-2 text-sm italic focus:outline-none focus:border-green-500"
                  placeholder="Nome do Evento..."
                />
              </div>
              <div className="flex gap-2">
                <button 
                  onClick={handleClone}
                  disabled={isCloningLoading}
                  className="bg-green-600 text-white px-4 py-2 text-[10px] font-bold uppercase tracking-widest hover:bg-green-700 disabled:opacity-50"
                >
                  {isCloningLoading ? "A Criar..." : "Confirmar e Criar"}
                </button>
                <button 
                  onClick={() => setIsCloning(false)}
                  className="bg-white border border-green-200 text-green-600 px-4 py-2 text-[10px] font-bold uppercase tracking-widest hover:bg-green-100"
                >
                  Cancelar
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {isConvertingToTemplate && (
            <motion.div 
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              className="overflow-hidden border border-blue-200 bg-blue-50 p-4 space-y-4"
            >
              <div className="space-y-1">
                <p className="text-[10px] uppercase font-bold tracking-widest text-blue-600">Converter Evento em Modelo</p>
                <p className="text-[9px] text-blue-500 italic">O modelo herdará as configurações e o número de sessões, mas com as datas em branco.</p>
              </div>
              <div className="flex flex-col gap-2">
                <label className="text-[10px] uppercase font-bold text-gray-500">Nome do Modelo</label>
                <input 
                  type="text" 
                  value={templateNameInput} 
                  onChange={e => setTemplateNameInput(e.target.value)}
                  className="w-full border-b border-blue-300 bg-transparent py-2 text-sm italic focus:outline-none focus:border-blue-500"
                  placeholder="Nome do Modelo..."
                />
              </div>
              <div className="flex gap-2">
                <button 
                  onClick={handleConvertToTemplate}
                  disabled={isConversionLoading}
                  className="bg-blue-600 text-white px-4 py-2 text-[10px] font-bold uppercase tracking-widest hover:bg-blue-700 disabled:opacity-50"
                >
                  {isConversionLoading ? "A Converter..." : "Confirmar Conversão"}
                </button>
                <button 
                  onClick={() => setIsConvertingToTemplate(false)}
                  className="bg-white border border-blue-200 text-blue-600 px-4 py-2 text-[10px] font-bold uppercase tracking-widest hover:bg-blue-100"
                >
                  Cancelar
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {isEditingEventDetails && (
            <motion.div 
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              className="overflow-hidden border border-brand-border bg-brand-bg p-4 space-y-6"
            >
              <div className="bg-brand-bg/50 p-4 border border-brand-border space-y-4">
                <h4 className="text-[10px] uppercase font-bold tracking-widest text-brand-text-soft border-b border-brand-border pb-1">Configuração Geral</h4>
                <div>
                   <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Tipo de Sessão (Opcional)</label>
                   <div className="flex gap-4">
                     <button type="button" onClick={() => setTempMeetingType(tempMeetingType === "presencial" ? "" : "presencial")} className={cn("flex-1 py-2 text-[8px] font-bold uppercase border tracking-widest transition-all", tempMeetingType === "presencial" ? "bg-brand-dark text-white border-brand-dark" : "bg-white text-brand-text-soft border-brand-border")}>Presencial</button>
                     <button type="button" onClick={() => setTempMeetingType(tempMeetingType === "à distância" ? "" : "à distância")} className={cn("flex-1 py-2 text-[8px] font-bold uppercase border tracking-widest transition-all", tempMeetingType === "à distância" ? "bg-brand-dark text-white border-brand-dark" : "bg-white text-brand-text-soft border-brand-border")}>À Distância</button>
                   </div>
               </div>
                <h4 className="text-[10px] uppercase font-bold tracking-widest text-brand-text-soft border-b border-brand-border pb-1 mt-4">Configuração de Horário Global</h4>
                <label className="flex items-center gap-2 cursor-pointer group">
                  <input 
                    type="checkbox" 
                    checked={editSameSchedule}
                    onChange={() => setEditSameSchedule(!editSameSchedule)}
                    className="w-4 h-4 accent-brand-dark"
                  />
                  <span className="text-[10px] uppercase font-bold text-brand-text-soft tracking-widest">Aplicar horário igual a todas as sessões?</span>
                </label>
                {editSameSchedule && (
                  <div className="flex gap-4 animate-in fade-in slide-in-from-top-1 duration-200">
                    <div className="flex-1">
                      <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Início</label>
                      <input type="time" value={editGlobalStartTime} onChange={e => setEditGlobalStartTime(e.target.value)} className="w-full border-b border-brand-border bg-white outline-none py-1 text-xs px-2" />
                    </div>
                    <div className="flex-1">
                      <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Fim</label>
                      <input type="time" value={editGlobalEndTime} onChange={e => setEditGlobalEndTime(e.target.value)} className="w-full border-b border-brand-border bg-white outline-none py-1 text-xs px-2" />
                    </div>
                  </div>
                )}
                <p className="text-[9px] text-brand-text-soft italic">
                  Se selecionado, o horário acima será aplicado a todas as sessões existentes ao guardar as alterações do evento.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-3">
                  <h4 className="text-[10px] uppercase font-bold tracking-widest text-brand-text-soft border-b border-brand-border pb-1">Restringir por Categoria</h4>
                  <div className="flex flex-wrap gap-2">
                    {JOB_ROLES.map(role => (
                      <label key={role} className="flex items-center gap-2 text-xs bg-white px-3 py-1.5 border border-brand-border cursor-pointer hover:border-brand-accent transition-colors">
                        <input 
                          type="checkbox" 
                          checked={eventRoles.includes(role)}
                          onChange={(e) => {
                            if (e.target.checked) setEventRoles([...eventRoles, role]);
                            else setEventRoles(eventRoles.filter(r => r !== role));
                          }}
                          className="accent-brand-dark"
                        />
                        {role}
                      </label>
                    ))}
                  </div>
                  <p className="text-[9px] text-brand-text-soft italic leading-none">Se nenhuma estiver selecionada, todas as categorias têm acesso.</p>
                </div>

                <div className="space-y-3">
                  <h4 className="text-[10px] uppercase font-bold tracking-widest text-brand-text-soft border-b border-brand-border pb-1">Restringir por Local de Trabalho</h4>
                  <div className="max-h-32 overflow-y-auto border border-brand-border bg-white p-2 space-y-1">
                    {Array.from(new Set(allWorkplaces)).map(wp => (
                      <label key={wp} className="flex items-center gap-2 text-[10px] hover:bg-brand-bg p-1 cursor-pointer">
                        <input 
                          type="checkbox"
                          checked={eventWorkplaces.includes(wp)}
                          onChange={(e) => {
                            if (e.target.checked) setEventWorkplaces([...eventWorkplaces, wp]);
                            else setEventWorkplaces(eventWorkplaces.filter(w => w !== wp));
                          }}
                          className="accent-brand-dark"
                        />
                        {wp}
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              <div className="space-y-3">
                <h4 className="text-[10px] uppercase font-bold tracking-widest text-brand-text-soft border-b border-brand-border pb-1">Documentos em Anexo (Word/PDF)</h4>
                <div className="space-y-4">
                  <div className="flex flex-col md:flex-row gap-4 p-4 bg-white border border-brand-border">
                    <div className="flex-1 space-y-2">
                       <p className="text-[8px] uppercase font-bold text-brand-text-soft">Novo Ficheiro</p>
                       <div className="flex flex-col gap-2">
                        <label className={cn(
                          "flex items-center justify-center gap-2 border-2 border-dashed border-brand-border p-4 cursor-pointer hover:border-brand-accent transition-all",
                          isUploading && "opacity-50 pointer-events-none"
                        )}>
                          <input 
                            type="file" 
                            className="hidden" 
                            accept=".pdf,.doc,.docx"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) handleFileUpload(file, "event");
                              e.target.value = "";
                            }}
                          />
                          {isUploading ? <RefreshCw size={14} className="animate-spin" /> : <Upload size={14} />}
                          <span className="text-[10px] uppercase font-bold tracking-widest">Carregar</span>
                        </label>
                        <button 
                          type="button"
                          onClick={() => setShowGlobalDocPicker("event")}
                          className="flex items-center justify-center gap-2 border border-brand-border p-2 text-[10px] uppercase font-bold tracking-widest hover:bg-brand-bg transition-colors"
                        >
                          <Paperclip size={12} />
                          Selecionar Existente
                        </button>
                       </div>
                    </div>
                    <div className="md:w-px md:bg-brand-border" />
                    <div className="flex-1 space-y-2">
                      <p className="text-[8px] uppercase font-bold text-brand-text-soft">Ou Adicionar URL</p>
                      <div className="flex gap-2">
                        <input 
                          type="text" placeholder="Nome" value={docName} onChange={e => setDocName(e.target.value)}
                          className="flex-1 text-[10px] border-b border-brand-border bg-transparent outline-none p-1"
                        />
                        <input 
                          type="url" placeholder="URL" value={docUrl} onChange={e => setDocUrl(e.target.value)}
                          className="flex-1 text-[10px] border-b border-brand-border bg-transparent outline-none p-1"
                        />
                        <button 
                          disabled={!docName || !docUrl}
                          onClick={() => {
                            if (docName && docUrl) {
                              setEventDocs([...eventDocs, { name: docName, url: docUrl, type: docUrl.toLowerCase().endsWith(".pdf") ? "pdf" : "word" }]);
                              setDocName(""); setDocUrl("");
                            }
                          }}
                          className="p-1 text-brand-accent disabled:opacity-30"
                        ><Plus size={16} /></button>
                      </div>
                    </div>
                  </div>

                  {showGlobalDocPicker === "event" && (
                    <div className="p-4 bg-white border border-brand-border shadow-inner">
                      <div className="flex justify-between items-center mb-4">
                        <p className="text-[10px] uppercase font-bold tracking-widest text-brand-text-soft">Ficheiros já carregados</p>
                        <button onClick={() => setShowGlobalDocPicker(null)} className="text-[10px] text-brand-text-soft hover:text-black">Fechar</button>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto pr-2 custom-scrollbar">
                        {globalDocs.length === 0 && <p className="text-[10px] italic text-brand-text-soft col-span-full text-center py-4">Nenhum ficheiro carregado anteriormente.</p>}
                        {globalDocs.map(g => (
                          <button
                            key={g.id}
                            type="button"
                            disabled={eventDocs.some(ed => ed.id === g.id) || editDateDocs.some(ed => ed.id === g.id)}
                            onClick={() => handleAssociateExisting(g, "event")}
                            className="flex items-center gap-3 p-2 border border-brand-border hover:border-brand-accent text-left group disabled:opacity-50 disabled:hover:border-brand-border"
                          >
                            <FileText size={16} className="text-brand-text-soft group-hover:text-brand-accent" />
                            <div className="overflow-hidden">
                              <p className="text-[9px] font-bold truncate">{g.name}</p>
                              <p className="text-[8px] text-brand-text-soft uppercase">{g.type}</p>
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2">
                    {eventDocs.map((doc, idx) => (
                      <div key={idx} className="flex items-center gap-2 bg-white border border-brand-border px-2 py-1 text-[9px]">
                        <FileText size={12} className="text-brand-text-soft" />
                        <span className="font-medium">{doc.name}</span>
                        <button onClick={() => {
                          const docToRemove = eventDocs[idx];
                          setEventDocs(prev => prev.filter((_, i) => i !== idx));
                          handleDecRefAndClean(docToRemove);
                        }}><XCircle size={12} className="text-red-400" /></button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex justify-between items-center pt-2">
                <div>
                   {!event.isTemplate && (
                    <label className="flex items-center gap-2 cursor-pointer group">
                      <input 
                        type="checkbox" 
                        checked={tempAutoArchive} 
                        onChange={e => setTempAutoArchive(e.target.checked)}
                        className="w-4 h-4 rounded-none border-brand-border text-brand-accent focus:ring-0"
                      />
                      <span className="text-[10px] uppercase font-bold text-brand-text-soft tracking-widest">Auto-arquivar 2 dias após última data</span>
                    </label>
                  )}
                </div>
                <button 
                  onClick={handleUpdateEventDetails}
                  className="bg-brand-dark text-white px-6 py-2 text-[10px] font-bold uppercase tracking-widest hover:bg-brand-accent transition-colors"
                >
                  Guardar Definições Gerais
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <AnimatePresence>
        {isDatesExpanded && (
          <motion.div 
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden space-y-3"
          >
            <div className="pt-4 border-t border-brand-border">
              {isAddingDate && (
                <div className="p-4 bg-brand-bg border border-brand-border space-y-4 mb-3">
                      <div className="grid grid-cols-4 gap-4">
                      <div>
                        <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Data</label>
                        <input type="date" value={newDate} onChange={e => setNewDate(e.target.value)} className="w-full border-b border-brand-border bg-transparent outline-none py-1 text-xs" />
                      </div>
                      <div>
                        <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Início</label>
                        <input type="time" value={newStartTime} onChange={e => setNewStartTime(e.target.value)} className="w-full border-b border-brand-border bg-transparent outline-none py-1 text-xs" />
                      </div>
                      <div>
                        <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Fim</label>
                        <input type="time" value={newEndTime} onChange={e => setNewEndTime(e.target.value)} className="w-full border-b border-brand-border bg-transparent outline-none py-1 text-xs" />
                      </div>
                      <div>
                        <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Limite</label>
                        <input type="number" value={newMax} onChange={e => setNewMax(Number(e.target.value))} className="w-full border-b border-brand-border bg-transparent outline-none py-1 text-xs" />
                      </div>
                      <div className="col-span-4">
                        <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Tipo de Sessão</label>
                        <select value={newMeetingType} onChange={e => setNewMeetingType(e.target.value as MeetingType)} className="w-full border-b border-brand-border bg-transparent outline-none py-1 text-xs">
                          <option value="">Não definido (Herda do Evento)</option>
                          <option value="presencial">Presencial</option>
                          <option value="à distância">À Distância</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Descrição</label>
                      <textarea value={newDateDesc} onChange={e => setNewDateDesc(e.target.value)} placeholder="Breve descrição da data..." className="w-full border border-brand-border bg-transparent outline-none p-2 text-xs italic min-h-[60px]" />
                    </div>
                    <div className="flex gap-2">
                      <button 
                        onClick={handleAddDate} 
                        disabled={isAddingDateLoading}
                        className="flex-1 bg-brand-dark text-white py-2 text-[9px] font-bold uppercase tracking-widest disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {isAddingDateLoading ? "A Adicionar..." : "Adicionar"}
                      </button>
                      <button 
                        onClick={() => setIsAddingDate(false)} 
                        className="flex-1 bg-white border border-brand-border py-2 text-[9px] font-bold uppercase tracking-widest italic font-serif"
                      >
                        Sair
                      </button>
                    </div>
                </div>
              )}
              
              <div className="space-y-2">
                {dates.map((d) => (
                  <div key={d.id} className="p-3 border border-brand-bg bg-[#FAFAFA] flex flex-col space-y-3">
                    {editingDateId === d.id ? (
                      <div className="space-y-3">
                        <div className="flex justify-between items-center bg-brand-bg/50 p-2">
                          <p className="text-[10px] uppercase font-bold tracking-widest text-brand-text-soft">Editar Data</p>
                          <button onClick={() => setEditingDateId(null)}><XCircle size={14} className="text-brand-text-soft" /></button>
                        </div>
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                          <div>
                            <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Data</label>
                            <input type="date" value={editDate} onChange={e => setEditDate(e.target.value)} className="w-full border-b border-brand-border bg-transparent outline-none py-1 text-xs" />
                          </div>
                          <div>
                            <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Início</label>
                            <input type="time" value={editStartTime} onChange={e => setEditStartTime(e.target.value)} className="w-full border-b border-brand-border bg-transparent outline-none py-1 text-xs" />
                          </div>
                          <div>
                            <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Fim</label>
                            <input type="time" value={editEndTime} onChange={e => setEditEndTime(e.target.value)} className="w-full border-b border-brand-border bg-transparent outline-none py-1 text-xs" />
                          </div>
                          <div>
                            <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Limite</label>
                            <input type="number" value={editMax} onChange={e => setEditMax(Number(e.target.value))} className="w-full border-b border-brand-border bg-transparent outline-none py-1 text-xs" />
                          </div>
                          <div>
                            <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Tipo de Sessão</label>
                            <select value={editMeetingType} onChange={e => setEditMeetingType(e.target.value as MeetingType)} className="w-full border-b border-brand-border bg-transparent outline-none py-1 text-xs">
                              <option value="">Não definido (Herda do Evento)</option>
                              <option value="presencial">Presencial</option>
                              <option value="à distância">À Distância</option>
                            </select>
                          </div>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div>
                            <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Link</label>
                            <input type="url" value={editLink} onChange={e => setEditLink(e.target.value)} className="w-full border-b border-brand-border bg-transparent outline-none py-1 text-xs" />
                          </div>
                          <div>
                            <label className="text-[8px] uppercase font-bold text-brand-text-soft block mb-1">Descrição</label>
                            <textarea value={editDateDesc} onChange={e => setEditDateDesc(e.target.value)} placeholder="Descrição da data..." className="w-full border border-brand-border bg-white outline-none p-2 text-xs italic min-h-[60px]" />
                          </div>
                        </div>
                        
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div className="space-y-2">
                            <p className="text-[8px] uppercase font-bold text-brand-text-soft">Categorias Permitidas</p>
                            <div className="flex flex-wrap gap-1">
                              {JOB_ROLES.map(role => (
                                <label key={role} className="flex items-center gap-1 text-[8px] bg-white border border-brand-border px-1.5 py-0.5">
                                  <input 
                                    type="checkbox" 
                                    checked={editDateRoles.includes(role)}
                                    onChange={(e) => {
                                      if (e.target.checked) setEditDateRoles([...editDateRoles, role]);
                                      else setEditDateRoles(editDateRoles.filter(r => r !== role));
                                    }}
                                  />
                                  {role}
                                </label>
                              ))}
                            </div>
                          </div>
                          <div className="space-y-2">
                            <p className="text-[8px] uppercase font-bold text-brand-text-soft">Trabalho (Multi-Select)</p>
                            <div className="max-h-20 overflow-y-auto border border-brand-border bg-white p-1">
                              {Array.from(new Set(allWorkplaces)).map(wp => (
                                <label key={wp} className="flex items-center gap-1 text-[8px] p-0.5 hover:bg-brand-bg">
                                  <input 
                                    type="checkbox"
                                    checked={editDateWorkplaces.includes(wp)}
                                    onChange={(e) => {
                                      if (e.target.checked) setEditDateWorkplaces([...editDateWorkplaces, wp]);
                                      else setEditDateWorkplaces(editDateWorkplaces.filter(w => w !== wp));
                                    }}
                                  />
                                  {wp}
                                </label>
                              ))}
                            </div>
                          </div>
                        </div>

                        {showGlobalDocPicker === "date" && (
                          <div className="mb-4 p-3 bg-white border border-brand-border shadow-inner">
                            <div className="flex justify-between items-center mb-2">
                              <p className="text-[8px] uppercase font-bold tracking-widest text-brand-text-soft">Ficheiros já carregados</p>
                              <button onClick={() => setShowGlobalDocPicker(null)} className="text-[9px] text-brand-text-soft hover:text-black">Fechar</button>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 max-h-32 overflow-y-auto pr-1 custom-scrollbar">
                              {globalDocs.length === 0 && <p className="text-[9px] italic text-brand-text-soft col-span-full text-center py-2">Nenhum ficheiro disponível.</p>}
                              {globalDocs.map(g => (
                                <button
                                  key={g.id}
                                  type="button"
                                  disabled={eventDocs.some(ed => ed.id === g.id) || editDateDocs.some(ed => ed.id === g.id)}
                                  onClick={() => handleAssociateExisting(g, "date")}
                                  className="flex items-center gap-2 p-1.5 border border-brand-border hover:border-brand-accent text-left group disabled:opacity-50"
                                >
                                  <FileText size={12} className="text-brand-text-soft group-hover:text-brand-accent" />
                                  <div className="overflow-hidden">
                                    <p className="text-[8px] font-bold truncate">{g.name}</p>
                                    <p className="text-[7px] text-brand-text-soft uppercase">{g.type}</p>
                                  </div>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        <div className="space-y-2">
                          <p className="text-[8px] uppercase font-bold text-brand-text-soft">Documentos Adicionais</p>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-white p-3 border border-brand-border">
                            <div className="flex flex-col gap-2">
                              <label className={cn(
                                "flex items-center justify-center gap-2 border border-dashed border-brand-border p-2 cursor-pointer hover:border-brand-accent transition-all",
                                isUploading && "opacity-50 pointer-events-none"
                              )}>
                                <input 
                                  type="file" className="hidden" accept=".pdf,.doc,.docx"
                                  onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    if (file) handleFileUpload(file, "date");
                                    e.target.value = "";
                                  }}
                                />
                                {isUploading ? <RefreshCw size={10} className="animate-spin" /> : <Upload size={10} />}
                                <span className="text-[8px] uppercase font-bold tracking-widest">Upload</span>
                              </label>
                              <button 
                                type="button"
                                onClick={() => setShowGlobalDocPicker("date")}
                                className="flex items-center justify-center gap-2 border border-brand-border p-1.5 text-[8px] uppercase font-bold tracking-widest hover:bg-brand-bg transition-colors"
                              >
                                <Paperclip size={10} /> Existente
                              </button>
                            </div>
                            <div className="flex gap-1">
                              <input 
                                type="text" placeholder="Nome" value={dateDocName} onChange={e => setDateDocName(e.target.value)}
                                className="flex-1 text-[9px] border-b border-brand-border bg-transparent outline-none"
                              />
                              <input 
                                type="url" placeholder="URL" value={dateDocUrl} onChange={e => setDateDocUrl(e.target.value)}
                                className="flex-1 text-[9px] border-b border-brand-border bg-transparent outline-none"
                              />
                              <button 
                                disabled={!dateDocName || !dateDocUrl}
                                onClick={() => {
                                  if (dateDocName && dateDocUrl) {
                                    setEditDateDocs([...editDateDocs, { name: dateDocName, url: dateDocUrl, type: dateDocUrl.toLowerCase().endsWith(".pdf") ? "pdf" : "word" }]);
                                    setDateDocName(""); setDateDocUrl("");
                                  }
                                }}
                                className="text-brand-accent p-1 disabled:opacity-30"
                              ><Plus size={14}/></button>
                            </div>
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {editDateDocs.map((doc, idx) => (
                              <div key={idx} className="flex items-center gap-1 bg-white border border-brand-border px-1 py-0.5 text-[8px]">
                                <span>{doc.name}</span>
                                <button onClick={() => {
                                  const docToRemove = editDateDocs[idx];
                                  setEditDateDocs(prev => prev.filter((_, i) => i !== idx));
                                  handleDecRefAndClean(docToRemove);
                                }}><XCircle size={10} className="text-red-400"/></button>
                              </div>
                            ))}
                          </div>
                        </div>

                        <div className="flex gap-2 pt-2">
                          <button onClick={() => handleUpdateDate(d.id)} className="flex-1 bg-brand-dark text-white py-2 text-[9px] font-bold uppercase tracking-widest hover:bg-brand-accent">Salvar Alterações</button>
                          <button onClick={() => setEditingDateId(null)} className="flex-1 bg-white border border-brand-border py-2 text-[9px] font-bold uppercase tracking-widest italic font-serif">Cancelar</button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between">
                        <div className="flex gap-4 items-center">
                          <span className="font-serif italic text-brand-dark">
                            {d.date ? new Date(d.date).toLocaleDateString("pt-PT") : "Sem Data"}
                            {d.startTime && ` • ${d.startTime}`}
                            {(d.startTime && d.endTime) && ` – ${d.endTime}`}
                          </span>
                          {d.description && (
                            <button 
                              onClick={() => setDescriptionModal({ title: `Detalhes - ${d.date ? new Date(d.date).toLocaleDateString("pt-PT") : "Sem Data"}`, content: d.description! })}
                              className="text-[9px] font-bold uppercase tracking-widest text-brand-accent hover:underline flex items-center gap-1"
                            >
                              <FileText size={12} /> Ver Info
                            </button>
                          )}
                          <span className="text-[9px] font-bold uppercase tracking-widest text-brand-text-soft">
                            {d.currentInscriptions} / {d.maxInscriptions} Inscritos
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          {confirmDeleteDateId === d.id ? (
                            <div className="flex items-center gap-1 bg-red-50 p-1 rounded-md border border-red-100">
                              <button 
                                onClick={async () => {
                                  setConfirmDeleteDateId(null);
                                  await handleDeleteDate(d.id);
                                }}
                                className="bg-red-600 text-white text-[9px] font-bold px-2 py-1 uppercase tracking-widest rounded transition-colors hover:bg-red-700"
                              >
                                Apagar
                              </button>
                              <button 
                                onClick={() => setConfirmDeleteDateId(null)}
                                className="text-[9px] font-bold px-2 py-1 text-brand-text-soft hover:text-brand-dark"
                              >
                                Sair
                              </button>
                            </div>
                          ) : (
                            <>
                              <button 
                                onClick={() => {
                                  setEditingDateId(d.id);
                                  setEditDate(d.date || "");
                                  setEditStartTime(d.startTime || "");
                                  setEditEndTime(d.endTime || "");
                                  setEditDateDesc(d.description || "");
                                  setEditMax(d.maxInscriptions || 20);
                                  setEditLink(d.meetingLink || "");
                                  setEditMeetingType(d.meetingType || "");
                                  setEditDateRoles(d.restrictedJobRoles || []);
                                  setEditDateWorkplaces(d.restrictedWorkplaces || []);
                                  setEditDateDocs(d.documents || []);
                                }} 
                                className="text-brand-text-soft hover:text-brand-dark p-2"
                              >
                                <Edit2 size={14} />
                              </button>
                              <button 
                                type="button"
                                onClick={() => setConfirmDeleteDateId(d.id)} 
                                className="text-red-400 hover:text-red-600 p-2 cursor-pointer bg-red-50 hover:bg-red-100 rounded"
                                title="Eliminar Data"
                              >
                                <Trash2 size={14} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
              {dates.length === 0 && !isAddingDate && <p className="text-[10px] text-brand-text-soft italic text-center py-4">Sem datas definidas</p>}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function AdminSettings({ showFeedback }: { showFeedback: (m: string, t?: any) => void }) {
  const [host, setHost] = useState("");
  const [port, setPort] = useState("587");
  const [secure, setSecure] = useState(false);
  const [user, setUser] = useState("");
  const [pass, setPass] = useState("");
  const [from, setFrom] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [hasTested, setHasTested] = useState(false);
  const [testSuccess, setTestSuccess] = useState(false);

  useEffect(() => {
    const loadSettings = async () => {
      try {
        const smtpDoc = await getDoc(doc(db, "settings", "smtp"));
        if (smtpDoc.exists()) {
          const data = smtpDoc.data();
          setHost(data.host || "");
          setPort(data.port ? String(data.port) : "587");
          setSecure(data.secure ?? false);
          setUser(data.user || "");
          setPass(data.pass || "");
          setFrom(data.from || "");
        }
      } catch (e: any) {
        showFeedback("Erro ao carregar configurações de email.", "error");
        console.error("Load SMTP settings error:", e);
      } finally {
        setLoading(false);
      }
    };
    loadSettings();
  }, [showFeedback]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await setDoc(doc(db, "settings", "smtp"), {
        host,
        port: parseInt(port) || 587,
        secure,
        user,
        pass,
        from,
        updatedAt: Date.now()
      });
      showFeedback("Configurações de email guardadas com sucesso!", "success");
    } catch (e: any) {
      showFeedback("Erro ao guardar as configurações.", "error");
      console.error("Save SMTP settings error:", e);
    } finally {
      setSaving(false);
    }
  };

  const handleTestSMTP = async () => {
    setTesting(true);
    setTestError(null);
    setHasTested(true);
    setTestSuccess(false);
    try {
      const resp = await fetch("/api/test-smtp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          host,
          port,
          secure,
          user,
          pass,
          from
        })
      });
      const result = await resp.json();
      if (result.success) {
        setTestSuccess(true);
        showFeedback("Ligação SMTP testada com sucesso! O servidor está pronto para enviar emails.", "success");
      } else {
        const errMessage = result.details || result.error || "Ocorreu um erro desconhecido";
        setTestError(errMessage);
        showFeedback(`Erro ao verificar ligação SMTP: ${errMessage}`, "error");
      }
    } catch (err: any) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setTestError(errMsg);
      showFeedback("Erro ao ligar ao servidor de teste.", "error");
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center p-20">
        <RefreshCw className="animate-spin text-brand-dark" size={32} />
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-10">
      <div className="bg-white border border-brand-border p-8 md:p-10 shadow-sm">
        <div className="border-b border-brand-border pb-6 mb-8 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-3xl font-serif italic tracking-tight">Definições do Servidor de Email (SMTP)</h2>
            <p className="text-[10px] uppercase font-bold tracking-[0.2em] text-brand-text-soft mt-1">
              Personalize o email de envio e credenciais do servidor SMTP do CSM
            </p>
          </div>
          <button
            onClick={handleTestSMTP}
            disabled={testing}
            className="px-5 py-2.5 border border-brand-dark text-brand-dark text-[10px] uppercase font-bold tracking-widest hover:bg-brand-bg transition-all flex items-center justify-center gap-2"
          >
            {testing ? (
              <>
                <RefreshCw className="animate-spin" size={12} />
                A Testar...
              </>
            ) : (
              <>
                <CheckCircle2 size={12} />
                Testar Ligação SMTP
              </>
            )}
          </button>
        </div>

        <form onSubmit={handleSave} className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="flex flex-col gap-2">
              <label className="text-[10px] uppercase font-bold tracking-[0.15em] text-brand-dark">Servidor SMTP (Host)</label>
              <input
                type="text"
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="Ex: smtp.office365.com"
                className="w-full border-b border-brand-border focus:border-brand-accent py-3 font-mono text-xs focus:outline-none transition-colors"
              />
            </div>
            
            <div className="grid grid-cols-2 gap-4">
              <div className="flex flex-col gap-2">
                <label className="text-[10px] uppercase font-bold tracking-[0.15em] text-brand-dark">Porta SMTP</label>
                <input
                  type="text"
                  required
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  placeholder="Ex: 587"
                  className="w-full border-b border-brand-border focus:border-brand-accent py-3 font-mono text-xs focus:outline-none transition-colors"
                />
              </div>
              <div className="flex flex-col gap-2 justify-end pb-3">
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={secure}
                    onChange={(e) => setSecure(e.target.checked)}
                    className="rounded border-brand-border text-brand-accent focus:ring-brand-accent h-4 w-4"
                  />
                  <span className="text-[10px] uppercase font-bold tracking-wider text-brand-dark">Conexão Segura (SSL)</span>
                </label>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="flex flex-col gap-2">
              <label className="text-[10px] uppercase font-bold tracking-[0.15em] text-brand-dark">Utilizador SMTP (Login)</label>
              <input
                type="text"
                required
                value={user}
                onChange={(e) => setUser(e.target.value)}
                placeholder="Ex: no_reply@csm.org.pt"
                className="w-full border-b border-brand-border focus:border-brand-accent py-3 font-mono text-xs focus:outline-none transition-colors"
              />
            </div>

            <div className="flex flex-col gap-2">
              <label className="text-[10px] uppercase font-bold tracking-[0.15em] text-brand-dark">Senha SMTP / Token de App</label>
              <input
                type="password"
                required
                value={pass}
                onChange={(e) => setPass(e.target.value)}
                placeholder="Inserir nova senha"
                className="w-full border-b border-brand-border focus:border-brand-accent py-3 font-mono text-xs focus:outline-none transition-colors"
              />
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <label className="text-[10px] uppercase font-bold tracking-[0.15em] text-brand-dark">Remetente (From Header)</label>
            <input
              type="text"
              required
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              placeholder='Ex: "Conselho Superior da Magistratura" <no_reply@csm.org.pt>'
              className="w-full border-b border-brand-border focus:border-brand-accent py-3 font-mono text-xs focus:outline-none transition-colors"
            />
            <p className="text-[9px] text-brand-text-soft italic mt-0.5">
              Especifique o nome que será exibido aos destinatários. Siga o formato: "Nome de Exibição" &lt;email@da.instituicao&gt;
            </p>
          </div>

          <div className="pt-6 border-t border-brand-bg flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="px-10 py-4 bg-brand-dark text-white text-[10px] uppercase font-bold tracking-[0.2em] shadow-lg hover:shadow-brand-accent/20 hover:bg-brand-accent transition-all duration-300 flex items-center gap-2"
            >
              {saving ? (
                <>
                  <RefreshCw className="animate-spin" size={12} />
                  A Guardar...
                </>
              ) : (
                "Guardar Definições de Email"
              )}
            </button>
          </div>
        </form>
      </div>

      {/* Guia de Resolução de Problemas SMTP */}
      <div className="bg-white border border-brand-border p-8 md:p-10 shadow-sm space-y-6">
        <h3 className="text-lg font-serif italic tracking-tight border-b border-brand-border pb-3 flex items-center gap-2 text-brand-dark">
          <HelpCircle size={18} className="text-brand-accent animate-pulse" />
          Guia de Resolução de Problemas de Autenticação SMTP
        </h3>

        {/* Diagnóstico Dinâmico de Erro */}
        {hasTested && testError && (
          <div className="bg-red-50 border border-red-200 p-5 rounded space-y-3">
            <div className="flex items-center gap-2 text-red-700 font-bold text-xs uppercase tracking-wider">
              <AlertTriangle size={16} />
              Diagnóstico do Erro Detetado
            </div>
            <p className="font-mono text-xs text-red-900 bg-white/70 p-2.5 rounded max-h-32 overflow-y-auto border border-red-150">
              {testError}
            </p>
            
            <div className="text-xs text-gray-700 space-y-3 pt-1 font-sans leading-relaxed">
              {(testError.includes("535 5.7.139") || testError.toLowerCase().includes("credentials") || testError.toUpperCase().includes("535 AUTHENTICATION UNSUCCESSFUL") || testError.toLowerCase().includes("invalid login")) ? (
                <div className="space-y-2">
                  <p className="font-bold text-brand-dark flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-red-600"></span>
                    Problema Detetado: Autenticação do Office 365 / Outlook Rejeitada (Erro 535)
                  </p>
                  <p>O servidor da Microsoft rejeitou as credenciais fornecidas. Siga estes dois passos obrigatórios para resolver:</p>
                  <ol className="list-decimal pl-5 space-y-2 text-brand-dark/90">
                    <li>
                      <strong>Ativar o "SMTP Autenticado":</strong> Por predefinição, a Microsoft desativa o SMTP Autenticado para novos utilizadores do Microsoft 365. 
                      O administrador de TI da vossa instituição (CSM) deve aceder ao <strong>Painel de Administração do Microsoft 365</strong> &gt; Utilizadores Ativos &gt; selecionar o vosso utilizador &gt; separador <strong>Mail (Correio)</strong> &gt; clicar em <strong>"Gerir Aplicações de Correio" (Manage email apps)</strong> &gt; selecionar a caixa <strong>"SMTP Autenticado" (Authenticated SMTP)</strong> e guardar as alterações.
                    </li>
                    <li>
                      <strong>Criar uma "Palavra-passe de Aplicação":</strong> Se a conta tiver Verificação em Dois Passos (MFA/2FA) ativa, o servidor SMTP rejeitará a vossa senha normal de login humano. 
                      Acedam às definições da vossa conta em <a href="https://mysignins.microsoft.com/security-info" target="_blank" rel="noopener noreferrer" className="text-brand-accent underline hover:text-brand-dark break-all">mysignins.microsoft.com/security-info</a>, adicionem um novo método do tipo <strong>"Palavra-passe de aplicação"</strong>, gerem-na e copiem os 16 carateres para o campo acima.
                    </li>
                  </ol>
                </div>
              ) : testError.includes("535") || testError.toLowerCase().includes("auth") ? (
                <div className="space-y-2 border-l-2 border-amber-500 pl-3">
                  <p className="font-bold text-brand-dark">Problema de Credenciais (Erro Geral 535):</p>
                  <p>O servidor SMTP rejeitou o endereço de e-mail ou a palavra-passe como incorretos.</p>
                  <ul className="list-disc pl-5 space-y-1">
                    <li>Se usa o <strong>Gmail</strong>, o Google já não permite o uso de palavras-passe normais. Tem de ativar a Verificação de 2 Passos na conta do Google e gerar uma <strong>"Palavra-passe de aplicação" (App Password)</strong> de 16 letras, usando-a no lugar da sua palavra-passe padrão.</li>
                    <li>Verifique se o seu endereço SMTP de utilizador está completo e sem gralhas (ex: <em>no_reply@csm.org.pt</em>).</li>
                  </ul>
                </div>
              ) : (testError.includes("ETIMEDOUT") || testError.includes("ENOTFOUND") || testError.includes("ECONNREFUSED")) ? (
                <div className="space-y-2 border-l-2 border-amber-500 pl-3">
                  <p className="font-bold text-brand-dark">Ligação Offline ou Expirada:</p>
                  <p>Não foi possível estabelecer contato físico com o host SMTP inserido.</p>
                  <ul className="list-disc pl-5 space-y-1">
                    <li>Verifique se o nome do servidor SMTP está correto (ex: <em>smtp.office365.com</em> ou <em>smtp.gmail.com</em>).</li>
                    <li>Para STARTTLS, a porta clássica é <strong>587</strong> e a opção "Conexão Segura (SSL)" deve ficar <strong>desmarcada</strong>. Se for usar SSL rígido, a porta é <strong>465</strong> e deve marcar "Conexão Segura (SSL)".</li>
                  </ul>
                </div>
              ) : (
                <p>Verifique se os dados inseridos no formulário (Host, Porta, Utilizador e Senha) coincidem com as especificações do seu fornecedor institucional.</p>
              )}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs text-gray-700">
          <div className="space-y-3 bg-brand-bg/40 p-5 border border-brand-border rounded flex flex-col justify-between">
            <div>
              <h4 className="font-bold uppercase tracking-wider text-brand-dark text-[10px] flex items-center gap-1.5 pb-2 border-b border-brand-border">
                <span className="w-1.5 h-1.5 bg-brand-accent rounded-full inline-block"></span>
                Configurações Ideais do Microsoft 365
              </h4>
              <ul className="space-y-1.5 list-disc pl-4 text-brand-text mt-3 font-sans leading-relaxed">
                <li><strong>Servidor SMTP:</strong> <code className="bg-white px-1 py-0.5 border font-mono rounded text-[10px]">smtp.office365.com</code></li>
                <li><strong>Porta:</strong> <code className="bg-white px-1 py-0.5 border font-mono rounded text-[10px]">587</code></li>
                <li><strong>Conexão Segura (SSL):</strong> Desmarcado</li>
                <li><strong>Remetente (From):</strong> <span className="opacity-80">Deve coincidir rigorosamente com a conta utilizada para autenticar.</span></li>
              </ul>
            </div>
            <div className="bg-amber-50 text-amber-800 border border-amber-150 p-2.5 rounded text-[10px] mt-4 leading-relaxed font-sans font-medium">
              Nota: Contas governamentais ou setoriais requerem explicitamente autorização para aplicativos terceiros de correio a partir do portal Azure do CSM.
            </div>
          </div>

          <div className="space-y-3 bg-brand-bg/40 p-5 border border-brand-border rounded flex flex-col justify-between">
            <div>
              <h4 className="font-bold uppercase tracking-wider text-brand-dark text-[10px] flex items-center gap-1.5 pb-2 border-b border-brand-border">
                <span className="w-1.5 h-1.5 bg-brand-accent rounded-full inline-block"></span>
                Configurações Ideais do Google Gmail
              </h4>
              <ul className="space-y-1.5 list-disc pl-4 text-brand-text mt-3 font-sans leading-relaxed">
                <li><strong>Servidor SMTP:</strong> <code className="bg-white px-1 py-0.5 border font-mono rounded text-[10px]">smtp.gmail.com</code></li>
                <li><strong>Porta:</strong> <code className="bg-white px-1 py-0.5 border font-mono rounded text-[10px]">587</code></li>
                <li><strong>Conexão Segura (SSL):</strong> Desmarcado</li>
              </ul>
            </div>
            <div className="bg-amber-50 text-amber-800 border border-amber-150 p-2.5 rounded text-[10px] mt-4 leading-relaxed font-sans font-medium">
              Nota: Requer a geração prévia de um token dedicado de 16 carateres no hub de segurança do Google (Secção "Palavras-passe de Aplicação").
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function AdminEmailQueue({ user, showFeedback }: { user: UserProfile; showFeedback: (m: string, t?: any) => void }) {
  const [emails, setEmails] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<"all" | "pending" | "sent" | "failed">("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [retryingAll, setRetryingAll] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    const q = query(collection(db, "emails"), orderBy("createdAt", "desc"), limit(200));
    const unsubscribe = onSnapshot(q, (snap) => {
      const docs = snap.docs.map(docSnap => ({
        id: docSnap.id,
        ...docSnap.data()
      }));
      setEmails(docs);
      setLoading(false);
    }, (err) => {
      console.error("Firestore emails stream error:", err);
      setLoading(false);
    });
    return () => unsubscribe();
  }, []);

  const filteredEmails = useMemo(() => {
    return emails.filter(email => {
      const matchSearch = 
        (email.to || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
        (email.fullName || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
        (email.subject || "").toLowerCase().includes(searchTerm.toLowerCase());
      
      const matchFilter = filter === "all" ? true : email.status === filter;
      return matchSearch && matchFilter;
    });
  }, [emails, filter, searchTerm]);

  const stats = useMemo(() => {
    return {
      all: emails.length,
      pending: emails.filter(e => e.status === "pending").length,
      sent: emails.filter(e => e.status === "sent").length,
      failed: emails.filter(e => e.status === "failed").length,
    };
  }, [emails]);

  const handleRetrySingle = async (emailId: string) => {
    setRetryingId(emailId);
    try {
      await updateDoc(doc(db, "emails", emailId), {
        status: "pending",
        attempts: 0,
        nextAttemptAt: Date.now(),
        error: null
      });

      const res = await fetch("/api/admin/emails/retry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adminUid: user.uid, id: emailId })
      });
      const data = await res.json();
      if (data.success) {
        showFeedback("E-mail reenviado para a fila de processamento imediata.", "success");
      } else {
        showFeedback(`Erro ao disparar fila: ${data.error}`, "error");
      }
    } catch (err: any) {
      console.error("Manual retry error:", err);
      showFeedback("Erro ao tentar reprocessar.", "error");
    } finally {
      setRetryingId(null);
    }
  };

  const handleRetryAllFailed = async () => {
    if (confirm("Tem a certeza que deseja reenviar todos os e-mails com falha permanente?")) {
      setRetryingAll(true);
      try {
        const res = await fetch("/api/admin/emails/retry-failed", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ adminUid: user.uid })
        });
        const data = await res.json();
        if (data.success) {
          showFeedback(`Sucesso! ${data.count} e-mails falhados estão a ser reprocessados agora.`, "success");
        } else {
          showFeedback(`Erro ao agendar reenvio: ${data.error}`, "error");
        }
      } catch (err: any) {
        console.error("Bulk retry error:", err);
        showFeedback("Erro ao tentar reenviar emails.", "error");
      } finally {
        setRetryingAll(false);
      }
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-6 border-b border-brand-border">
        <div className="space-y-1">
          <h2 className="text-3xl font-serif italic tracking-tight">Fila de Envios de E-mail</h2>
          <p className="text-xs text-brand-text-soft">
            Acompanhe o estado de todos os e-mails de confirmação e códigos de acesso persistentes enviados pelo sistema.
          </p>
        </div>
        {stats.failed > 0 && (
          <button
            onClick={handleRetryAllFailed}
            disabled={retryingAll}
            className="px-4 py-2 bg-red-600 text-white rounded text-xs uppercase font-bold tracking-wider hover:bg-red-700 transition-colors flex items-center gap-2 shadow-sm disabled:opacity-50"
          >
            {retryingAll ? <RefreshCw className="animate-spin" size={12} /> : <RefreshCw size={12} />}
            Reenviar ({stats.failed}) Falhados
          </button>
        )}
      </div>

      {/* Stats/Filter Bar */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="flex flex-wrap gap-2">
          {(["all", "pending", "sent", "failed"] as const).map((key) => {
            const labels = {
              all: "Todos",
              pending: "Pendentes",
              sent: "Enviados",
              failed: "Falhados"
            };
            const activeColors = {
              all: "bg-brand-dark text-white border-brand-dark",
              pending: "bg-amber-500 text-white border-amber-500",
              sent: "bg-green-600 text-white border-green-600",
              failed: "bg-red-600 text-white border-red-600"
            };
            const inactiveColors = {
              all: "hover:bg-brand-dark/10 text-brand-text-soft border-brand-border",
              pending: "hover:bg-amber-500/10 text-amber-600 border-brand-border",
              sent: "hover:bg-green-600/10 text-green-700 border-brand-border",
              failed: "hover:bg-red-600/10 text-red-700 border-brand-border"
            };
            
            return (
              <button
                key={key}
                onClick={() => setFilter(key)}
                className={cn(
                  "px-3 py-1.5 text-[10px] md:text-xs font-bold uppercase tracking-wider border rounded-full transition-all flex items-center gap-2",
                  filter === key ? activeColors[key] : inactiveColors[key]
                )}
              >
                {labels[key]} ({stats[key]})
              </button>
            );
          })}
        </div>

        {/* Search */}
        <div className="relative w-full sm:w-80">
          <span className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none text-brand-text-soft">
            <Search size={14} />
          </span>
          <input
            type="text"
            placeholder="Pesquisar por email, nome ou assunto..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-9 pr-4 py-2 border border-brand-border bg-white text-xs text-brand-dark placeholder:text-brand-text-soft focus:outline-none focus:border-brand-dark rounded transition-colors"
          />
        </div>
      </div>

      {loading ? (
        <div className="flex flex-col items-center justify-center py-20 gap-4">
          <RefreshCw className="animate-spin text-brand-text-soft" size={32} />
          <p className="text-xs text-brand-text-soft">A carregar registo de envios...</p>
        </div>
      ) : filteredEmails.length === 0 ? (
        <div className="bg-white p-12 text-center border border-brand-border animate-fade-in">
          <Mail className="mx-auto text-brand-text-soft/40 mb-4" size={40} />
          <p className="text-sm font-medium text-brand-dark">Nenhum e-mail encontrado</p>
          <p className="text-xs text-brand-text-soft mt-1">Não existem mensagens no estado filtrado ou com o termo de pesquisa inserido.</p>
        </div>
      ) : (
        <div className="bg-white border border-brand-border divide-y divide-brand-border shadow-sm overflow-hidden rounded">
          {filteredEmails.map((email) => {
            const isExpanded = expandedId === email.id;
            const hasError = !!email.error;
            
            return (
              <div key={email.id} className={cn("p-4 transition-colors hover:bg-brand-bg/20", email.status === "failed" ? "bg-red-50/10" : "")}>
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="space-y-1.5 flex-1 min-w-0">
                    <div className="flex items-center flex-wrap gap-2">
                      <span className="font-mono text-[9px] text-brand-text-soft px-1.5 py-0.5 bg-brand-bg border border-brand-border rounded">
                        ID: {email.id.substring(0, 8)}...
                      </span>
                      {email.status === "sent" && (
                        <span className="bg-green-50 text-green-700 border border-green-200 text-[10px] px-2 py-0.5 rounded font-bold uppercase tracking-wider flex items-center gap-1">
                          <CheckCircle2 size={10} /> Enviado
                        </span>
                      )}
                      {email.status === "pending" && (
                        <span className="bg-amber-5 text-amber-700 border border-amber-200 text-[10px] px-2 py-0.5 rounded font-bold uppercase tracking-wider flex items-center gap-1 animate-pulse">
                          <Clock size={10} /> Pendente (Tentativa {email.attempts}/5)
                        </span>
                      )}
                      {email.status === "failed" && (
                        <span className="bg-red-50 text-red-700 border border-red-200 text-[10px] px-2 py-0.5 rounded font-bold uppercase tracking-wider flex items-center gap-1">
                          <AlertCircle size={10} /> Falha Permanente
                        </span>
                      )}
                      {email.metadata?.type && (
                        <span className="bg-brand-bg text-brand-dark/70 border border-brand-border text-[9px] px-1.5 py-0.5 rounded font-bold uppercase tracking-wider">
                          {email.metadata.type}
                        </span>
                      )}
                    </div>

                    <div className="text-xs font-bold text-brand-dark flex items-center gap-1.5 flex-wrap">
                      <span>{email.fullName || "Destinatário"}</span>
                      {email.to && (
                        <span className="text-brand-text-soft font-mono font-normal">
                          &lt;{email.to}&gt;
                        </span>
                      )}
                    </div>

                    <p className="text-xs text-brand-dark select-all font-semibold font-serif">
                      Assunto: {email.subject}
                    </p>

                    <p className="text-xs text-brand-text-soft line-clamp-1 whitespace-pre-line bg-brand-bg/10 p-1 border border-brand-border/30 rounded font-mono text-[11px]">
                      {email.text}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 self-start md:self-center">
                    {hasError && (
                      <button
                        onClick={() => setExpandedId(isExpanded ? null : email.id)}
                        className="px-2.5 py-1.5 border border-amber-300 text-amber-700 hover:bg-amber-50 rounded text-[10px] font-bold uppercase tracking-wider transition-all"
                      >
                        {isExpanded ? "Ocultar Erro" : "Ver Detalhe Erro"}
                      </button>
                    )}

                    {(email.status === "failed" || email.status === "sent") && (
                      <button
                        onClick={() => handleRetrySingle(email.id)}
                        disabled={retryingId === email.id}
                        className="px-3 py-1.5 bg-brand-dark text-white hover:bg-brand-accent rounded text-[10px] font-bold uppercase tracking-wider transition-all flex items-center gap-1 disabled:opacity-50"
                      >
                        {retryingId === email.id ? (
                          <RefreshCw className="animate-spin" size={10} />
                        ) : (
                          <RefreshCw size={10} />
                        )}
                        Reenviar
                      </button>
                    )}
                  </div>
                </div>

                {/* Expanded Details / Error Field */}
                {isExpanded && hasError && (
                  <motion.div 
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    className="mt-3 p-3 bg-red-50 border border-red-150 rounded text-[11px] font-mono whitespace-normal text-red-800 break-words space-y-2"
                  >
                    <div>
                      <p className="font-bold mb-1 uppercase tracking-wider text-[9px] text-red-600 flex items-center gap-1">
                        <AlertCircle size={10} /> Motivo da Falha SMTP / Erro Retornado:
                      </p>
                      <p className="whitespace-pre-wrap">{email.error}</p>
                    </div>

                    {(email.error.includes("535 5.7.139") || email.error.toLowerCase().includes("credentials") || email.error.toUpperCase().includes("535 AUTHENTICATION UNSUCCESSFUL") || email.error.toLowerCase().includes("invalid login")) && (
                      <div className="pt-2 border-t border-red-200/50 text-xs text-red-905 font-sans leading-relaxed space-y-1 bg-red-100/30 p-2.5 rounded">
                        <p className="font-bold uppercase tracking-wider text-[9px] text-red-700 flex items-center gap-1">
                          <HelpCircle size={11} /> Como corrigir o erro 535 5.7.139 (Microsoft 365):
                        </p>
                        <p className="text-[11px] text-gray-800">
                          Este erro indica que as credenciais do seu servidor SMTP estão incorretas ou não autorizadas pela Microsoft. Por favor, aceda ao separador <strong>Definições</strong> e verifique:
                        </p>
                        <ul className="list-disc pl-4 text-[11px] text-gray-700 space-y-0.5">
                          <li>O administrador do CSM deve ativar o <strong>"SMTP Autenticado"</strong> para esta conta de correio no Painel de Administração do Office 365.</li>
                          <li>Se a conta tiver Verificação em Duas Etapas ativa, deve usar uma <strong>Palavra-passe de Aplicação</strong> de 16 letras criada no painel de segurança da Microsoft, em vez da sua password normal de login do dia a dia.</li>
                        </ul>
                      </div>
                    )}

                    <p className="text-[10px] text-brand-text-soft mt-1.5 font-sans">
                      Última tentativa realizada em: {email.lastAttemptAt ? new Date(email.lastAttemptAt).toLocaleString() : "Sem registo"}
                    </p>
                  </motion.div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function AdminUsers({ showFeedback }: { showFeedback: (m: string, t?: any) => void }) {
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [userToDelete, setUserToDelete] = useState<UserProfile | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedLetter, setSelectedLetter] = useState<string | null>(null);
  const [userToChangePassword, setUserToChangePassword] = useState<UserProfile | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [submittingPassword, setSubmittingPassword] = useState(false);

  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");

  useEffect(() => {
    const fetchUsers = async () => {
      const q = query(collection(db, "users"), orderBy("fullName", "asc"));
      const snap = await getDocs(q);
      setUsers(snap.docs.map(d => d.data() as UserProfile));
      setLoading(false);
    };
    fetchUsers();
  }, []);

  const toggleRole = async (targetUser: UserProfile) => {
    const newRole = targetUser.role === "Administrador" ? "Utilizador" : "Administrador";
    await updateDoc(doc(db, "users", targetUser.uid), { role: newRole });
    setUsers(users.map(u => u.uid === targetUser.uid ? { ...u, role: newRole as any } : u));
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userToChangePassword) return;
    if (newPassword.length < 6) {
      showFeedback("A palavra-passe deve ter pelo menos 6 caracteres.", "error");
      return;
    }
    setSubmittingPassword(true);
    try {
      const response = await fetch("/api/admin/change-password", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-uid": auth.currentUser?.uid || "",
        },
        body: JSON.stringify({
          targetUid: userToChangePassword.uid,
          newPassword: newPassword,
        }),
      });

      const resData = await response.json();
      if (!response.ok) {
        throw new Error(resData.error || "Erro ao alterar password");
      }

      showFeedback("Palavra-passe alterada com sucesso!", "success");
      setUserToChangePassword(null);
      setNewPassword("");
    } catch (err: any) {
      console.error(err);
      showFeedback(err.message || "Erro ao alterar password", "error");
    } finally {
      setSubmittingPassword(false);
    }
  };

  const handleSendResetEmail = async () => {
    if (!userToChangePassword) return;
    setSubmittingPassword(true);
    try {
      await sendPasswordResetEmail(auth, userToChangePassword.email);
      showFeedback("Email de recuperação de palavra-passe enviado com sucesso!", "success");
      setUserToChangePassword(null);
      setNewPassword("");
    } catch (err: any) {
      console.error(err);
      showFeedback(err.message || "Erro ao enviar email de recuperação", "error");
    } finally {
      setSubmittingPassword(false);
    }
  };

  const getCleanFirstLetter = (name: string): string => {
    if (!name) return "#";
    const cleanName = name.replace(/^(dr[a]?\.|prof[a]?\.|dr[a]?\b|prof[a]?\b)\s*/i, "").trim();
    const normalized = cleanName.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const firstChar = normalized.charAt(0).toUpperCase();
    return firstChar && /[A-Z]/.test(firstChar) ? firstChar : "#";
  };

  const filteredUsers = users.filter((u) => {
    const query = searchTerm.toLowerCase().trim();
    if (!query) return true;
    
    const name = u.fullName ? u.fullName.toLowerCase() : "";
    const email = u.email ? u.email.toLowerCase() : "";
    const role = u.jobRole ? u.jobRole.toLowerCase() : "";
    const workplace = u.workplace ? u.workplace.toLowerCase() : "";
    
    return (
      name.includes(query) ||
      email.includes(query) ||
      role.includes(query) ||
      workplace.includes(query)
    );
  });

  const groupedUsers: Record<string, UserProfile[]> = {};
  filteredUsers.forEach((u) => {
    const letter = getCleanFirstLetter(u.fullName);
    if (!groupedUsers[letter]) {
      groupedUsers[letter] = [];
    }
    groupedUsers[letter].push(u);
  });

  const sortedLetters = Object.keys(groupedUsers).sort();

  const activeLetters = useMemo(() => {
    return new Set(filteredUsers.map(u => getCleanFirstLetter(u.fullName)));
  }, [filteredUsers]);

  const displayedLetters = useMemo(() => {
    return selectedLetter 
      ? sortedLetters.filter(l => l === selectedLetter) 
      : sortedLetters;
  }, [sortedLetters, selectedLetter]);

  return (
    <div className="space-y-8 animate-fade-in">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h2 className="text-5xl font-serif tracking-tighter leading-none mb-2">Utilizadores</h2>
          <p className="text-xs text-brand-text-soft uppercase tracking-widest font-bold">Gestão de permissões e perfis institucionais</p>
        </div>

        {/* Search Bar */}
        <div className="relative w-full md:w-80 border-b border-brand-border focus-within:border-brand-accent transition-colors">
          <span className="absolute left-2 top-3 text-brand-text-soft">
            <Search size={14} />
          </span>
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Pesquisar por nome, email, cargo ou local..."
            className="w-full pl-8 pr-8 py-2 bg-transparent outline-none text-xs italic text-brand-dark"
          />
          {searchTerm && (
            <button
              onClick={() => setSearchTerm("")}
              className="absolute right-2 top-3 text-brand-text-soft hover:text-brand-dark transition-colors"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {/* Alphabetical Horizontal Bar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-brand-border/60 pb-4 select-none">
        <span className="text-[9px] uppercase tracking-widest font-bold text-brand-text-soft mr-1">Filtrar por inicial:</span>
        <button
          onClick={() => setSelectedLetter(null)}
          className={cn(
            "px-2.5 py-1 text-[9px] font-bold uppercase tracking-widest border transition-all cursor-pointer",
            selectedLetter === null
              ? "bg-brand-dark text-white border-brand-dark font-extrabold"
              : "bg-white text-brand-text-soft border-brand-border hover:text-brand-dark hover:border-brand-dark font-medium"
          )}
        >
          Todos
        </button>
        <div className="flex flex-wrap items-center gap-1">
          {alphabet.map((letter) => {
            const hasUsers = activeLetters.has(letter);
            const isSelected = selectedLetter === letter;
            return (
              <button
                key={letter}
                disabled={!hasUsers}
                onClick={() => setSelectedLetter(letter)}
                className={cn(
                  "w-6 h-6 flex items-center justify-center text-[10px] font-bold border transition-all shrink-0",
                  isSelected
                    ? "bg-brand-dark text-white border-brand-dark font-extrabold"
                    : hasUsers
                    ? "bg-white text-brand-dark border-brand-border hover:border-brand-dark cursor-pointer font-extrabold hover:bg-brand-bg/40"
                    : "bg-brand-bg/10 text-brand-text-soft/30 border-brand-border/20 cursor-not-allowed font-normal"
                )}
                title={hasUsers ? `Filtrar por letra ${letter}` : `Sem utilizadores com a inicial ${letter}`}
              >
                {letter}
              </button>
            );
          })}
          {activeLetters.has("#") && (
            <button
              onClick={() => setSelectedLetter("#")}
              className={cn(
                "w-6 h-6 flex items-center justify-center text-[10px] font-bold border transition-all shrink-0",
                selectedLetter === "#"
                  ? "bg-brand-dark text-white border-brand-dark font-extrabold"
                  : "bg-white text-brand-dark border-brand-border hover:border-brand-dark cursor-pointer font-extrabold hover:bg-brand-bg/40"
              )}
              title="Outros caracteres"
            >
              #
            </button>
          )}
        </div>
      </div>

      <div className="bg-white border border-brand-border shadow-sm overflow-hidden">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-brand-bg/50 border-b border-brand-border">
              <th className="px-6 py-4 text-[10px] uppercase tracking-widest font-bold text-brand-text-soft">Participante</th>
              <th className="px-6 py-4 text-[10px] uppercase tracking-widest font-bold text-brand-text-soft">Cargo / Tribunal</th>
              <th className="px-6 py-4 text-[10px] uppercase tracking-widest font-bold text-brand-text-soft">Categoria</th>
              <th className="px-6 py-4 text-[10px] uppercase tracking-widest font-bold text-brand-text-soft text-right">Ação</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-brand-border">
            {displayedLetters.map((letter) => (
              <React.Fragment key={letter}>
                <tr className="bg-brand-bg/70 border-y border-brand-border">
                  <td colSpan={4} className="px-6 py-2.5">
                    <span className="text-lg font-serif italic text-brand-dark font-bold mr-2">{letter}</span>
                    <span className="text-[9px] uppercase tracking-widest text-brand-text-soft">
                      ({groupedUsers[letter].length} {groupedUsers[letter].length === 1 ? 'utilizador' : 'utilizadores'})
                    </span>
                  </td>
                </tr>
                {groupedUsers[letter].map((u) => (
                  <tr key={u.uid} className="hover:bg-brand-bg/30 transition-colors">
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 bg-brand-dark flex items-center justify-center text-white font-serif italic text-xs shrink-0">
                          {u.fullName.charAt(0)}
                        </div>
                        <div>
                          <p className="text-sm font-bold">{u.fullName}</p>
                          <p className="text-[10px] text-brand-text-soft tracking-tight">{u.email}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <p className="text-xs font-serif italic text-brand-dark">{u.jobRole}</p>
                      <p className="text-[10px] text-brand-text-soft uppercase tracking-widest">{u.workplace}</p>
                    </td>
                    <td className="px-6 py-4">
                      <span className={cn(
                        "px-2 py-1 text-[9px] font-bold uppercase tracking-widest border",
                        u.role === "Administrador" ? "bg-brand-accent/10 border-brand-accent text-brand-accent" : "bg-brand-bg border-brand-border text-brand-text-soft"
                      )}>
                        {u.role}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-right">
                      <div className="flex justify-end gap-6 items-center">
                        <button 
                          onClick={() => {
                            setUserToChangePassword(u);
                            setNewPassword("");
                          }}
                          className="text-[10px] uppercase font-bold tracking-widest text-brand-dark hover:text-brand-accent transition-colors underline underline-offset-4 decoration-brand-border"
                        >
                          Alterar Password
                        </button>
                        {u.uid !== auth.currentUser?.uid && (
                          <button 
                            onClick={() => toggleRole(u)}
                            className="text-[10px] uppercase font-bold tracking-widest text-brand-dark hover:text-brand-accent transition-colors underline underline-offset-4 decoration-brand-border"
                          >
                            {u.role === "Administrador" ? "Remover Admin" : "Tornar Admin"}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </React.Fragment>
            ))}
            {displayedLetters.length === 0 && (
              <tr>
                <td colSpan={4} className="px-6 py-12 text-center text-brand-text-soft italic text-xs">
                  {loading ? "A carregar utilizadores..." : "Nenhum utilizador encontrado com os filtros selecionados."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <AnimatePresence>
        {userToChangePassword && (
          <motion.div 
            initial={{ opacity: 0 }} 
            animate={{ opacity: 1 }} 
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-brand-dark/40 backdrop-blur-sm"
            onClick={() => setUserToChangePassword(null)}
          >
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white w-full max-w-md shadow-2xl overflow-hidden relative border border-brand-border animate-fade-in"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="absolute top-0 left-0 w-full h-1 bg-brand-accent" />
              <form onSubmit={handleChangePassword} className="p-8 space-y-6">
                <div className="flex justify-between items-start">
                  <div className="space-y-1">
                    <p className="text-[10px] uppercase font-bold tracking-widest text-brand-text-soft">Administração de Contas</p>
                    <h4 className="text-2xl font-serif italic text-brand-dark">Atribuir Nova Password</h4>
                    <p className="text-xs text-brand-text-soft">
                      A definir nova palavra-passe para: <strong className="text-brand-dark">{userToChangePassword.fullName}</strong>
                    </p>
                  </div>
                  <button 
                    type="button"
                    onClick={() => setUserToChangePassword(null)} 
                    className="text-brand-text-soft hover:text-black transition-colors"
                  >
                    <XCircle size={24}/>
                  </button>
                </div>

                <div className="space-y-2">
                  <label className="text-[10px] uppercase tracking-wider font-bold text-brand-text-soft block">
                    Nova Palavra-passe (Modo Manual)
                  </label>
                  <input
                    type="password"
                    required
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Introduza a nova senha (mínimo 6 caracteres)"
                    className="w-full px-3 py-2 border border-brand-border focus:border-brand-accent outline-none text-xs text-brand-dark bg-transparent"
                    minLength={6}
                  />
                </div>

                <div className="pt-3 border-t border-dashed border-brand-border space-y-2">
                  <p className="text-[9px] uppercase tracking-wider text-brand-text-soft">
                    Alternativa Direta (Recomendado para Contas Ativas):
                  </p>
                  <button 
                    type="button"
                    onClick={handleSendResetEmail}
                    disabled={submittingPassword}
                    className="w-full py-2 bg-brand-bg hover:bg-brand-border border border-brand-border text-brand-dark text-[10px] font-bold uppercase tracking-widest transition-all disabled:opacity-50"
                  >
                    Enviar Link de Recuperação por Email
                  </button>
                </div>

                <div className="flex gap-3 pt-2">
                  <button 
                    type="button"
                    onClick={() => setUserToChangePassword(null)} 
                    className="flex-1 py-3 border border-brand-border text-brand-dark text-[10px] font-bold uppercase tracking-widest hover:bg-brand-bg transition-all"
                  >
                    Cancelar
                  </button>
                  <button 
                    type="submit"
                    disabled={submittingPassword}
                    className="flex-1 py-3 bg-brand-dark text-white text-[10px] font-bold uppercase tracking-widest hover:bg-brand-accent transition-all disabled:opacity-50"
                  >
                    {submittingPassword ? "A guardar..." : "Atribuir"}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// --- User Dashboard Components ---

function UserDashboard({ user, registrations, events, allDates, showFeedback, setDescriptionModal, onConfirmParticipation, onUpdateProfile }: { user: UserProfile, registrations: Registration[], events: AppEvent[], allDates: Record<string, EventDate[]>, showFeedback: (m: string, t?: any) => void, setDescriptionModal: (val: { title: string, content: string } | null) => void, onConfirmParticipation: (regId: string) => Promise<void>, onUpdateProfile: (u: UserProfile) => void, key?: any }) {
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [isRegisteringId, setIsRegisteringId] = useState<string | null>(null);

  const registeredEventIds = Array.from(new Set(registrations.map(r => r.eventId)));
  const registeredEvents = events.filter(e => registeredEventIds.includes(e.id) && !e.isArchived && !e.isCancelled);
  const availableEvents = events.filter(e => (!registeredEventIds.includes(e.id) || e.registrationType === "multiple") && !e.isArchived && !e.isTemplate && !e.isCancelled);

  const handleRegister = async (eventId: string, event: AppEvent, date: EventDate) => {
    if (date.currentInscriptions >= date.maxInscriptions || isRegisteringId) return;
    setIsRegisteringId(date.id);

    try {
      if (event.restrictedJobRoles?.length && !event.restrictedJobRoles.includes(user.jobRole)) throw new Error("Restrito à sua categoria.");
      if (event.restrictedWorkplaces?.length && !event.restrictedWorkplaces.includes(user.workplace)) throw new Error("Restrito ao seu local.");
      
      const userRegs = registrations.filter(r => r.eventId === eventId);
      if (userRegs.some(r => r.dateId === date.id)) throw new Error("Já inscrito.");

      if ((event.registrationType === "single" || !event.registrationType) && userRegs.length > 0) {
        const oldReg = userRegs[0];
        const oldRef = doc(db, "events", eventId, "dates", oldReg.dateId);
        await runTransaction(db, async (t) => {
          const snap = await t.get(oldRef);
          if (snap.exists()) t.update(oldRef, { currentInscriptions: Math.max(0, snap.data().currentInscriptions - 1) });
          t.delete(doc(db, "registrations", oldReg.id));
        });
      }

      const regId = `${user.uid}_${date.id}`;
      await runTransaction(db, async (t) => {
        const dRef = doc(db, "events", eventId, "dates", date.id);
        const dSnap = await t.get(dRef);
        if (!dSnap.exists()) throw new Error("Data inválida");
        if (dSnap.data().currentInscriptions >= dSnap.data().maxInscriptions) throw new Error("Vagas esgotadas");
        t.set(doc(db, "registrations", regId), { id: regId, userId: user.uid, eventId, dateId: date.id, createdAt: Date.now() });
        t.update(dRef, { currentInscriptions: increment(1) });
      });

      // Send email confirmation
      try {
        fetch("/api/send-confirmation", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: user.email,
            userName: user.fullName,
            eventName: event.name,
            eventDate: new Date(date.date).toLocaleDateString("pt-PT"),
            startTime: date.startTime,
            endTime: date.endTime,
            meetingLink: date.meetingLink,
            meetingType: date.meetingType || event.defaultMeetingType || "presencial",
            attachments: event.documents
          })
        });
      } catch (e) {
        console.error("Error sending confirmation email:", e);
      }

      showFeedback("Inscrição confirmada. Irá receber um email com os dados da reunião.", "success");
    } catch (err: any) {
      showFeedback(err.message, "error");
    } finally {
      setIsRegisteringId(null);
    }
  };

  const handleBatchRegister = async (event: AppEvent, targetDates: EventDate[]) => {
    if (isRegisteringId) return;
    setIsRegisteringId(`batch-${event.id}`);
    try {
      const batch = writeBatch(db);
      for (const date of targetDates) {
        const regId = `${user.uid}_${date.id}`;
        batch.set(doc(db, "registrations", regId), { id: regId, userId: user.uid, eventId: event.id, dateId: date.id, createdAt: Date.now() });
        batch.update(doc(db, "events", event.id, "dates", date.id), { currentInscriptions: increment(1) });
      }
      await batch.commit();

      // Send email confirmations
      targetDates.forEach(date => {
        try {
          fetch("/api/send-confirmation", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              email: user.email,
              userName: user.fullName,
              eventName: event.name,
              eventDate: new Date(date.date).toLocaleDateString("pt-PT"),
              startTime: date.startTime,
              endTime: date.endTime,
              meetingLink: date.meetingLink,
              meetingType: date.meetingType || event.defaultMeetingType || "presencial",
              attachments: event.documents
            })
          });
        } catch (e) {
          console.error("Error sending batch confirmation email:", e);
        }
      });

      showFeedback("Inscrições confirmadas. Irá receber um email com os dados das reuniões.", "success");
    } catch (err: any) {
      showFeedback("Erro na inscrição", "error");
    } finally {
      setIsRegisteringId(null);
    }
  };

  const handleCancel = async (regId: string, eventId: string, dateId: string) => {
    try {
      await runTransaction(db, async (t) => {
        const dRef = doc(db, "events", eventId, "dates", dateId);
        const dSnap = await t.get(dRef);
        if (dSnap.exists()) t.update(dRef, { currentInscriptions: Math.max(0, dSnap.data().currentInscriptions - 1) });
        t.delete(doc(db, "registrations", regId));
      });
      showFeedback("Cancelado", "info");
    } catch (err: any) {
      showFeedback("Erro ao cancelar", "error");
    }
  };

  if (isEditingProfile) {
    return (
      <ProfileEditor 
        user={user} 
        events={events}
        registrations={registrations}
        onBack={() => setIsEditingProfile(false)} 
        onUpdate={(u) => { 
          onUpdateProfile(u);
          setIsEditingProfile(false); 
        }} 
      />
    );
  }

  return (
    <div className="flex-1 overflow-y-auto p-4 md:p-10 bg-brand-bg custom-scrollbar">
      <div className="max-w-7xl mx-auto space-y-12">
        <header className="flex flex-col md:flex-row md:items-center justify-between gap-6 bg-white p-8 border border-brand-border shadow-sm">
          <div>
            <h2 className="text-4xl md:text-5xl font-serif italic tracking-tighter leading-none">Portal da Unidade de Formação</h2>
            <p className="text-[10px] md:text-xs uppercase font-bold tracking-[0.2em] text-brand-text-soft mt-2 italic">Bem-vindo à plataforma de formação, {user.fullName}</p>
          </div>
          <button onClick={() => setIsEditingProfile(true)} className="px-8 py-3 bg-brand-dark text-white text-[10px] uppercase font-bold tracking-[0.2em] hover:bg-brand-accent transition-all shadow-md">Editar Perfil</button>
        </header>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-10">
          <div className="space-y-8 flex flex-col">
            <h3 className="text-xs uppercase tracking-[0.3em] font-bold text-brand-accent flex items-center gap-4 bg-brand-bg p-4 border border-brand-border">
              <Plus size={14} /> Ciclos de Eventos Disponíveis
            </h3>
            <div className="space-y-6">
              {availableEvents.map(event => (
                <UserEventCard 
                  key={event.id}
                  event={event}
                  user={user}
                  registrations={registrations.filter(r => r.eventId === event.id)}
                  onRegister={handleRegister}
                  onBatchRegister={handleBatchRegister}
                  onCancel={handleCancel}
                  isRegisteringId={isRegisteringId}
                  setDescriptionModal={setDescriptionModal}
                />
              ))}
              {availableEvents.length === 0 && (
                <div className="p-20 text-center border border-dashed border-brand-border bg-white shadow-sm italic opacity-50">
                  <p className="text-xs font-serif">Não existem novos eventos disponíveis para o seu perfil.</p>
                </div>
              )}
            </div>
          </div>

          <div className="space-y-8 flex flex-col">
            <h3 className="text-xs uppercase tracking-[0.3em] font-bold text-brand-dark flex items-center gap-4 bg-brand-bg p-4 border border-brand-border">
              <CheckCircle2 size={14} /> As Minhas Sessões Agendadas
            </h3>
            <div className="space-y-6">
              {registeredEvents.map(event => (
                <UserEventCard 
                  key={`reg-${event.id}`}
                  event={event}
                  user={user}
                  registrations={registrations.filter(r => r.eventId === event.id)}
                  onRegister={handleRegister}
                  onBatchRegister={handleBatchRegister}
                  onCancel={handleCancel}
                  isRegisteringId={isRegisteringId}
                  setDescriptionModal={setDescriptionModal}
                  isRegisteredOnlyView
                />
              ))}
              {registeredEvents.length === 0 && (
                <div className="p-20 text-center border border-dashed border-brand-border bg-white shadow-sm italic opacity-50">
                  <p className="text-xs font-serif">Ainda não efetuou nenhuma inscrição em eventos ativos.</p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function UserEventCard({ event, user, registrations, onRegister, onBatchRegister, onCancel, isRegisteringId, setDescriptionModal, isRegisteredOnlyView = false }: { event: AppEvent, user: UserProfile, registrations: Registration[], onRegister: (eId: string, e: AppEvent, d: EventDate) => Promise<void>, onBatchRegister: (e: AppEvent, dates: EventDate[]) => Promise<void>, onCancel: (rId: string, eId: string, dId: string) => Promise<void>, isRegisteringId: string | null, setDescriptionModal: (v: any) => void, isRegisteredOnlyView?: boolean, key?: any }) {
  const [dates, setDates] = useState<EventDate[]>([]);
  const [isExpanded, setIsExpanded] = useState(false);

  useEffect(() => {
    const q = query(collection(db, "events", event.id, "dates"), orderBy("date", "asc"));
    const unsubscribe = onSnapshot(q, (snap) => {
      setDates(snap.docs.map(d => ({ id: d.id, ...d.data() } as EventDate)).filter(d => !d.isCancelled));
    }, (error: any) => {
      if (auth.currentUser && error.code !== 'permission-denied') {
        handleFirestoreError(error, OperationType.LIST, `events/${event.id}/dates`);
      }
    });
    return () => unsubscribe();
  }, [event.id]);

  const firstDate = dates.length > 0 ? new Date(dates[0].date).toLocaleDateString("pt-PT") : "A agendar";
  const lastDate = dates.length > 0 ? new Date(dates[dates.length - 1].date).toLocaleDateString("pt-PT") : "A agendar";

  const notRegisteredDates = dates.filter(d => !registrations.some(r => r.dateId === d.id));
  const multipleRegPossible = event.registrationType === "multiple" && notRegisteredDates.length > 1;

  const isEventRestricted = (
    (event.restrictedJobRoles?.length && !event.restrictedJobRoles.includes(user.jobRole)) ||
    (event.restrictedWorkplaces?.length && !event.restrictedWorkplaces.includes(user.workplace))
  );

  return (
    <div className={cn(
      "bg-white border border-brand-border hover:border-brand-accent transition-all shadow-sm group overflow-hidden flex flex-col",
      isEventRestricted && "opacity-50 grayscale pointer-events-none"
    )}>
      <div className="p-6 md:p-8 flex flex-col gap-4">
        <div className="flex justify-between items-start">
          <h4 className="text-2xl font-serif italic text-brand-dark leading-tight group-hover:text-brand-accent transition-colors">{event.name}</h4>
          {isEventRestricted && <span className="text-[8px] font-bold uppercase tracking-widest bg-red-50 text-red-600 border border-red-200 px-2 py-1">Restrito</span>}
        </div>

        <div className="flex flex-wrap items-center gap-6">
           <div className="flex items-center gap-2 text-[9px] font-bold uppercase tracking-widest text-brand-text-soft bg-brand-bg px-2 py-1 border border-brand-border">
              <Calendar size={12} /> {firstDate} – {lastDate}
           </div>
           <button onClick={() => setDescriptionModal({ title: event.name, content: event.description || "Sem descrição adicional." })} className="text-[9px] font-bold uppercase tracking-widest text-brand-accent hover:underline flex items-center gap-1"><FileText size={12} /> Descrição completa</button>
        </div>

        <button 
          onClick={() => setIsExpanded(!isExpanded)} 
          className={cn(
            "mt-2 py-3 text-[10px] font-bold uppercase tracking-[0.2em] transition-all border",
            isExpanded ? "bg-brand-dark text-white border-brand-dark" : "bg-white text-brand-dark border-brand-border hover:border-brand-accent"
          )}
        >
          {isExpanded ? "Recolher informações" : isRegisteredOnlyView ? `Gerir Sessões (${registrations.length})` : `Ver ${dates.length} sessões disponíveis`}
        </button>
      </div>

      <AnimatePresence>
        {isExpanded && (
          <motion.div initial={{ height: 0 }} animate={{ height: "auto" }} exit={{ height: 0 }} className="overflow-hidden border-t border-brand-border bg-brand-bg/10">
            <div className="p-6 md:p-8 space-y-4">
              {multipleRegPossible && (
                <button 
                  onClick={() => onBatchRegister(event, notRegisteredDates)} 
                  disabled={!!isRegisteringId} 
                  className="w-full bg-brand-accent text-white py-4 text-[10px] font-bold uppercase tracking-[0.2em] hover:bg-brand-dark transition-all flex items-center justify-center gap-3 shadow-lg mb-6 disabled:opacity-50"
                >
                   <CheckCircle2 size={16} /> Inscrever em todas as sessões em falta
                </button>
              )}

              <div className="space-y-4">
                {dates.filter(d => !isRegisteredOnlyView || registrations.some(r => r.dateId === d.id)).map(date => {
                  const reg = registrations.find(r => r.dateId === date.id);
                  const isDateRestricted = (
                    (date.restrictedJobRoles?.length && !date.restrictedJobRoles.includes(user.jobRole)) ||
                    (date.restrictedWorkplaces?.length && !date.restrictedWorkplaces.includes(user.workplace))
                  );

                  return (
                    <div key={date.id} className={cn(
                      "p-5 md:p-6 border flex flex-col md:flex-row md:items-center justify-between gap-5 md:gap-8 transition-all bg-white relative group",
                      reg ? "border-brand-accent shadow-xl shadow-brand-accent/5" : "border-brand-border"
                    )}>
                      {reg && <div className="absolute top-0 md:top-auto md:left-0 left-0 md:bottom-0 w-full md:w-1.5 h-1 md:h-full bg-brand-accent" />}
                      
                      <div className="flex items-center gap-5 sm:gap-12">
                        <div className="text-center min-w-[60px] md:min-w-[70px] border-r border-brand-border/50 pr-5 md:pr-8">
                           <p className="text-[10px] font-bold uppercase tracking-widest text-brand-text-soft">{new Date(date.date).toLocaleString("pt-PT", { month: 'short' })}</p>
                           <p className="text-3xl font-serif leading-none italic">{new Date(date.date).getDate()}</p>
                        </div>
                        <div className="space-y-1">
                           <p className="text-xs font-bold text-brand-dark">
                             {date.startTime ? `${date.startTime}h` : `--:--h`} 
                             {date.endTime && ` – ${date.endTime}h`} 
                             <span className="text-brand-text-soft font-normal mx-2">|</span>
                             <span className="text-brand-accent uppercase text-[10px] tracking-wider italic">
                               {(date.meetingType || event.defaultMeetingType || "presencial") === 'à distância' ? 'À Distância' : 'Presencial'}
                             </span>
                           </p>
                           <div className="flex flex-wrap gap-x-4 gap-y-1">
                             <p className="text-[9px] font-bold uppercase tracking-widest text-brand-text-soft">
                               {reg ? (
                                 <span className="text-green-600 flex items-center gap-1"><CheckCircle2 size={10} /> Inscrito</span>
                               ) : (
                                 `${date.maxInscriptions - date.currentInscriptions} vagas disponíveis`
                               )}
                             </p>
                             {date.description && (
                               <button 
                                 onClick={() => setDescriptionModal({ title: `Detalhes da Sessão`, content: date.description! })} 
                                 className="text-[9px] font-bold uppercase text-brand-accent hover:underline flex items-center gap-1"
                               >
                                 <FileText size={10} /> Infos
                               </button>
                             )}
                           </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-stretch md:justify-end gap-3 pt-4 border-t border-brand-bg md:border-t-0 md:pt-0 shrink-0 w-full md:w-auto">
                        {reg ? (
                          (() => {
                            const sessionDate = new Date(date.date);
                            const today = new Date();
                            today.setHours(0, 0, 0, 0);
                            const isPast = sessionDate < today;

                            if (isPast) {
                              return (
                                <span className="flex-1 md:flex-none text-center px-6 py-3 text-[9px] font-bold uppercase tracking-widest text-brand-text-soft border border-brand-border bg-brand-bg italic">
                                  sessão realizada
                                </span>
                              );
                            }

                            return (
                              <button 
                                onClick={() => onCancel(reg.id, event.id, date.id)} 
                                className="flex-1 md:flex-none px-6 py-3 text-[9px] font-bold uppercase tracking-[0.2em] text-red-500 border border-red-200 hover:bg-red-50 transition-all font-serif italic text-center"
                              >
                                Anular inscrição
                              </button>
                            );
                          })()
                        ) : isDateRestricted ? (
                           <div className="flex-1 md:flex-none text-center px-6 py-3 text-[9px] font-bold uppercase tracking-widest text-red-400 bg-red-50/50 italic border border-dashed border-red-100">Acesso Restrito</div>
                        ) : (
                          <button 
                            onClick={() => onRegister(event.id, event, date)} 
                            disabled={!!isRegisteringId} 
                            className="flex-1 md:flex-none px-8 py-3.5 bg-brand-dark text-white text-[9px] font-bold uppercase tracking-[0.2em] hover:bg-brand-accent transition-all shadow-lg disabled:bg-brand-text-soft"
                          >
                             {isRegisteringId === date.id ? "A processar..." : "Inscrever"}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function ParticipationHistory({ user, registrations, events, dates, onConfirm }: { user: UserProfile, registrations: Registration[], events: AppEvent[], dates: Record<string, EventDate[]>, onConfirm: (regId: string) => Promise<void> }) {
  const [activeTab, setActiveTab] = useState<"history" | "validation">("validation");
  const [showExportModal, setShowExportModal] = useState(false);

  const pastRegs = registrations.filter(r => {
    const eventDates = dates[r.eventId] || [];
    const d = eventDates.find(date => date.id === r.dateId);
    return d && new Date(d.date).setHours(0,0,0,0) <= new Date().setHours(0,0,0,0);
  }).sort((a,b) => {
     const d1 = (dates[a.eventId] || []).find(d => d.id === a.dateId)?.date || "";
     const d2 = (dates[b.eventId] || []).find(d => d.id === b.dateId)?.date || "";
     return new Date(d2).getTime() - new Date(d1).getTime();
  });

  const displayRegs = activeTab === "validation" ? pastRegs.filter(r => !r.confirmedParticipation) : pastRegs;

  return (
    <div className="flex-1 overflow-y-auto p-4 md:p-12 bg-white border-l border-brand-border custom-scrollbar">
      <div className="max-w-4xl mx-auto space-y-12">
        <header className="space-y-6 border-b border-brand-border pb-8 flex flex-col md:flex-row md:items-end justify-between gap-6">
           <div className="space-y-2">
             <h2 className="text-5xl md:text-6xl font-serif italic tracking-tighter leading-tight">Minhas Participações</h2>
             <p className="text-[10px] md:text-xs text-brand-text-soft uppercase tracking-[0.3em] font-bold">Unidade de Formação • CSM</p>
           </div>
           
           <div className="flex flex-col md:items-end gap-4">
             <button 
              onClick={() => setShowExportModal(true)}
              disabled={pastRegs.length === 0}
              className="bg-brand-dark text-white px-8 py-3 text-[10px] font-bold uppercase tracking-widest hover:bg-brand-accent transition-all flex items-center gap-2 shadow-lg disabled:opacity-50"
             >
               <Download size={14} /> Exportar Participações
             </button>
             
             <div className="flex bg-brand-bg p-1 border border-brand-border h-fit">
               <button 
                 onClick={() => setActiveTab("validation")}
                 className={cn("px-4 py-2 text-[9px] font-bold uppercase tracking-widest transition-all", activeTab === "validation" ? "bg-white text-brand-dark shadow-sm border border-brand-border" : "text-brand-text-soft hover:text-brand-dark")}
               >
                 Para validação
               </button>
               <button 
                 onClick={() => setActiveTab("history")}
                 className={cn("px-4 py-2 text-[9px] font-bold uppercase tracking-widest transition-all", activeTab === "history" ? "bg-white text-brand-dark shadow-sm border border-brand-border" : "text-brand-text-soft hover:text-brand-dark")}
               >
                 Participações validadas
               </button>
             </div>
           </div>
        </header>

        <AnimatePresence>
          {showExportModal && (
            <UserExportModal 
              pastRegs={pastRegs}
              events={events}
              dates={dates}
              user={user}
              onClose={() => setShowExportModal(false)}
            />
          )}
        </AnimatePresence>

        <div className="space-y-6">
          {displayRegs.map(reg => {
            const event = events.find(e => e.id === reg.eventId);
            const dateObj = (dates[reg.eventId] || []).find(d => d.id === reg.dateId);
            return (
              <div key={reg.id} className="p-8 border border-brand-border flex flex-col md:flex-row md:items-center justify-between gap-8 bg-brand-bg/10 hover:border-brand-accent transition-all shadow-sm">
                <div>
                   <p className="text-[10px] font-bold uppercase tracking-widest text-brand-accent mb-2">{event?.name}</p>
                   <h4 className="text-3xl font-serif italic text-brand-dark">{dateObj ? new Date(dateObj.date).toLocaleDateString("pt-PT", { day:'numeric', month:'long', year:'numeric' }) : "---"}</h4>
                   <p className="text-[9px] uppercase tracking-widest text-brand-text-soft mt-1 font-bold">Resumo da Sessão: {dateObj?.description || "Sem informação adicional"}</p>
                </div>
                {reg.confirmedParticipation ? (
                  <div className="flex items-center gap-3 text-green-600 bg-white px-6 py-3 border border-green-200 shadow-sm">
                    <div className="bg-green-100 p-1.5 rounded-full"><CheckCircle2 size={16} /></div>
                    <div className="flex flex-col">
                       <span className="text-[10px] font-bold uppercase tracking-widest">Presença Validada</span>
                       <span className="text-[8px] italic opacity-60">em {new Date(reg.confirmedAt!).toLocaleDateString("pt-PT", { day:'2-digit', month: '2-digit', year:'numeric', hour:'2-digit', minute:'2-digit' })}h</span>
                    </div>
                  </div>
                ) : (
                  <button onClick={() => onConfirm(reg.id)} className="bg-brand-dark text-white px-10 py-4 text-[10px] font-bold uppercase tracking-[0.2em] shadow-lg hover:shadow-brand-accent/20 hover:bg-brand-accent transition-all hover:-translate-y-0.5">Validar Participação</button>
                )}
              </div>
            );
          })}
          {displayRegs.length === 0 && (
            <div className="p-20 text-center border border-dashed border-brand-border bg-brand-bg/20">
               <Calendar className="mx-auto text-brand-text-soft mb-6 opacity-30" size={48} />
               <p className="text-lg font-serif italic tracking-wide text-brand-dark mb-2">Sem registos para exibir</p>
               <p className="text-[11px] text-brand-text-soft uppercase tracking-widest font-bold max-w-sm mx-auto leading-relaxed">
                 O seu histórico de formação encontra-se vazio de momento. Neste separador apenas serão exibidos os eventos em que está inscritos na presente data e em datas anteriores.
               </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ProfileEditor({ 
  user, 
  events = [], 
  registrations = [], 
  onBack, 
  onUpdate 
}: { 
  user: UserProfile, 
  events?: AppEvent[], 
  registrations?: Registration[], 
  onBack: () => void, 
  onUpdate: (u: UserProfile) => void 
}) {
  const [fullName, setFullName] = useState(user.fullName);
  const [jobRole, setJobRole] = useState<JobRole>(user.jobRole);
  const [workplace, setWorkplace] = useState(user.workplace);
  const [loading, setLoading] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [lostEvents, setLostEvents] = useState<AppEvent[]>([]);

  useEffect(() => {
    const options = WORKPLACES_BY_ROLE[jobRole] || [];
    if (options.length > 0 && !options.includes(workplace)) {
      setWorkplace(options[0]);
    }
  }, [jobRole]);

  const checkLostAccess = () => {
    // Find all active/uncancelled registrations of this user
    const userRegs = registrations.filter(r => r.userId === user.uid);
    const userRegEventIds = userRegs.map(r => r.eventId);
    const activeRegisteredEvents = events.filter(e => userRegEventIds.includes(e.id) && !e.isArchived && !e.isCancelled);

    const lost = activeRegisteredEvents.filter(event => {
      const jobRoleRestricted = event.restrictedJobRoles && event.restrictedJobRoles.length > 0 && !event.restrictedJobRoles.includes(jobRole);
      const workplaceRestricted = event.restrictedWorkplaces && event.restrictedWorkplaces.length > 0 && !event.restrictedWorkplaces.includes(workplace);
      return jobRoleRestricted || workplaceRestricted;
    });

    return lost;
  };

  const handleUpdate = (e: React.FormEvent) => {
    e.preventDefault();
    const lost = checkLostAccess();
    if (lost.length > 0) {
      setLostEvents(lost);
      setShowConfirmModal(true);
    } else {
      executeSave();
    }
  };

  const executeSave = async () => {
    setLoading(true);
    try {
      const updated = { ...user, fullName, jobRole, workplace };
      await updateDoc(doc(db, "users", user.uid), { fullName, jobRole, workplace });
      onUpdate(updated);
    } catch (err) {
      console.error("Erro ao atualizar o perfil", err);
    } finally {
      setLoading(false);
    }
  };

  const currentWorkplaces = WORKPLACES_BY_ROLE[jobRole] || [];

  return (
    <div className="flex-1 flex flex-col items-center justify-center p-4 md:p-10 bg-brand-bg md:overflow-y-auto custom-scrollbar">
      {showConfirmModal && (
        <div className="fixed inset-0 bg-brand-dark/80 backdrop-blur-md z-[100] flex items-center justify-center p-4">
          <div className="bg-white border-2 border-brand-dark max-w-lg w-full p-8 md:p-10 shadow-2xl space-y-6 relative animate-fade-in text-brand-dark">
            <div className="space-y-2">
              <span className="text-[10px] font-bold uppercase tracking-widest text-[#9c27b0] bg-[#f3e5f5] px-3 py-1 border border-[#e1bee7]">Aviso de Perfil</span>
              <h3 className="text-2xl font-serif italic font-medium leading-tight text-red-600">Confirmação de Alteração</h3>
            </div>
            
            <div className="text-sm space-y-4 text-brand-text-soft">
              <div className="space-y-2">
                {lostEvents.map(evt => (
                  <p key={evt.id} className="font-semibold text-brand-dark italic bg-red-400/10 p-3 border-l-4 border-red-500 rounded text-xs leading-relaxed">
                    Se alterar o perfil deixará de ter acesso ao evento {evt.name}.
                  </p>
                ))}
              </div>
              <p className="text-xs font-sans uppercase font-bold tracking-wider text-brand-dark pt-2">
                Deseja prosseguir com a alteração do perfil?
              </p>
            </div>

            <div className="flex flex-col sm:flex-row gap-3 pt-4">
              <button
                type="button"
                onClick={() => {
                  setShowConfirmModal(false);
                  executeSave();
                }}
                className="flex-1 px-6 py-4 bg-brand-dark text-white text-[10px] font-bold uppercase tracking-widest hover:bg-brand-accent transition-colors cursor-pointer"
              >
                Sim, Gravar Perfil
              </button>
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="flex-1 px-6 py-4 bg-white text-brand-dark border border-brand-border text-[10px] font-bold uppercase tracking-widest hover:bg-brand-bg transition-colors cursor-pointer"
               >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="w-full max-w-[700px] bg-white border border-brand-border p-8 md:p-16 shadow-2xl space-y-12 relative overflow-hidden">
        <div className="absolute top-0 left-0 w-full h-1 bg-brand-dark" />
        <div className="flex justify-between items-start">
          <div className="space-y-1">
            <p className="text-[10px] uppercase tracking-widest text-brand-text-soft font-bold">Gestão Documental</p>
            <h2 className="text-4xl font-serif italic tracking-tighter">Perfil Institucional</h2>
          </div>
          <button onClick={onBack} className="text-[10px] uppercase font-bold tracking-widest text-brand-text-soft hover:text-brand-dark flex items-center gap-3 group transition-all">
            <ArrowLeft size={16} className="group-hover:-translate-x-1 transition-transform" /> Voltar ao Portal
          </button>
        </div>

        <form onSubmit={handleUpdate} className="space-y-10">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-10">
            <div className="md:col-span-2">
              <label className="text-[10px] uppercase font-bold text-brand-text-soft block mb-2 tracking-[0.2em]">Nome Completo</label>
              <input type="text" required value={fullName} onChange={e => setFullName(e.target.value)} className="w-full border-b border-brand-border py-3 text-lg focus:outline-none focus:border-brand-accent bg-transparent italic animate-none" />
            </div>
            <div>
              <label className="text-[10px] uppercase font-bold text-brand-text-soft block mb-2 tracking-[0.2em]">Cargo Profissional</label>
              <select value={jobRole} onChange={e => setJobRole(e.target.value as JobRole)} className="w-full border-b border-brand-border py-3 text-sm md:text-base focus:outline-none focus:border-brand-accent bg-transparent italic">
                {JOB_ROLES.map(role => <option key={role} value={role}>{role}</option>)}
              </select>
            </div>
            <div>
              <label className="text-[10px] uppercase font-bold text-brand-text-soft block mb-2 tracking-[0.2em]">Tribunal / Instância</label>
              <select required value={workplace} onChange={e => setWorkplace(e.target.value)} className="w-full border-b border-brand-border py-3 text-sm md:text-base focus:outline-none focus:border-brand-accent bg-transparent italic">
                {[...currentWorkplaces].sort().map(w => <option key={w} value={w}>{w}</option>)}
              </select>
            </div>
          </div>

          <div className="pt-10 flex flex-col gap-4">
            <button disabled={loading} className="w-full bg-brand-dark text-white py-5 text-xs font-bold uppercase tracking-[0.3em] hover:bg-brand-accent transition-all shadow-xl disabled:opacity-50 cursor-pointer">
              {loading ? "A processar atualização..." : "Gravar Alterações Institucionais"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function UserExportModal({ pastRegs, events, dates, user, onClose }: { pastRegs: Registration[], events: AppEvent[], dates: Record<string, EventDate[]>, user: UserProfile, onClose: () => void }) {
  const [selectedRegIds, setSelectedRegIds] = useState<string[]>(pastRegs.map(r => r.id));
  const [startDate, setStartDate] = useState<string>("");
  const [endDate, setEndDate] = useState<string>("");
  const [loading, setLoading] = useState(false);

  const filteredRegs = useMemo(() => {
    return pastRegs.filter(reg => {
      const dateObj = (dates[reg.eventId] || []).find(d => d.id === reg.dateId);
      if (!dateObj) return false;
      const regDate = new Date(dateObj.date).getTime();
      
      if (startDate && regDate < new Date(startDate).getTime()) return false;
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        if (regDate > end.getTime()) return false;
      }
      return true;
    });
  }, [pastRegs, dates, startDate, endDate]);

  useEffect(() => {
    // Select all filtered by default when filters change
    setSelectedRegIds(filteredRegs.map(r => r.id));
  }, [filteredRegs]);

  const handleExport = async () => {
    if (selectedRegIds.length === 0) return;
    setLoading(true);
    try {
      const selectedRegs = pastRegs.filter(r => selectedRegIds.includes(r.id));
      const eventGroups: Record<string, any> = {};
      const allEventDocuments: any[] = [];
      
      selectedRegs.forEach(reg => {
        const event = events.find(e => e.id === reg.eventId);
        if (!event) return;
        const dateObj = (dates[reg.eventId] || []).find(d => d.id === reg.dateId);
        if (!dateObj) return;

        // Collect documents
        if (event.documents) {
          event.documents.forEach(doc => {
            if (!allEventDocuments.some(d => d.url === doc.url)) {
              allEventDocuments.push({ name: doc.name, url: doc.url });
            }
          });
        }

        if (!eventGroups[event.id]) {
          const eventDates = dates[event.id] || [];
          const sorted = [...eventDates].sort((a,b) => new Date(a.date).getTime() - new Date(b.date).getTime());
          const range = sorted.length > 0 ? `${new Date(sorted[0].date).toLocaleDateString("pt-PT")} - ${new Date(sorted[sorted.length-1].date).toLocaleDateString("pt-PT")}` : "N/A";
          
          eventGroups[event.id] = {
            eventName: event.name,
            eventDateRange: range,
            meetings: []
          };
        }

        eventGroups[event.id].meetings.push({
          date: new Date(dateObj.date).toLocaleDateString("pt-PT", { day:'numeric', month:'long', year:'numeric' }),
          confirmedStatus: reg.confirmedParticipation ? "VALIDADO" : "PENDENTE",
          confirmedAt: reg.confirmedAt ? new Date(reg.confirmedAt).toLocaleString("pt-PT") : ""
        });
      });

      const history = Object.values(eventGroups);

      const response = await fetch("/api/download-history", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ 
          userName: user.fullName, 
          userEmail: user.email, 
          history, 
          eventDocuments: allEventDocuments 
        }),
      });

      if (response.ok) {
        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `participacoes-${user.fullName.replace(/\s+/g, '-')}.xlsx`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(url);
        onClose();
      } else {
        const errData = await response.json().catch(() => ({ error: "Erro desconhecido na exportação" }));
        alert(`Erro na exportação: ${errData.error || response.statusText}`);
      }
    } catch (err: any) {
      console.error(err);
      alert(`Erro na comunicação com o servidor: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <motion.div 
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      className="fixed inset-0 z-[60] bg-brand-dark/40 backdrop-blur-md flex items-center justify-center p-4 md:p-10"
    >
      <motion.div 
        initial={{ y: 20, scale: 0.95 }} animate={{ y: 0, scale: 1 }}
        className="bg-white w-full max-w-2xl max-h-[90vh] overflow-y-auto border border-brand-border shadow-2xl flex flex-col p-10 space-y-10 custom-scrollbar"
      >
        <div className="flex justify-between items-start border-b border-brand-border pb-6">
          <div className="space-y-1">
            <h3 className="text-4xl font-serif italic tracking-tighter">Exportar Participações</h3>
            <p className="text-[10px] uppercase font-bold tracking-widest text-brand-text-soft">Selecione os eventos para incluir no relatório</p>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-gray-100 rounded-full transition-colors">
            <X size={24} className="text-brand-text-soft" />
          </button>
        </div>

        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1">
              <label className="text-[10px] uppercase font-bold tracking-widest text-brand-text-soft">Data Início</label>
              <input 
                type="date" 
                value={startDate} 
                onChange={e => setStartDate(e.target.value)}
                className="w-full p-2 border border-brand-border text-xs focus:ring-0"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[10px] uppercase font-bold tracking-widest text-brand-text-soft">Data Fim</label>
              <input 
                type="date" 
                value={endDate} 
                onChange={e => setEndDate(e.target.value)}
                className="w-full p-2 border border-brand-border text-xs focus:ring-0"
              />
            </div>
          </div>

          <div className="flex justify-between items-center border-b border-brand-border pb-1 pt-4">
            <h4 className="text-xs uppercase font-bold tracking-widest text-brand-dark">Eventos Disponíveis ({filteredRegs.length})</h4>
            <div className="flex gap-4">
               <button onClick={() => setSelectedRegIds(filteredRegs.map(r => r.id))} className="text-[9px] uppercase font-bold text-brand-accent hover:underline">Todos</button>
               <button onClick={() => setSelectedRegIds([])} className="text-[9px] uppercase font-bold text-red-400 hover:underline">Nenhum</button>
            </div>
          </div>
          <div className="overflow-y-auto max-h-[400px] border border-brand-border divide-y divide-brand-border bg-brand-bg/10 custom-scrollbar rounded-sm">
            {filteredRegs.map(reg => {
              const event = events.find(e => e.id === reg.eventId);
              const dateObj = (dates[reg.eventId] || []).find(d => d.id === reg.dateId);
              return (
                <label key={reg.id} className={cn("flex items-center gap-4 p-4 cursor-pointer transition-all", selectedRegIds.includes(reg.id) ? "bg-white" : "opacity-60")}>
                  <input 
                    type="checkbox" 
                    checked={selectedRegIds.includes(reg.id)}
                    onChange={(ev) => {
                      if (ev.target.checked) setSelectedRegIds([...selectedRegIds, reg.id]);
                      else setSelectedRegIds(selectedRegIds.filter(id => id !== reg.id));
                    }}
                    className="w-4 h-4 accent-brand-dark"
                  />
                  <div className="flex flex-col">
                    <span className="text-sm font-serif italic text-brand-dark leading-none">{event?.name}</span>
                    <span className="text-[8px] uppercase tracking-[0.2em] text-brand-text-soft font-bold mt-1">
                      {dateObj ? new Date(dateObj.date).toLocaleDateString("pt-PT") : "N/A"} {reg.confirmedParticipation ? "• VALIDADO" : "• PENDENTE"}
                    </span>
                  </div>
                </label>
              );
            })}
          </div>
        </div>

        <div className="pt-8 border-t border-brand-border flex justify-end gap-10 items-center">
           <button 
             onClick={handleExport}
             disabled={loading || selectedRegIds.length === 0}
             className="w-full bg-brand-dark text-white py-5 text-xs font-bold uppercase tracking-[0.3em] hover:bg-brand-accent transition-all shadow-xl disabled:opacity-50"
           >
             {loading ? "A Gerar Excel..." : "Descarregar Relatório Excel"}
           </button>
        </div>
      </motion.div>
    </motion.div>
  );
}

function AdminExportModal({ user, events, showFeedback, onClose }: { user: UserProfile, events: AppEvent[], showFeedback: (m: string, t?: any) => void, onClose: () => void }) {
  const [selectedEventIds, setSelectedEventIds] = useState<string[]>(events.map(e => e.id));
  const [selectedRoles, setSelectedRoles] = useState<string[]>(JOB_ROLES);
  const [selectedWorkplace, setSelectedWorkplace] = useState<string>("TODOS");
  const [loading, setLoading] = useState(false);

  const handleExportBatch = async (userEmail: string) => {
    if (selectedEventIds.length === 0) return;
    setLoading(true);
    try {
      const allParticipants: any[] = [];
      const allEventDocuments: any[] = [];
      
      for (const eventId of selectedEventIds) {
        const event = events.find(e => e.id === eventId);
        if (!event) continue;

        // Collect documents from event
        if (event.documents) {
          event.documents.forEach(doc => {
            if (!allEventDocuments.some(d => d.url === doc.url)) {
              allEventDocuments.push({ name: doc.name, url: doc.url });
            }
          });
        }

        const q = query(collection(db, "registrations"), where("eventId", "==", eventId));
        const snap = await getDocs(q);
        
        if (snap.empty) continue;

        const userIds = Array.from(new Set(snap.docs.map(d => d.data().userId)));
        const usersMap: Record<string, any> = {};
        
        await Promise.all(userIds.map(async (uid) => {
          const uSnap = await getDoc(doc(db, "users", uid));
          if (uSnap.exists()) usersMap[uid] = uSnap.data();
        }));

        snap.docs.forEach(regDoc => {
          const reg = regDoc.data();
          const userData = usersMap[reg.userId];
          if (!userData) return;

          if (!selectedRoles.includes(userData.jobRole)) return;
          if (selectedWorkplace !== "TODOS" && userData.workplace !== selectedWorkplace) return;

          allParticipants.push({
            eventName: event.name,
            eventDate: "N/A", 
            fullName: userData.fullName,
            email: userData.email,
            jobRole: userData.jobRole,
            workplace: userData.workplace,
            confirmedParticipation: reg.confirmedParticipation || false
          });
        });
      }

      if (allParticipants.length === 0) {
        showFeedback("Nenhum registo encontrado com os filtros selecionados.", "warning");
        setLoading(false);
        return;
      }

      const response = await fetch("/api/download-excel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ 
          participants: allParticipants,
          userEmail,
          userName: user.fullName,
          eventDocuments: allEventDocuments
        }),
      });

      if (response.ok) {
        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `exportacao-massa-${Date.now()}.xlsx`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(url);
        onClose();
      } else {
        const errData = await response.json().catch(() => ({ error: "Erro desconhecido na exportação" }));
        showFeedback(`Erro na exportação: ${errData.error || response.statusText}`, "error");
      }
    } catch (err: any) {
      showFeedback(`Erro na exportação: ${err.message}`, "error");
    } finally {
      setLoading(false);
    }
  };

  return (
    <motion.div 
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      className="fixed inset-0 z-[60] bg-brand-dark/40 backdrop-blur-md flex items-center justify-center p-4 md:p-10"
    >
      <motion.div 
        initial={{ y: 20, scale: 0.95 }} animate={{ y: 0, scale: 1 }}
        className="bg-white w-full max-w-4xl max-h-[90vh] overflow-y-auto border border-brand-border shadow-2xl flex flex-col p-10 space-y-10 custom-scrollbar"
      >
        <div className="flex justify-between items-start border-b border-brand-border pb-6">
          <div className="space-y-1">
            <p className="text-[10px] uppercase tracking-widest text-brand-text-soft font-bold">Unidade de Formação • CSM</p>
            <h3 className="text-4xl font-serif italic tracking-tighter">Exportação Avançada (Admin)</h3>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-gray-100 rounded-full transition-colors">
            <X size={24} className="text-brand-text-soft" />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-12">
          <div className="space-y-8">
            <div className="space-y-6">
              <h4 className="text-xs uppercase font-bold tracking-widest text-brand-dark border-b border-brand-border pb-1">1. Categorias de Utilizador</h4>
              <div className="flex flex-wrap gap-2">
                {JOB_ROLES.map(role => (
                  <label key={role} className="flex items-center gap-2 text-[10px] bg-brand-bg px-3 py-1.5 border border-brand-border cursor-pointer hover:border-brand-accent transition-all">
                    <input 
                      type="checkbox" 
                      checked={selectedRoles.includes(role)}
                      onChange={(e) => {
                        if (e.target.checked) setSelectedRoles([...selectedRoles, role]);
                        else setSelectedRoles(selectedRoles.filter(r => r !== role));
                      }}
                      className="accent-brand-dark"
                    />
                    {role}
                  </label>
                ))}
              </div>
            </div>

            <div className="space-y-4">
              <h4 className="text-xs uppercase font-bold tracking-widest text-brand-dark border-b border-brand-border pb-1">2. Local de Trabalho</h4>
              <select 
                value={selectedWorkplace}
                onChange={(e) => setSelectedWorkplace(e.target.value)}
                className="w-full border-b border-brand-border py-2 text-sm focus:outline-none focus:border-brand-accent bg-transparent italic"
              >
                <option value="TODOS">TODOS OS LOCAIS</option>
                {Array.from(new Set(Object.values(WORKPLACES_BY_ROLE).flat())).sort().map(w => (
                  <option key={w} value={w}>{w}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-4">
            <div className="flex justify-between items-center border-b border-brand-border pb-1">
              <h4 className="text-xs uppercase font-bold tracking-widest text-brand-dark">3. Seleção de Eventos</h4>
              <div className="flex gap-4">
                 <button onClick={() => setSelectedEventIds(events.map(e => e.id))} className="text-[9px] uppercase font-bold text-brand-accent hover:underline underline-offset-4">Todos</button>
                 <button onClick={() => setSelectedEventIds([])} className="text-[9px] uppercase font-bold text-red-400 hover:underline underline-offset-4">Nenhum</button>
              </div>
            </div>
            <div className="overflow-y-auto max-h-[350px] border border-brand-border divide-y divide-brand-border bg-brand-bg/10 custom-scrollbar rounded-sm shadow-inner">
              {events.map(e => (
                <label key={e.id} className={cn("flex items-center gap-4 p-4 cursor-pointer transition-all", selectedEventIds.includes(e.id) ? "bg-white" : "opacity-60 hover:opacity-100")}>
                  <input 
                    type="checkbox" 
                    checked={selectedEventIds.includes(e.id)}
                    onChange={(ev) => {
                      if (ev.target.checked) setSelectedEventIds([...selectedEventIds, e.id]);
                      else setSelectedEventIds(selectedEventIds.filter(id => id !== e.id));
                    }}
                    className="w-4 h-4 accent-brand-dark"
                  />
                  <div className="flex flex-col">
                    <span className="text-sm font-serif italic text-brand-dark leading-none">{e.name}</span>
                    <span className="text-[8px] uppercase tracking-[0.2em] text-brand-text-soft font-bold mt-1">
                      {e.isTemplate ? "MODELO" : "EVENTO ATIVO"} {selectedEventIds.includes(e.id) && "• SELECIONADO"}
                    </span>
                  </div>
                </label>
              ))}
            </div>
          </div>
        </div>

        <div className="pt-8 border-t border-brand-border flex justify-end gap-10 items-center">
           <div className="text-right hidden sm:block">
             <p className="text-[10px] uppercase font-bold tracking-widest text-brand-text-soft">Exportação Processada para</p>
             <p className="text-base font-serif italic text-brand-dark">{selectedEventIds.length} Eventos | {selectedRoles.length} Categorias</p>
           </div>
           <button 
             onClick={() => handleExportBatch(user.email)}
             disabled={loading || selectedEventIds.length === 0}
             className="bg-brand-dark text-white px-12 py-5 text-xs font-bold uppercase tracking-[0.3em] hover:bg-brand-accent transition-all shadow-xl disabled:opacity-50 min-w-[240px]"
           >
             {loading ? "A Processar..." : "Descarregar Relatório"}
           </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
