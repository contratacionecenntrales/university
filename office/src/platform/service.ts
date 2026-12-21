// Lógica de la plataforma: alta, acceso, espacios de trabajo, equipo, credenciales, auditoría y superadministración.
import type { WorkspaceCredentials } from "@/connectors";

import { DUMMY_HASH, decryptJson, encryptJson, hashPassword, mask, newId, newToken, passwordProblem, safeEqual, sha256, verifyPassword } from "./crypto";
import { isPrivateHost } from "./egress";
import { newTotpSecret, otpauthUrl, recoveryCodes, verifyTotp } from "./totp";
import { PLANS, TRIAL_DAYS, workspaceUsable } from "./plans";
export { isPrivateHost } from "./egress";
import { PlatformStore } from "./store";
import {
  ROLE_PERMISSIONS, publicUser, type AuditEntry, type Invite, type Membership, type Permission, type PlanId, type PlatformData,
  type PublicUser, type Role, type Session, type SubscriptionStatus, type User, type Workspace, type WorkspaceKind,
} from "./types";

export class PlatformError extends Error {
  constructor(message: string, readonly status: 400 | 401 | 402 | 403 | 404 | 409 | 429 = 400) {
    super(message);
    this.name = "PlatformError";
  }
}

const SESSION_DAYS = 30;
const VERIFY_HOURS = 48;
const RESET_HOURS = 1;
const INVITE_DAYS = 7;
const DAY = 86_400_000;
const nowIso = () => new Date().toISOString();
const normEmail = (e: string) => e.trim().toLowerCase();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Emails con acceso de superadministrador (consola de la plataforma). */
function isSuperAdminEmail(email: string): boolean {
  return (process.env.PLATFORM_ADMIN_EMAILS ?? "").split(",").map(normEmail).filter(Boolean).includes(normEmail(email));
}

// ------------------------------------------------------------------ límite de intentos (en memoria)

class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly max: number, private readonly windowMs: number) {}
  /** Registra un intento; devuelve false si se ha superado el límite. */
  hit(key: string): boolean {
    const now = Date.now();
    const arr = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    arr.push(now);
    this.hits.set(key, arr);
    if (this.hits.size > 50_000) this.hits.clear(); // protección de memoria
    return arr.length <= this.max;
  }
  reset(key: string) { this.hits.delete(key); }
}

export interface AccessContext {
  user: PublicUser;
  workspace: Workspace;
  role: Role;
  session: Session;
}

export interface RequestMeta { ip?: string | null; userAgent?: string | null }

export class Platform {
  readonly store: PlatformStore;
  private loginLimiter = new RateLimiter(10, 15 * 60_000);
  private signupLimiter = new RateLimiter(20, 60 * 60_000);
  private mailLimiter = new RateLimiter(5, 60 * 60_000);
  private mfaLimiter = new RateLimiter(6, 10 * 60_000);

  constructor(store = new PlatformStore()) { this.store = store; }

  // ================================================================ alta y acceso

  async signup(input: { email: string; name: string; password: string; company?: string; kind?: WorkspaceKind; inviteToken?: string }, meta: RequestMeta = {}) {
    const email = normEmail(input.email);
    if (!EMAIL_RE.test(email) || email.length > 200) throw new PlatformError("Email no válido");
    const name = input.name.trim().slice(0, 120);
    if (name.length < 2) throw new PlatformError("Indica tu nombre");
    const pwProblem = passwordProblem(input.password);
    if (pwProblem) throw new PlatformError(pwProblem);
    if (!this.signupLimiter.hit(`ip:${meta.ip ?? "?"}`)) throw new PlatformError("Demasiados registros desde esta conexión. Inténtalo más tarde.", 429);
    const passwordHash = await hashPassword(input.password);
    return this.store.mutate((d) => {
      if (d.users.some((u) => u.email === email)) throw new PlatformError("Ya existe una cuenta con ese email: inicia sesión", 409);
      const user: User = { id: newId("u"), email, name, passwordHash, createdAt: nowIso(), lastLoginAt: nowIso(),
        superAdmin: isSuperAdminEmail(email), disabled: false,
        // Quien entra con una invitación ya ha demostrado que recibe correo en ese email
        emailVerifiedAt: input.inviteToken ? nowIso() : null };
      d.users.push(user);
      let workspace: Workspace | null = null;
      if (input.inviteToken) {
        workspace = acceptInviteIn(d, input.inviteToken, user);
      } else {
        const company = (input.company ?? "").trim();
        if (company.length < 2) throw new PlatformError("Indica el nombre de tu empresa");
        workspace = createWorkspaceIn(d, user.id, company, input.kind ?? "live");
      }
      const token = createSessionIn(d, user.id, workspace.id, meta);
      const verifyToken = user.emailVerifiedAt ? null : createTokenIn(d, user.id, "verify", VERIFY_HOURS);
      audit(d, { workspaceId: workspace.id, userId: user.id, action: "auth.signup", ip: meta.ip });
      return { user: publicUser(user), workspace, token, verifyToken };
    });
  }

  async login(input: { email: string; password: string }, meta: RequestMeta = {}) {
    const email = normEmail(input.email);
    const key = `${email}|${meta.ip ?? "?"}`;
    if (!this.loginLimiter.hit(key) || !this.loginLimiter.hit(`ip:${meta.ip ?? "?"}`)) {
      throw new PlatformError("Demasiados intentos. Espera unos minutos.", 429);
    }
    const user = await this.store.read((d) => d.users.find((u) => u.email === email) ?? null);
    const ok = await verifyPassword(input.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok) throw new PlatformError("Email o contraseña incorrectos", 401);
    if (user.disabled) throw new PlatformError("Cuenta desactivada. Contacta con soporte.", 403);
    this.loginLimiter.reset(key);
    // Con verificación en dos pasos: aún no hay sesión, solo un reto de 5 minutos para el segundo factor
    if (user.mfa) {
      const challenge = await this.store.mutate((d) => createTokenIn(d, user.id, "mfa", 5 / 60));
      return { user: null, token: null, mfaRequired: true as const, challenge };
    }
    return this.openSession(user.id, meta);
  }

