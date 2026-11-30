// Modelo de la plataforma SaaS: usuarios, espacios de trabajo (empresas), miembros, sesiones y auditoría.

export type Role = "owner" | "admin" | "member" | "viewer";
/** Permisos: leer · operar (decisiones, Jarvis, órdenes) · configurar (políticas, conexiones, equipo) · facturación · propietario. */
export type Permission = "read" | "operate" | "configure" | "billing" | "owner";

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: ["read", "operate", "configure", "billing", "owner"],
  admin: ["read", "operate", "configure"],
  member: ["read", "operate"],
  viewer: ["read"],
};

export const ROLE_LABEL: Record<Role, string> = { owner: "Propietario", admin: "Administrador", member: "Operador", viewer: "Solo lectura" };

export type PlanId = "starter" | "growth" | "scale";
export type WorkspaceKind = "live" | "demo";
export type SubscriptionStatus = "trialing" | "active" | "past_due" | "canceled";

export interface User {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: string;
  lastLoginAt: string | null;
  superAdmin: boolean;
  disabled: boolean;
}

export interface Workspace {
  id: string;
  name: string;
  /** live = empresa real (datos y conexiones reales) · demo = espacio de demostración simulado para ventas. */
  kind: WorkspaceKind;
  plan: PlanId;
  status: SubscriptionStatus;
  trialEndsAt: string | null;
  /** Suspendido por la plataforma (impago grave, abuso): no se puede usar ni trabaja en segundo plano. */
  suspended: boolean;
  createdAt: string;
  createdBy: string;
  /** Secreto de los webhooks entrantes de este espacio (cabecera x-webhook-secret). */
  webhookSecret: string;
  profile: { sector?: string; website?: string; country?: string; leadSources?: string[] };
  onboardingDone: boolean;
  billing: { stripeCustomerId?: string; stripeSubscriptionId?: string; currentPeriodEnd?: string | null };
}

export interface Membership {
  workspaceId: string;
  userId: string;
  role: Role;
  createdAt: string;
}

export interface Invite {
  /** sha256 del token (el token en claro solo existe en el enlace). */
  id: string;
  workspaceId: string;
  email: string;
  role: Exclude<Role, "owner">;
  invitedBy: string;
  createdAt: string;
  expiresAt: string;
  acceptedAt: string | null;
}

export interface Session {
  /** sha256 del token de la cookie. */
  id: string;
  userId: string;
  workspaceId: string | null;
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string;
  ip: string | null;
  userAgent: string | null;
}

export interface AuditEntry {
  id: string;
  at: string;
  workspaceId: string | null;
  userId: string | null;
  action: string;
  detail?: Record<string, unknown>;
  ip?: string | null;
}

export interface PlatformData {
  version: 1;
  users: User[];
  workspaces: Workspace[];
  memberships: Membership[];
  invites: Invite[];
  sessions: Session[];
  /** Credenciales de conexión por espacio, cifradas (AES-256-GCM). */
  credentials: Record<string, string>;
  audit: AuditEntry[];
  /** Ids de eventos de Stripe ya procesados (idempotencia). */
  stripeEvents: string[];
}

export function emptyPlatform(): PlatformData {
  return { version: 1, users: [], workspaces: [], memberships: [], invites: [], sessions: [], credentials: {}, audit: [], stripeEvents: [] };
}

/** Vista pública de un usuario (nunca incluye el hash de la contraseña). */
export type PublicUser = Pick<User, "id" | "email" | "name" | "superAdmin">;
export const publicUser = (u: User): PublicUser => ({ id: u.id, email: u.email, name: u.name, superAdmin: u.superAdmin });
