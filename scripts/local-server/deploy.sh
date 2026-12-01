#!/usr/bin/env bash
# =============================================================================
# Bring the theatre server up to date, correctly, in one command
# -----------------------------------------------------------------------------
#   ./deploy.sh            pull, migrate, build, restart, verify
#   ./deploy.sh --check    say what would happen, change nothing
#
# This exists because the manual sequence has three traps, and on 18 August all
# three were hit in one evening:
#
#   RUN AS ROOT. git refuses a repository owned by somebody else — "detected
#   dubious ownership" — which broke an && chain at the first command, so the
#   pull, the build and both restarts silently did not happen. The failure
#   looked like one line of git noise scrolling past.
#
#   THE WRONG BUILD SCRIPT. `npm run build` runs `prisma migrate deploy`, and
#   the prisma CLI reads .env, which on this box points at the CLOUD. It
#   therefore tries to migrate the production cloud database from the theatre
#   server, and fails — or worse, succeeds. `build:server` is the correct one
#   here; migrations are apply-migrations.sh's job.
#
#   FORGETTING THE WORKER. pm2 restarts the app. The sync worker is systemd and
#   is a separate thing entirely, so a deploy that restarts only pm2 leaves the
#   worker running yesterday's code with none of the reason visible.
#
# Ordering is deliberate: migrations before the build, because the build
# generates a Prisma client from the schema and a client ahead of its database
# fails at runtime rather than at deploy time.
# =============================================================================

set -euo pipefail

APP_USER="${ORM_APP_USER:-emmanuel}"
APP_DIR="${ORM_APP_DIR:-/home/$APP_USER/unth-theatre}"
CHECK=0
REEXECED=0
for arg in "$@"; do
  case "$arg" in
    --check)     CHECK=1 ;;
    --reexeced)  REEXECED=1 ;;   # internal; see the self-update guard below
  esac
done

# This script pulls the repository that contains this script, so a deploy can
# replace deploy.sh while bash is part-way through reading it. Bash reads a
# script incrementally and remembers a BYTE OFFSET, not a line: rewrite the file
# underneath it and execution resumes at that offset in the NEW file, part-way
# through whatever now occupies those bytes. It does not usually crash — it runs
# a fragment of a command, which is far worse than crashing on a box that is
# about to restart theatre.
#
# So the pull records whether this file changed and re-executes if it did. At
# most once: the second run finds nothing to pull and the hashes match.
SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
self_hash() { sha1sum "$SELF" 2>/dev/null | cut -d' ' -f1; }

if [[ -t 1 ]]; then B=$'\e[1m'; G=$'\e[32m'; Y=$'\e[33m'; R=$'\e[31m'; N=$'\e[0m'
else B=""; G=""; Y=""; R=""; N=""; fi
step() { echo; echo "${B}==> $*${N}"; }
ok()   { echo "  ${G}ok${N}   $*"; }
warn() { echo "  ${Y}warn${N} $*"; }
die()  { echo; echo "${R}FAILED${N} $*" >&2; exit 1; }

[[ -d "$APP_DIR" ]] || die "no app directory at $APP_DIR"

# Everything touching the repo, node_modules or .next runs AS THE APP USER.
# Building as root leaves .next and node_modules owned by root, and the next
# ordinary deploy fails on permissions in a way that reads as a broken repo.
as_app() {
  if [[ "$(id -un)" == "$APP_USER" ]]; then
    bash -lc "cd '$APP_DIR' && $*"
  else
    su - "$APP_USER" -c "cd '$APP_DIR' && $*"
  fi
}

echo
echo "${B}ORM theatre server deploy${N}"
echo "  app dir : $APP_DIR"
echo "  as user : $APP_USER"
echo "  running : $(id -un)"
[[ $CHECK -eq 1 ]] && warn "check only — nothing will be changed"

step "1/6  Current state"
as_app "git log --oneline -1" || die "cannot read the repository as $APP_USER"
as_app "git status --porcelain | head -5" || true

step "2/6  Fetching"
if [[ $CHECK -eq 1 ]]; then
  as_app "git fetch --quiet && git log --oneline HEAD..@{u} | head -20" || true
  echo "  (the commits above would be applied)"
