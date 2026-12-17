#!/usr/bin/env bash
# Run only on fresh GitHub-hosted runners. The two suites have separate databases.
set -euo pipefail
state="$RUNNER_TEMP/tbrain-$1"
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
  echo "$container" > "$state/container"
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

# The app job installs and audits the entire lock. These jobs use only the
# backend runtime. Keep the same lock and the original manifests at test time.
install_backend() {
  local staging
  staging=$(mktemp -d)
  cp package-lock.json "$staging/"
  jq 'del(.devDependencies) | .dependencies |= {
    "@huggingface/transformers", "@modelcontextprotocol/sdk", "chrono-node", pg, zod
  }' package.json > "$staging/package.json"
  npm ci --prefix "$staging" --prefer-offline
  mv "$staging/node_modules" node_modules
}

# A step cannot wait on an earlier shell's PID. Publish the result only after
# both workers finish, and keep their logs available to the joining step.
case "$2" in
  start)
    mkdir "$state"
    (
      start_database &
      postgres=$!
      status=0
      if [[ "$1" == capture ]]; then
        cargo build --release --locked --example rank-shadow || status=$?
      fi
      wait "$postgres" || status=$?
      echo "$status" > "$state/result"
    ) </dev/null > "$state/log" 2>&1 &
    ;;
  join)
    install_backend &
    dependencies=$!
    status=0
    wait "$dependencies" || status=$?
    for attempt in {1..120}; do
      if [[ -s "$state/result" ]]; then
        cat "$state/log"
        [[ $(cat "$state/result") == 0 ]] || exit 1
        exit "$status"
      fi
      sleep 1
    done
    cat "$state/log"
    echo "Timed out waiting for $1 setup" >&2
    exit 1
    ;;
  stop)
    if [[ -s "$state/container" ]]; then
      docker stop "$(cat "$state/container")"
    fi
    ;;
  *) exit 2 ;;
esac
