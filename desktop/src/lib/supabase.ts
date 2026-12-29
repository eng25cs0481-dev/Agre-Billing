import { createClient } from '@supabase/supabase-js';

const PRODUCTION_PROJECT_REF = 'odhvrjmateakyrgjpdyp';
const FALLBACK_URL = `https://${PRODUCTION_PROJECT_REF}.supabase.co`;
const FALLBACK_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9kaHZyam1hdGVha3lyZ2pwZHlwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODcxNTg4MDIsImV4cCI6MjEwMjczNDgwMn0.F2MWCpSo9ZnNpdA_t7YdHy0oj09WtRKgv9Ysf9ogFEI';

const appEnv = import.meta.env.VITE_APP_ENV || 'production';
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || (appEnv === 'staging' ? '' : FALLBACK_URL);
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || (appEnv === 'staging' ? '' : FALLBACK_ANON_KEY);

// Safeguard: prevent accidental production database access during staging runs.
if (appEnv === 'staging') {
  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error(
      'Staging environment requires explicit VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (fallback to production is disabled).'
    );
  }
  if (supabaseUrl.includes(PRODUCTION_PROJECT_REF)) {
    throw new Error(
      `SAFETY BLOCK: Staging mode cannot connect to the production Supabase project (${PRODUCTION_PROJECT_REF}).`
    );
  }
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: true,
  },
});

/**
 * Check if Supabase is configured
 */
export function isSupabaseConfigured(): boolean {
  return Boolean(supabaseUrl && supabaseAnonKey);
}
