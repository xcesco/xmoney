#!/bin/sh
# run.sh — rigenera l'export JSONL (build/) e il database SQLite (../papa.sqlite) da ../papa.mny
#
# Uso:  ./run.sh [password]   (default: $MNY_PW oppure il file locale .mny-pw, gitignored)
#
# Requisiti: java (JDK/JRE 17+, gira in source-file mode — serve solo un runtime)
#            python3 (sola stdlib)
# I jar di Jackcess sono in lib/.
set -e
cd "$(dirname "$0")"

# La password del .mny non vive in git: argomento, $MNY_PW o ../.mny-pw (locale).
PW="${1:-${MNY_PW:-$(cat ../.mny-pw 2>/dev/null || true)}}"
if [ -z "$PW" ]; then
  echo "errore: password del .mny mancante — passala come argomento, esporta MNY_PW o crea ../.mny-pw" >&2
  exit 1
fi
CP="lib/jackcess-4.0.11.jar:lib/jackcess-encrypt-4.0.3.jar:lib/commons-lang3-3.18.0.jar:lib/commons-logging-1.2.jar:lib/bcprov-jdk18on-1.78.jar"

echo "== 1/2  dump .mny -> build/  (60 tabelle, ~20k righe) =="
java -cp "$CP" DumpMoney.java ../papa.mny "$PW" build

echo "== 2/2  load build/ -> ../papa.sqlite =="
python3 -I load_sqlite.py build ../papa.sqlite

echo "fatto: ../papa.sqlite"