  /** Segundo paso del login: código de la app o código de recuperación. */
  async completeMfa(challenge: string, code: string, meta: RequestMeta = {}) {
    if (!challenge || challenge.length > 200) throw new PlatformError("El inicio de sesión ha caducado: vuelve a empezar", 401);
    if (!this.mfaLimiter.hit(`mfa:${sha256(challenge)}`) || !this.mfaLimiter.hit(`mfa-ip:${meta.ip ?? "?"}`)) {
      throw new PlatformError("Demasiados intentos. Vuelve a iniciar sesión dentro de unos minutos.", 429);
    }
    const userId = await this.store.mutate((d) => {
      const id = sha256(challenge);
      const t = (d.tokens ?? []).find((x) => x.id === id && x.kind === "mfa" && !x.usedAt && new Date(x.expiresAt) > new Date());
      if (!t) throw new PlatformError("El inicio de sesión ha caducado: vuelve a empezar", 401);
      const u = d.users.find((x) => x.id === t.userId);
      if (!u?.mfa || u.disabled) throw new PlatformError("El inicio de sesión ha caducado: vuelve a empezar", 401);
      if (!checkMfaIn(u, code)) {
        audit(d, { workspaceId: null, userId: u.id, action: "auth.mfa_failed", ip: meta.ip });
        throw new PlatformError("Código incorrecto", 401);
      }
      t.usedAt = nowIso();
      return u.id;
    });
    return this.openSession(userId, meta);
  }

  private openSession(userId: string, meta: RequestMeta) {
    return this.store.mutate((d) => {
      const user = { id: userId };
      const u = d.users.find((x) => x.id === user.id)!;
      u.lastLoginAt = nowIso();
      if (isSuperAdminEmail(u.email)) u.superAdmin = true;
      const ws = d.memberships.find((m) => m.userId === u.id)?.workspaceId ?? null;
      const token = createSessionIn(d, u.id, ws, meta);
      audit(d, { workspaceId: ws, userId: u.id, action: "auth.login", ip: meta.ip, detail: { mfa: !!u.mfa } });
      return { user: publicUser(u), token, mfaRequired: false as const, challenge: null };
    });
  }

  // ================================================================ verificación en dos pasos y sesiones

  /** Empieza el alta de 2FA: secreto nuevo (pendiente de confirmar) y URL otpauth para el QR. */
  async mfaSetup(userId: string, issuer: string) {
    return this.store.mutate((d) => {
      const u = d.users.find((x) => x.id === userId)!;
      if (u.mfa) throw new PlatformError("La verificación en dos pasos ya está activada", 409);
      const secret = newTotpSecret();
      u.mfaPending = encryptJson(secret);
      return { secret, url: otpauthUrl(secret, u.email, issuer) };
    });
  }

  /** Confirma el alta con un código de la app. Devuelve los códigos de recuperación (solo se muestran una vez). */
  async mfaEnable(userId: string, code: string) {
    return this.store.mutate((d) => {
      const u = d.users.find((x) => x.id === userId)!;
      if (u.mfa) throw new PlatformError("La verificación en dos pasos ya está activada", 409);
      if (!u.mfaPending) throw new PlatformError("Empieza de nuevo la activación", 400);
      const secret = decryptJson<string>(u.mfaPending);
      const step = verifyTotp(secret, code);
      if (step === null) throw new PlatformError("Código incorrecto: comprueba la hora del móvil y vuelve a probar", 400);
      const codes = recoveryCodes();
      u.mfa = { secret: encryptJson(secret), enabledAt: nowIso(), recovery: codes.map((c) => sha256(c)), lastStep: step };
      u.mfaPending = null;
      audit(d, { workspaceId: null, userId, action: "auth.mfa_enabled" });
      return { recoveryCodes: codes };
    });
  }

  async mfaDisable(userId: string, password: string, code: string) {
    const user = await this.store.read((d) => d.users.find((x) => x.id === userId)!);
    if (!(await verifyPassword(password, user.passwordHash))) throw new PlatformError("La contraseña no es correcta", 401);
    await this.store.mutate((d) => {
      const u = d.users.find((x) => x.id === userId)!;
      if (!u.mfa) return;
      if (!checkMfaIn(u, code)) throw new PlatformError("Código incorrecto", 401);
      u.mfa = null;
      audit(d, { workspaceId: null, userId, action: "auth.mfa_disabled" });
    });
  }

  async sessionsOf(userId: string, currentId: string) {
    return this.store.read((d) => d.sessions.filter((s) => s.userId === userId && new Date(s.expiresAt) > new Date())
      .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
      .map((s) => ({ id: s.id.slice(0, 16), createdAt: s.createdAt, lastSeenAt: s.lastSeenAt, ip: s.ip, userAgent: s.userAgent, current: s.id === currentId })));
  }

  /** Cierra una sesión (por su id corto) o todas menos la actual. */
  async revokeSessions(userId: string, currentId: string, which: { id?: string; others?: boolean }) {
    return this.store.mutate((d) => {
      const before = d.sessions.length;
      d.sessions = d.sessions.filter((s) => s.userId !== userId || s.id === currentId
        || (which.id ? !s.id.startsWith(which.id) : !which.others));
      const closed = before - d.sessions.length;
      if (which.id && !closed) throw new PlatformError("Sesión no encontrada", 404);
      audit(d, { workspaceId: null, userId, action: "auth.sessions_revoked", detail: { closed } });
      return closed;
    });
  }

