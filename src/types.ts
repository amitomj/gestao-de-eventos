export type JobRole = "Juiz de Direito" | "Desembargador" | "Conselheiro" | "CSM" | "Juiz Presidente";
export type UserRole = "Utilizador" | "Administrador";
export type MeetingType = "presencial" | "à distância";

export interface UserProfile {
  uid: string;
  fullName: string;
  jobRole: JobRole;
  workplace: string;
  email: string;
  role: UserRole;
  registeredEventId?: string;
  registeredDateId?: string;
  createdAt: number;
}

export interface EventDocument {
  id?: string;
  name: string;
  url: string;
  type: "word" | "pdf";
  storagePath?: string;
}

export interface GlobalDocument extends EventDocument {
  id: string;
  storagePath: string;
  refCount: number;
}

export interface AppEvent {
  id: string;
  name: string;
  description?: string;
  registrationType?: "single" | "multiple";
  createdAt: number;
  restrictedJobRoles?: JobRole[];
  restrictedWorkplaces?: string[];
  documents?: EventDocument[];
  isTemplate?: boolean;
  isArchived?: boolean;
  autoArchiveAfterLastDate?: boolean;
  defaultMeetingType?: MeetingType;
  isCancelled?: boolean;
}

export interface EventDate {
  id: string;
  eventId: string;
  date: string;
  startTime?: string;
  endTime?: string;
  description?: string;
  maxInscriptions: number;
  meetingLink: string;
  currentInscriptions: number;
  restrictedJobRoles?: JobRole[];
  restrictedWorkplaces?: string[];
  documents?: EventDocument[];
  meetingType?: MeetingType;
  isCancelled?: boolean;
}

export interface Registration {
  id: string;
  userId: string;
  eventId: string;
  dateId: string;
  createdAt: number;
  confirmedParticipation?: boolean;
  confirmedAt?: number;
}

export interface QueuedEmail {
  id: string;
  to: string;
  fullName?: string;
  subject: string;
  text: string;
  status: "pending" | "sent" | "failed";
  attempts: number;
  nextAttemptAt: number;
  createdAt: number;
  lastAttemptAt?: number;
  error?: string;
  metadata?: any;
}

export const JOB_ROLES: JobRole[] = ["Juiz de Direito", "Desembargador", "Conselheiro", "CSM", "Juiz Presidente"];

export const ALLOWED_DOMAINS = ["juizes-csm.org.pt", "stj.pt", "csm.org.pt"];

export const WORKPLACES_BY_ROLE: Record<JobRole, string[]> = {
  "Juiz de Direito": [
    "Comarca dos Açores", "Comarca de Aveiro", "Comarca de Beja", "Comarca de Braga",
    "Comarca de Bragança", "Comarca de Castelo Branco", "Comarca de Coimbra",
    "Comarca de Évora", "Comarca de Faro", "Comarca da Guarda", "Comarca de Leiria",
    "Comarca de Lisboa", "Comarca de Lisboa Norte", "Comarca de Lisboa Oeste",
    "Comarca de Madeira", "Comarca de Portalegre", "Comarca do Porto",
    "Comarca do Porto Este", "Comarca de Santarém", "Comarca de Setúbal",
    "Comarca de Viana do Castelo", "Comarca de Vila Real", "Comarca de Viseu"
  ],
  "Desembargador": [
    "Tribunal da Relação do Porto",
    "Tribunal da Relação de Guimarães",
    "Tribunal da Relação de Coimbra",
    "Tribunal da Relação de Lisboa",
    "Tribunal da Relação de Évora"
  ],
  "Conselheiro": ["Supremo Tribunal de Justiça"],
  "CSM": ["CSM"],
  "Juiz Presidente": ["Juiz Presidente"]
};
