#!/bin/sh
# Run ./tools/kyber/run.sh with Docker. Only the new container's Unix socket is used.
set -eu
cd "$(dirname "$0")"

image=ghcr.io/reylosql/kyber:18@sha256:8f9aedb7e35574429e8fb4cb9bda98a7222ad682ca9b2f15c93bdf12dbd4dba5
container=$(docker run -d --network none -e POSTGRES_PASSWORD=disposable "$image")
trap 'docker rm -fv "$container" >/dev/null' EXIT
trap 'exit 1' HUP INT TERM

sql() {
  docker exec -i "$container" psql -X -qAt -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"
}

ready() {
  # The image starts a temporary server while installing extensions. Wait for the final one.
  for attempt in $(seq 1 60); do
    if docker exec "$container" pg_isready -q -h 127.0.0.1 -U postgres; then
      sql -c "select 'Postgres ' || current_setting('server_version') || ', Kyber ' || extversion
              from pg_extension where extname = 'kyber'"
      return
    fi
    sleep 1
  done
  docker logs "$container" >&2
  exit 1
}

ready
sql < board.sql
sql -v restarted=false < verify.sql
echo 'Restarting Postgres with the same anonymous volume'
docker restart "$container" >/dev/null
ready
sql -v restarted=true < verify.sql
echo 'PASS'