  async logout(token: string) {
    const id = sha256(token);
    await this.store.mutate((d) => { d.sessions = d.sessions.filter((s) => s.id !== id); });
  }

  /** Sesión válida a partir del token de la cookie (o null). Renueva lastSeen como mucho cada 5 minutos. */
  async session(token: string | undefined | null): Promise<{ session: Session; user: PublicUser } | null> {
    if (!token || token.length > 200) return null;
    const id = sha256(token);
    const found = await this.store.read((d) => {
      const s = d.sessions.find((x) => x.id === id);
      const u = s ? d.users.find((x) => x.id === s.userId) : undefined;
      return s && u ? { s, u } : null;
    });
    if (!found || found.u.disabled || new Date(found.s.expiresAt) < new Date()) return null;
    if (Date.now() - new Date(found.s.lastSeenAt).getTime() > 5 * 60_000) {
      await this.store.mutate((d) => {
        const s = d.sessions.find((x) => x.id === id);
        if (s) s.lastSeenAt = nowIso();
        // Limpieza de sesiones caducadas
        const now = new Date();
        d.sessions = d.sessions.filter((x) => new Date(x.expiresAt) > now);
      });
    }
    return { session: found.s, user: publicUser(found.u) };
  }

  // ================================================================ verificación y recuperación

  /** Nuevo enlace de verificación (máx. 5 por hora). Devuelve null si ya está verificado. */
  async requestEmailVerification(userId: string): Promise<{ token: string; email: string; name: string } | null> {
    if (!this.mailLimiter.hit(`verify:${userId}`)) throw new PlatformError("Ya te hemos enviado varios enlaces: revisa tu correo (también spam) o espera un poco.", 429);
    return this.store.mutate((d) => {
      const u = d.users.find((x) => x.id === userId);
      if (!u || u.emailVerifiedAt) return null;
      return { token: createTokenIn(d, u.id, "verify", VERIFY_HOURS), email: u.email, name: u.name };
    });
  }

  async verifyEmail(token: string): Promise<{ ok: boolean; email?: string }> {
    if (!token || token.length > 200) return { ok: false };
    return this.store.mutate((d) => {
      const t = useTokenIn(d, token, "verify");
      if (!t) return { ok: false };
      const u = d.users.find((x) => x.id === t.userId);
      if (!u) return { ok: false };
      u.emailVerifiedAt ??= nowIso();
      audit(d, { workspaceId: null, userId: u.id, action: "auth.email_verified" });
      return { ok: true, email: u.email };
    });
  }

  /**
   * Solicitud de restablecimiento. Por seguridad la respuesta pública es siempre la misma exista o no la cuenta;
   * aquí devuelve los datos para enviar el email solo si la cuenta existe y está activa.
   */
  async requestPasswordReset(emailIn: string, meta: RequestMeta = {}): Promise<{ token: string; email: string; name: string } | null> {
    const email = normEmail(emailIn);
    if (!this.mailLimiter.hit(`reset:${email}`) || !this.mailLimiter.hit(`reset-ip:${meta.ip ?? "?"}`)) return null; // silencioso
    return this.store.mutate((d) => {
      const u = d.users.find((x) => x.email === email);
      if (!u || u.disabled) return null;
      // Un único enlace válido a la vez
      d.tokens = d.tokens.filter((t) => !(t.userId === u.id && t.kind === "reset" && !t.usedAt));
      audit(d, { workspaceId: null, userId: u.id, action: "auth.reset_requested", ip: meta.ip });
      return { token: createTokenIn(d, u.id, "reset", RESET_HOURS), email: u.email, name: u.name };
    });
  }

  async resetTokenValid(token: string): Promise<boolean> {
    if (!token || token.length > 200) return false;
    const id = sha256(token);
    return this.store.read((d) => d.tokens.some((t) => t.id === id && t.kind === "reset" && !t.usedAt && new Date(t.expiresAt) > new Date()));
  }

  /** Cambia la contraseña con un enlace de recuperación y cierra TODAS las sesiones. */
  async resetPassword(token: string, next: string): Promise<{ email: string; name: string }> {
    const problem = passwordProblem(next);
    if (problem) throw new PlatformError(problem);
    const hash = await hashPassword(next);
    return this.store.mutate((d) => {
      const t = useTokenIn(d, token, "reset");
      if (!t) throw new PlatformError("El enlace no es válido o ha caducado: pide otro", 400);
      const u = d.users.find((x) => x.id === t.userId)!;
      u.passwordHash = hash;
      u.emailVerifiedAt ??= nowIso(); // ha demostrado que recibe correo en esa dirección
      d.sessions = d.sessions.filter((s) => s.userId !== u.id);
      audit(d, { workspaceId: null, userId: u.id, action: "auth.password_reset" });
      return { email: u.email, name: u.name };
    });
  }

  async userContact(userId: string) {
    return this.store.read((d) => { const u = d.users.find((x) => x.id === userId); return u ? { email: u.email, name: u.name } : null; });
  }

  /** Emails de quienes gestionan la facturación de un espacio (propietarios). */
  async billingContacts(workspaceId: string): Promise<string[]> {
    return this.store.read((d) => d.memberships.filter((m) => m.workspaceId === workspaceId && m.role === "owner")
      .map((m) => d.users.find((u) => u.id === m.userId)).filter((u): u is User => !!u && !u.disabled).map((u) => u.email));
  }

