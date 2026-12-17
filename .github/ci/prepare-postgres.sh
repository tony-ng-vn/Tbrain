#!/usr/bin/env bash
# Run only on fresh GitHub-hosted runners. The two suites have separate databases.
set -euo pipefail
case "$1" in
  capture)
    image=pgvector/pgvector:0.8.6-pg17
    port=5432 user=tbrain_test password=isolated_test_only database=tbrain_test
    ;;
  recall)
    image=pgvector/pgvector:pg17
    port=55433 user=bench password=bench database=recallbench
    ;;
  *) exit 2 ;;
esac

start_database() {
  local container
  container=$(docker run --rm --detach --publish "127.0.0.1:$port:5432" \
    -e POSTGRES_USER="$user" -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB="$database" "$image")
  echo "container=$container" >> "$GITHUB_OUTPUT"
  # The temporary server during init accepts Unix sockets only.
  for attempt in {1..60}; do
    if docker exec "$container" pg_isready -q -h 127.0.0.1 -U "$user" -d "$database"; then
      return 0
    fi
    sleep 1
  done
  docker logs "$container"
  return 1
}

start_database &
postgres=$!
if [[ "$1" == capture ]]; then
  cargo build --release --locked --example rank-shadow &
  rank=$!
fi
# Join every worker even on failure so cleanup can see the container ID.
status=0
npm ci --prefer-offline || status=$?
wait "$postgres" || status=$?
if [[ "$1" == capture ]]; then
  wait "$rank" || status=$?
fi
exit "$status"
