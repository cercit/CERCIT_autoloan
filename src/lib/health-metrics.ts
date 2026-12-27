/**
 * App health timings (sql/100). Times every database call and every page, and
 * sends them in small batches for the App health page.
 *
 * What is kept: the page's pattern (/applications/$id, never the case number)
 * or the function's name, how long it took, whether it worked, and the size of
 * the answer. Nothing about the customer or the person.
 *
 * It never gets in the way: a failed send is dropped, and if the database
 * doesn't take timings (100 not run, or not staff) it stops until the next load.
 */

type Timing = { kind: "page" | "call"; name: string; ms: number; ok: boolean; kb?: number };
type Sender = (rows: Timing[]) => Promise<boolean>;

const SEND_EVERY_MS = 30_000;
const QUIET_MS = 400; // a page is ready when no call has run for this long
const PAGE_LIMIT_MS = 60_000;
const OWN_CALLS = new Set(["fn_record_app_metrics", "fn_app_health"]);

let sender: Sender | null = null;
let queue: Timing[] = [];
let inFlight = 0;
let page: { name: string; from: number; last: number } | null = null;
let quietTimer: ReturnType<typeof setTimeout> | undefined;

const now = () => performance.now();

function add(t: Timing) {
  if (queue.length < 200) queue.push(t);
}

function checkQuiet() {
  clearTimeout(quietTimer);
  if (!page || inFlight > 0) return;
  quietTimer = setTimeout(() => {
    if (!page || inFlight > 0) return;
    const ms = Math.round(page.last - page.from);
    if (ms <= PAGE_LIMIT_MS) add({ kind: "page", name: page.name, ms, ok: true });
    page = null;
  }, QUIET_MS);
}

/** The database call's name from its address, or null for anything else (sign-in, files). */
export function callName(url: string): string | null {
  const m = /\/rest\/v1\/(?:rpc\/)?([A-Za-z0-9_]+)/.exec(url);
  return m?.[1] ?? null;
}

/** fetch for the Supabase client, with a stopwatch. */
export const timedFetch: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const name = typeof window === "undefined" ? null : callName(url);
  if (!name || OWN_CALLS.has(name)) return fetch(input, init);

  const start = now();
  inFlight++;
  let ok = false;
  try {
    const res = await fetch(input, init);
    ok = res.ok;
    const ms = Math.round(now() - start);
    const row: Timing = { kind: "call", name, ms, ok };
    const size = Number(res.headers.get("content-length"));
    if (size > 0) row.kb = Math.round(size / 1024);
    add(row);
    return res;
  } catch (e) {
    // a call dropped because the person moved on is not a failure
    if ((e as Error)?.name !== "AbortError") {
      add({ kind: "call", name, ms: Math.round(now() - start), ok: false });
    }
    throw e;
  } finally {
    inFlight--;
    if (page) page.last = now();
    checkQuiet();
  }
};

/** A page was asked for. `from` is when, so the first page counts its download too. */
export function pageStarted(name: string, from = now()) {
  if (typeof document === "undefined" || document.hidden) {
    page = null;
    return;
  }
  page = { name, from, last: now() };
  checkQuiet();
}

/** The page's own code has drawn; its data may still be coming. */
export function pageDrawn() {
  if (page) page.last = now();
  checkQuiet();
}

async function flush() {
  if (!sender || queue.length === 0) return;
  const rows = queue.splice(0, 50);
  const kept = await sender(rows).catch(() => false);
  if (!kept) {
    sender = null;
    queue = [];
  }
}

/** Start sending. Called once, in the browser. */
export function startHealthMetrics(send: Sender) {
  if (typeof window === "undefined" || sender) return;
  sender = send;
  setInterval(() => void flush(), SEND_EVERY_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      page = null; // a tab in the background runs slowly, so its time would mislead
      void flush();
    }
  });
}