else
  # A dirty working tree stops --ff-only dead, and git's message names the file
  # without saying why it is dirty or what may be done about it. On this box the
  # answer is almost always package-lock.json: npm rewrites the "dev" and
  # "optional" flags on platform-specific dependencies whenever it installs, so
  # a server that has ever run `npm install` is holding a lockfile change that
  # nobody made and nobody wants.
  #
  # That file is generated, and the pull restores it exactly, so it is
  # discarded. ANYTHING ELSE stops the deploy: an uncommitted edit made directly
  # on the server is the one thing in this directory that exists in no other
  # copy, and overwriting it to save a step would be destroying the only version.
  MODIFIED="$(as_app "git status --porcelain --untracked-files=no" | awk '{print $NF}' || true)"
  if [[ -n "$MODIFIED" ]]; then
    OTHER="$(printf '%s\n' "$MODIFIED" | grep -v '^package-lock\.json$' || true)"
    if [[ -n "$OTHER" ]]; then
      echo "  tracked files modified on this server:"
      printf '%s\n' "$OTHER" | sed 's/^/    /'
      die "the working tree has changes that are not in git. They exist ONLY on this
        box, so this script will not discard them. Commit them, or drop them with
        'git checkout -- <file>', then run this again."
    fi
    warn "package-lock.json modified by npm — discarding (generated; the pull restores it)"
    as_app "git checkout -- package-lock.json"
  fi

  SELF_BEFORE="$(self_hash)"
  as_app "git pull --ff-only" || die "pull failed — git's own reason is printed above. Two that recur:
        'dubious ownership'  git is running as the wrong user; this script uses
                             $APP_USER for exactly that reason.
        'local changes'      something in the tree was edited on this server."
  ok "up to date"

  # See the self-update note at the top. Done here, immediately after the pull,
  # because every line below this point is one bash has not read yet.
  if [[ $REEXECED -eq 0 && -n "$SELF_BEFORE" && "$(self_hash)" != "$SELF_BEFORE" ]]; then
    warn "this deploy updated deploy.sh itself — restarting with the new version"
    exec bash "$SELF" --reexeced $([[ $CHECK -eq 1 ]] && echo --check)
  fi
fi

step "3/6  Migrations (local database, from .env.local)"
if [[ $CHECK -eq 1 ]]; then
  as_app "./scripts/local-server/apply-migrations.sh --dry-run" || true
else
  # A migration that UPDATEs rows fires the sync capture trigger on every row it
  # touches, exactly as an ordinary edit would — that is how the change reaches
  # the other node at all, and it is the same mechanism rejournal.sh uses on
  # purpose. But it means a BACKFILL enqueues itself: one ALTER and two UPDATEs
  # on 19 August put 563 surgeries into the outbound queue, which at the uplink's
  # real throughput on rows that wide is the better part of an hour sitting
  # ahead of live theatre work.
  #
  # Nothing is broken when that happens. It must simply be VISIBLE, because an
  # hour of queue nobody announced looks exactly like an hour of queue caused by
  # a failing link. Step 6 prints the depth; this is the warning to read it.
  as_app "./scripts/local-server/apply-migrations.sh" || die "migrations failed — stopping before the build"
  echo "  note: a migration that backfills rows also QUEUES them for the peer."
  echo "        Check the push depth at step 6 before assuming the link is idle."
fi

step "4/6  Building"
#
# BUILT BESIDE THE RUNNING APP, NEVER UNDERNEATH IT.
#
# `next build` used to write straight into .next — the directory the live
# server reads. Next serves chunks lazily, BY PATH, at request time, so for the
# whole of a multi-minute build the running app was reading a tree being
# rewritten under it. That is where this box's 502s came from.
#
# Stopping the app first does not fix that. It converts a few minutes of 502s
# into a few minutes of nothing at all, and it removes the protection this
# script is built around — that a FAILED build leaves the previous one serving.
# On 1 December that is exactly what happened: the build refused for an
# unrelated reason and the server stayed down because it had been stopped.
#
# So: build into .next-build, check it is a real build, and rename it into
# place. The live tree is untouched for the entire build. The only disruption
# left is the pm2 restart at step 5, which is seconds.
#
# THE THREE-WAY ROTATION keeps the webpack cache. The old live tree becomes the
# next deploy's staging directory, so .next-build always arrives warm. Building
# into a fresh directory every time would be correct and much slower.
STAGE_DIR=".next-build"
if [[ $CHECK -eq 1 ]]; then
  echo "  would run: NEXT_DIST_DIR=$STAGE_DIR npm run build:server   (beside the live .next)"
  echo "  would then rename $STAGE_DIR into .next once BUILD_ID exists"
