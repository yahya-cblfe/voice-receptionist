# Putting the server online (VPS + HTTPS)

> Do this only when you're ready for real calls, and after the go-live checklist
> (`legal/04-checklist-puesta-en-marcha.md`). It needs a server you rent (~€5/month) and a domain.
> Nothing here was run for you.

Commands with `sudo` run as administrator on **the server** (not your laptop). They're needed to install
system software and services. Read each one before pasting it.

## 1. Rent a small server
Any Ubuntu 24.04+ VPS with 1 vCPU and 1–2 GB RAM is plenty (e.g. Hetzner CX22, in the EU for GDPR).
Then connect from your laptop:
```bash
ssh root@YOUR_SERVER_IP
```
`ssh` opens a terminal on the remote server.

## 2. Install Node and create a user for the app
```bash
sudo apt update && sudo apt install -y curl caddy
```
Updates the package list and installs `curl` and **Caddy** (web server with automatic HTTPS).
If `caddy` is not found, follow https://caddyserver.com/docs/install#debian-ubuntu-raspbian first.

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt install -y nodejs && node -v
```
Installs Node (v23.6 or newer is required; check the printed version). Use the newest even version NodeSource offers.

```bash
sudo useradd --system --home /opt/ai-receptionist --shell /usr/sbin/nologin receptionist
```
Creates a user with no login that only runs this app (if it's ever compromised, it can't do much).

## 3. Copy the project
From **your laptop** (in the folder that contains `ai-receptionist/`):
```bash
rsync -av --exclude data --exclude out --exclude .env ai-receptionist/ root@YOUR_SERVER_IP:/opt/ai-receptionist/
```
`rsync` copies the folder to the server, skipping local data and secrets.

Then on the server:
```bash
cd /opt/ai-receptionist && sudo mkdir -p data && sudo cp .env.example .env && sudo nano .env
```
Creates the data folder and opens `.env` in the `nano` editor. Set `RECEPTIONIST_MODE=live`, `WEBHOOK_SECRET`,
`DASHBOARD_SECRET` (make each with `openssl rand -hex 24`), Google and Twilio values. Save with Ctrl+O, Enter, then exit with Ctrl+X.

```bash
sudo chown -R receptionist:receptionist /opt/ai-receptionist && sudo chmod 600 /opt/ai-receptionist/.env
```
Makes the app user own the files, and only that user can read `.env`.

## 4. Run it as a service
```bash
sudo cp deploy/receptionist.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now receptionist
```
Installs the service, starts it now and on every reboot. Check `ExecStart` has the right node path (`which node`).

```bash
sudo systemctl status receptionist
```
Shows whether it's running. Logs: `sudo journalctl -u receptionist -f` (Ctrl+C to stop watching).

## 5. HTTPS with Caddy
Point your domain's DNS **A record** at the server IP, edit the domain in `deploy/Caddyfile`, then:
```bash
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile && sudo mkdir -p /var/log/caddy && sudo systemctl reload caddy
```
Caddy gets a certificate automatically. Test from your laptop: `curl https://ia.tudominio.com/health`.

## 6. Daily jobs (cron)
```bash
sudo crontab -u receptionist -e
```
Opens the app user's scheduled tasks. Add (server time zone: check with `timedatectl`; set it with
`sudo timedatectl set-timezone Europe/Madrid`):
```
15 3 * * * cd /opt/ai-receptionist && node scripts/purge.ts >> data/cron.log 2>&1
0 8 * * *  cd /opt/ai-receptionist && node scripts/daily-digest.ts >> data/cron.log 2>&1
0 18 * * * cd /opt/ai-receptionist && node scripts/reminders.ts >> data/cron.log 2>&1
0 9 1 * *  cd /opt/ai-receptionist && node scripts/monthly-report.ts >> data/cron.log 2>&1
```
(purge old data at 03:15, owner digest at 08:00, customer reminders at 18:00, monthly report on the 1st at 09:00). If cron can't find `node`, use its full path.

## 7. Updating later
Copy the folder again with the same `rsync` command, then `sudo systemctl restart receptionist`.
Run `npm test` on your laptop before every update.

## 8. Back-ups
`data/` holds call logs and messages (and bookings in mock mode). Personal data: if you back it up, encrypt it and keep it in the EU.
