# Iqbal Jutt Trader — Final Netlify + Neon Deploy Guide

## 1) GitHub upload
Upload the **root contents** of this folder to GitHub. GitHub root should show:

```txt
backend/
frontend/
netlify/
netlify.toml
package.json
NETLIFY_NEON_FINAL_DEPLOY_GUIDE.md
```

Do not upload:

```txt
node_modules/
frontend/dist/
.env
*.db
```

## 2) Neon setup
Create a Neon PostgreSQL project and copy the connection string with the actual password visible.
Use this format in Netlify:

```env
DATABASE_URL=postgresql://neondb_owner:YOUR_PASSWORD@YOUR_HOST/neondb?sslmode=require
NODE_VERSION=20
```

No spaces around `=`.

## 3) Netlify settings
Create a new Netlify site from the GitHub repo.

```txt
Base directory: blank
Build command: npm run build
Publish directory: frontend/dist
Functions directory: netlify/functions
```

Add environment variables:

```txt
DATABASE_URL = Neon connection string
NODE_VERSION = 20
```

Then run:

```txt
Deploys → Trigger deploy → Deploy project without cache
```

## 4) Test
Open:

```txt
https://YOUR-SITE.netlify.app/api/health
```

Expected response:

```json
{"status":"ok","message":"Yarn POS Backend is running"}
```

Then open the software root link and login:

```txt
Username: admin
Password: admin
PIN: 1234
```

## 5) Important notes
- The build now runs `prisma generate` at root so Netlify Functions do not crash with Prisma client initialization errors.
- The backend auto-creates the required PostgreSQL tables on first `/api/...` request, so build no longer depends on `prisma db push`.
- Backup is now JSON-based for Neon. Use Settings → Download Complete JSON Backup and Restore JSON Backup.
- After public screenshots, reset Neon password and update Netlify `DATABASE_URL` for safety.