else
  # Explicitly build:server. `build` would target the cloud through .env.
  as_app "NEXT_DIST_DIR=$STAGE_DIR npm run build:server" || die "build failed — nothing was
        swapped, so the previous build is still serving. Fix the build and run this again."

  # A build that ended early leaves a directory that looks plausible and serves
  # 502s. BUILD_ID is written last and is the cheapest proof the tree is whole;
  # it is also the first thing to check by hand when this box serves 502s.
  as_app "test -f $STAGE_DIR/BUILD_ID" || die "the build produced no $STAGE_DIR/BUILD_ID, so it
        did not finish. Nothing was swapped and the previous build is still serving."

  # Two renames on one filesystem. The live tree is replaced in a single
  # operation rather than rewritten file by file.
  as_app "rm -rf .next-prev && { [ -d .next ] && mv .next .next-prev || true; } \
          && mv $STAGE_DIR .next \
          && { [ -d .next-prev ] && mv .next-prev $STAGE_DIR || true; }" \
    || die "the new build could not be moved into place. .next may be missing — check it and
        re-run; nothing was deleted, the previous tree is .next-prev or $STAGE_DIR."
  ok "built and swapped into place"
fi

step "5/6  Restarting both services"
if [[ $CHECK -eq 1 ]]; then
  echo "  would run: pm2 restart orm   (as $APP_USER)"
  echo "  would run: systemctl restart orm-sync   (as root)"
else
  as_app "pm2 restart orm" || warn "pm2 restart failed — is the app running under a different user?"
  ok "app restarted"

  # The worker is systemd, and separate. Restarting it needs root; say so
  # plainly rather than failing with a permissions error.
  #
  # `sudo -n` — non-interactive — and the RESULT IS CHECKED. Testing that sudo
  # exists is not the same as testing that it works: on a box where sudo prompts
  # for a password, `sudo systemctl restart` fails with "a terminal is required
  # to authenticate", and because the old code hung the success message off &&
  # with no else, the script printed nothing at all and carried on to report a
  # healthy deploy. Forgetting the worker is the third trap named in this file's
  # header; a silent sudo failure is that same trap wearing a different hat, and
  # it happened on 19 August.
  #
  # PROBE THE COMMAND, NOT SUDO IN GENERAL. install-worker-restart-sudo.sh
  # deliberately grants ONE command — `/usr/bin/systemctl restart orm-sync` —
  # and nothing else, which is the whole point of it: the app user does not get
  # the machine. But `sudo -n true` asks "may I run ANY command without a
  # password", and under that rule the answer is no. So the check said there was
  # no passwordless sudo on a box where the restart would in fact have worked,
  # and every deploy left the worker behind while printing the warning the rule
  # was installed to eliminate. `sudo -n -l <cmd>` asks about the command that
  # is actually about to run.
  worker_restarted=0
  if [[ "$(id -u)" -eq 0 ]]; then
    systemctl restart orm-sync && worker_restarted=1
  elif sudo -n -l /usr/bin/systemctl restart orm-sync >/dev/null 2>&1; then
    sudo -n /usr/bin/systemctl restart orm-sync && worker_restarted=1
  elif sudo -n true 2>/dev/null; then
    # Blanket passwordless sudo — some boxes are set up that way.
    sudo -n systemctl restart orm-sync && worker_restarted=1
  fi
  if [[ $worker_restarted -eq 1 ]]; then
    ok "sync worker restarted"
  else
    warn "the SYNC WORKER was NOT restarted — it is still running the PREVIOUS code."
    echo "         It needs root, and this shell has neither root nor passwordless sudo."
    echo "         Run:  sudo systemctl restart orm-sync"
  fi

  # ── The RADIUS bridge is the THIRD service, and was being forgotten ────────
  #
  # It is what the hotspot asks whether a member of staff may join the network,
  # and it runs from this checkout like the other two. It was not restarted
  # here, so it kept serving whatever code was current when it last started —
  # exactly the staleness the sync-worker restart above exists to prevent,
  # one service along.
  #
  # It bit immediately: the network session was lengthened from 12 hours to 24
  # in the source, deployed, and staff went on being logged out after 12
  # because the process holding that number had never been restarted.
  #
  # Absent on a machine that does not run the bridge, so a missing unit is
  # noted and passed over rather than treated as a failure.
  #
  # `systemctl cat`, NOT `list-unit-files | grep`. This script runs under
  # `set -o pipefail`, and `grep -q` exits the instant it matches — which closes
  # the pipe, kills systemctl with SIGPIPE (141), and makes the whole PIPELINE
  # non-zero even though the grep succeeded. Under pipefail the guard therefore
  # tested FALSE precisely when the unit existed, so the restart was skipped in
  # silence: no ok, no warn, nothing to notice. It cost an afternoon, and it
  # briefly appeared to work under `bash -x` because tracing changed the timing
  # enough for systemctl to finish writing before grep let go.
  #
  # `systemctl cat` needs no pipe and answers the question directly: it exits
  # non-zero when the unit does not exist.
  if systemctl cat orm-radius.service >/dev/null 2>&1; then
    radius_restarted=0
    if [[ "$(id -u)" -eq 0 ]]; then
      systemctl restart orm-radius && radius_restarted=1
    elif sudo -n -l /usr/bin/systemctl restart orm-radius >/dev/null 2>&1; then
      sudo -n /usr/bin/systemctl restart orm-radius && radius_restarted=1
    elif sudo -n true 2>/dev/null; then
      sudo -n systemctl restart orm-radius && radius_restarted=1
    fi
    if [[ $radius_restarted -eq 1 ]]; then
      ok "RADIUS bridge restarted"
    else
      warn "the RADIUS BRIDGE was NOT restarted — it is still running the PREVIOUS code."
      echo "         Staff network sessions keep the OLD length until it is."
      echo "         Run:  sudo systemctl restart orm-radius"
      echo "         Grant it once:  sudo ./scripts/local-server/install-worker-restart-sudo.sh"
    fi
  fi
