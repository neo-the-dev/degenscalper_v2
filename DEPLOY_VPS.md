# DegenScalper VPS Deployment

## Important

This project is a **Vite frontend**.

That means:

- The **VPS hosts the web app UI**
- **Supabase hosts the backend logic**, including the edge functions and 24/7 bot execution
- You do **not** need to run a long-lived Node process for the trading bot on the VPS

The safest production setup is:

- Host the frontend as static files with **Nginx**
- Use a **subdomain** such as `scalper.yourdomain.com`
- Keep all sensitive bot/backend secrets inside **Supabase project secrets**, not on the VPS

## Recommended architecture

- Existing project stays on its current domain/server block
- DegenScalper gets its **own Nginx server block**
- DNS points a new subdomain to the same VPS IP

Example:

- Existing app: `app.yourdomain.com`
- DegenScalper: `scalper.yourdomain.com`

## Required frontend env vars

Create a `.env.production` file before building.

Required:

```env
VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_SUPABASE_ANON_KEY
```

Optional, only if you use those payment features:

```env
VITE_POLYGON_RPC_URL=https://polygon-rpc.com
VITE_CHANGENOW_API_KEY=...
VITE_SOL_WALLET=...
VITE_POLY_WALLET=...
```

## Server steps

The commands below assume Ubuntu/Debian and Nginx.

### 1. Point DNS to the VPS

Create an `A` record:

- Host: `scalper`
- Value: `YOUR_VPS_IP`

Result:

- `scalper.yourdomain.com -> YOUR_VPS_IP`

### 2. SSH into the VPS

```bash
ssh youruser@YOUR_VPS_IP
```

### 3. Install runtime dependencies

If not already installed:

```bash
sudo apt update
sudo apt install -y nginx curl git
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
```

Check versions:

```bash
node -v
npm -v
nginx -v
```

### 4. Create directories

```bash
sudo mkdir -p /opt/degenscalper-src
sudo mkdir -p /var/www/degenscalper/current
sudo chown -R $USER:$USER /opt/degenscalper-src
sudo chown -R $USER:$USER /var/www/degenscalper
```

### 5. Upload or clone the repo

If using git:

```bash
git clone YOUR_REPO_URL /opt/degenscalper-src
cd /opt/degenscalper-src
```

If the repo already exists on your machine, you can also upload it with `rsync` or `scp`.

### 6. Add production env vars

Inside `/opt/degenscalper-src`:

```bash
cat > .env.production <<'EOF'
VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_SUPABASE_ANON_KEY
VITE_POLYGON_RPC_URL=https://polygon-rpc.com
EOF
```

### 7. Install dependencies and build

```bash
cd /opt/degenscalper-src
npm ci
npm run build
```

### 8. Publish the built files

```bash
rsync -a --delete dist/ /var/www/degenscalper/current/
```

## Nginx setup

### 9. Create a new Nginx site

```bash
sudo nano /etc/nginx/sites-available/degenscalper
```

Paste:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name scalper.yourdomain.com;

    root /var/www/degenscalper/current;
    index index.html;

    location / {
        try_files $uri $uri/ /index.html;
    }

    location ~* \.(js|css|png|jpg|jpeg|gif|svg|ico|woff2?)$ {
        expires 7d;
        add_header Cache-Control "public, max-age=604800, immutable";
        try_files $uri =404;
    }

    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
}
```

Enable it:

```bash
sudo ln -s /etc/nginx/sites-available/degenscalper /etc/nginx/sites-enabled/degenscalper
sudo nginx -t
sudo systemctl reload nginx
```

## HTTPS

### 10. Add SSL with Certbot

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d scalper.yourdomain.com
```

Verify renewal:

```bash
systemctl status certbot.timer
```

## Firewall

### 11. Only expose what you need

```bash
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw enable
sudo ufw status
```

## Why this runs 24/7

The **UI** is always up because Nginx serves static files.

The **bot** runs 24/7 because the actual live polling/trading logic is in your **Supabase edge functions**, not in the VPS-hosted frontend.

So:

- If you close your browser, the bot can still run
- If the VPS only serves the frontend and Supabase stays healthy, the backend bot still runs
- The VPS is mainly for hosting the dashboard/domain

## Updating the deployment

When you push new frontend changes:

```bash
cd /opt/degenscalper-src
git pull
npm ci
npm run build
rsync -a --delete dist/ /var/www/degenscalper/current/
sudo nginx -t
sudo systemctl reload nginx
```

## Recommended security notes

- Do **not** put `SUPABASE_SERVICE_ROLE_KEY` on the VPS for frontend hosting
- Do **not** put Polymarket builder secrets on the VPS unless you are intentionally running backend services there
- Keep the sensitive backend secrets in **Supabase project secrets**
- Use a **subdomain**, not a subpath, unless you intentionally reconfigure Vite for a non-root base path

## If you want to host under a path instead

Example:

- `yourdomain.com/scalper/`

That is possible, but it is **not the recommended route** for this repo as-is.

You would need:

- a Vite `base` config such as `base: '/scalper/'`
- Nginx path routing for `/scalper/`
- careful testing of all asset and SPA routes

For this project, a **subdomain is simpler and safer**:

- `scalper.yourdomain.com`

