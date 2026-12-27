import { supabase, isSupabaseConfigured } from "./supabase";

export { isSupabaseConfigured } from "./supabase";

export interface AppUser {
  id: string;
  email: string;
  fullName: string;
  role: string;
  stateCode: string | null;
  isActive: boolean;
  maxSanctionAmount: number | null;
  dailyCaseLimit: number | null;
}

// Six roles from the access policy, plus two older ones kept until their users
// move. What each role may do lives in the database (role_permissions, 036);
// the database checks it on every call, so the browser keeps only the names.
export type UserRole =
  | "credit_officer" | "credit_manager" | "credit_head" | "policy_manager" | "compliance" | "admin"
  | "reviewer" | "viewer"
  | "demo_viewer" | "practice_officer" | "practice_manager" | "practice_head";

export const ROLE_LABELS: Record<UserRole, string> = {
  credit_officer: "Credit Officer",
  credit_manager: "Credit Manager",
  credit_head: "Credit Head",
  policy_manager: "Policy Manager",
  compliance: "Compliance",
  admin: "Admin",
  reviewer: "Reviewer (old role)",
  viewer: "Viewer (old role)",
  demo_viewer: "Demo visitor",
  practice_officer: "Practice Officer",
  practice_manager: "Practice Manager",
  practice_head: "Practice Head",
};

/** The visitor practice roles (sql/072): they work on synthetic customers only. */
export const isPracticeRole = (role: string | null | undefined) => !!role && role.startsWith("practice_");

export function roleLabel(role: string): string {
  return ROLE_LABELS[role as UserRole] ?? role;
}

/** What the database said at sign-in: whether to let the person in, and their idle limit. */
export interface LoginCheck {
  allowed: boolean;
  reason?: "locked" | "no_access" | undefined;
  lockedUntil?: string | undefined;
  idleTimeoutMinutes?: number | undefined;
}

// localStorage, not sessionStorage: the limit and the last activity must
// outlive a closed tab, or reopening the site would start the idle clock again.
const IDLE_KEY = "cercit_idle_minutes";
const LAST_ACTIVE_KEY = "cercit_last_active";
const IDLE_SIGNOUT_KEY = "cercit_idle_signed_out";

export function getIdleTimeoutMinutes(): number {
  try {
    const n = Number(localStorage.getItem(IDLE_KEY));
    return n >= 5 && n <= 60 ? n : 15;
  } catch {
    return 15;
  }
}

let lastWrite = 0;
/** Saves "active now". Writes at most every 5 seconds unless forced. */
export function markActive(force = false): void {
  const now = Date.now();
  if (!force && now - lastWrite < 5000) return;
  lastWrite = now;
  try { localStorage.setItem(LAST_ACTIVE_KEY, String(now)); } catch {}
}

/** When the person was last active, in any tab. Unknown counts as now. */
export function lastActiveAt(): number {
  try {
    const n = Number(localStorage.getItem(LAST_ACTIVE_KEY));
    if (n > 0) return n;
  } catch {}
  markActive(true);
  return Date.now();
}

/** Set before an idle sign-out, so the login page can say why. */
export function noteIdleSignOut(): void {
  try { sessionStorage.setItem(IDLE_SIGNOUT_KEY, "1"); } catch {}
}
export function hasIdleSignOutNote(): boolean {
  try { return sessionStorage.getItem(IDLE_SIGNOUT_KEY) === "1"; } catch { return false; }
}
export function clearIdleSignOutNote(): void {
  try { sessionStorage.removeItem(IDLE_SIGNOUT_KEY); } catch {}
}

/**
 * Runs straight after a successful sign-in. A locked or unknown account is
 * signed out again here; the database would refuse its data anyway (036).
 */
export async function checkLogin(): Promise<LoginCheck> {
  const { data, error } = await supabase.rpc("fn_record_login");
  // Older database without 036: let the sign-in stand, as before.
  if (error || !data) return { allowed: true };
  const r = data as { allowed: boolean; reason?: LoginCheck["reason"]; locked_until?: string; idle_timeout_minutes?: number };
  // "no_access" is a customer, or staff not set up yet: both carry on as before,
  // and the database gives them no staff data either way.
  if (!r.allowed && r.reason === "locked") {
    await supabase.auth.signOut();
    return { allowed: false, reason: r.reason, lockedUntil: r.locked_until };
  }
  if (!r.allowed) return { allowed: true };
  try { localStorage.setItem(IDLE_KEY, String(r.idle_timeout_minutes ?? 15)); } catch {}
  markActive(true); // a fresh sign-in starts the idle clock, whatever an old session left
  return { allowed: true, idleTimeoutMinutes: r.idle_timeout_minutes };
}

/** Counts a wrong password; five in a row are noted in the audit log (099). Silent by design: it never says whether the address exists. */
export async function recordFailedLogin(email: string): Promise<void> {
  try { await supabase.rpc("fn_record_failed_login", { p_email: email.trim().toLowerCase() }); } catch {}
}

export function lockedMessage(lockedUntil?: string): string {
  const until = lockedUntil
    ? new Date(lockedUntil).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })
    : null;
  return until
    ? `This account is locked after too many wrong passwords. Try again after ${until}, or ask an admin to unlock it.`
    : "This account is locked after too many wrong passwords. Ask an admin to unlock it.";
}

export function setCustomerEmail(email: string) {
  try { sessionStorage.setItem("cercit_customer_email", email); } catch {}
}

export function getCustomerEmail(): string | null {
  try { return sessionStorage.getItem("cercit_customer_email"); } catch { return null; }
}

