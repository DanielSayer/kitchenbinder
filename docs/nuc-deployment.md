# Kitchenbinder on a 4 GiB Ubuntu NUC

Keep Neon, external media, the public HTTPS origin, signing key, OAuth redirects
and Polar webhook URL unchanged. The NUC runs web and one worker. GitHub builds
the image. A host timer checks public Actions metadata and pulls anonymously.
No runner, GitHub token, registry password, inbound SSH or router forwarding is
needed. Protect master and workflow changes. A release executes application and
migration code with access to their respective secrets.

## Boot readiness

Enable chrony and check that `chronyc waitsync 60 0.1 0 1` succeeds. On each
start the app unit waits for synchronisation with less than 100 ms remaining
correction before invoking Compose. If the clock or Compose check fails,
systemd waits 20 seconds and tries again, up to four starts in 30 minutes.
The active and pending markers still gate each attempt. Docker may restore
containers independently after an unclean shutdown.

After exhausting retries, inspect the journal and current health endpoints.
Correct the underlying issue, then run `systemctl reset-failed prep-sheet-nuc`
and `systemctl start prep-sheet-nuc` if the unit failed. Avoid restarting
a healthy unit because its stop action stops the running containers.

## Deployment switches

Use the **repository** Actions variable `DEPLOY_TARGET`. Unset or `lightsail`
keeps the existing SSH workflow. `paused` skips both destinations. `nuc` lets
successful pushes to master advertise their tested GHCR digest as a job name.
Manual workflows never advertise a NUC release. Changing the variable cannot
cancel queued work or revoke an already published job. Disable local updates
first when changing destinations. Older workflow revisions can ignore the switch.

The timer runs ten minutes after each poll, plus jitter. It uses up to four
unauthenticated GitHub API reads per poll, shared with other users of the IP.
It checks the current head, latest matching push to ci.yml, successful attempt
and successful NUC job, then rechecks head. A missing or skipped job does
nothing. API errors fail the poll. A release already admitted can finish.
GitHub success means published. Verify deployment separately in the journal.

## Prepare without starting production

Use a reviewed Linux checkout with LF line endings. Run commands from its root
as root on the NUC. Install Docker CE with Compose v2, Ubuntu nginx with realip,
host cloudflared, chrony, Python 3, curl, util-linux, diffutils and CA certificates.
Disable Ubuntu's default nginx site and check for other public listeners.
Keep inbound public ports closed. Only trusted local processes may reach
loopback. Keep Docker membership restricted to administrators.

```sh
set -eu
umask 077
c=/etc/prep-sheet
app=/opt/prep-sheet
site=/etc/nginx/conf.d/prep-sheet.conf
install -d -m 700 "$c" /etc/nginx/private /var/backups/prep-sheet
install -d -m 755 "$app/deploy" /etc/nginx/snippets
install -m 644 deploy/compose.yml "$app/deploy/compose.yml"
install -m 755 deploy/release.sh /usr/local/sbin/prep-sheet-release
install -m 755 deploy/nuc-update.py /usr/local/sbin/prep-sheet-update
install -m 644 deploy/systemd/prep-sheet-nuc.service deploy/systemd/prep-sheet-update.* /etc/systemd/system/
systemctl daemon-reload
sed 's/PUBLIC_HOST/kitchenbinder.app/g' deploy/nginx-proxy.conf > /etc/nginx/snippets/prep-sheet-proxy.conf
python3 deploy/render-nuc.py serving > "$c/nginx-serving.conf"
python3 deploy/render-nuc.py maintenance > "$c/nginx-maintenance.conf"
install -m 644 "$c/nginx-maintenance.conf" "$site"
nginx -t && systemctl reload nginx
```

Provision these root-only files (0600) through a secure local channel.
Never source dotenv files, print expanded Compose config or put secrets in Git.

- `runtime.env` under /etc/prep-sheet follows [the existing template](../deploy/lightsail.env.example).
  Use the exact currently serving GHCR digest as the single unquoted
  PREP_SHEET_IMAGE entry. Preserve the restricted runtime login and media settings.
- `capacity.env` in the same directory must be nonempty. Start with
  DATABASE_POOL_MAX=5, WEB_MEMORY_LIMIT=1536m, WORKER_MEMORY_LIMIT=768m
  on separate lines. Leave monitoring off initially. Watch available RAM,
  Docker OOM events, disk space and Neon connections.
- `migrate.env` and `backup.env` each need a raw Docker env-file DATABASE_URL
  for their respective [restricted roles](lightsail-neon.md) with verified TLS.
  Keep off-host backups, retention and restore drills independent of releases.
- `/etc/nginx/private/prep-sheet-proxy-secret.conf` contains
  `proxy_set_header X-Prep-Sheet-Proxy-Secret "VALUE_FROM_SECRET_MANAGER";`
  matching WEB_PROXY_SECRET. Keep it separate from all public config.

