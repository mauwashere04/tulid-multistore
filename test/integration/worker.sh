#!/usr/bin/env bash
# Shared by the integration gates (sourced, not run): starting and stopping the `wrangler dev` Worker cleanly.
#
# `wrangler dev` is a wrapper around a separate `workerd` process. Killing only the wrapper (what `kill $!` does) leaves
# workerd running on Windows: it keeps listening on the test port and keeps the isolated state directory locked, so the
# NEXT run's Worker cannot bind its port and the gate silently talks to the previous run's Worker (and its old data).
# So a gate (a) refuses to start while its port is taken, and (b) stops the whole process TREE it started.

# assert_port_free <port>: fail with a clear message when something already listens there.
assert_port_free() {
  local port="$1"
  if command -v netstat >/dev/null 2>&1 && netstat -ano 2>/dev/null | tr -d '\r' | grep -E "[:.]${port}[[:space:]]" | grep -q LISTENING; then
    echo "integration gate: port $port is already in use. A Worker from an earlier run is probably still alive" >&2
    echo "  (wrangler leaves workerd behind when it is killed). Stop it, or pick another port with the *_TEST_PORT variable." >&2
    exit 1
  fi
}

# stop_worker <pid>: stop the Worker this script started AND its children (wrangler, workerd).
stop_worker() {
  local pid="${1:-}"
  [[ -n "$pid" ]] || return 0
  kill -0 "$pid" 2>/dev/null || return 0
  local winpid
  winpid="$(ps -p "$pid" 2>/dev/null | awk 'NR==2 {print $4}')"
  if [[ -n "$winpid" ]] && command -v taskkill >/dev/null 2>&1; then
    taskkill //F //T //PID "$winpid" >/dev/null 2>&1 || true
  fi
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
}