  /**
   * Avisos programados de facturación: prueba que termina en ≤3 días y prueba terminada. Cada aviso se envía una
   * sola vez por espacio. Devuelve los que hay que enviar (los marca como enviados).
   */
  async dueNotices(now = new Date()): Promise<{ kind: "trial_ending" | "trial_ended"; workspaceId: string; workspace: string; days: number; to: string[] }[]> {
    return this.store.mutate((d) => {
      const out: { kind: "trial_ending" | "trial_ended"; workspaceId: string; workspace: string; days: number; to: string[] }[] = [];
      for (const w of d.workspaces) {
        if (w.kind !== "live" || w.status !== "trialing" || !w.trialEndsAt || w.suspended) continue;
        w.notices ??= {};
        const ms = new Date(w.trialEndsAt).getTime() - now.getTime();
        const to = d.memberships.filter((m) => m.workspaceId === w.id && m.role === "owner")
          .map((m) => d.users.find((u) => u.id === m.userId)).filter((u): u is User => !!u && !u.disabled).map((u) => u.email);
        if (!to.length) continue;
        if (ms <= 0 && !w.notices.trialEndedAt) {
          w.notices.trialEndedAt = now.toISOString();
          out.push({ kind: "trial_ended", workspaceId: w.id, workspace: w.name, days: 0, to });
        } else if (ms > 0 && ms <= 3 * DAY && !w.notices.trialEndingAt) {
          w.notices.trialEndingAt = now.toISOString();
          out.push({ kind: "trial_ending", workspaceId: w.id, workspace: w.name, days: Math.max(1, Math.ceil(ms / DAY)), to });
        }
      }
      return out;
    });
  }

  /** Marca un informe semanal como enviado; devuelve false si ya se envió (una vez por informe). */
  async claimReport(workspaceId: string, reportId: string): Promise<boolean> {
    return this.store.mutate((d) => {
      const w = d.workspaces.find((x) => x.id === workspaceId);
      if (!w || (w.notices ??= {}).lastReportId === reportId) return false;
      w.notices.lastReportId = reportId;
      return true;
    });
  }

  async markNotice(workspaceId: string, key: "paymentFailedAt") {
    await this.store.mutate((d) => {
      const w = d.workspaces.find((x) => x.id === workspaceId);
      if (w) (w.notices ??= {})[key] = nowIso();
    });
  }

  async changePassword(userId: string, current: string, next: string, keepSessionId: string) {
    const problem = passwordProblem(next);
    if (problem) throw new PlatformError(problem);
    const user = await this.store.read((d) => d.users.find((u) => u.id === userId)!);
    if (!(await verifyPassword(current, user.passwordHash))) throw new PlatformError("La contraseña actual no es correcta", 401);
    const hash = await hashPassword(next);
    await this.store.mutate((d) => {
      d.users.find((u) => u.id === userId)!.passwordHash = hash;
      // Cierra el resto de sesiones abiertas
      d.sessions = d.sessions.filter((s) => s.userId !== userId || s.id === keepSessionId);
      audit(d, { workspaceId: null, userId, action: "auth.password_changed" });
    });
  }

  // ================================================================ espacios de trabajo

  async workspacesOf(userId: string): Promise<{ workspace: Workspace; role: Role }[]> {
    return this.store.read((d) => d.memberships.filter((m) => m.userId === userId)
      .map((m) => ({ workspace: d.workspaces.find((w) => w.id === m.workspaceId)!, role: m.role }))
      .filter((x) => x.workspace));
  }

  async createWorkspace(userId: string, name: string, kind: WorkspaceKind) {
    return this.store.mutate((d) => {
      const n = name.trim();
      if (n.length < 2) throw new PlatformError("Indica un nombre");
      const owned = d.memberships.filter((m) => m.userId === userId && m.role === "owner").length;
      if (owned >= 20) throw new PlatformError("Has alcanzado el máximo de espacios por cuenta", 409);
      const w = createWorkspaceIn(d, userId, n, kind);
      audit(d, { workspaceId: w.id, userId, action: "workspace.created", detail: { kind } });
      return w;
    });
  }

  /** Acceso del usuario a un espacio con un permiso concreto. Los superadministradores entran como soporte (auditado). */
  async access(sessionInfo: { session: Session; user: PublicUser }, workspaceId: string | null, perm: Permission): Promise<AccessContext> {
    const wsId = workspaceId ?? sessionInfo.session.workspaceId
      ?? await this.store.read((d) => d.memberships.find((m) => m.userId === sessionInfo.user.id)?.workspaceId ?? null);
    if (!wsId) throw new PlatformError("Crea o elige un espacio de trabajo", 404);
    const found = await this.store.read((d) => ({
      w: d.workspaces.find((x) => x.id === wsId) ?? null,
      m: d.memberships.find((x) => x.workspaceId === wsId && x.userId === sessionInfo.user.id) ?? null,
    }));
    if (!found.w) throw new PlatformError("Espacio de trabajo no encontrado", 404);
    let role = found.m?.role ?? null;
    if (!role && sessionInfo.user.superAdmin) role = "admin"; // soporte de plataforma
    if (!role) throw new PlatformError("Espacio de trabajo no encontrado", 404); // no se revela que existe
    if (!ROLE_PERMISSIONS[role].includes(perm)) throw new PlatformError("Tu rol no permite esta acción", 403);
    if (perm !== "read" && perm !== "billing" && perm !== "owner") {
      const u = workspaceUsable(found.w);
      if (!u.ok) throw new PlatformError(u.reason!, 402);
    }
    return { user: sessionInfo.user, workspace: found.w, role, session: sessionInfo.session };
  }

  async switchWorkspace(sessionId: string, userId: string, workspaceId: string, superAdmin = false) {
    await this.store.mutate((d) => {
      const member = d.memberships.some((m) => m.userId === userId && m.workspaceId === workspaceId);
      if (!member && !(superAdmin && d.workspaces.some((w) => w.id === workspaceId))) throw new PlatformError("Espacio de trabajo no encontrado", 404);
      const s = d.sessions.find((x) => x.id === sessionId);
      if (s) s.workspaceId = workspaceId;
      if (!member) audit(d, { workspaceId, userId, action: "support.access" });
    });
  }

