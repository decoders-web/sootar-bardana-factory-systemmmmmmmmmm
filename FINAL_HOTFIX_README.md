# Final Hotfix Notes - Inventory / Purchase Save Flow

This build focuses on the business-critical demo flow:

1. Login: admin / admin / 1234
2. Inventory add/edit/delete with custom category and bag-wise stock.
3. Purchase invoice with supplier + one or more items.
4. Actual Bag Weights are the source of truth. Example: 22,22,56
5. Purchase Rate is per kg/unit, not per bag. Per-bag amount = bag weight × purchase rate.
6. Sale rate is only a default selling price. Final sale rate can be adjusted on POS.
7. Inventory after purchase automatically updates total bags, total weight, purchase rate, stock value, and potential profit.
8. POS will show items after inventory/purchase stock exists.

Netlify settings:
- Base directory: blank
- Build command: npm run build
- Publish directory: frontend/dist
- Functions directory: netlify/functions

Environment variables:
- DATABASE_URL=your Neon connection string
- NODE_VERSION=20

After upload to GitHub, redeploy from Netlify using:
Deploys -> Trigger deploy -> Deploy project without cache

Debug URL:
/api/debug/db-status

