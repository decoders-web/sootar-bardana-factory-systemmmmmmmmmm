# Login Fix Applied

This build includes a stable Netlify + Neon demo login patch.

## Login
Username: admin
Password: admin
PIN: 1234 or blank

## What changed
- `/api/auth/login` now uses raw SQL lookup for the `User` table so manually seeded Neon rows work reliably.
- If `admin/admin` is submitted and the admin row is missing or changed, the backend automatically restores it in the Neon database connected to Netlify.
- Admin profile/permissions are auto-created if missing.
- `/api/auth/status` now returns `adminExists` and `adminPasswordIsAdmin` for quick checking.

## Deploy
Upload these root files/folders to GitHub:
- backend
- frontend
- netlify
- netlify.toml
- package.json
- package-lock.json if present

Netlify settings:
- Build command: npm run build
- Publish directory: frontend/dist
- Functions directory: netlify/functions
- Base directory: blank

Environment variables:
DATABASE_URL=your Neon URL
NODE_VERSION=20

Then redeploy without cache.
