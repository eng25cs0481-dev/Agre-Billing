import { createClient } from '@supabase/supabase-js';

const PRODUCTION_PROJECT_REF = 'odhvrjmateakyrgjpdyp';
const FALLBACK_URL = `https://${PRODUCTION_PROJECT_REF}.supabase.co`;
const FALLBACK_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9kaHZyam1hdGVha3lyZ2pwZHlwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODcxNTg4MDIsImV4cCI6MjEwMjczNDgwMn0.F2MWCpSo9ZnNpdA_t7YdHy0oj09WtRKgv9Ysf9ogFEI';

const appEnv = process.env.EXPO_PUBLIC_APP_ENV || 'production';
const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL || (appEnv === 'staging' ? '' : FALLBACK_URL);
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || (appEnv === 'staging' ? '' : FALLBACK_ANON_KEY);

// Safeguard: fail closed if staging accidentally points to production.
if (appEnv === 'staging') {
  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error(
      'Staging environment requires EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY.'
    );
  }
  if (supabaseUrl.includes(PRODUCTION_PROJECT_REF)) {
    throw new Error(
      `SAFETY BLOCK: Mobile staging mode cannot connect to production (${PRODUCTION_PROJECT_REF}).`
    );
  }
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});
