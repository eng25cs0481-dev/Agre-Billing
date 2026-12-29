-- ============================================================
-- Agre Billing — Staging Bootstrap: Required PostgreSQL Extensions
-- ============================================================
-- Ensures required extensions exist in the dedicated `extensions` schema
-- (matching Supabase's secure default; never installs extensions into `public`).
-- Safe & idempotent on fresh or existing Supabase databases.
-- ============================================================

CREATE SCHEMA IF NOT EXISTS extensions;

CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA extensions;
