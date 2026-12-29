#!/bin/sh
# build-helper.sh — compila tools/mny-helper/MnyHelper.java in un jar.
#
# La sorgente di verità è il .java (il jar è gitignored). **Dev-only**
# dall'issue #36 (ADR-033): il runtime legge i .mny in Rust nativo; il
# jar resta il riferimento di parità (gate JRE in native.rs) e il
# generatore dei fixture (`make`). Qui si usa eclipse-temurin:17-jdk.
#
# Output: tools/mny-helper/build/mny-helper.jar
#
# Classpath di runtime (gli stessi jar stanno in tools/lib):
#   mny-helper.jar + jackcess-5.0.4.jar + jackcess-encrypt-5.0.2.jar
#   + bcprov-jdk18on-1.78.jar   (bcprov 1.78 verificato compatibile con
#   jackcess-encrypt 5.0.2 — nessun secondo jar BC necessario)
#
# Uso:
#   bash scripts/build-helper.sh                      # solo compila
#   bash scripts/build-helper.sh make tests/fixtures  # compila + esegue
#   printf 'money-test\n' | bash scripts/build-helper.sh \
#       inspect tests/fixtures/money_test_pw.mny      # la password va via stdin
set -e
cd "$(dirname "$0")/.."
ROOT="$PWD"
UID_GID="$(id -u):$(id -g)"

docker run --rm -v "$ROOT:/w" -w /w --entrypoint /usr/bin/bash eclipse-temurin:17-jdk -c '
set -e
rm -rf tools/mny-helper/build
mkdir -p tools/mny-helper/build/classes
javac -encoding UTF-8 -cp "tools/lib/jackcess-5.0.4.jar:tools/lib/jackcess-encrypt-5.0.2.jar" \
      -d tools/mny-helper/build/classes tools/mny-helper/MnyHelper.java
(cd tools/mny-helper/build/classes && jar cf ../mny-helper.jar .)
'
# i file creati dal container sono root: restituisci la proprietà
docker run --rm -v "$ROOT:/w" --entrypoint /usr/bin/bash eclipse-temurin:17-jre \
    -c "chown -R $UID_GID /w/tools/mny-helper/build" 2>/dev/null || true

echo "built: tools/mny-helper/build/mny-helper.jar"

if [ $# -gt 0 ]; then
    docker run --rm -i -v "$ROOT:/w" -w /w --entrypoint /usr/bin/bash eclipse-temurin:17-jre -c \
        "exec java -cp 'tools/mny-helper/build/mny-helper.jar:tools/lib/jackcess-5.0.4.jar:tools/lib/jackcess-encrypt-5.0.2.jar:tools/lib/bcprov-jdk18on-1.78.jar' MnyHelper $*"
fi