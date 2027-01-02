#!/bin/bash
# Only this wrapper starts and stops the private verification server.
set -euo pipefail
umask 077
export LC_ALL=C
cd "$(dirname "$0")/.."
bin=/opt/homebrew/opt/postgresql@17/bin
php=/opt/homebrew/opt/php@8.4/bin/php
[[ $# = 1 && ( $1 = --preflight || $1 = --disposable || $1 = --otp-foundation || $1 = --otp-api || $1 = --customer-account || $1 = --customer-shopping || $1 = --customer-checkout ) ]] || exit 2
[[ $("$bin/postgres" --version) = *" 17."* ]]
control_id() {
    "$bin/pg_controldata" "$1" | awk '/^Database system identifier:/ {print $NF}'
}
protected=$(control_id ../backend/.pgdata)
[[ $protected =~ ^[0-9]+$ ]]
port_free() {
    "$php" -r '$s=@stream_socket_server("tcp://127.0.0.1:55433"); exit($s ? 0 : 1);'
}
port_free || { echo "BLOCKED port 55433 busy" >&2; exit 1; }
root=$(mktemp -d /private/tmp/mallverse-pg17.XXXXXXXXXXXX)
[[ $root =~ ^/private/tmp/mallverse-pg17\.[[:alnum:]]{12}$ ]]
data=$root/data
socket=$root/socket
identity=$(stat -f '%d:%i' "$root")
cluster=
pid=
cleanup() {
    trap - EXIT INT TERM HUP
    [[ ! -L $root && -O $root && $(stat -f '%d:%i' "$root") = "$identity" ]] || exit 1
    if [[ -f $data/postmaster.pid ]]; then
        [[ -n $cluster && $cluster != "$protected" && $(control_id "$data") = "$cluster" &&
           $(sed -n '2p' "$data/postmaster.pid") = "$data" &&
           $(sed -n '4p' "$data/postmaster.pid") = 55433 &&
           $(sed -n '5p' "$data/postmaster.pid") = "$socket" ]] || exit 1
        actual=$(head -1 "$data/postmaster.pid")
        [[ $actual =~ ^[0-9]+$ && ( -z $pid || $pid = "$actual" ) ]] || exit 1
        "$bin/pg_ctl" -D "$data" -m fast -w stop >/dev/null
        pid=$actual
    fi
    if [[ -n $pid ]] && kill -0 "$pid" 2>/dev/null; then exit 1; fi
    [[ ! -e $data/postmaster.pid ]] || exit 1
    find "$root" -xdev -depth -delete
    [[ ! -e $root ]] && port_free || exit 1
    echo "PASS temporary process stopped, port 55433 free and private directory removed"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP
echo "Private verification directory $root"
mkdir "$socket"
"$bin/initdb" -D "$data" --locale=C --encoding=UTF8 --auth-local=peer --auth-host=scram-sha-256 >"$root/init.log"
cluster=$(control_id "$data")
[[ $cluster =~ ^[0-9]+$ && $cluster != "$protected" ]]
name=mallverse_baseline_verify_$("$php" -r 'echo bin2hex(random_bytes(6));')
cat > "$data/pg_hba.conf" <<RULES
local all all peer
host $name ${name}_migrator 127.0.0.1/32 scram-sha-256
host $name ${name}_app 127.0.0.1/32 scram-sha-256
RULES
"$bin/pg_ctl" -D "$data" -l "$root/postgres.log" -o "-p 55433 -h 127.0.0.1 -k $socket -c password_encryption=scram-sha-256" -w start >/dev/null
pid=$(head -1 "$data/postmaster.pid")
echo "Protected system $protected on 55432, disposable system $cluster on 55433"
env -i HOME="$root" LC_ALL=C MV_ROOT="$root" MV_SYSTEM="$cluster" MV_PROTECTED="$protected" MV_DATABASE="$name" \
    "$php" scripts/verify_baseline.php "$1"
