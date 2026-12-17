import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

/** True when frontend/.env has the Supabase settings. */
export const isSupabaseConfigured = Boolean(url && anonKey);

// Credentials go to Supabase Auth only, never to the Express API (PA3 Figure 4.5, NFR-02).
export const supabase = isSupabaseConfigured ? createClient(url, anonKey) : null;
