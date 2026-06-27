# FINAL A-to-Z Stability Patch

This package focuses on the current critical blockers found in the live demo:

1. Inventory save validation strengthened.
2. Inventory custom category is supported through typed text.
3. Bag-wise inventory quantity is calculated from Actual Bag Weights.
4. Purchase Rate is clearly treated as Rate per Kg / Unit, not per bag.
5. Purchase flow accepts bag-wise weights only as the source of quantity.
6. Purchase payload now also sends `purchaseItems` fallback so the backend does not lose item rows.
7. Backend purchase API now accepts both `items` and `purchaseItems`.
8. POS item loading now supports both `{ items: [...] }` and direct array responses.
9. POS item loading has fallback to `/api/inventory` if POS API returns empty.
10. Inventory list hides corrupted empty test rows like `Unnamed Item` with zero stock/rate.
11. Frontend production build was tested with `npx vite build` successfully.

## Deployment

Upload the ROOT CONTENTS of this folder to GitHub. Do not upload the outer folder itself.

Netlify build settings:

- Base directory: blank
- Build command: `npm run build`
- Publish directory: `frontend/dist`
- Functions directory: `netlify/functions`

Environment variables:

- `DATABASE_URL` = Neon connection string
- `NODE_VERSION` = 20

Redeploy:

- Deploys -> Trigger deploy -> Deploy project without cache

## Test order after deployment

1. Open `/api/health`
2. Login with admin/admin/1234
3. Inventory -> Add New Stock
   - Category: custom e.g. KOJ
   - Variant: P.C Koh
   - Actual Bag Weights: 22,22,56
   - Purchase Rate / Kg: 30
   - Save
4. Inventory -> All tab -> item should appear with 100 kg stock.
5. POS -> item should appear/search.
6. Purchase -> create invoice with same bag-wise weights.
7. Purchase should update Inventory stock and Supplier Payable.

Important: Old corrupted test records already stored in Neon may still exist until deleted/cleaned. New records should save and show correctly.

## Optional cleanup for old bad test records

If old rows like `Unnamed Item` / `0 kg` are visible from earlier failed tests, open this once after deployment:

POST `/api/debug/cleanup-bad-records`

This archives empty corrupted inventory rows. It does not delete valid stock.