fi

step "6/6  Verifying"
if [[ $CHECK -eq 1 ]]; then
  echo "  would run: ./scripts/local-server/why-not-syncing.sh"
else
  sleep 3
  # "active" is not "current". A worker that has been running since yesterday is
  # active and is also stale, and a bare green tick beside it says the opposite
  # of what the operator needs to know — so the start time is printed and they
  # can see for themselves whether it predates this deploy.
  if systemctl is-active --quiet orm-sync; then
    ok "orm-sync active since $(systemctl show orm-sync -p ActiveEnterTimestamp --value)"
  else
    warn "orm-sync is NOT active"
  fi
  as_app "pm2 describe orm | grep -E 'status|uptime' | head -2" || true
  echo
  echo "  Sync health:"
  as_app "./scripts/local-server/why-not-syncing.sh" 2>/dev/null | sed -n '/2. Push/,/Link state/p' || true

  # ── Rows that exist here and nowhere else ─────────────────────────────────
  #
  # A row written before capture was enabled on its table has no journal entry
  # and never will. It is not queued, not stuck and not reported anywhere: it
  # simply lives on one node while everything that references it fails on the
  # other.
  #
  # On 19 November that was ONE staff account. A surgery named them as
  # assistant surgeon, the cloud refused it on the foreign key every time for
  # hours, and a theatre list did not appear. Nothing was broken and nothing
  # was visible.
  #
  # Six tables, the ones whose absence stops a case appearing, checked on every
  # deploy and journalled if found. Safe by design: backfill-journal only ever
  # writes entries for rows the peer does not have.
  echo ""
  echo "  Rows on this server that the cloud has never seen:"
  as_app "node scripts/local-server/backfill-journal.js --priority --apply" 2>/dev/null     | grep -E "exist only on this server|journal entr|journalled|FAILED" || echo "    (no output — the check did not run)"
fi

echo
echo "${B}Done.${N} Full sync report: ./scripts/local-server/why-not-syncing.sh"