Stage the exact running image and its reviewed Compose file. Substitute the
full digest and commit from that release. The check pulls, verifies the revision
and compares Compose without running containers or database commands.

```sh
digest=sha256:REPLACE_WITH_64_HEX
revision=REPLACE_WITH_40_HEX
docker pull "ghcr.io/danielsayer/kitchenbinder@$digest"
DEPLOY_TARGET=nuc /usr/local/sbin/prep-sheet-release check "$digest" "$revision" anonymous
```

Configure host cloudflared to route only kitchenbinder.app to
`http://127.0.0.1:8080`, retaining that Host, with a 404 catch-all.
Keep the tunnel credential root-only. Enforce HTTPS at Cloudflare, bypass
caching for the application, preserve Cloudflare's own CF-Connecting-IP
and avoid Workers that rewrite it. Leave public DNS unchanged until cutover.
The origin trusts only loopback and strips forwarded identities. Do not
expose 3001 or 8080. Rehearse against isolated data with integrations disabled.

## Cut over once

1. Freeze merges and manual deploys. Set the repository target to `paused`.
   Wait for outstanding workflows and releases to finish. Confirm the staged
   digest still matches production. Record the previous DNS and proxy settings.
2. Put Lightsail into maintenance. Disable its app boot unit and any automatic
   restarts, drain and stop its Compose project including monitoring, and
   verify no worker or writer remains. Allow the full 200-second worker grace.
   Take and verify a stopped-writer backup. Keep the old host stopped.
3. Start the same digest on the NUC. No migration is needed for this handover.
   Use the shell variables above. Confirm healthy containers and local HTTP 200.

```sh
touch "$c/nuc-active"
systemctl enable --now prep-sheet-nuc.service
install -m 644 "$c/nginx-serving.conf" "$site"
nginx -t && systemctl reload nginx
curl -fsS -H 'Host: kitchenbinder.app' -H 'CF-Connecting-IP: 192.0.2.1' http://127.0.0.1:8080/health/ready
```

4. Activate the tunnel DNS route. Check public HTTPS readiness, sign-in,
   recipe reads, photos, one controlled import, worker heartbeat and webhook
   delivery. Check the actual origin and ensure Lightsail stays stopped.
5. Set the repository target to `nuc`. On the next reviewed master push, wait
   for successful checks and the NUC digest job. Run the first update manually
   through systemd before enabling polling.

```sh
/usr/local/sbin/prep-sheet-update check
touch "$c/nuc-enabled"
systemctl start prep-sheet-update.service
journalctl -u prep-sheet-update.service -n 40
curl -fsS https://kitchenbinder.app/health/ready
systemctl enable --now prep-sheet-update.timer
```

## Recover or switch back

Disable the timer, remove `nuc-enabled` and wait for any running update to
finish. Set the repository target to `paused`. Check the journal and the
root-only release record under /etc/prep-sheet/releases. The host lock,
4 GiB free-space check, image label and exact Compose comparison precede
maintenance. For a changed Compose contract, review privileges and mounts,
save the old file separately, install the approved file locally and rerun
check. Keep the previous image compatible with it or plan a manual outage.

The helper records `nuc-pending`, drains both services, takes a checked dump,
migrates, verifies, refreshes grants and starts both containers. It requires
local nginx readiness. Check external availability independently. A failed
release attempts recovery only after the old image verifies the schema.
A pending marker blocks automatic retries and app unit startup. Docker's
restart policy can still restart running containers, so explicitly stop
the project before transferring ownership. Inspect actual state after a crash.
Clear the marker only after verifying recovery or planning a compatible repair.

For manual rollback, enter maintenance using the installation command above,
stop the NUC unit and explicitly stop the project. Select a completed record
and verify the old image against the current schema before restoring files.

```sh
record="$c/releases/REPLACE_WITH_RELEASE_DIRECTORY"
systemctl stop prep-sheet-nuc.service
docker compose --project-name deploy --env-file "$c/runtime.env" --env-file "$c/capacity.env" -f "$app/deploy/compose.yml" --profile monitoring stop
docker run --rm --memory 192m --env-file "$c/migrate.env" "$(cat "$record/previous-image")" node packages/db/scripts/migrate.mjs --verify
```

If verification fails, stay in maintenance and repair forward. Never rewind
Neon automatically. On success restore the record's runtime.env (0600) and
compose-before.yml as deploy/compose.yml (0644), accounting for any subsequent
secret rotation or separately saved contract. Clear any reviewed pending marker,
restart the NUC unit and repeat local and public checks. Keep updates disabled
until a corrected release exists.

To return to Lightsail instead, disable the NUC boot unit, remove `nuc-active`,
verify all NUC containers are stopped and verify the Lightsail image against
the current schema. Start only Lightsail, restore its serving configuration and
DNS, verify public health, then restore the Lightsail repository target.
Never rely on switching DNS alone to stop the worker.