  async updateWorkspace(ctx: AccessContext, patch: { name?: string; profile?: Workspace["profile"]; onboardingDone?: boolean }) {
    return this.store.mutate((d) => {
      const w = d.workspaces.find((x) => x.id === ctx.workspace.id)!;
      if (patch.name !== undefined) {
        const n = patch.name.trim();
        if (n.length < 2 || n.length > 120) throw new PlatformError("Nombre no válido");
        w.name = n;
      }
      if (patch.profile) w.profile = { ...w.profile, ...patch.profile };
      if (patch.onboardingDone !== undefined) w.onboardingDone = patch.onboardingDone;
      audit(d, { workspaceId: w.id, userId: ctx.user.id, action: "workspace.updated", detail: { fields: Object.keys(patch) } });
      return w;
    });
  }

  async rotateWebhookSecret(ctx: AccessContext) {
    return this.store.mutate((d) => {
      const w = d.workspaces.find((x) => x.id === ctx.workspace.id)!;
      w.webhookSecret = newToken(24);
      audit(d, { workspaceId: w.id, userId: ctx.user.id, action: "workspace.webhook_secret_rotated" });
      return w.webhookSecret;
    });
  }

  /** Clave pública del formulario de captación del espacio (se crea la primera vez). */
  async publicFormKey(ctx: AccessContext): Promise<string> {
    const cur = await this.store.read((d) => d.workspaces.find((x) => x.id === ctx.workspace.id)?.publicKey ?? null);
    if (cur) return cur;
    return this.store.mutate((d) => {
      const w = d.workspaces.find((x) => x.id === ctx.workspace.id)!;
      w.publicKey ??= `f${newToken(12).replace(/[^A-Za-z0-9]/g, "").slice(0, 16)}`;
      return w.publicKey;
    });
  }

  /** Espacio dueño de un formulario público (solo espacios reales y activos). */
  async workspaceByPublicKey(key: string): Promise<Workspace | null> {
    if (!/^f[A-Za-z0-9]{8,40}$/.test(key)) return null;
    return this.store.read((d) => d.workspaces.find((x) => x.publicKey === key) ?? null);
  }

  /** Comprueba el secreto de webhook de un espacio (tiempo constante). */
  async verifyWebhook(workspaceId: string, secret: string | null): Promise<Workspace | null> {
    const w = await this.store.read((d) => d.workspaces.find((x) => x.id === workspaceId) ?? null);
    if (!w || !secret || !safeEqual(secret, w.webhookSecret)) return null;
    return w;
  }

  async deleteWorkspace(ctx: AccessContext, confirmName: string) {
    if (confirmName.trim() !== ctx.workspace.name) throw new PlatformError("Escribe el nombre exacto del espacio para confirmar");
    await this.store.mutate((d) => {
      const id = ctx.workspace.id;
      d.workspaces = d.workspaces.filter((w) => w.id !== id);
      d.memberships = d.memberships.filter((m) => m.workspaceId !== id);
      d.invites = d.invites.filter((i) => i.workspaceId !== id);
      delete d.credentials[id];
      for (const s of d.sessions) if (s.workspaceId === id) s.workspaceId = d.memberships.find((m) => m.userId === s.userId)?.workspaceId ?? null;
      audit(d, { workspaceId: id, userId: ctx.user.id, action: "workspace.deleted", detail: { name: ctx.workspace.name } });
    });
  }

  // ================================================================ equipo

  async members(workspaceId: string) {
    return this.store.read((d) => ({
      members: d.memberships.filter((m) => m.workspaceId === workspaceId).map((m) => {
        const u = d.users.find((x) => x.id === m.userId)!;
        return { userId: u.id, email: u.email, name: u.name, role: m.role, since: m.createdAt, lastLoginAt: u.lastLoginAt };
      }),
      invites: d.invites.filter((i) => i.workspaceId === workspaceId && !i.acceptedAt && new Date(i.expiresAt) > new Date())
        .map((i) => ({ id: i.id, email: i.email, role: i.role, expiresAt: i.expiresAt })),
    }));
  }

  /** Crea una invitación y devuelve el token (para el enlace y el email). */
  async invite(ctx: AccessContext, emailIn: string, role: Exclude<Role, "owner">) {
    const email = normEmail(emailIn);
    if (!EMAIL_RE.test(email)) throw new PlatformError("Email no válido");
    if (role === "admin" && ctx.role !== "owner") throw new PlatformError("Solo el propietario puede invitar administradores", 403);
    const token = newToken();
    await this.store.mutate((d) => {
      const w = d.workspaces.find((x) => x.id === ctx.workspace.id)!;
      const members = d.memberships.filter((m) => m.workspaceId === w.id);
      if (members.some((m) => d.users.find((u) => u.id === m.userId)?.email === email)) throw new PlatformError("Esa persona ya es miembro", 409);
      const pending = d.invites.filter((i) => i.workspaceId === w.id && !i.acceptedAt && new Date(i.expiresAt) > new Date() && i.email !== email);
      const seats = w.kind === "demo" ? 10 : PLANS[w.plan].seats;
      if (members.length + pending.length >= seats) throw new PlatformError(`Tu plan permite ${seats} usuarios: amplíalo en Facturación`, 402);
      d.invites = d.invites.filter((i) => !(i.workspaceId === w.id && i.email === email && !i.acceptedAt));
      const inv: Invite = { id: sha256(token), workspaceId: w.id, email, role, invitedBy: ctx.user.id, createdAt: nowIso(),
        expiresAt: new Date(Date.now() + INVITE_DAYS * DAY).toISOString(), acceptedAt: null };
      d.invites.push(inv);
      audit(d, { workspaceId: w.id, userId: ctx.user.id, action: "team.invited", detail: { email, role } });
    });
    return token;
  }

