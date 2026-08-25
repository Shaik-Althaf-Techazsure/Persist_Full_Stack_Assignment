# Deploying to a Hostinger VPS

A start-to-finish runbook for a single Ubuntu VPS serving both the API and the web app
behind nginx with TLS.

- [Which database](#which-database)
- [What runs where](#what-runs-where)
- [Prerequisites](#prerequisites)
- [Deploy](#deploy)
- [nginx and TLS](#nginx-and-tls)
- [Serving under a subpath](#serving-under-a-subpath)
- [Verify](#verify)
- [Updating](#updating)
- [Backups](#backups)
- [Troubleshooting](#troubleshooting)
- [Alternative: running without Docker](#alternative-running-without-docker)

---

## Which database

**Use PostgreSQL.** You asked about MySQL or PostgreSQL — this is not a preference, it is what
the schema is built on. Concretely, the code depends on:

| Feature | Uses | MySQL equivalent |
|---|---|---|
| `RETURNING` | 10 queries | None. Each becomes a second round trip inside the transaction. |
| Partial index (`WHERE revoked_at IS NULL`) | 1 | None. |
| Expression index (`lower(email)`) | 3 | Functional indexes exist in 8.0.13+. |
| `CREATE TYPE … AS ENUM` | 2 | Inline `ENUM(...)` columns, not shared types. |
| `gen_random_uuid()`, native `uuid` | throughout | `CHAR(36)` plus application-side generation. |
| `inet` column type | 1 | `VARBINARY(16)` plus manual conversion. |
| `pg_advisory_lock` (migration safety) | 1 | `GET_LOCK()`. |
| `FOR UPDATE SKIP LOCKED` | 1 | Available in MySQL 8.0+. |
| `ON CONFLICT DO NOTHING`, `ILIKE`, `timestamptz` | several | `INSERT IGNORE`, `LIKE`, `TIMESTAMP`. |

The one that matters most is `RETURNING`. This single statement is the concurrency guarantee
behind refresh-token rotation:

```sql
UPDATE refresh_tokens SET revoked_at = now()
 WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()
 RETURNING id, user_id, family_id;
```

Two simultaneous refreshes race on that one row and exactly one wins; the loser sees zero rows and
is correctly treated as a token replay. On MySQL you would have to split it into `SELECT … FOR
UPDATE` followed by `UPDATE`, which is achievable but is a different construction with a wider
window to get wrong — and it is a security control, so getting it wrong is expensive.

A MySQL port is perfectly possible: roughly a day's work across the two repository files and the
migration, plus re-verifying the concurrency tests. It buys nothing here, because PostgreSQL
installs on a Hostinger VPS exactly as easily as MySQL, and the Docker setup below means you never
install it by hand at all.

**If you already run MySQL on that VPS for other sites, keep it.** Run PostgreSQL alongside it in
the container this repo provides — the two do not conflict, and Postgres is not published to the
network.

---

## What runs where

```
                         Internet
                            │  :443 TLS
                    ┌───────▼────────┐
                    │  nginx (host)  │
                    └───┬────────┬───┘
             /api/*     │        │     /*
                    ┌───▼───┐ ┌──▼────┐
                    │  API  │ │  Web  │      Docker, bound to 127.0.0.1
                    │ :4400 │ │ :3000 │
                    └───┬───┘ └───────┘
                        │
                ┌───────▼────────┐
                │   PostgreSQL   │           Docker, no published port
                └────────────────┘
```

Three deliberate choices:

- **nginx runs on the host, not in a container.** Your VPS almost certainly already has nginx
  holding certificates for other sites. Keeping it there means one place manages TLS renewal.
- **nginx routes `/api/*` straight to the API.** Next.js is kept out of the upload path entirely —
  proxying a 200 MB upload through two Node processes doubles the work for nothing. Cookies stay
  first-party because both routes are served from one domain.
- **Nothing but nginx is reachable from the internet.** The API and web bind to `127.0.0.1`, and
  PostgreSQL publishes no port at all.

---

## Prerequisites

Ubuntu 22.04 or 24.04, a domain pointed at the VPS, and root or sudo.

```bash
# Docker (official convenience script)
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker "$USER"   # log out and back in for this to take effect

# nginx and certbot
sudo apt update
sudo apt install -y nginx certbot python3-certbot-nginx git
```

Point an `A` record for your domain at the VPS's IP address before requesting a certificate —
certbot verifies over HTTP and will fail if DNS has not propagated.

### Check for port conflicts first

On a VPS already running other sites, the defaults may be taken:

```bash
ss -ltn | grep -E ':(3000|4400)\b'
```

Anything listed means that port is in use. Set `WEB_PORT` and/or `API_PORT` in `.env` to something
free, and change the matching `proxy_pass` ports in your nginx config to agree. A container that
cannot bind its port simply fails to start, so this is worth two seconds up front.

---

## Deploy

```bash
sudo mkdir -p /srv && cd /srv
sudo chown "$USER":"$USER" /srv

git clone https://github.com/Shaik-Althaf-Techazsure/Persist_Full_Stack_Assignment.git persist-full-stack
cd persist-full-stack

cp .env.production.example .env
```

Now edit `.env`. Four values must change before the stack will start — the app refuses to boot
with placeholders rather than running in a half-configured state:

```bash
# Generate the secrets
openssl rand -base64 48    # -> JWT_SECRET
openssl rand -hex 32       # -> POSTGRES_PASSWORD

nano .env
```

| Variable | Set it to |
|---|---|
| `PUBLIC_WEB_ORIGIN` | `https://files.yourdomain.com` — **share links are built from this** |
| `CORS_ORIGINS` | the same origin |
| `JWT_SECRET` | the 48-byte value you just generated |
| `POSTGRES_PASSWORD` | the hex value you just generated |

Then bring it up:

```bash
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps
```

The API applies its own database migrations at boot, guarded by an advisory lock, so there is no
separate migration step and restarts are safe.

---

## nginx and TLS

```bash
sudo cp deploy/nginx/app.conf /etc/nginx/sites-available/persist-full-stack
sudo sed -i 's/REPLACE_WITH_YOUR_DOMAIN/files.yourdomain.com/g' \
  /etc/nginx/sites-available/persist-full-stack
sudo ln -sf /etc/nginx/sites-available/secure-file-storage /etc/nginx/sites-enabled/

sudo mkdir -p /var/www/certbot
sudo certbot certonly --webroot -w /var/www/certbot -d files.yourdomain.com

sudo nginx -t && sudo systemctl reload nginx
```

`certbot` installs a renewal timer automatically. Confirm it with `systemctl list-timers | grep
certbot`.

### The one line people get wrong

```nginx
client_max_body_size 210m;
proxy_request_buffering off;
```

Both are already in `deploy/nginx/app.conf`, and both matter:

- nginx's default body limit is **1 MB**. Leave it and every upload over that size dies with an
  nginx 413 before it reaches the application — and the user sees an nginx error page instead of
  the API's JSON error. The value must exceed `MAX_FILE_SIZE_BYTES`; **if you raise one, raise the
  other.**
- Without `proxy_request_buffering off`, nginx spools the entire upload to disk before forwarding a
  single byte. That writes every upload to disk twice and defeats the streaming design.

---

## Serving under a subpath

Use this when the domain already hosts something else at the root — a portfolio,
for example — and the app should live at `https://example.com/liveprojects/my-app`.

Three settings must agree. They are the whole trick, and each failure mode looks unrelated to the
setting that caused it:

| Setting | Where | Symptom if wrong |
|---|---|---|
| nginx `location` prefix | `deploy/nginx/subpath.conf` | 404 on every page |
| `PUBLIC_BASE_PATH` (web build) | `.env`, baked in at build time | Pages load, every CSS/JS asset 404s |
| `PUBLIC_BASE_PATH` (API) | `.env`, read at runtime | **Login appears to work, then the session dies at the first refresh** |

That third one is the one that wastes an afternoon. Cookie `Path` is matched against the URL the
*browser* requested, not the path the API sees after nginx has stripped the prefix — so a refresh
cookie scoped to `/api/v1/auth` is never sent when the browser is actually asking for
`/liveprojects/my-app/api/v1/auth/refresh`. Nothing errors; the cookie is simply absent, and the
user is logged out roughly fifteen minutes after logging in.

### Configure

In `.env`:

```ini
PUBLIC_WEB_ORIGIN=https://example.com/liveprojects/my-app   # includes the path
PUBLIC_BASE_PATH=/liveprojects/my-app                       # no trailing slash
CORS_ORIGINS=https://example.com                            # origin only, never a path
```

`CORS_ORIGINS` is the one people get backwards: an *origin* is scheme + host + port by definition
and never contains a path, because that is exactly what the browser puts in the `Origin` header.

Then rebuild — the prefix is compiled into the web bundle, so a plain restart will not pick it up:

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

### nginx

`deploy/nginx/subpath.conf` holds two `location` blocks. Paste them into the `server{}` block that
**already serves the domain** — do not add a second `server{}` for the same `server_name`, or nginx
will silently ignore one of them.

```bash
# Fill in the placeholder, then paste the two location blocks into the
# server{} block that already serves the domain.
sed -i 's|__BASE_PATH__|/liveprojects/my-app|g' deploy/nginx/subpath.conf
cat deploy/nginx/subpath.conf

sudo nano /etc/nginx/conf.d/your-existing-site.conf   # paste inside server{}
sudo nginx -t && sudo systemctl reload nginx
```

The base path must be identical in three places — the nginx `location` prefix, `PUBLIC_BASE_PATH`
in `.env`, and the compiled web bundle. Changing it later means editing all three and rebuilding
with `--build`.

Note the asymmetry in those blocks, which is deliberate:

```nginx
location /liveprojects/my-app/api/ {
    proxy_pass http://127.0.0.1:4400/api/;   # trailing slash -> prefix is STRIPPED
}

location /liveprojects/my-app {
    proxy_pass http://127.0.0.1:3000;        # no slash -> prefix is KEPT
}
```

The API is mounted at `/api/v1` internally and knows nothing about the prefix, so nginx strips it.
Next.js is *built* with the prefix and expects to receive it, so nginx passes it through. Swapping
those two slashes gives 404s on one half of the app.

TLS is already handled by whatever certificate serves the parent domain — there is nothing extra to
issue.

### Verify

```bash
curl -s https://example.com/liveprojects/my-app/api/v1/health/ready
curl -s -o /dev/null -w '%{http_code}\n' https://example.com/liveprojects/my-app/login
curl -s https://example.com/                       # the existing site, untouched

# The cookie Path must carry the prefix — this is the check worth doing:
curl -s -D - -o /dev/null -X POST https://example.com/liveprojects/my-app/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"your-password"}' | grep -i set-cookie
```

Expect `Path=/liveprojects/my-app` on the access cookie and
`Path=/liveprojects/my-app/api/v1/auth` on the refresh cookie. If either says plain `/api/v1/auth`,
`PUBLIC_BASE_PATH` did not reach the API.

---

## Verify

```bash
# Health, straight through nginx
curl -s https://files.yourdomain.com/api/v1/health/ready
# {"status":"ok","checks":{"database":{"status":"ok"},"storage":{"status":"ok"}}}

# A real round trip: register, upload 150 MB, download, compare checksums
curl -s -c /tmp/c.txt -X POST https://files.yourdomain.com/api/v1/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"a-long-passphrase-here","displayName":"You"}'

head -c 157286400 /dev/urandom > /tmp/big.zip
curl -s -b /tmp/c.txt -o /tmp/up.json -X POST https://files.yourdomain.com/api/v1/files \
  -F 'visibility=public' -F 'file=@/tmp/big.zip'

SLUG=$(node -pe 'JSON.parse(require("fs").readFileSync("/tmp/up.json","utf8")).data.shareUrl.split("/s/")[1]')
curl -s -o /tmp/down.bin "https://files.yourdomain.com/api/v1/public/files/$SLUG/download"
sha256sum /tmp/big.zip /tmp/down.bin   # the two hashes must match
```

Then open `https://files.yourdomain.com` in a browser and confirm the share link works in a private
window, where you have no session.

---

## Updating

```bash
cd /srv/persist-full-stack
git pull
docker compose -f docker-compose.prod.yml up -d --build
```

Migrations run automatically on boot. `restart: unless-stopped` brings everything back after a
reboot, and shutdown is graceful — in-flight uploads are allowed to finish, with a 30-second hard
timer so the process always exits.

### Changing the database password

`POSTGRES_PASSWORD` is read **only when Postgres first initialises its data directory**. Editing it
afterwards changes what the API sends, not what the database expects, and the API then fails to
start with `28P01 password authentication failed`.

To rotate it on a running deployment, change the database to match `.env`:

```bash
PW=$(grep '^POSTGRES_PASSWORD=' .env | cut -d= -f2-)
echo "ALTER USER sfs WITH PASSWORD :'pw';" \
  | docker compose -f docker-compose.prod.yml exec -T postgres psql -U sfs -d sfs -v pw="$PW"
docker compose -f docker-compose.prod.yml up -d
```

The SQL is piped in on **stdin**, not passed with `-c`. psql expands `:'var'` only for input it
reads from stdin or a file; a `-c` string is sent to the server verbatim, so the server would see a
literal `:` and reject it. Going through stdin also keeps psql's own quoting, which matters because
a base64 password contains `+`, `/` and `=`.

This works because connections over the container's local socket are trusted; only network
connections — which is what the API uses — require the password.

The alternative, `docker compose down -v`, re-initialises Postgres with the current password but
**destroys the database and every uploaded file** along with it. Only reach for it on a deployment
with nothing worth keeping.

---

## Backups

`deploy/backup.sh` dumps the database and archives the uploads volume:

```bash
./deploy/backup.sh /var/backups/sfs

# Daily at 03:15
crontab -e
15 3 * * * /srv/secure-file-storage/deploy/backup.sh /var/backups/sfs >> /var/log/sfs-backup.log 2>&1
```

Restore commands are at the bottom of that script. Restore the database and the uploads **from the
same timestamp** — a database newer than the uploads leaves rows pointing at files that no longer
exist.

A backup you have never restored is a hypothesis. Test it once on a throwaway VPS.

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `413` on upload, HTML error page | nginx `client_max_body_size` too low | Raise it above `MAX_FILE_SIZE_BYTES`, reload nginx |
| `413` with a JSON body | Working as intended — the file really is over the limit | Raise `MAX_FILE_SIZE_BYTES` *and* `client_max_body_size` |
| Upload stalls, then `504` | nginx proxy timeouts too short | `proxy_read_timeout` / `proxy_send_timeout` (already 30m in the supplied config) |
| Share links point at `localhost:3000` | `PUBLIC_WEB_ORIGIN` still at its default | Fix it in `.env`, `docker compose up -d` |
| Login succeeds, next request is 401 | `COOKIE_SECURE=true` without working HTTPS | Fix TLS. Do not disable the flag |
| `COOKIE_SECURE must be true in production` at boot | Deliberate refusal to start insecurely | Enable HTTPS |
| Rate limits trip for everyone at once | `TRUST_PROXY_HOPS` wrong, so every request looks like it comes from nginx | Set to `1` behind one proxy |
| 403 `CSRF_REJECTED` on every write | `CORS_ORIGINS` does not exactly match the browser's origin | Match scheme, host and port exactly |
| `TypeError: Invalid URL` at boot | A `DATABASE_URL` password containing `/`, `+`, `@` or `#` | Use the discrete `DATABASE_HOST`/`USER`/`PASSWORD`/`NAME` variables, or percent-encode the password |
| `28P01 password authentication failed` | `POSTGRES_PASSWORD` changed in `.env` after the volume was created | See "Changing the database password" below |
| Pages load but every asset 404s | Web built without `PUBLIC_BASE_PATH` | Rebuild with `--build`; the prefix is compiled in |
| Login works, session dies ~15 min later | `PUBLIC_BASE_PATH` missing on the API, so cookie `Path` never matches | Set it and restart; check `Set-Cookie` |
| 404 on every page under the subpath | nginx `location` prefix disagrees with `PUBLIC_BASE_PATH` | Make them identical |
| `EACCES` on `npm install` | Building on a non-exec filesystem | Build on a normal ext4 path |

Logs:

```bash
docker compose -f docker-compose.prod.yml logs -f api
docker compose -f docker-compose.prod.yml logs -f web
sudo tail -f /var/log/nginx/error.log
```

Every API log line and every error response carries the same `requestId`, so a user-reported error
can be traced to its exact log entry.

---

## Alternative: running without Docker

If you would rather run Node directly under systemd:

```bash
# Node 22 and PostgreSQL from the distro
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs postgresql

sudo -u postgres createuser sfs --pwprompt
sudo -u postgres createdb sfs --owner=sfs

cd /srv/persist-full-stack
npm ci
npm run build

cp .env.production.example .env && nano .env
# DATABASE_URL=postgres://sfs:PASSWORD@localhost:5432/sfs

npm run migrate
```

Then install the two unit files:

```bash
sudo cp deploy/systemd/*.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now sfs-api sfs-web
sudo systemctl status sfs-api sfs-web
```

The nginx configuration is identical either way — it proxies to `127.0.0.1:4400` and
`127.0.0.1:3000` regardless of what is listening there.
