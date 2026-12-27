import { createFileRoute } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { AppShell, SectionCard } from "@/components/app-shell";
import { Pill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { getAppHealth, type AppHealth, type HealthTiming } from "@/lib/health-api";

export const Route = createFileRoute("/health")({
  head: () => ({
    meta: [
      { title: "App health — cercit" },
      {
        name: "description",
        content: "How fast pages and database calls are, what fails, and how the records grow.",
      },
    ],
  }),
  component: HealthPage,
});

const NAMES: Record<string, string> = {
  "/": "Home page",
  "/dashboard": "Dashboard",
  "/applications/": "Applications list",
  "/applications": "Applications list",
  "/applications/$id": "Case page",
  "/applications/$id/": "Case page",
  "/applications/$id/manager-review": "Manager view of a case",
  "/portfolio": "Loan portfolio",
  "/policy-rules": "Policy rules",
  "/audit-log": "Audit log",
  fn_officer_decision: "Approve, reject or refer a case",
  fn_staff_application_review: "Open a case",
  fn_assign_case: "Assign a case",
  fn_assignable_officers: "Who can take a case",
  fn_list_applications_page: "Applications list",
  fn_staff_dashboard: "Dashboard figures",
  fn_staff_loan_portfolio: "Loan book figures",
  fn_staff_frame_summary: "Menu badge and bell",
  fn_staff_risk_features: "Risk score inputs",
  fn_my_permissions: "What your role may do",
  fn_my_account: "Your account",
  fn_record_login: "Record a sign-in",
};
const nameOf = (n: string) =>
  NAMES[n] ?? (n.startsWith("fn_") ? n.replace(/^fn_(staff_)?/, "").replace(/_/g, " ") : n);

// Pages: 2.5 s is Google's "good" line and 4 s its "poor" line for a page's main content.
const LIMITS = { page: [2500, 4000], call: [500, 1500] } as const;
type Tone = "success" | "warning" | "destructive";
function grade(kind: "page" | "call", ms: number): { tone: Tone; text: string } {
  const [good, poor] = LIMITS[kind];
  if (ms <= good) return { tone: "success", text: "Good" };
  if (ms <= poor) return { tone: "warning", text: "Slow" };
  return { tone: "destructive", text: "Very slow" };
}
const time = (ms: number | null) =>
  ms == null ? "—" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
const num = (n: number) => n.toLocaleString("en-IN");
const when = (v: string | null) =>
  v
    ? new Date(v).toLocaleString("en-IN", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "never";

// A handful of timings says little, so a change is only shown with 5 or more on both sides.
function change(t: HealthTiming): string {
  if (t.priorTypicalMs == null || t.priorTypicalMs === 0 || t.priorCount < 5 || t.count < 5)
    return "—";
  const pct = Math.round(((t.typicalMs - t.priorTypicalMs) / t.priorTypicalMs) * 100);
  if (Math.abs(pct) < 10) return "about the same";
  return pct > 0 ? `${pct}% slower` : `${-pct}% faster`;
}

function HealthPage() {
  const [days, setDays] = useState(7);
  const [health, setHealth] = useState<AppHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    getAppHealth(days)
      .then(setHealth)
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, [days]);
  useEffect(load, [load]);

  const pages = health?.timings.filter((t) => t.kind === "page") ?? [];
  const calls = health?.timings.filter((t) => t.kind === "call") ?? [];
  const callCount = calls.reduce((s, t) => s + t.count, 0);
  const failed = calls.reduce((s, t) => s + t.failed, 0);
  const slowest = pages[0];

  return (
    <AppShell
      title="App health"
      subtitle="How fast the site is for the people using it, and what fails"
      actions={
        <div className="flex flex-wrap gap-2">
          {[1, 7, 30].map((d) => (
            <Button
              key={d}
              size="sm"
              variant={d === days ? "default" : "outline"}
              onClick={() => setDays(d)}
            >
              {d === 1 ? "Last day" : `${d} days`}
            </Button>
          ))}
          <Button size="sm" variant="outline" onClick={load} disabled={loading}>
            <RefreshCw className="size-4" /> Check now
          </Button>
        </div>
      }
    >
      {error ? (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 p-4 text-sm"
        >
          {error}
        </div>
      ) : !health ? (
        <p className="py-16 text-center text-sm text-muted-foreground">Checking…</p>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Figure
              label="Right now"
              value={time(health.roundTripMs)}
              grade={grade("call", health.roundTripMs)}
              note={`Database ${time(health.serverMs)}, travel and queueing ${time(Math.max(health.roundTripMs - health.serverMs, 0))}`}
            />
            <Figure
              label="Slowest page"
              value={slowest ? time(slowest.slowMs) : "—"}
              {...(slowest ? { grade: grade("page", slowest.slowMs) } : {})}
              note={
                slowest
                  ? `${nameOf(slowest.name)}: 19 in 20 visits are faster`
                  : "No pages timed yet"
              }
            />
            <Figure
              label="Failed calls"
              value={`${num(failed)} of ${num(callCount)}`}
              {...(callCount
                ? {
                    grade:
                      failed === 0
                        ? { tone: "success", text: "None" }
                        : { tone: "warning", text: `${((failed / callCount) * 100).toFixed(1)}%` },
                  }
                : {})}
              note="Refusals by the rules count here too"
            />
            <Figure
              label="Database size"
              value={`${num(health.databaseMb)} MB`}
              note={`Timings kept since ${when(health.firstSeen)}`}
            />
          </div>

          <TimingTable
            title="Pages"
            description="From the click until the page's data has arrived"
            kind="page"
            rows={pages}
          />
          <TimingTable
            title="Database calls"
            description="From the browser and back, the wait a person feels"
            kind="call"
            rows={calls}
          />

          <div className="grid gap-4 lg:grid-cols-2">
            <SectionCard title="Day by day" description="Typical times each day (India time)">
              <Table head={["Day", "Page", "Call", "Timed", "Failed"]}>
                {[...health.trend].reverse().map((d) => (
                  <tr key={d.day} className="border-t border-border">
                    <td className="py-2 pr-3">
                      {new Date(`${d.day}T00:00:00`).toLocaleDateString("en-IN", {
                        day: "numeric",
                        month: "short",
                      })}
                    </td>
                    <Num>{time(d.pageMs)}</Num>
                    <Num>{time(d.callMs)}</Num>
                    <Num>{num(d.count)}</Num>
                    <Num>{num(d.failed)}</Num>
                  </tr>
                ))}
              </Table>
              {health.trend.length === 0 && <Empty />}
            </SectionCard>
            <div className="space-y-4">
              <SectionCard
                title="Records"
                description={`Total, and added in the last ${health.days === 1 ? "day" : `${health.days} days`}`}
              >
                <Table head={["Record", "Total", "Added"]}>
                  {health.records.map((r) => (
                    <tr key={r.name} className="border-t border-border">
                      <td className="py-2 pr-3">{r.name}</td>
                      <Num>{num(r.total)}</Num>
                      <Num>{r.added ? `+${num(r.added)}` : "0"}</Num>
                    </tr>
                  ))}
                </Table>
              </SectionCard>
              <SectionCard title="Scheduled jobs" description="The last run of each">
                {health.jobs.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No scheduled jobs found.</p>
                ) : (
                  <ul className="space-y-2 text-sm">
                    {health.jobs.map((j) => (
                      <li
                        key={j.name}
                        className="flex flex-wrap items-center justify-between gap-2"
                      >
                        <span className="break-all">{j.name}</span>
                        <span className="flex items-center gap-2 text-xs text-muted-foreground">
                          {when(j.startedAt)}
                          <Pill
                            tone={
                              !j.active || !j.status
                                ? "muted"
                                : j.status === "succeeded"
                                  ? "success"
                                  : j.status === "running"
                                    ? "primary"
                                    : "destructive"
                            }
                          >
                            {!j.active ? "Off" : (j.status ?? "Not run yet")}
                          </Pill>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </SectionCard>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}

function Figure({
  label,
  value,
  note,
  grade: g,
}: {
  label: string;
  value: string;
  note: string;
  grade?: { tone: Tone; text: string };
}) {
  return (
    <div className="panel p-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{label}</p>
        {g && <Pill tone={g.tone}>{g.text}</Pill>}
      </div>
      <p className="mt-1 text-2xl font-semibold tabular">{value}</p>
      <p className="mt-1 text-xs text-muted-foreground">{note}</p>
    </div>
  );
}

function TimingTable({
  title,
  description,
  kind,
  rows,
}: {
  title: string;
  description: string;
  kind: "page" | "call";
  rows: HealthTiming[];
}) {
  return (
    <SectionCard title={title} description={description}>
      {rows.length === 0 ? (
        <Empty />
      ) : (
        <Table
          head={[
            "What",
            "Typical",
            "Slow (1 in 20)",
            "Worst",
            "Against the period before",
            "Times",
            "Failed",
            "",
          ]}
        >
          {rows.map((t) => {
            const g = grade(kind, t.slowMs);
            return (
              <tr key={t.name} className="border-t border-border">
                <td className="py-2 pr-3">
                  <span className="block">{nameOf(t.name)}</span>
                  <span className="block text-xs text-muted-foreground">{t.name}</span>
                </td>
                <Num>{time(t.typicalMs)}</Num>
                <Num>{time(t.slowMs)}</Num>
                <Num>{time(t.worstMs)}</Num>
                <Num>{change(t)}</Num>
                <Num>{num(t.count)}</Num>
                <Num>{num(t.failed)}</Num>
                <td className="py-2 text-right">
                  <Pill tone={g.tone}>{g.text}</Pill>
                </td>
              </tr>
            );
          })}
        </Table>
      )}
    </SectionCard>
  );
}

function Table({ head, children }: { head: string[]; children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-xs text-muted-foreground">
            {head.map((h, i) => (
              <th
                key={i}
                scope="col"
                className={
                  i === 0
                    ? "py-2 pr-3 text-left font-medium"
                    : "px-3 py-2 text-right font-medium whitespace-nowrap"
                }
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
const Num = ({ children }: { children: React.ReactNode }) => (
  <td className="px-3 py-2 text-right tabular whitespace-nowrap">{children}</td>
);
const Empty = () => (
  <p className="text-sm text-muted-foreground">
    Nothing timed yet. Figures appear as people use the site.
  </p>
);