  async inviteInfo(token: string) {
    return this.store.read((d) => {
      const i = d.invites.find((x) => x.id === sha256(token));
      if (!i || i.acceptedAt || new Date(i.expiresAt) < new Date()) return null;
      const w = d.workspaces.find((x) => x.id === i.workspaceId);
      return w ? { workspaceName: w.name, email: i.email, role: i.role, existingUser: d.users.some((u) => u.email === i.email) } : null;
    });
  }

  async acceptInvite(token: string, userId: string, sessionId: string) {
    return this.store.mutate((d) => {
      const user = d.users.find((u) => u.id === userId)!;
      const w = acceptInviteIn(d, token, user);
      const s = d.sessions.find((x) => x.id === sessionId);
      if (s) s.workspaceId = w.id;
      return w;
    });
  }

  async revokeInvite(ctx: AccessContext, inviteId: string) {
    await this.store.mutate((d) => {
      const before = d.invites.length;
      d.invites = d.invites.filter((i) => !(i.id === inviteId && i.workspaceId === ctx.workspace.id));
      if (d.invites.length === before) throw new PlatformError("Invitación no encontrada", 404);
      audit(d, { workspaceId: ctx.workspace.id, userId: ctx.user.id, action: "team.invite_revoked" });
    });
  }

  async setRole(ctx: AccessContext, userId: string, role: Role) {
    await this.store.mutate((d) => {
      const m = d.memberships.find((x) => x.workspaceId === ctx.workspace.id && x.userId === userId);
      if (!m) throw new PlatformError("Miembro no encontrado", 404);
      if ((role === "owner" || m.role === "owner") && ctx.role !== "owner") throw new PlatformError("Solo el propietario puede cambiar propietarios", 403);
      if (m.role === "owner" && role !== "owner" && countOwners(d, ctx.workspace.id) <= 1) throw new PlatformError("Debe quedar al menos un propietario", 409);
      m.role = role;
      audit(d, { workspaceId: ctx.workspace.id, userId: ctx.user.id, action: "team.role_changed", detail: { userId, role } });
    });
  }

  async removeMember(ctx: AccessContext, userId: string) {
    await this.store.mutate((d) => {
      const m = d.memberships.find((x) => x.workspaceId === ctx.workspace.id && x.userId === userId);
      if (!m) throw new PlatformError("Miembro no encontrado", 404);
      if (m.role === "owner" && ctx.role !== "owner") throw new PlatformError("Solo el propietario puede quitar a un propietario", 403);
      if (m.role === "owner" && countOwners(d, ctx.workspace.id) <= 1) throw new PlatformError("Debe quedar al menos un propietario", 409);
      d.memberships = d.memberships.filter((x) => x !== m);
      for (const s of d.sessions) if (s.userId === userId && s.workspaceId === ctx.workspace.id) s.workspaceId = d.memberships.find((x) => x.userId === userId)?.workspaceId ?? null;
      audit(d, { workspaceId: ctx.workspace.id, userId: ctx.user.id, action: "team.removed", detail: { userId } });
    });
  }

  // ================================================================ credenciales de conexión

  async credentials(workspaceId: string): Promise<WorkspaceCredentials> {
    const blob = await this.store.read((d) => d.credentials[workspaceId] ?? null);
    return blob ? decryptJson<WorkspaceCredentials>(blob) : {};
  }

  /** Vista para la interfaz: URLs visibles, secretos enmascarados. */
  async credentialsView(workspaceId: string) {
    const c = await this.credentials(workspaceId);
    return {
      ...c,
      anthropicApiKey: mask(c.anthropicApiKey), outboundToken: mask(c.outboundToken),
      metaAdsServiceKey: mask(c.metaAdsServiceKey), metaAccessToken: mask(c.metaAccessToken),
    };
  }

  /** Guarda credenciales: los campos vacíos ("") se borran; los ausentes se conservan. */
  async saveCredentials(ctx: AccessContext, patch: Partial<Record<keyof WorkspaceCredentials, unknown>>) {
    if (ctx.workspace.kind === "demo") throw new PlatformError("Los espacios de demostración funcionan simulados: crea un espacio real para conectar tus canales", 409);
    const plan = PLANS[ctx.workspace.plan];
    const current = await this.credentials(ctx.workspace.id);
    const next: WorkspaceCredentials = { ...current };
    const urlKeys = ["leadsWebhookUrl", "enrichWebhookUrl", "emailWebhookUrl", "whatsappWebhookUrl", "voiceWebhookUrl", "calendarWebhookUrl", "crmWebhookUrl", "metaAdsServiceUrl"] as const;
    const secretKeys = ["anthropicApiKey", "outboundToken", "metaAdsServiceKey", "metaAccessToken"] as const;
    for (const k of urlKeys) {
      if (!(k in patch)) continue;
      const v = String(patch[k] ?? "").trim();
      if (!v) { delete next[k]; continue; }
      next[k] = validUrl(v, k);
    }
    for (const k of secretKeys) {
      if (!(k in patch)) continue;
      const v = String(patch[k] ?? "").trim();
      if (!v) { delete next[k]; continue; }
      if (v.startsWith("••••")) continue; // valor enmascarado sin cambios
      if (v.length > 4000) throw new PlatformError(`${k}: demasiado largo`);
      next[k] = v;
    }
    if ("metaAccount" in patch) {
      const a = patch.metaAccount;
      if (a === null || a === "") delete next.metaAccount;
      else {
        const acc = typeof a === "string" ? safeJson(a) : a;
        if (!acc || typeof acc !== "object" || Array.isArray(acc)) throw new PlatformError("Cuenta de Meta: JSON no válido");
        const id = String((acc as Record<string, unknown>).ad_account_id ?? "");
        if (!/^act_\d+$/.test(id)) throw new PlatformError("Cuenta de Meta: ad_account_id debe tener el formato act_123…");
        if ("autopilot" in (acc as object)) throw new PlatformError("La configuración del autopiloto de Meta solo se cambia en el servicio de la agencia");
        next.metaAccount = acc as Record<string, unknown>;
      }
    }
    // Canales incluidos en el plan
    if (!plan.channels.whatsapp && next.whatsappWebhookUrl) throw new PlatformError(`WhatsApp no está incluido en el plan ${plan.name}`, 402);
    if (!plan.channels.voice && next.voiceWebhookUrl) throw new PlatformError(`El agente de voz no está incluido en el plan ${plan.name}`, 402);
    if (!plan.channels.metaAds && (next.metaAccessToken || next.metaAccount)) throw new PlatformError(`Meta Ads no está incluido en el plan ${plan.name}`, 402);
    if (!plan.aiIncluded && !next.anthropicApiKey) { /* sin IA incluida: la empresa aporta su clave (aviso en la interfaz) */ }
    await this.store.mutate((d) => {
      d.credentials[ctx.workspace.id] = encryptJson(next);
      const changed = [...urlKeys, ...secretKeys, "metaAccount" as const].filter((k) => k in patch);
      audit(d, { workspaceId: ctx.workspace.id, userId: ctx.user.id, action: "connections.updated", detail: { fields: changed } });
    });
    return next;
  }

