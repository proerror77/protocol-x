#!/bin/bash
# Restore two distinct disposable databases. Never overwrite a running installation.
set -euo pipefail
: "${TOC_PG_CONTAINER:?}" "${EIGOS_PG_SCHEMA:?}" "${TOC_HOME:?}" "${ENGINE:?}"
[[ "$EIGOS_PG_SCHEMA" =~ ^eigos_toc_workshop[0-9]+$ ]]
[[ "$TOC_PG_CONTAINER" == toc-evidence-* ]]
scratch=$(mktemp -d)
copy=$(docker run --rm -d -p 127.0.0.1::5432 -e POSTGRES_PASSWORD=synthetic-only postgres:17-alpine)
trap 'docker stop "$copy" >/dev/null; unlink "$scratch/snapshot" 2>/dev/null || true; rmdir "$scratch"' EXIT
docker exec "$TOC_PG_CONTAINER" pg_dump -U postgres -Fc -n "$EIGOS_PG_SCHEMA" postgres >"$scratch/snapshot"
for attempt in {1..30}; do
  if docker exec "$copy" pg_isready -U postgres >/dev/null; then break; fi
  sleep 1
done
for name in toc_upgrade_copy toc_restore_copy; do
  docker exec "$copy" createdb -U postgres "$name"
  docker exec "$copy" psql -v ON_ERROR_STOP=1 -U postgres -d "$name" -c "CREATE EXTENSION IF NOT EXISTS btree_gist"
  docker exec -i "$copy" pg_restore -U postgres --exit-on-error -d "$name" <"$scratch/snapshot"
done
fingerprint() {
  docker exec "$1" psql -At -U postgres "$2" -c "SET search_path=$EIGOS_PG_SCHEMA;
    SELECT release FROM ontology WHERE id='TocOperations';
    SELECT md5(string_agg(row_to_json(o)::text,',' ORDER BY o.type,o.id)) FROM objects o;
    SELECT count(*) FROM resource_reservations;
    SELECT count(*) FROM scenario_approvals;"
}
baseline=$(fingerprint "$TOC_PG_CONTAINER" postgres)
[[ "$baseline" = "$(fingerprint "$copy" toc_upgrade_copy)" ]]
cd "$ENGINE"
export DATABASE_URL="postgresql://postgres:synthetic-only@$(docker port "$copy" 5432/tcp)/toc_upgrade_copy"
node --import tsx "$TOC_HOME/foundry/workshop/upgrade-check.mjs"
[[ "$baseline" = "$(fingerprint "$copy" toc_restore_copy)" ]]
[[ "$baseline" = "$(fingerprint "$TOC_PG_CONTAINER" postgres)" ]]
echo "Restored release, objects, reservations and approvals match the unchanged baseline."