export const DEMO_EMAIL = "demo@cercit.in";

let demoMode = false;

export function enableDemoMode() { demoMode = true; try { sessionStorage.setItem("cercit_demo", "1"); } catch {} markActive(true); }
export function disableDemoMode() { demoMode = false; try { sessionStorage.removeItem("cercit_demo"); } catch {} }
export function isDemoMode() {
  if (demoMode) return true;
  try { demoMode = sessionStorage.getItem("cercit_demo") === "1"; } catch {}
  return demoMode;
}

const DEMO_USER: AppUser = {
  id: "00000000-0000-0000-0000-000000000001",
  email: DEMO_EMAIL,
  fullName: "Demo Officer",
  role: "credit_officer",
  stateCode: "KA",
  isActive: true,
  maxSanctionAmount: 2500000,
  dailyCaseLimit: 40,
};

export async function getSession() {
  if (!isSupabaseConfigured) return null;
  const { data } = await supabase.auth.getSession();
  return data?.session ?? null;
}

export async function requireAuth(): Promise<boolean> {
  if (!isSupabaseConfigured || isDemoMode()) return true;
  const session = await getSession();
  return !!session;
}

export async function getCurrentUser(): Promise<AppUser | null> {
  if (!isSupabaseConfigured || isDemoMode()) return DEMO_USER;

  const session = await getSession();
  if (!session) return null;

  // Own row through fn_my_account (040): works whatever the table grants are.
  const { data, error } = await supabase.rpc("fn_my_account");
  const row = Array.isArray(data) ? data[0] : null;
  if (error || !row) return null;

  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    role: row.role,
    stateCode: row.state_code,
    isActive: row.is_active,
    maxSanctionAmount: row.max_sanction_amount == null ? null : Number(row.max_sanction_amount),
    dailyCaseLimit: row.daily_case_limit,
  };
}

/**
 * Whether the signed-in login belongs to active staff. Asks the database
 * directly (fn_current_staff_id, 009/036), so row-level security and page
 * timing cannot hide the answer. "unknown" means the question failed: the
 * caller must not treat that as "customer".
 */
export async function staffStatus(): Promise<"staff" | "not_staff" | "unknown"> {
  if (!isSupabaseConfigured || isDemoMode()) return "staff";
  const session = await getSession();
  if (!session) return "not_staff";
  const { data, error } = await supabase.rpc("fn_current_staff_id");
  if (error) return "unknown";
  return data ? "staff" : "not_staff";
}

/**
 * Real credential check. Never falls back to demo mode — a failed sign-in is a
 * failed sign-in. Demo access goes through enableDemoMode() explicitly.
 */
export async function signIn(email: string, password: string): Promise<{ error: string | null }> {
  if (!isSupabaseConfigured) {
    return { error: "Sign-in is unavailable — this deployment has no Supabase connection." };
  }

  const { error } = await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error) return { error: error.message };

  disableDemoMode();
  markActive(true); // a fresh sign-in starts the idle clock
  return { error: null };
}

/**
 * Sends a six-digit sign-in code to the address. Used by accounts that hold
 * every right, where a password alone is too little: the code proves the person
 * also has the inbox. Supabase creates the login on first use if it does not
 * exist yet; without a row in `users` it still cannot do anything (018).
 */
export async function sendLoginCode(email: string): Promise<{ error: string | null }> {
  if (!isSupabaseConfigured) {
    return { error: "Sign-in is unavailable — this deployment has no Supabase connection." };
  }
  const { error } = await supabase.auth.signInWithOtp({
    email: email.trim().toLowerCase(),
    options: { shouldCreateUser: false },
  });
  if (error && /signups not allowed/i.test(error.message))
    return {
      error:
        "There is no login for this email yet. An admin adds staff on the Users page and sends the sign-in email from there.",
    };
  return { error: error?.message ?? null };
}

/** Completes a code sign-in. The code is typed by the person, never stored. */
export async function verifyLoginCode(email: string, code: string): Promise<{ error: string | null }> {
  if (!isSupabaseConfigured) {
    return { error: "Sign-in is unavailable — this deployment has no Supabase connection." };
  }
  const { error } = await supabase.auth.verifyOtp({
    email: email.trim().toLowerCase(),
    token: code.trim(),
    type: "email",
  });
  if (error) return { error: error.message };
  disableDemoMode();
  markActive(true);
  return { error: null };
}

export async function signOut(): Promise<{ error: string | null }> {
  disableDemoMode();
  try {
    sessionStorage.removeItem("cercit_customer_email");
    localStorage.removeItem(IDLE_KEY);
    localStorage.removeItem(LAST_ACTIVE_KEY);
  } catch {}

  if (!isSupabaseConfigured) {
    return { error: null };
  }
  // Ends the session everywhere. If that call fails (offline, server error),
  // still forget it in this browser, so a failed sign-out never leaves you signed in.
  const { error } = await supabase.auth.signOut();
  if (error) await supabase.auth.signOut({ scope: "local" });
  return { error: error?.message ?? null };
}

export async function resetPassword(email: string): Promise<{ error: string | null }> {
  if (!isSupabaseConfigured) return { error: null };
  const { error } = await supabase.auth.resetPasswordForEmail(email);
  return { error: error?.message ?? null };
}

export function onAuthStateChange(callback: (event: string, session: unknown) => void): { unsubscribe: () => void } {
  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    callback(event, session);
  });
  return { unsubscribe: data.subscription.unsubscribe };
}