  // ================================================================ auditoría

  async log(entry: Omit<AuditEntry, "id" | "at">) {
    await this.store.mutate((d) => { audit(d, entry); });
  }

  async auditOf(workspaceId: string, limit = 100) {
    return this.store.read((d) => {
      const users = new Map(d.users.map((u) => [u.id, u.email]));
      return d.audit.filter((a) => a.workspaceId === workspaceId).slice(-limit).reverse()
        .map((a) => ({ ...a, user: a.userId ? users.get(a.userId) ?? "—" : "sistema" }));
    });
  }

  // ================================================================ facturación (estado)

  async setSubscription(workspaceId: string, patch: { plan?: PlanId; status?: SubscriptionStatus; trialEndsAt?: string | null;
    billing?: Partial<Workspace["billing"]> }, actor: string | null, source: string) {
    return this.store.mutate((d) => {
      const w = d.workspaces.find((x) => x.id === workspaceId);
      if (!w) throw new PlatformError("Espacio de trabajo no encontrado", 404);
      if (patch.plan) w.plan = patch.plan;
      if (patch.status) w.status = patch.status;
      if (patch.trialEndsAt !== undefined) w.trialEndsAt = patch.trialEndsAt;
      if (patch.billing) w.billing = { ...w.billing, ...patch.billing };
      audit(d, { workspaceId, userId: actor, action: "billing.updated", detail: { ...patch, source } as Record<string, unknown> });
      return w;
    });
  }

  async markStripeEvent(id: string): Promise<boolean> {
    return this.store.mutate((d) => {
      if (d.stripeEvents.includes(id)) return false;
      d.stripeEvents.push(id);
      if (d.stripeEvents.length > 2000) d.stripeEvents.splice(0, d.stripeEvents.length - 2000);
      return true;
    });
  }

  async workspaceByStripe(customerId: string | null, subscriptionId: string | null) {
    return this.store.read((d) => d.workspaces.find((w) => (subscriptionId && w.billing.stripeSubscriptionId === subscriptionId)
      || (customerId && w.billing.stripeCustomerId === customerId)) ?? null);
  }

  // ================================================================ superadministración

  async overview() {
    return this.store.read((d) => {
      const live = d.workspaces.filter((w) => w.kind === "live");
      const paying = live.filter((w) => w.status === "active" && !w.suspended);
      return {
        users: d.users.length,
        workspaces: d.workspaces.length,
        live: live.length,
        demo: d.workspaces.length - live.length,
        trialing: live.filter((w) => w.status === "trialing").length,
        paying: paying.length,
        mrrEur: paying.reduce((a, w) => a + PLANS[w.plan].priceEur, 0),
        list: d.workspaces.map((w) => {
          const owner = d.memberships.find((m) => m.workspaceId === w.id && m.role === "owner");
          return { id: w.id, name: w.name, kind: w.kind, plan: w.plan, status: w.status, suspended: w.suspended, trialEndsAt: w.trialEndsAt,
            createdAt: w.createdAt, members: d.memberships.filter((m) => m.workspaceId === w.id).length,
            owner: owner ? d.users.find((u) => u.id === owner.userId)?.email ?? null : null };
        }).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      };
    });
  }

  async suspend(adminId: string, workspaceId: string, suspended: boolean) {
    return this.store.mutate((d) => {
      const w = d.workspaces.find((x) => x.id === workspaceId);
      if (!w) throw new PlatformError("Espacio de trabajo no encontrado", 404);
      w.suspended = suspended;
      audit(d, { workspaceId, userId: adminId, action: suspended ? "admin.suspended" : "admin.reactivated" });
      return w;
    });
  }

  /** Datos de un espacio para exportación (RGPD): sin secretos. */
  async exportWorkspaceMeta(workspaceId: string) {
    return this.store.read((d) => ({
      workspace: (({ webhookSecret: _s, ...w }) => w)(d.workspaces.find((w) => w.id === workspaceId)!),
      members: d.memberships.filter((m) => m.workspaceId === workspaceId).map((m) => ({ ...m, email: d.users.find((u) => u.id === m.userId)?.email })),
      audit: d.audit.filter((a) => a.workspaceId === workspaceId),
    }));
  }
}

// ------------------------------------------------------------------ utilidades internas (dentro de mutate)

