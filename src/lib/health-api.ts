// App health (sql/100): what the App health page reads, and sending the timings.
import { getSession, isDemoMode } from "./auth";
import { isSupabaseConfigured, supabase } from "./supabase";

export interface HealthTiming {
  kind: "page" | "call";
  name: string;
  count: number;
  failed: number;
  typicalMs: number;
  slowMs: number;
  worstMs: number;
  kb: number | null;
  priorCount: number;
  priorTypicalMs: number | null;
}
export interface HealthDay {
  day: string;
  pageMs: number | null;
  callMs: number | null;
  failed: number;
  count: number;
}
export interface HealthJob {
  name: string;
  schedule: string;
  active: boolean;
  status: string | null;
  startedAt: string | null;
  seconds: number | null;
}
export interface AppHealth {
  days: number;
  asOf: string;
  firstSeen: string | null;
  timings: HealthTiming[];
  trend: HealthDay[];
  records: { name: string; total: number; added: number }[];
  databaseMb: number;
  jobs: HealthJob[];
  /** this check: the whole round trip, and the part the database worked */
  roundTripMs: number;
  serverMs: number;
}

const live = () => isSupabaseConfigured && !isDemoMode();

/** False when the database won't take timings, so the browser stops sending. */
export async function sendTimings(rows: unknown[]): Promise<boolean> {
  if (!live()) return false;
  if (!(await getSession())) return true; // signed out: these are dropped, later ones may go
  const { error } = await supabase.rpc("fn_record_app_metrics", { p: rows });
  return !error;
}

export async function getAppHealth(days: number): Promise<AppHealth> {
  if (!live()) return sampleHealth(days);
  const start = performance.now();
  const { data, error } = await supabase.rpc("fn_app_health", { p_days: days });
  const roundTripMs = Math.round(performance.now() - start);
  if (error || !data) {
    throw new Error(
      error?.code === "PGRST202"
        ? "App health isn't switched on in the database yet (sql/100)."
        : error?.message || "Could not load the health figures",
    );
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const d = data as any;
  const num = (v: unknown) => (v == null ? null : Number(v));
  return {
    days: Number(d.days),
    asOf: d.as_of,
    firstSeen: d.first_seen ?? null,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    timings: (d.timings ?? []).map((t: any) => ({
      kind: t.kind,
      name: t.name,
      count: Number(t.count),
      failed: Number(t.failed),
      typicalMs: Number(t.typical_ms),
      slowMs: Number(t.slow_ms),
      worstMs: Number(t.worst_ms),
      kb: num(t.kb),
      priorCount: Number(t.prior_count),
      priorTypicalMs: num(t.prior_typical_ms),
    })),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    trend: (d.trend ?? []).map((t: any) => ({
      day: t.day,
      pageMs: num(t.page_ms),
      callMs: num(t.call_ms),
      failed: Number(t.failed),
      count: Number(t.count),
    })),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    records: (d.records ?? []).map((r: any) => ({
      name: r.name,
      total: Number(r.total),
      added: Number(r.added),
    })),
    databaseMb: Number(d.database_mb),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    jobs: (d.jobs ?? []).map((j: any) => ({
      name: j.name,
      schedule: j.schedule,
      active: j.active !== false,
      status: j.status ?? null,
      startedAt: j.started_at ?? null,
      seconds: num(j.seconds),
    })),
    roundTripMs,
    serverMs: Number(d.server_ms),
  };
}

function sampleHealth(days: number): AppHealth {
  const row = (
    kind: "page" | "call",
    name: string,
    count: number,
    typicalMs: number,
    slowMs: number,
    priorTypicalMs: number,
    failed = 0,
  ): HealthTiming => ({
    kind,
    name,
    count,
    failed,
    typicalMs,
    slowMs,
    worstMs: Math.round(slowMs * 1.6),
    kb: 12,
    priorCount: count,
    priorTypicalMs,
  });
  const today = Date.now();
  return {
    days,
    asOf: new Date(today).toISOString(),
    firstSeen: new Date(today - 20 * 86_400_000).toISOString(),
    timings: [
      row("page", "/dashboard", 64, 1900, 4300, 1500),
      row("page", "/applications/$id", 118, 1200, 2300, 1250),
      row("page", "/applications", 97, 800, 1600, 1100),
      row("call", "fn_staff_dashboard", 64, 420, 1400, 300),
      row("call", "fn_staff_loan_portfolio", 64, 380, 1100, 390),
      row("call", "fn_officer_decision", 31, 140, 310, 150, 1),
      row("call", "fn_list_applications_page", 97, 130, 290, 180),
    ],
    trend: Array.from({ length: Math.min(days, 14) }, (_, i, a = Math.min(days, 14)) => ({
      day: new Date(today - (a - 1 - i) * 86_400_000).toISOString().slice(0, 10),
      pageMs: 1100 + ((i * 370) % 900),
      callMs: 130 + ((i * 53) % 120),
      failed: i % 6 === 5 ? 1 : 0,
      count: 60 + ((i * 17) % 40),
    })),
    records: [
      { name: "Audit entries", total: 5900, added: 210 },
      { name: "Applications", total: 2860, added: 84 },
      { name: "Customers", total: 2860, added: 84 },
      { name: "Decisions", total: 2420, added: 61 },
      { name: "Loans", total: 812, added: 22 },
      { name: "Documents", total: 140, added: 6 },
    ],
    databaseMb: 97,
    jobs: [
      {
        name: "cercit-simulation-daily",
        schedule: "30 0 * * *",
        active: true,
        status: "succeeded",
        startedAt: new Date(today - 5 * 3_600_000).toISOString(),
        seconds: 4.2,
      },
    ],
    roundTripMs: 120,
    serverMs: 60,
  };
}
