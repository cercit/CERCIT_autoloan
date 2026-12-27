import { createClient } from "@supabase/supabase-js";
import { timedFetch } from "./health-metrics";

const supabaseUrl = import.meta.env["VITE_SUPABASE_URL"];
const supabaseAnonKey = import.meta.env["VITE_SUPABASE_ANON_KEY"];

if (!supabaseUrl?.trim() || !supabaseAnonKey?.trim()) {
  console.warn(
    "Supabase env vars missing — app will fall back to mock data. " +
      "Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env"
  );
}

export const supabase = createClient(
  supabaseUrl || "https://placeholder.supabase.co",
  supabaseAnonKey || "placeholder",
  { global: { fetch: timedFetch } }, // times each call for the App health page
);

export const isSupabaseConfigured =
  !!supabaseUrl && !!supabaseAnonKey && !supabaseUrl.includes("placeholder");