function createWorkspaceIn(d: PlatformData, userId: string, name: string, kind: WorkspaceKind): Workspace {
  const w: Workspace = {
    id: newId("w"), name: name.slice(0, 120), kind, plan: "growth", status: kind === "demo" ? "active" : "trialing",
    trialEndsAt: kind === "demo" ? null : new Date(Date.now() + TRIAL_DAYS * DAY).toISOString(),
    suspended: false, createdAt: nowIso(), createdBy: userId, webhookSecret: newToken(24), profile: {},
    onboardingDone: kind === "demo", billing: {},
  };
  d.workspaces.push(w);
  const m: Membership = { workspaceId: w.id, userId, role: "owner", createdAt: nowIso() };
  d.memberships.push(m);
  return w;
}

function createSessionIn(d: PlatformData, userId: string, workspaceId: string | null, meta: RequestMeta): string {
  const token = newToken();
  const now = new Date();
  d.sessions.push({ id: sha256(token), userId, workspaceId, createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + SESSION_DAYS * DAY).toISOString(), lastSeenAt: now.toISOString(),
    ip: meta.ip ?? null, userAgent: meta.userAgent?.slice(0, 300) ?? null });
  // Máximo 20 sesiones por usuario: se cierran las más antiguas
  const mine = d.sessions.filter((s) => s.userId === userId);
  if (mine.length > 20) {
    const drop = new Set(mine.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, mine.length - 20).map((s) => s.id));
    d.sessions = d.sessions.filter((s) => !drop.has(s.id));
  }
  return token;
}

function acceptInviteIn(d: PlatformData, token: string, user: User): Workspace {
  const inv = d.invites.find((i) => i.id === sha256(token));
  if (!inv || inv.acceptedAt || new Date(inv.expiresAt) < new Date()) throw new PlatformError("La invitación no es válida o ha caducado", 404);
  if (inv.email !== user.email) throw new PlatformError("La invitación es para otro email", 403);
  const w = d.workspaces.find((x) => x.id === inv.workspaceId);
  if (!w) throw new PlatformError("El espacio de trabajo ya no existe", 404);
  if (!d.memberships.some((m) => m.workspaceId === w.id && m.userId === user.id)) {
    d.memberships.push({ workspaceId: w.id, userId: user.id, role: inv.role, createdAt: nowIso() });
  }
  inv.acceptedAt = nowIso();
  audit(d, { workspaceId: w.id, userId: user.id, action: "team.joined", detail: { role: inv.role } });
  return w;
}

/** Comprueba un código TOTP o de recuperación (que se consume). Dentro de mutate. */
function checkMfaIn(u: User, code: string): boolean {
  if (!u.mfa) return false;
  const c = code.trim().toLowerCase();
  if (/^[a-z0-9]{4}-[a-z0-9]{4}$/.test(c)) {
    const h = sha256(c);
    const i = u.mfa.recovery.indexOf(h);
    if (i < 0) return false;
    u.mfa.recovery.splice(i, 1);
    return true;
  }
  const step = verifyTotp(decryptJson<string>(u.mfa.secret), c, u.mfa.lastStep);
  if (step === null) return false;
  u.mfa.lastStep = step; // un código no se puede reutilizar
  return true;
}

function createTokenIn(d: PlatformData, userId: string, kind: "verify" | "reset" | "mfa", hours: number): string {
  const token = newToken();
  const now = Date.now();
  d.tokens ??= [];
  // Limpieza de tokens caducados o usados
  d.tokens = d.tokens.filter((t) => !t.usedAt && new Date(t.expiresAt).getTime() > now);
  d.tokens.push({ id: sha256(token), userId, kind, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + hours * 3_600_000).toISOString(), usedAt: null });
  return token;
}

/** Marca un token como usado si es válido (un solo uso). */
function useTokenIn(d: PlatformData, token: string, kind: "verify" | "reset" | "mfa") {
  const id = sha256(token);
  const t = (d.tokens ?? []).find((x) => x.id === id && x.kind === kind);
  if (!t || t.usedAt || new Date(t.expiresAt) < new Date()) return null;
  t.usedAt = nowIso();
  return t;
}

function countOwners(d: PlatformData, workspaceId: string) {
  return d.memberships.filter((m) => m.workspaceId === workspaceId && m.role === "owner").length;
}

function audit(d: PlatformData, e: Omit<AuditEntry, "id" | "at">) {
  d.audit.push({ id: newId("a"), at: nowIso(), ...e, ip: e.ip ?? null });
}

function safeJson(s: string): unknown {
  try { return JSON.parse(s); } catch { return null; }
}

/**
 * URLs de conexión de una empresa. En producción: solo https y nunca direcciones internas (evita que un
 * cliente haga que el servidor llame a servicios privados: metadatos de la nube, base de datos, etc.).
 * En desarrollo se permiten http y localhost para probar con n8n local.
 */
export function validUrl(v: string, field: string): string {
  let u: URL;
  try { u = new URL(v); } catch { throw new PlatformError(`${field}: URL no válida`); }
  const prod = process.env.NODE_ENV === "production";
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new PlatformError(`${field}: usa una URL https`);
  if (u.protocol === "http:" && prod && process.env.ALLOW_HTTP_WEBHOOKS !== "1") throw new PlatformError(`${field}: usa una URL https`);
  if (u.username || u.password) throw new PlatformError(`${field}: no incluyas usuario ni contraseña en la URL; usa el token de salida`);
  if (prod && process.env.ALLOW_PRIVATE_WEBHOOKS !== "1" && isPrivateHost(u.hostname)) {
    throw new PlatformError(`${field}: no se permiten direcciones internas o privadas`);
  }
  return u.toString();
}


// ------------------------------------------------------------------ instancia única

const g = globalThis as unknown as { __platform?: Platform };
export function getPlatform(): Platform {
  g.__platform ??= new Platform();
  return g.__platform;
}
