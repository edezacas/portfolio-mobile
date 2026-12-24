#!/bin/sh
# Runs oracle/Oracle.java against the installed desktop core:
#   oracle/run.sh fixtures
#   oracle/run.sh dump <file> <password>
set -eu

repo=$(cd "$(dirname "$0")/.." && pwd)
plugins=${PORTFOLIO_HOME:-/home/edezacas/portfolio/plugins}
mount=

if [ "${1:-}" = dump ] && [ $# -eq 3 ]; then
    file=$(realpath -e "$2")
    target="/in/$(basename "$file")"
    mount="$file:$target:ro"
    set -- dump "$target" "$3"
fi

# rootless docker: the container user already maps to the caller, so no -u
exec docker run --rm --network none -e LANG=C.UTF-8 \
    -v "$repo":/w -v "$plugins":/p:ro ${mount:+-v "$mount"} -w /w eclipse-temurin:21-jdk sh -c '
        CP=$(ls /p/*.jar | grep -v 0.90.0 | tr "\n" ":")
        javac -nowarn -proc:none -encoding UTF-8 -cp "$CP" -d /tmp/cls oracle/Oracle.java &&
        exec java -Duser.language=en -Duser.country=US -cp "/tmp/cls:$CP" Oracle "$@"' oracle "$@"
