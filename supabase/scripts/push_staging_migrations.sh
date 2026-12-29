#!/usr/bin/env bash
set -euo pipefail

EXPECTED_REF="exjanolemzkxpdvuzjzn"
PROD_REF="odhvrjmateakyrgjpdyp"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PROJECT_REF_FILE="$REPO_ROOT/supabase/.temp/project-ref"
STAGING_MIGRATIONS="$REPO_ROOT/supabase/staging_migrations"

if [[ ! -f "$PROJECT_REF_FILE" ]]; then
  echo "ABORT: $PROJECT_REF_FILE not found. Link staging first:"
  echo "  supabase link --project-ref $EXPECTED_REF"
  exit 1
fi

ACTUAL_REF="$(tr -d '[:space:]' < "$PROJECT_REF_FILE")"

if [[ "$ACTUAL_REF" == "$PROD_REF" ]]; then
  echo "ABORT: Linked project ref is PRODUCTION ($PROD_REF). Refusing to run."
  exit 1
fi

if [[ "$ACTUAL_REF" != "$EXPECTED_REF" ]]; then
  echo "ABORT: Expected staging ref '$EXPECTED_REF', got '$ACTUAL_REF'. Refusing to run."
  exit 1
fi

if [[ ! -d "$STAGING_MIGRATIONS" ]]; then
  echo "ABORT: Clean staging migrations directory not found: $STAGING_MIGRATIONS"
  exit 1
fi

# Double-check 00004_fix_rls_policies.sql is NOT in staging_migrations
if ls "$STAGING_MIGRATIONS"/*fix_rls_policies* >/dev/null 2>&1; then
  echo "ABORT: Unsafe fix_rls_policies migration found in $STAGING_MIGRATIONS!"
  exit 1
fi

TMP_WORKDIR="$(mktemp -d "${TMPDIR:-/tmp}/agre-staging-push.XXXXXX")"
trap 'rm -rf "$TMP_WORKDIR"' EXIT

mkdir -p "$TMP_WORKDIR/supabase"
cp -R "$REPO_ROOT/supabase/.temp" "$TMP_WORKDIR/supabase/.temp"
if [[ -f "$REPO_ROOT/supabase/config.toml" ]]; then
  cp "$REPO_ROOT/supabase/config.toml" "$TMP_WORKDIR/supabase/config.toml"
fi
ln -s "$STAGING_MIGRATIONS" "$TMP_WORKDIR/supabase/migrations"

echo "Verified staging target ref: $ACTUAL_REF (agre-billing-staging)"
echo "Running: supabase --workdir $TMP_WORKDIR db push --remote=$EXPECTED_REF --include-all --yes"
supabase --workdir "$TMP_WORKDIR" db push --remote="$EXPECTED_REF" --include-all --yes

echo "Staging migration history after push:"
supabase --workdir "$TMP_WORKDIR" migration list --remote
