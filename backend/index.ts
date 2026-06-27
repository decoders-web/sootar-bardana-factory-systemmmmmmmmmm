import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { PrismaClient } from '@prisma/client';
import committeeRoutes from './committeeRoutes';
import posRoutes from './posRoutes';

const app = express();
export { app };
const prisma = new PrismaClient();
const PORT = process.env.PORT || 5000;

const isPostgres = String(process.env.DATABASE_URL || '').startsWith('postgres');
const sqlCompat = (query: string) => {
  if (!isPostgres) return query;
  let converted = query
    .replace(/INTEGER PRIMARY KEY AUTOINCREMENT/gi, 'SERIAL PRIMARY KEY')
    .replace(/\bDATETIME\b/gi, 'TIMESTAMP')
    .replace(/\bREAL\b/gi, 'DOUBLE PRECISION')
    .replace(/CURRENT_TIMESTAMP/gi, 'CURRENT_TIMESTAMP');
  let i = 0;
  converted = converted.replace(/\?/g, () => `$${++i}`);
  return converted;
};
const originalQueryRawUnsafe = prisma.$queryRawUnsafe.bind(prisma);
const originalExecuteRawUnsafe = prisma.$executeRawUnsafe.bind(prisma);
(prisma as any).$queryRawUnsafe = (query: string, ...params: any[]) => originalQueryRawUnsafe(sqlCompat(query), ...params);
(prisma as any).$executeRawUnsafe = (query: string, ...params: any[]) => originalExecuteRawUnsafe(sqlCompat(query), ...params);


const normalizeText = (value: any) =>
  String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const compactText = (value: any) => normalizeText(value).replace(/\s+/g, '');

const inventorySearchText = (item: any) => normalizeText([
  item.variant,
  item.category,
  item.lotNumber,
  item.millName,
  item.yarnCount,
  item.color,
  item.unit,
  item.sellingPrice,
  item.purchaseRate,
  item.supplierName,
  item.lastPurchaseId,
  item.notes,
].filter(Boolean).join(' '));

const parseBagWeights = (raw: any): number[] => {
  if (Array.isArray(raw)) return raw.map(Number).filter(n => Number.isFinite(n) && n > 0);
  const text = String(raw || '').trim();
  if (!text) return [];
  return text
    .replace(/[\n\t]+/g, ',')
    .split(/[,، ]+/)
    .map(v => Number(v.trim()))
    .filter(n => Number.isFinite(n) && n > 0);
};

const itemQuantityFromBags = (item: any) => {
  const weights = parseBagWeights(item.bagWeights || item.bagWeightsText || item.actualBagWeights);
  if (weights.length > 0) return weights.reduce((a, b) => a + b, 0);
  return (parseFloat(item.bags || 0) * parseFloat(item.weightPerBag || item.weightPerUnit || 0)) || parseFloat(item.quantity || 0) || 0;
};

const inventoryItemMatches = (item: any, rawSearch: string) => {
  const query = normalizeText(rawSearch);
  if (!query) return true;
  const haystack = inventorySearchText(item);
  if (haystack.includes(query) || compactText(haystack).includes(compactText(query))) return true;
  const parts = query.split(' ').filter(Boolean);
  return parts.length > 0 && parts.every(part => haystack.includes(part));
};


const toJson = (value: any) => {
  try { return JSON.stringify(value ?? []); } catch { return '[]'; }
};

const buildBagPriceBreakdown = (weights: number[], rate: any) => {
  const r = Number(rate || 0);
  return weights.map((weight, index) => ({
    bagNo: index + 1,
    weight,
    rate: r,
    amount: Number((weight * r).toFixed(2))
  }));
};

const calcBagSummary = (rawWeights: any, fallbackQty: any, rate: any, saleRate?: any) => {
  const weights = parseBagWeights(rawWeights);
  const quantity = weights.length ? weights.reduce((a, b) => a + b, 0) : (Number(fallbackQty || 0) || 0);
  const purchaseRate = Number(rate || 0) || 0;
  const sellingRate = Number(saleRate || 0) || 0;
  return {
    weights,
    quantity,
    totalBags: weights.length,
    bagWeightsJson: weights.length ? JSON.stringify(weights) : null,
    bagPriceBreakdownJson: weights.length ? JSON.stringify(buildBagPriceBreakdown(weights, purchaseRate)) : null,
    stockValue: Number((quantity * purchaseRate).toFixed(2)),
    potentialProfit: Number((quantity * Math.max(0, sellingRate - purchaseRate)).toFixed(2))
  };
};

let coreSchemaPromise: Promise<void> | null = null;
async function ensureCoreTables() {
  if (coreSchemaPromise) return coreSchemaPromise;
  coreSchemaPromise = (async () => {
    if (!isPostgres) return;
    const stmts = [
      `CREATE TABLE IF NOT EXISTS "User" ("id" SERIAL PRIMARY KEY, "username" TEXT NOT NULL UNIQUE, "password" TEXT NOT NULL, "role" TEXT NOT NULL DEFAULT 'CASHIER', "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
      `CREATE TABLE IF NOT EXISTS "InventoryItem" ("id" SERIAL PRIMARY KEY, "category" TEXT NOT NULL, "variant" TEXT NOT NULL, "yarnCount" TEXT, "millName" TEXT, "lotNumber" TEXT, "color" TEXT, "weightPerUnit" DOUBLE PRECISION, "reorderLevel" DOUBLE PRECISION NOT NULL DEFAULT 10, "notes" TEXT, "quantity" DOUBLE PRECISION NOT NULL DEFAULT 0, "unit" TEXT NOT NULL DEFAULT 'kg', "status" TEXT NOT NULL DEFAULT 'ACTIVE', "purchaseRate" DOUBLE PRECISION NOT NULL DEFAULT 0, "sellingMargin" DOUBLE PRECISION NOT NULL DEFAULT 0, "sellingPrice" DOUBLE PRECISION NOT NULL DEFAULT 0, "lastPurchaseId" TEXT, "lastPurchaseDate" TIMESTAMP, "supplierName" TEXT, "totalPurchaseQuantity" DOUBLE PRECISION NOT NULL DEFAULT 0, "totalSoldQuantity" DOUBLE PRECISION NOT NULL DEFAULT 0, "totalBags" INTEGER NOT NULL DEFAULT 0, "bagWeights" TEXT, "bagPriceBreakdown" TEXT, "stockValue" DOUBLE PRECISION NOT NULL DEFAULT 0, "potentialProfit" DOUBLE PRECISION NOT NULL DEFAULT 0, "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
      `CREATE TABLE IF NOT EXISTS "Party" ("id" SERIAL PRIMARY KEY, "name" TEXT NOT NULL, "type" TEXT NOT NULL, "phone" TEXT, "shopName" TEXT, "cnic" TEXT, "ntn" TEXT, "city" TEXT, "address" TEXT, "profileImage" TEXT, "creditLimit" DOUBLE PRECISION NOT NULL DEFAULT 0, "openingBalance" DOUBLE PRECISION NOT NULL DEFAULT 0, "status" TEXT NOT NULL DEFAULT 'ACTIVE', "outstanding" DOUBLE PRECISION NOT NULL DEFAULT 0, "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
      `CREATE TABLE IF NOT EXISTS "Transaction" ("id" SERIAL PRIMARY KEY, "partyId" INTEGER NOT NULL, "type" TEXT NOT NULL, "amount" DOUBLE PRECISION NOT NULL, "description" TEXT, "invoiceId" TEXT UNIQUE, "discount" DOUBLE PRECISION DEFAULT 0, "freight" DOUBLE PRECISION DEFAULT 0, "amountPaid" DOUBLE PRECISION DEFAULT 0, "date" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, "paymentMethod" TEXT, "referenceNumber" TEXT, "proofImage" TEXT, "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
      `CREATE TABLE IF NOT EXISTS "TransactionItem" ("id" SERIAL PRIMARY KEY, "transactionId" INTEGER NOT NULL, "inventoryItemId" INTEGER NOT NULL, "bags" DOUBLE PRECISION, "weightPerUnit" DOUBLE PRECISION, "unit" TEXT, "note" TEXT, "bagWeights" TEXT, "bagPriceBreakdown" TEXT, "quantity" DOUBLE PRECISION NOT NULL, "rate" DOUBLE PRECISION NOT NULL, "total" DOUBLE PRECISION NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS "Purchase" ("id" SERIAL PRIMARY KEY, "purchaseId" TEXT UNIQUE, "billNumber" TEXT, "partyId" INTEGER NOT NULL, "purchaseDate" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, "status" TEXT NOT NULL DEFAULT 'RECEIVED', "truckNumber" TEXT, "driverPhone" TEXT, "totalAmount" DOUBLE PRECISION NOT NULL DEFAULT 0, "amountPaid" DOUBLE PRECISION NOT NULL DEFAULT 0, "balanceDue" DOUBLE PRECISION NOT NULL DEFAULT 0, "notes" TEXT, "paymentMethod" TEXT, "paymentStatus" TEXT, "discountType" TEXT, "totalDiscount" DOUBLE PRECISION NOT NULL DEFAULT 0, "billImage" TEXT, "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
      `CREATE TABLE IF NOT EXISTS "PurchaseItem" ("id" SERIAL PRIMARY KEY, "purchaseId" INTEGER NOT NULL, "inventoryItemId" INTEGER NOT NULL, "bags" DOUBLE PRECISION, "weightPerUnit" DOUBLE PRECISION, "unit" TEXT, "note" TEXT, "bagWeights" TEXT, "bagPriceBreakdown" TEXT, "quantity" DOUBLE PRECISION NOT NULL, "rate" DOUBLE PRECISION NOT NULL, "total" DOUBLE PRECISION NOT NULL, "itemDiscount" DOUBLE PRECISION NOT NULL DEFAULT 0, "expectedProfit" DOUBLE PRECISION NOT NULL DEFAULT 0)`,
      `CREATE TABLE IF NOT EXISTS "Committee" ("id" SERIAL PRIMARY KEY, "name" TEXT NOT NULL, "type" TEXT NOT NULL, "startDate" TIMESTAMP NOT NULL, "endDate" TIMESTAMP, "totalParticipants" INTEGER NOT NULL, "installmentAmount" DOUBLE PRECISION NOT NULL, "totalPool" DOUBLE PRECISION NOT NULL, "drawDate" INTEGER, "winnerSelectionMethod" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'ACTIVE', "notes" TEXT, "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
      `CREATE TABLE IF NOT EXISTS "CommitteeParticipant" ("id" SERIAL PRIMARY KEY, "committeeId" INTEGER NOT NULL, "name" TEXT NOT NULL, "phone" TEXT, "cnic" TEXT, "shopName" TEXT, "address" TEXT, "profilePicture" TEXT, "openingBalance" DOUBLE PRECISION DEFAULT 0, "notes" TEXT, "status" TEXT NOT NULL DEFAULT 'ACTIVE', "participantNo" INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS "CommitteeMonth" ("id" SERIAL PRIMARY KEY, "committeeId" INTEGER NOT NULL, "monthName" TEXT NOT NULL, "startDate" TIMESTAMP NOT NULL, "endDate" TIMESTAMP NOT NULL, "status" TEXT NOT NULL DEFAULT 'PENDING')`,
      `CREATE TABLE IF NOT EXISTS "CommitteeCollection" ("id" SERIAL PRIMARY KEY, "committeeId" INTEGER NOT NULL, "monthId" INTEGER NOT NULL, "participantId" INTEGER NOT NULL, "installmentAmount" DOUBLE PRECISION NOT NULL, "paidAmount" DOUBLE PRECISION NOT NULL DEFAULT 0, "remainingAmount" DOUBLE PRECISION NOT NULL, "status" TEXT NOT NULL DEFAULT 'PENDING', "paymentDate" TIMESTAMP, "paymentMethod" TEXT, "notes" TEXT)`,
      `CREATE TABLE IF NOT EXISTS "CommitteeWinner" ("id" SERIAL PRIMARY KEY, "committeeId" INTEGER NOT NULL, "monthId" INTEGER NOT NULL, "participantId" INTEGER NOT NULL, "totalPool" DOUBLE PRECISION NOT NULL, "drawDate" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, "notes" TEXT)`,
      `CREATE TABLE IF NOT EXISTS "CommitteePayout" ("id" SERIAL PRIMARY KEY, "committeeId" INTEGER NOT NULL, "winnerId" INTEGER NOT NULL UNIQUE, "participantId" INTEGER NOT NULL, "totalPoolAmount" DOUBLE PRECISION NOT NULL, "deductions" DOUBLE PRECISION NOT NULL DEFAULT 0, "finalPayable" DOUBLE PRECISION NOT NULL, "paidAmount" DOUBLE PRECISION NOT NULL DEFAULT 0, "paymentMethod" TEXT, "payoutDate" TIMESTAMP, "proof" TEXT, "notes" TEXT, "status" TEXT NOT NULL DEFAULT 'PENDING')`,
      `CREATE TABLE IF NOT EXISTS "CommitteeAuditLog" ("id" SERIAL PRIMARY KEY, "committeeId" INTEGER NOT NULL, "participantId" INTEGER, "action" TEXT NOT NULL, "description" TEXT NOT NULL, "timestamp" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`
    ];
    for (const stmt of stmts) await originalExecuteRawUnsafe(stmt);
    const alters = [
      `ALTER TABLE "InventoryItem" ADD COLUMN IF NOT EXISTS "totalBags" INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE "InventoryItem" ADD COLUMN IF NOT EXISTS "bagWeights" TEXT`,
      `ALTER TABLE "InventoryItem" ADD COLUMN IF NOT EXISTS "bagPriceBreakdown" TEXT`,
      `ALTER TABLE "InventoryItem" ADD COLUMN IF NOT EXISTS "stockValue" DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE "InventoryItem" ADD COLUMN IF NOT EXISTS "potentialProfit" DOUBLE PRECISION NOT NULL DEFAULT 0`,
      `ALTER TABLE "PurchaseItem" ADD COLUMN IF NOT EXISTS "bagPriceBreakdown" TEXT`,
      `ALTER TABLE "TransactionItem" ADD COLUMN IF NOT EXISTS "bagPriceBreakdown" TEXT`
    ];
    for (const stmt of alters) await originalExecuteRawUnsafe(stmt).catch(() => {});
    const userRows: any[] = await originalQueryRawUnsafe(`SELECT COUNT(*)::int AS count FROM "User"`);
    if (!Number(userRows?.[0]?.count || 0)) {
      await originalExecuteRawUnsafe(`INSERT INTO "User" ("username","password","role") VALUES ('admin','admin','ADMIN')`);
    }
  })().catch(err => { coreSchemaPromise = null; throw err; });
  return coreSchemaPromise;
}


app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(async (req, res, next) => {
  try {
    if (req.path.startsWith('/api')) await ensureCoreTables();
    next();
  } catch (err) {
    console.error('Database initialization failed:', err);
    res.status(500).json({ error: 'Database initialization failed. Check DATABASE_URL / Neon connection.' });
  }
});
app.use(committeeRoutes);
app.use('/api/pos', posRoutes);

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'Yarn POS Backend is running' });
});


// -- SAVE-FIRST RAW SQL API LAYER (Netlify + Neon stable) --
// These routes intentionally run before Prisma model routes. They avoid silent save failures
// when the Neon database was created manually or the Prisma migration did not run.
const parseJsonSafe = (value: any, fallback: any = []) => {
  try { return typeof value === 'string' ? JSON.parse(value) : (value ?? fallback); } catch { return fallback; }
};
const rawNum = (value: any) => Number(value || 0);
const rawText = (value: any) => String(value ?? '').trim();
const nowDate = () => new Date();
const one = async (sql: string, ...params: any[]) => {
  const rows: any[] = await prisma.$queryRawUnsafe(sql, ...params);
  return rows[0] || null;
};
const all = async (sql: string, ...params: any[]) => await prisma.$queryRawUnsafe(sql, ...params) as any[];
const normalizeRowNumbers = (row: any) => {
  if (!row || typeof row !== 'object') return row;
  const nkeys = ['id','partyId','inventoryItemId','purchaseId','transactionId','quantity','purchaseRate','sellingMargin','sellingPrice','weightPerUnit','reorderLevel','totalBags','stockValue','potentialProfit','totalPurchaseQuantity','totalSoldQuantity','amount','discount','freight','amountPaid','totalAmount','balanceDue','totalDiscount','bags','rate','total','itemDiscount','expectedProfit','openingBalance','outstanding','creditLimit'];
  const out = { ...row };
  for (const k of nkeys) if (out[k] !== null && out[k] !== undefined && out[k] !== '') out[k] = Number(out[k]);
  return out;
};
const inventoryPayload = (d: any) => {
  const purchaseRate = rawNum(d.purchaseRate);
  const sellingPrice = rawNum(d.sellingPrice || d.saleRate);
  const weights = parseBagWeights(d.bagWeights || d.bagWeightsText || d.actualBagWeights);
  const qty = weights.length ? weights.reduce((a,b)=>a+b,0) : rawNum(d.quantity || d.currentStock || 0);
  const totalBags = weights.length ? weights.length : rawNum(d.totalBags || d.bags || 0);
  const margin = rawNum(d.sellingMargin || Math.max(0, sellingPrice - purchaseRate));
  return {
    category: rawText(d.category) || 'Other',
    variant: rawText(d.variant || d.itemName || d.name) || 'Unnamed Item',
    yarnCount: rawText(d.yarnCount),
    millName: rawText(d.millName || d.mill),
    lotNumber: rawText(d.lotNumber || d.lot || d.batch),
    color: rawText(d.color || d.extraSpecs),
    weightPerUnit: d.weightPerUnit === '' || d.weightPerUnit == null ? null : rawNum(d.weightPerUnit),
    reorderLevel: rawNum(d.reorderLevel || 10),
    notes: rawText(d.notes || d.note),
    quantity: qty,
    unit: rawText(d.unit) || 'kg',
    purchaseRate,
    sellingMargin: margin,
    sellingPrice,
    totalBags,
    bagWeights: weights.length ? JSON.stringify(weights) : null,
    bagPriceBreakdown: weights.length ? JSON.stringify(buildBagPriceBreakdown(weights, purchaseRate)) : null,
    stockValue: Number((qty * purchaseRate).toFixed(2)),
    potentialProfit: Number((qty * Math.max(0, sellingPrice - purchaseRate)).toFixed(2)),
  };
};


app.post('/api/debug/cleanup-bad-records', async (_req, res) => {
  try {
    await ensureCoreTables();
    const result:any = await prisma.$executeRawUnsafe(`UPDATE "InventoryItem" SET "status"='INACTIVE', "updatedAt"=CURRENT_TIMESTAMP WHERE (LOWER(COALESCE("variant",''))='unnamed item' OR COALESCE("variant",'')='') AND COALESCE("quantity",0)=0 AND COALESCE("purchaseRate",0)=0`);
    res.json({ success: true, message: 'Bad empty inventory records cleaned/archived.', affected: Number(result || 0) });
  } catch (error:any) {
    res.status(500).json({ success:false, error: error?.message || 'Cleanup failed' });
  }
});

app.get('/api/debug/db-status', async (_req, res) => {
  try {
    await ensureCoreTables();
    const tables = ['User','InventoryItem','Party','Purchase','PurchaseItem','Transaction','TransactionItem'];
    const counts: any = {};
    for (const t of tables) {
      const r = await all(`SELECT COUNT(*)::int AS count FROM "${t}"`).catch(() => [{ count: -1 }]);
      counts[t] = Number(r[0]?.count ?? -1);
    }
    res.json({ success: true, database: isPostgres ? 'neon-postgres' : 'local', counts });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || 'DB status failed' });
  }
});

app.get('/api/inventory/stats', async (_req, res) => {
  try {
    await ensureCoreTables();
    const rows = await all(`SELECT * FROM "InventoryItem" WHERE COALESCE("status", 'ACTIVE')='ACTIVE'`);
    const totalStockKG = rows.reduce((a,r)=>a+rawNum(r.quantity),0);
    const totalValuation = rows.reduce((a,r)=>a+rawNum(r.stockValue || rawNum(r.quantity)*rawNum(r.purchaseRate)),0);
    const totalPotentialProfit = rows.reduce((a,r)=>a+rawNum(r.potentialProfit || rawNum(r.quantity)*Math.max(0,rawNum(r.sellingPrice)-rawNum(r.purchaseRate))),0);
    const totalMargin = rows.length ? rows.reduce((a,r)=>a+rawNum(r.sellingMargin),0)/rows.length : 0;
    const pur = await all(`SELECT COALESCE(SUM("totalAmount"),0)::float AS total FROM "Purchase"`).catch(()=>[{total:0}]);
    res.json({ totalStockKG, totalValuation, totalPotentialProfit, totalPurchasesAmount: rawNum(pur[0]?.total), totalMargin });
  } catch (error:any) { res.status(500).json({ error: error?.message || 'Failed to fetch inventory stats' }); }
});

app.get('/api/inventory', async (req, res) => {
  try {
    await ensureCoreTables();
    const category = rawText(req.query.category || 'All');
    const search = rawText(req.query.search || '');
    let rows = (await all(`SELECT * FROM "InventoryItem" WHERE COALESCE("status", 'ACTIVE')='ACTIVE' ORDER BY "updatedAt" DESC, id DESC`)).map(normalizeRowNumbers);
    rows = rows.filter((r:any) => String(r.variant || '').trim() && !(String(r.variant || '').toLowerCase()==='unnamed item' && Number(r.quantity||0)===0 && Number(r.purchaseRate||0)===0));
    if (category && category !== 'All') rows = rows.filter((r:any)=>String(r.category||'').toLowerCase() === category.toLowerCase());
    if (search) rows = rows.filter((r:any)=>inventoryItemMatches(r, search));
    res.json(rows);
  } catch (error:any) { console.error('RAW inventory fetch failed', error); res.status(500).json({ error: error?.message || 'Failed to fetch inventory' }); }
});

app.post('/api/inventory', async (req, res) => {
  try {
    await ensureCoreTables();
    const d = inventoryPayload(req.body || {});
    const row = await one(`INSERT INTO "InventoryItem" ("category","variant","yarnCount","millName","lotNumber","color","weightPerUnit","reorderLevel","notes","quantity","unit","purchaseRate","sellingMargin","sellingPrice","totalBags","bagWeights","bagPriceBreakdown","stockValue","potentialProfit","status","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP) RETURNING *`,
      d.category,d.variant,d.yarnCount||null,d.millName||null,d.lotNumber||null,d.color||null,d.weightPerUnit,d.reorderLevel,d.notes||null,d.quantity,d.unit,d.purchaseRate,d.sellingMargin,d.sellingPrice,d.totalBags,d.bagWeights,d.bagPriceBreakdown,d.stockValue,d.potentialProfit,'ACTIVE');
    res.json({ success: true, ...normalizeRowNumbers(row) });
  } catch (error:any) { console.error('RAW inventory save failed', error); res.status(500).json({ success:false, error: error?.message || 'Failed to save inventory item' }); }
});

app.put('/api/inventory/:id', async (req, res) => {
  try {
    await ensureCoreTables();
    const id = Number(req.params.id); const d = inventoryPayload(req.body || {});
    const row = await one(`UPDATE "InventoryItem" SET "category"=?,"variant"=?,"yarnCount"=?,"millName"=?,"lotNumber"=?,"color"=?,"weightPerUnit"=?,"reorderLevel"=?,"notes"=?,"quantity"=?,"unit"=?,"purchaseRate"=?,"sellingMargin"=?,"sellingPrice"=?,"totalBags"=?,"bagWeights"=?,"bagPriceBreakdown"=?,"stockValue"=?,"potentialProfit"=?,"updatedAt"=CURRENT_TIMESTAMP WHERE id=? RETURNING *`,
      d.category,d.variant,d.yarnCount||null,d.millName||null,d.lotNumber||null,d.color||null,d.weightPerUnit,d.reorderLevel,d.notes||null,d.quantity,d.unit,d.purchaseRate,d.sellingMargin,d.sellingPrice,d.totalBags,d.bagWeights,d.bagPriceBreakdown,d.stockValue,d.potentialProfit,id);
    res.json({ success: true, ...normalizeRowNumbers(row) });
  } catch (error:any) { res.status(500).json({ success:false, error: error?.message || 'Failed to update inventory item' }); }
});

app.delete('/api/inventory/:id', async (req, res) => {
  try { await ensureCoreTables(); await prisma.$executeRawUnsafe(`UPDATE "InventoryItem" SET "status"='INACTIVE', "updatedAt"=CURRENT_TIMESTAMP WHERE id=?`, Number(req.params.id)); res.json({ success: true, message: 'Inventory item removed from active stock.' }); }
  catch (error:any) { res.status(500).json({ success:false, error: error?.message || 'Failed to delete item' }); }
});

const mapParty = (r:any) => normalizeRowNumbers(r);
app.get('/api/parties', async (req, res) => {
  try { await ensureCoreTables(); const search=rawText(req.query.search||''); let rows=(await all(`SELECT * FROM "Party" ORDER BY "updatedAt" DESC, id DESC`)).map(mapParty); if(search) rows=rows.filter((p:any)=>normalizeText([p.name,p.shopName,p.phone,p.city,p.address].join(' ')).includes(normalizeText(search))); res.json(rows); }
  catch(error:any){ res.status(500).json({ error:error?.message||'Failed to fetch parties'}); }
});
app.get('/api/customers', async (_req, res) => {
  try { await ensureCoreTables(); const rows=(await all(`SELECT * FROM "Party" WHERE "type" IN ('BUYER','BOTH') ORDER BY "updatedAt" DESC, id DESC`)).map(mapParty); res.json(rows); }
  catch(error:any){ res.status(500).json({ error:error?.message||'Failed to fetch customers'}); }
});
app.get('/api/suppliers', async (_req, res) => {
  try { await ensureCoreTables(); const rows=(await all(`SELECT * FROM "Party" WHERE "type" IN ('SELLER','BOTH') ORDER BY "updatedAt" DESC, id DESC`)).map(mapParty); res.json(rows); }
  catch(error:any){ res.status(500).json({ error:error?.message||'Failed to fetch suppliers'}); }
});
app.post('/api/parties', async (req, res) => {
  try {
    await ensureCoreTables(); const d=req.body||{}; const opening=rawNum(d.openingBalance); const type=rawText(d.type)||'BUYER';
    const outstanding = type === 'SELLER' ? -Math.abs(opening) : opening;
    const row=await one(`INSERT INTO "Party" ("name","type","phone","shopName","cnic","ntn","city","address","profileImage","creditLimit","openingBalance","outstanding","status","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP) RETURNING *`, rawText(d.name)||'Unnamed Party', type, rawText(d.phone)||null, rawText(d.shopName)||null, rawText(d.cnic)||null, rawText(d.ntn)||null, rawText(d.city)||null, rawText(d.address)||null, d.profileImage||null, rawNum(d.creditLimit), opening, outstanding, rawText(d.status)||'ACTIVE');
    res.json({ success:true, ...mapParty(row) });
  } catch(error:any){ res.status(500).json({ success:false, error:error?.message||'Failed to save party'}); }
});
app.post('/api/customers/quick-add', async (req,res)=>{
  try { req.body = { ...(req.body||{}), type:'BUYER' }; const d=req.body; const opening=rawNum(d.openingBalance); const row=await one(`INSERT INTO "Party" ("name","type","phone","shopName","city","address","openingBalance","outstanding","status","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP) RETURNING *`, rawText(d.name)||'Walk In', 'BUYER', rawText(d.phone)||null, rawText(d.shopName)||null, rawText(d.city)||null, rawText(d.address)||null, opening, opening, 'ACTIVE'); res.json({ success:true, ...mapParty(row) }); }
  catch(error:any){ res.status(500).json({ success:false, error:error?.message||'Failed to quick add customer'}); }
});

app.get('/api/purchases', async (req, res) => {
  try {
    await ensureCoreTables(); const search=rawText(req.query.search||'');
    let purchases=(await all(`SELECT p.*, pa.name AS "partyName", pa.phone AS "partyPhone", pa."shopName" AS "partyShopName", pa.city AS "partyCity", pa.address AS "partyAddress" FROM "Purchase" p LEFT JOIN "Party" pa ON pa.id=p."partyId" ORDER BY p."createdAt" DESC, p.id DESC`)).map(normalizeRowNumbers);
    const out=[];
    for (const p of purchases) {
      const items=(await all(`SELECT pi.*, ii.variant, ii.category, ii."lotNumber", ii."millName" FROM "PurchaseItem" pi LEFT JOIN "InventoryItem" ii ON ii.id=pi."inventoryItemId" WHERE pi."purchaseId"=? ORDER BY pi.id ASC`, p.id)).map(normalizeRowNumbers).map((i:any)=>({ ...i, inventoryItem:{ id:i.inventoryItemId, variant:i.variant, category:i.category, lotNumber:i.lotNumber, millName:i.millName } }));
      const party={ id:p.partyId, name:p.partyName, phone:p.partyPhone, shopName:p.partyShopName, city:p.partyCity, address:p.partyAddress };
      out.push({ ...p, party, items });
    }
    const filtered = search ? out.filter((p:any)=>normalizeText([p.purchaseId,p.billNumber,p.party?.name,p.truckNumber].join(' ')).includes(normalizeText(search))) : out;
    res.json(filtered);
  } catch(error:any){ console.error('RAW purchases fetch failed', error); res.status(500).json({ error:error?.message||'Failed to fetch purchases'}); }
});

app.post('/api/purchases', async (req, res) => {
  try {
    await ensureCoreTables(); const d=req.body||{}; const items=(Array.isArray(d.items)&&d.items.length?d.items:(Array.isArray(d.purchaseItems)?d.purchaseItems:[])); if(!items.length) return res.status(400).json({success:false,error:'Please add purchase items. Row mein item name, bag weights aur purchase rate add karo.'});
    let partyId=rawNum(d.partyId); let partyName='';
    if (d.newSupplier) {
      const ns=d.newSupplier; const opening=rawNum(ns.openingBalance);
      const party=await one(`INSERT INTO "Party" ("name","type","phone","shopName","city","address","profileImage","openingBalance","outstanding","status","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP) RETURNING *`, rawText(ns.name)||'Unnamed Supplier','SELLER',rawText(ns.phone)||null,rawText(ns.shopName)||null,rawText(ns.city)||null,rawText(ns.address)||null,ns.profileImage||null,opening,-Math.abs(opening),'ACTIVE');
      partyId=Number(party.id); partyName=party.name;
    } else {
      const p=await one(`SELECT * FROM "Party" WHERE id=?`, partyId); if(!p) return res.status(400).json({success:false,error:'Supplier not found'}); partyName=p.name;
    }
    const year=new Date().getFullYear(); const c=await all(`SELECT COUNT(*)::int AS c FROM "Purchase" WHERE "purchaseId" LIKE ?`, `PUR-${year}-%`);
    const purchaseCode=`PUR-${year}-${String(Number(c[0]?.c||0)+1).padStart(4,'0')}`;
    const processed:any[]=[]; let gross=0;
    for (const item of items) {
      const weights=parseBagWeights(item.bagWeights || item.bagWeightsText || item.actualBagWeights);
      const qty=weights.length ? weights.reduce((a,b)=>a+b,0) : rawNum(item.quantity || (rawNum(item.bags)*rawNum(item.weightPerBag || item.weightPerUnit)));
      const rate=rawNum(item.rate || item.purchaseRate); const lineTotal=Number((qty*rate).toFixed(2)); gross+=lineTotal;
      let invId=rawNum(item.inventoryItemId);
      if (item.isNewItem || !invId) {
        const nd=item.newItemDetails||item;
        const saleRate=rawNum(nd.sellingPrice || nd.saleRate); const inv=inventoryPayload({ ...nd, variant: nd.variant || item.variant, category: nd.category || item.category, quantity: 0, purchaseRate: rate, sellingPrice: saleRate, bagWeights:'' });
        const row=await one(`INSERT INTO "InventoryItem" ("category","variant","yarnCount","millName","lotNumber","color","weightPerUnit","reorderLevel","notes","quantity","unit","purchaseRate","sellingMargin","sellingPrice","totalBags","stockValue","potentialProfit","supplierName","lastPurchaseId","lastPurchaseDate","status","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP) RETURNING *`, inv.category, inv.variant, inv.yarnCount||null, inv.millName||null, inv.lotNumber||null, inv.color||null, inv.weightPerUnit, inv.reorderLevel, inv.notes||null, 0, rawText(item.unit)||'Kg', rate, inv.sellingMargin, inv.sellingPrice, 0, 0, 0, partyName, purchaseCode, nowDate(), 'ACTIVE');
        invId=Number(row.id);
      }
      processed.push({ ...item, inventoryItemId: invId, weights, qty, rate, lineTotal });
    }
    const discount=rawNum(d.totalDiscount); const net=Number((gross-discount).toFixed(2)); const paid=rawNum(d.amountPaid); const due=Number((net-paid).toFixed(2));
    const pur=await one(`INSERT INTO "Purchase" ("purchaseId","billNumber","partyId","purchaseDate","status","truckNumber","driverPhone","totalAmount","amountPaid","balanceDue","notes","paymentMethod","paymentStatus","discountType","totalDiscount","billImage","createdAt","updatedAt") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP) RETURNING *`, purchaseCode, rawText(d.billNumber)||null, partyId, d.purchaseDate?new Date(d.purchaseDate):nowDate(), rawText(d.status)||'RECEIVED', rawText(d.truckNumber)||null, rawText(d.driverPhone)||null, net, paid, due, rawText(d.notes)||null, rawText(d.paymentMethod)||null, rawText(d.paymentStatus)||null, rawText(d.discountType)||null, discount, d.billImage||null);
    for (const item of processed) {
      const bw=item.weights.length?JSON.stringify(item.weights):null; const bb=item.weights.length?JSON.stringify(buildBagPriceBreakdown(item.weights,item.rate)):null;
      await prisma.$executeRawUnsafe(`INSERT INTO "PurchaseItem" ("purchaseId","inventoryItemId","bags","weightPerUnit","unit","note","bagWeights","bagPriceBreakdown","quantity","rate","total","itemDiscount","expectedProfit") VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, pur.id, item.inventoryItemId, item.weights.length||rawNum(item.bags), item.weights.length?(item.qty/item.weights.length):(rawNum(item.weightPerBag||item.weightPerUnit)||null), rawText(item.unit)||'Kg', rawText(item.note)||null, bw, bb, item.qty, item.rate, item.lineTotal, rawNum(item.itemDiscount), 0);
      const inv=await one(`SELECT * FROM "InventoryItem" WHERE id=?`, item.inventoryItemId); const newQty=rawNum(inv?.quantity)+item.qty; const pr=item.rate; const sp=rawNum(inv?.sellingPrice); const bagWeightsCurrent=[...parseBagWeights(inv?.bagWeights), ...item.weights];
      await prisma.$executeRawUnsafe(`UPDATE "InventoryItem" SET "quantity"=?, "purchaseRate"=?, "totalBags"=?, "bagWeights"=?, "bagPriceBreakdown"=?, "stockValue"=?, "potentialProfit"=?, "supplierName"=?, "lastPurchaseId"=?, "lastPurchaseDate"=?, "totalPurchaseQuantity"=COALESCE("totalPurchaseQuantity",0)+?, "updatedAt"=CURRENT_TIMESTAMP WHERE id=?`, newQty, pr, bagWeightsCurrent.length || rawNum(inv?.totalBags)+rawNum(item.bags), bagWeightsCurrent.length?JSON.stringify(bagWeightsCurrent):inv?.bagWeights, bagWeightsCurrent.length?JSON.stringify(buildBagPriceBreakdown(bagWeightsCurrent, pr)):inv?.bagPriceBreakdown, Number((newQty*pr).toFixed(2)), Number((newQty*Math.max(0, sp-pr)).toFixed(2)), partyName, purchaseCode, nowDate(), item.qty, item.inventoryItemId);
    }
    await prisma.$executeRawUnsafe(`UPDATE "Party" SET "outstanding"=COALESCE("outstanding",0)-?, "updatedAt"=CURRENT_TIMESTAMP WHERE id=?`, Math.max(0,due), partyId);
    await prisma.$executeRawUnsafe(`INSERT INTO "Transaction" ("partyId","type","amount","description","invoiceId","amountPaid","date","paymentMethod","createdAt") VALUES (?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)`, partyId, 'PURCHASE', net, `Purchase ${purchaseCode}`, purchaseCode, paid, nowDate(), rawText(d.paymentMethod)||null);
    const full=await one(`SELECT * FROM "Purchase" WHERE id=?`, pur.id);
    res.json({ success:true, ...normalizeRowNumbers(full), items: processed });
  } catch(error:any){ console.error('RAW purchase save failed', error); res.status(500).json({ success:false, error:error?.message||'Failed to save purchase' }); }
});

app.get('/api/sales', async (_req,res)=>{
  try { await ensureCoreTables(); const sales=(await all(`SELECT t.*, p.name AS "partyName", p.phone AS "partyPhone", p."shopName" AS "partyShopName", p.address AS "partyAddress", p.city AS "partyCity" FROM "Transaction" t LEFT JOIN "Party" p ON p.id=t."partyId" WHERE t.type='SALE' ORDER BY t.date DESC, t.id DESC`)).map(normalizeRowNumbers); const out=[]; for(const s of sales){ const items=(await all(`SELECT ti.*, ii.variant, ii.category, ii."lotNumber" FROM "TransactionItem" ti LEFT JOIN "InventoryItem" ii ON ii.id=ti."inventoryItemId" WHERE ti."transactionId"=?`, s.id)).map(normalizeRowNumbers).map((i:any)=>({...i, inventoryItem:{id:i.inventoryItemId, variant:i.variant, category:i.category, lotNumber:i.lotNumber}})); out.push({...s, party:{id:s.partyId,name:s.partyName,phone:s.partyPhone,shopName:s.partyShopName,address:s.partyAddress,city:s.partyCity}, Items:items}); } res.json(out); }
  catch(error:any){res.status(500).json({error:error?.message||'Failed to fetch sales'});}
});

app.post('/api/sales', async (req,res)=>{
  try { await ensureCoreTables(); const d=req.body||{}; const items=Array.isArray(d.items)?d.items:[]; if(!items.length) return res.status(400).json({error:'Cart is empty'}); const partyId=rawNum(d.partyId); const p=await one(`SELECT * FROM "Party" WHERE id=?`, partyId); if(!p) return res.status(400).json({error:'Customer not found'}); let subtotal=0; const processed=[]; for(const item of items){ const qty=rawNum(item.quantity || item.totalWeight || item.bags*item.weightPerBag); const rate=rawNum(item.rate); const total=qty*rate; subtotal+=total; processed.push({...item, qty, rate, total}); } const discount=rawNum(d.discount); const freight=rawNum(d.freight); const paid=rawNum(d.amountPaid); const grand=Number((subtotal-discount+freight).toFixed(2)); const invCode=`SALE-${new Date().getFullYear()}-${Date.now().toString().slice(-6)}`; const sale=await one(`INSERT INTO "Transaction" ("partyId","type","amount","description","invoiceId","discount","freight","amountPaid","date","paymentMethod","createdAt") VALUES (?,?,?,?,?,?,?,?,?, ?, CURRENT_TIMESTAMP) RETURNING *`, partyId, 'SALE', grand, `Sale ${invCode}`, invCode, discount, freight, paid, nowDate(), rawText(d.paymentMethod)||'Cash'); for(const item of processed){ const weights=parseBagWeights(item.bagWeights||item.bagWeightsText); await prisma.$executeRawUnsafe(`INSERT INTO "TransactionItem" ("transactionId","inventoryItemId","bags","weightPerUnit","unit","note","bagWeights","bagPriceBreakdown","quantity","rate","total") VALUES (?,?,?,?,?,?,?,?,?,?,?)`, sale.id, rawNum(item.inventoryItemId), rawNum(item.bags), rawNum(item.weightPerBag||item.weightPerUnit)||null, rawText(item.unit)||'Kg', rawText(item.note)||null, weights.length?JSON.stringify(weights):null, weights.length?JSON.stringify(buildBagPriceBreakdown(weights,item.rate)):null, item.qty, item.rate, item.total); const inv=await one(`SELECT * FROM "InventoryItem" WHERE id=?`, rawNum(item.inventoryItemId)); if(inv){ const newQty=Math.max(0,rawNum(inv.quantity)-item.qty); await prisma.$executeRawUnsafe(`UPDATE "InventoryItem" SET "quantity"=?, "stockValue"=?, "potentialProfit"=?, "totalSoldQuantity"=COALESCE("totalSoldQuantity",0)+?, "updatedAt"=CURRENT_TIMESTAMP WHERE id=?`, newQty, Number((newQty*rawNum(inv.purchaseRate)).toFixed(2)), Number((newQty*Math.max(0,rawNum(inv.sellingPrice)-rawNum(inv.purchaseRate))).toFixed(2)), item.qty, rawNum(item.inventoryItemId)); } } await prisma.$executeRawUnsafe(`UPDATE "Party" SET "outstanding"=COALESCE("outstanding",0)+?, "updatedAt"=CURRENT_TIMESTAMP WHERE id=?`, grand-paid, partyId); res.json({ ...normalizeRowNumbers(sale), party:p, Items:processed }); }
  catch(error:any){ console.error('RAW sale save failed', error); res.status(500).json({error:error?.message||'Failed to create sale'}); }
});


// -- Advanced Inventory APIs --

app.get('/api/inventory', async (req, res) => {
  try {
    const { search, category } = req.query;
    const categoryFilter = String(category || 'All');
    const searchStr = String(search || '').trim();

    const items = await prisma.inventoryItem.findMany({
      where: { status: 'ACTIVE' },
      orderBy: { updatedAt: 'desc' }
    });

    const filtered = items.filter(item => {
      const categoryOk = !categoryFilter || categoryFilter === 'All' || item.category === categoryFilter;
      const searchOk = !searchStr || inventoryItemMatches(item, searchStr);
      return categoryOk && searchOk;
    });

    res.json(filtered);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch inventory' });
  }
});

app.post('/api/inventory', async (req, res) => {
  try {
    const data = req.body;
    
    const purchaseRate = parseFloat(data.purchaseRate) || 0;
    const sellingPrice = parseFloat(data.sellingPrice) || 0;
    const bagSummary = calcBagSummary(data.bagWeights || data.actualBagWeights, data.quantity, purchaseRate, sellingPrice);

    const payload = {
      ...data,
      category: String(data.category || 'Uncategorized').trim(),
      purchaseRate,
      sellingMargin: parseFloat(data.sellingMargin) || Math.max(0, sellingPrice - purchaseRate),
      quantity: bagSummary.quantity,
      totalBags: bagSummary.totalBags || parseInt(data.totalBags || data.bags || '0') || 0,
      bagWeights: bagSummary.bagWeightsJson,
      bagPriceBreakdown: bagSummary.bagPriceBreakdownJson,
      stockValue: bagSummary.stockValue,
      potentialProfit: bagSummary.potentialProfit,
      weightPerUnit: data.weightPerUnit ? parseFloat(data.weightPerUnit) : null,
      reorderLevel: parseFloat(data.reorderLevel) || 10,
      sellingPrice
    };

    const newItem = await prisma.inventoryItem.create({
      data: payload
    });
    res.json(newItem);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to create item' });
  }
});

app.put('/api/inventory/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const data = req.body;
    
    const purchaseRate = parseFloat(data.purchaseRate) || 0;
    const sellingPrice = parseFloat(data.sellingPrice) || 0;
    const bagSummary = calcBagSummary(data.bagWeights || data.actualBagWeights, data.quantity, purchaseRate, sellingPrice);

    const payload = {
      ...data,
      category: String(data.category || 'Uncategorized').trim(),
      purchaseRate,
      sellingMargin: parseFloat(data.sellingMargin) || Math.max(0, sellingPrice - purchaseRate),
      quantity: bagSummary.quantity,
      totalBags: bagSummary.totalBags || parseInt(data.totalBags || data.bags || '0') || 0,
      bagWeights: bagSummary.bagWeightsJson,
      bagPriceBreakdown: bagSummary.bagPriceBreakdownJson,
      stockValue: bagSummary.stockValue,
      potentialProfit: bagSummary.potentialProfit,
      weightPerUnit: data.weightPerUnit ? parseFloat(data.weightPerUnit) : null,
      reorderLevel: parseFloat(data.reorderLevel) || 10,
      sellingPrice
    };

    const updatedItem = await prisma.inventoryItem.update({
      where: { id: Number(id) },
      data: payload
    });
    res.json(updatedItem);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to update item' });
  }
});

app.delete('/api/inventory/:id', async (req, res) => {
  try {
    const { id } = req.params;
    
    // Check for references in PurchaseItems or TransactionItems
    const purchaseItemCount = await prisma.purchaseItem.count({
      where: { inventoryItemId: Number(id) }
    });
    const transactionItemCount = await prisma.transactionItem.count({
      where: { inventoryItemId: Number(id) }
    });

    if (purchaseItemCount > 0 || transactionItemCount > 0) {
      // Soft delete / Archive
      await prisma.inventoryItem.update({
        where: { id: Number(id) },
        data: { status: 'INACTIVE' }
      });
      return res.json({ success: true, message: 'Inventory item archived successfully because it has transaction history' });
    } else {
      // Hard delete
      await prisma.inventoryItem.delete({
        where: { id: Number(id) }
      });
      return res.json({ success: true, message: 'Inventory item deleted successfully' });
    }
  } catch (error) {
    console.error("Delete Error", error);
    res.status(500).json({ error: 'Failed to delete item' });
  }
});

// -- Advanced Purchases APIs --

app.get('/api/purchases', async (req, res) => {
  try {
    const { search } = req.query;
    let whereClause: any = {};
    if (search) {
      const searchStr = String(search);
      whereClause.OR = [
        { billNumber: { contains: searchStr } },
        { truckNumber: { contains: searchStr } },
        { party: { name: { contains: searchStr } } }
      ];
    }
    const purchases = await prisma.purchase.findMany({
      where: whereClause,
      include: { party: true, items: { include: { inventoryItem: true } } },
      orderBy: { createdAt: 'desc' }
    });
    res.json(purchases);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch purchases' });
  }
});

app.post('/api/purchases', async (req, res) => {
  try {
    const { 
      billNumber, partyId, newSupplier, purchaseDate, status, truckNumber, 
      driverPhone, amountPaid, notes, items,
      paymentMethod, paymentStatus, discountType, totalDiscount, billImage
    } = req.body;
    
    const parsedTotalDiscount = parseFloat(totalDiscount) || 0;
    const parsedAmountPaid = parseFloat(amountPaid) || 0;

    // Calculate gross amount from items
    const grossTotal = items.reduce((acc: number, item: any) => acc + (itemQuantityFromBags(item) * parseFloat(item.rate || 0)), 0);
    const netTotalAmount = grossTotal - parsedTotalDiscount;
    const balanceDue = netTotalAmount - parsedAmountPaid;

    const result = await prisma.$transaction(async (tx) => {
      let finalPartyId = Number(partyId);
      let supplierNameStr = '';

      // Auto-generate Purchase ID
      const year = new Date().getFullYear();
      const count = await tx.purchase.count({ where: { purchaseId: { startsWith: `PUR-${year}-` } } });
      const purchaseId = `PUR-${year}-${String(count + 1).padStart(4, '0')}`;

      if (newSupplier) {
        const openingBalance = parseFloat(newSupplier.openingBalance) || 0;
        const party = await tx.party.create({
          data: {
            name: newSupplier.name,
            type: 'SELLER',
            phone: newSupplier.phone || null,
            shopName: newSupplier.shopName || null,
            city: newSupplier.city || null,
            address: newSupplier.address || null,
            profileImage: newSupplier.profileImage || null,
            openingBalance: openingBalance,
            outstanding: -Math.abs(openingBalance), // payable is negative
            status: 'ACTIVE'
          }
        });
        supplierNameStr = party.name;
        
        if (openingBalance !== 0) {
          await tx.transaction.create({
            data: {
              partyId: party.id,
              type: 'OPENING_BALANCE',
              amount: Math.abs(openingBalance),
              description: 'Account Opening Balance',
              date: new Date()
            }
          });
        }
        finalPartyId = party.id;
      } else {
        const existingParty = await tx.party.findUnique({ where: { id: finalPartyId } });
        if (existingParty) supplierNameStr = existingParty.name;
      }

      let processedItems = [];
      for (const item of items) {
        if (item.isNewItem && item.newItemDetails) {
          const newInvItem = await tx.inventoryItem.create({
            data: {
              category: item.newItemDetails.category || item.category || 'Yarn',
              variant: item.newItemDetails.variant,
              yarnCount: item.newItemDetails.yarnCount || null,
              millName: item.newItemDetails.millName || null,
              lotNumber: item.newItemDetails.lotNumber || null,
              color: item.newItemDetails.color || null,
              weightPerUnit: item.newItemDetails.weightPerUnit ? parseFloat(item.newItemDetails.weightPerUnit) : null,
              reorderLevel: parseFloat(item.newItemDetails.reorderLevel) || 10,
              notes: item.newItemDetails.notes || '',
              sellingPrice: parseFloat(item.newItemDetails.sellingPrice) || 0,
              sellingMargin: parseFloat(item.newItemDetails.sellingMargin) || 0,
              purchaseRate: parseFloat(item.rate) || 0,
              unit: item.unit || 'Kg',
              quantity: 0,
              totalBags: 0,
              stockValue: 0,
              potentialProfit: 0
            }
          });
          processedItems.push({
            ...item,
            inventoryItemId: newInvItem.id
          });
        } else {
          processedItems.push(item);
        }
      }

      const newPurchase = await tx.purchase.create({
        data: {
          purchaseId: purchaseId,
          billNumber: billNumber || null,
          partyId: finalPartyId,
          purchaseDate: purchaseDate ? new Date(purchaseDate) : new Date(),
          status: status || 'RECEIVED',
          truckNumber,
          driverPhone,
          totalAmount: netTotalAmount, // store net amount after discount
          amountPaid: parsedAmountPaid,
          balanceDue,
          notes,
          paymentMethod: paymentMethod || null,
          paymentStatus: paymentStatus || null,
          discountType: discountType || null,
          totalDiscount: parsedTotalDiscount,
          billImage: billImage || null,
          items: {
            create: processedItems.map((item: any) => ({
              inventoryItemId: Number(item.inventoryItemId),
              bags: item.bags ? parseFloat(item.bags) : null,
              weightPerUnit: item.weightPerBag ? parseFloat(item.weightPerBag) : null,
              unit: item.unit || null,
              note: item.note || null,
              bagWeights: parseBagWeights(item.bagWeights || item.bagWeightsText).length ? JSON.stringify(parseBagWeights(item.bagWeights || item.bagWeightsText)) : null,
              bagPriceBreakdown: parseBagWeights(item.bagWeights || item.bagWeightsText).length ? JSON.stringify(buildBagPriceBreakdown(parseBagWeights(item.bagWeights || item.bagWeightsText), item.rate)) : null,
              quantity: itemQuantityFromBags(item),
              rate: parseFloat(item.rate),
              total: itemQuantityFromBags(item) * parseFloat(item.rate),
              itemDiscount: parseFloat(item.itemDiscount) || 0,
              expectedProfit: parseFloat(item.expectedProfit) || 0
            }))
          }
        },
        include: { items: true, party: true }
      });

      for (const item of processedItems) {
        const existingInv = await tx.inventoryItem.findUnique({ where: { id: Number(item.inventoryItemId) } });
        const incomingWeights = parseBagWeights(item.bagWeights || item.bagWeightsText);
        let oldWeights: number[] = [];
        try { oldWeights = existingInv?.bagWeights ? JSON.parse(existingInv.bagWeights) : []; } catch {}
        const mergedWeights = incomingWeights.length ? [...oldWeights, ...incomingWeights] : oldWeights;
        const newQty = Number(existingInv?.quantity || 0) + itemQuantityFromBags(item);
        const rate = parseFloat(item.rate) || 0;
        const saleRate = Number(existingInv?.sellingPrice || item.newItemDetails?.sellingPrice || 0);
        await tx.inventoryItem.update({
          where: { id: Number(item.inventoryItemId) },
          data: { 
            quantity: { increment: itemQuantityFromBags(item) },
            purchaseRate: rate,
            totalBags: mergedWeights.length || Number(existingInv?.totalBags || 0) + (Number(item.bags || 0) || 0),
            bagWeights: mergedWeights.length ? JSON.stringify(mergedWeights) : existingInv?.bagWeights,
            bagPriceBreakdown: mergedWeights.length ? JSON.stringify(buildBagPriceBreakdown(mergedWeights, rate)) : existingInv?.bagPriceBreakdown,
            stockValue: Number((newQty * rate).toFixed(2)),
            potentialProfit: Number((newQty * Math.max(0, saleRate - rate)).toFixed(2)),
            lastPurchaseId: purchaseId,
            lastPurchaseDate: purchaseDate ? new Date(purchaseDate) : new Date(),
            supplierName: supplierNameStr,
            totalPurchaseQuantity: { increment: itemQuantityFromBags(item) }
          }
        });
      }

      // Record transaction and update Khata
      // Payable outstanding is typically NEGATIVE in this system (from previous khata rules).
      // So we decrement outstanding for purchases, and increment for payments.
      if (netTotalAmount > 0) {
        await tx.party.update({
          where: { id: finalPartyId },
          data: { outstanding: { decrement: netTotalAmount } } // decrement to increase payable
        });
        
        await tx.transaction.create({
          data: {
            partyId: finalPartyId,
            type: 'PURCHASE',
            amount: netTotalAmount,
            description: `Purchase ID ${purchaseId} ${billNumber ? `(Ref: ${billNumber})` : ''}`,
            referenceNumber: purchaseId,
            date: purchaseDate ? new Date(purchaseDate) : new Date()
          }
        });
      }

      if (parsedAmountPaid > 0) {
        await tx.transaction.create({
          data: {
            partyId: finalPartyId,
            type: 'PAYMENT_OUT',
            amount: parsedAmountPaid,
            paymentMethod: paymentMethod || 'CASH',
            description: `Payment for Purchase ID ${purchaseId}`,
            referenceNumber: purchaseId,
            date: purchaseDate ? new Date(purchaseDate) : new Date()
          }
        });

        await tx.party.update({
          where: { id: finalPartyId },
          data: { outstanding: { increment: parsedAmountPaid } } // increment to reduce payable
        });
      }

      return newPurchase;
    });

    res.json(result);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to create purchase' });
  }
});

// -- Supplier Specific APIs --

app.get('/api/suppliers/:id/analysis', async (req, res) => {
  try {
    const { id } = req.params;
    
    const supplier = await prisma.party.findUnique({
      where: { id: Number(id) }
    });
    
    if (!supplier) return res.status(404).json({ error: 'Supplier not found' });
    
    const purchases = await prisma.purchase.findMany({
      where: { partyId: Number(id) },
      include: { items: { include: { inventoryItem: true } } },
      orderBy: { purchaseDate: 'desc' }
    });
    
    const payments = await prisma.transaction.findMany({
      where: { partyId: Number(id), type: 'PAYMENT_OUT' },
      orderBy: { date: 'desc' }
    });
    
    const totalPurchases = purchases.length;
    let totalMaalSupplied = 0; // quantity of items
    let totalPurchaseAmount = 0;
    let totalDiscountGiven = 0;
    
    purchases.forEach(p => {
      totalPurchaseAmount += p.totalAmount;
      totalDiscountGiven += p.totalDiscount;
      p.items.forEach(i => {
        totalMaalSupplied += i.quantity;
      });
    });
    
    const totalPaidAmount = payments.reduce((acc, p) => acc + p.amount, 0);
    const lastPurchaseDate = purchases.length > 0 ? purchases[0].purchaseDate : null;
    
    res.json({
      supplier,
      stats: {
        totalPurchases,
        totalMaalSupplied,
        totalPurchaseAmount,
        totalPaidAmount,
        remainingPayable: supplier.outstanding < 0 ? Math.abs(supplier.outstanding) : 0,
        totalDiscountGiven,
        lastPurchaseDate
      },
      purchases,
      payments
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch supplier analysis' });
  }
});

app.delete('/api/purchases/:id', async (req, res) => {
  try {
    const { id } = req.params;
    await prisma.$transaction(async (tx) => {
      const purchase = await tx.purchase.findUnique({
        where: { id: Number(id) },
        include: { items: true }
      });
      if (!purchase) throw new Error('Purchase not found');

      for (const item of purchase.items) {
        await tx.inventoryItem.update({
          where: { id: item.inventoryItemId },
          data: {
            quantity: { decrement: item.quantity },
            totalPurchaseQuantity: { decrement: item.quantity }
          }
        });
      }

      // Original purchase impact was: outstanding - totalAmount + amountPaid.
      // Reverse should be: outstanding + totalAmount - amountPaid.
      await tx.party.update({
        where: { id: purchase.partyId },
        data: { outstanding: { increment: purchase.totalAmount - purchase.amountPaid } }
      });

      await tx.transaction.create({
        data: {
          partyId: purchase.partyId,
          type: 'PURCHASE_REVERSAL',
          amount: purchase.totalAmount,
          description: `Reversal of deleted purchase ${purchase.purchaseId || purchase.billNumber || purchase.id}`,
          referenceNumber: purchase.purchaseId || purchase.billNumber || String(purchase.id),
          date: new Date()
        }
      });

      await tx.purchase.delete({ where: { id: Number(id) } });
    });
    res.json({ success: true, message: 'Purchase deleted and inventory/khata reversed successfully' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to delete purchase' });
  }
});

// -- Advanced Sales / POS APIs --
app.get('/api/sales', async (req, res) => {
  try {
    const sales = await prisma.transaction.findMany({
      where: { type: 'SALE' },
      include: { 
        party: true, 
        Items: { include: { inventoryItem: true } } 
      },
      orderBy: { date: 'desc' }
    });
    res.json(sales);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch sales' });
  }
});

app.post('/api/sales', async (req, res) => {
  try {
    const { partyId, newCustomer, items, discount = 0, freight = 0, amountPaid = 0, paymentMethod = 'CASH' } = req.body;
    
    const parsedDiscount = parseFloat(discount) || 0;
    const parsedFreight = parseFloat(freight) || 0;
    const parsedAmountPaid = parseFloat(amountPaid) || 0;

    // Calculate item total
    const itemTotal = items.reduce((acc: number, item: any) => acc + (parseFloat(item.quantity) * parseFloat(item.rate)), 0);
    const grandTotal = itemTotal - parsedDiscount + parsedFreight;

    const result = await prisma.$transaction(async (tx) => {
      let finalPartyId = Number(partyId);

      if (newCustomer) {
        const openingBalance = parseFloat(newCustomer.openingBalance) || 0;
        const party = await tx.party.create({
          data: {
            name: newCustomer.name,
            type: 'BUYER',
            phone: newCustomer.phone || null,
            shopName: newCustomer.shopName || null,
            city: newCustomer.city || null,
            address: newCustomer.address || null,
            openingBalance: openingBalance,
            outstanding: openingBalance,
            status: 'ACTIVE'
          }
        });
        
        if (openingBalance !== 0) {
          await tx.transaction.create({
            data: {
              partyId: party.id,
              type: 'OPENING_BALANCE',
              amount: Math.abs(openingBalance),
              description: 'Account Opening Balance',
              date: new Date()
            }
          });
        }
        finalPartyId = party.id;
      }

      // 1. Create the SALE transaction
      // Generate Sale ID (SALE-YYYY-XXXX)
      const year = new Date().getFullYear();
      const count = await tx.transaction.count({ where: { type: 'SALE' } });
      const saleNumber = (count + 1).toString().padStart(4, '0');
      const invoiceId = `SALE-${year}-${saleNumber}`;

      let newSale = await tx.transaction.create({
        data: {
          partyId: finalPartyId,
          type: 'SALE',
          amount: grandTotal,
          description: `Sale Bill (Discount: ${parsedDiscount}, Freight: ${parsedFreight})`,
          invoiceId: invoiceId,
          discount: parsedDiscount,
          freight: parsedFreight,
          amountPaid: parsedAmountPaid,
          paymentMethod,
          date: new Date(),
          Items: {
            create: items.map((item: any) => ({
              inventoryItemId: Number(item.inventoryItemId),
              bags: item.bags ? parseFloat(item.bags) : null,
              weightPerUnit: item.weightPerBag ? parseFloat(item.weightPerBag) : null,
              unit: item.unit || null,
              note: item.note || null,
              bagWeights: parseBagWeights(item.bagWeights || item.bagWeightsText).length ? JSON.stringify(parseBagWeights(item.bagWeights || item.bagWeightsText)) : null,
              bagPriceBreakdown: parseBagWeights(item.bagWeights || item.bagWeightsText).length ? JSON.stringify(buildBagPriceBreakdown(parseBagWeights(item.bagWeights || item.bagWeightsText), item.rate)) : null,
              quantity: itemQuantityFromBags(item),
              rate: parseFloat(item.rate),
              total: itemQuantityFromBags(item) * parseFloat(item.rate)
            }))
          }
        },
        include: { Items: { include: { inventoryItem: true } }, party: true }
      });

      // Update with authentic Bill ID
      newSale = await tx.transaction.update({
        where: { id: newSale.id },
        data: { description: `Sale Bill #${newSale.id} (Discount: ${parsedDiscount}, Freight: ${parsedFreight})` },
        include: { Items: { include: { inventoryItem: true } }, party: true }
      });

      // 2. Decrement inventory and keep stock value/profit in sync
      for (const item of items) {
        const invBefore = await tx.inventoryItem.findUnique({ where: { id: Number(item.inventoryItemId) } });
        const soldQty = itemQuantityFromBags(item);
        const newQty = Math.max(0, Number(invBefore?.quantity || 0) - soldQty);
        await tx.inventoryItem.update({
          where: { id: Number(item.inventoryItemId) },
          data: {
            quantity: { decrement: soldQty },
            stockValue: Number((newQty * Number(invBefore?.purchaseRate || 0)).toFixed(2)),
            potentialProfit: Number((newQty * Math.max(0, Number(invBefore?.sellingPrice || 0) - Number(invBefore?.purchaseRate || 0))).toFixed(2)),
            totalSoldQuantity: { increment: soldQty }
          }
        });
      }

      // 3. Update Party Outstanding (+ for sale, - for payment)
      await tx.party.update({
        where: { id: finalPartyId },
        data: { outstanding: { increment: grandTotal } }
      });

      // 4. Create PAYMENT_IN if paid
      if (parsedAmountPaid > 0) {
        await tx.transaction.create({
          data: {
            partyId: finalPartyId,
            type: 'PAYMENT_IN',
            amount: parsedAmountPaid,
            description: `Payment against Sale #${newSale.id}`,
            paymentMethod: paymentMethod,
            date: new Date()
          }
        });

        await tx.party.update({
          where: { id: finalPartyId },
          data: { outstanding: { decrement: parsedAmountPaid } }
        });
      }

      return newSale;
    });

    res.json(result);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to create sale' });
  }
});
// -- Advanced Party Khata APIs --
app.get('/api/parties', async (req, res) => {
  try {
    const { search } = req.query;
    let whereClause: any = {};
    if (search) {
      const searchStr = String(search);
      whereClause.OR = [
        { name: { contains: searchStr } },
        { shopName: { contains: searchStr } },
        { phone: { contains: searchStr } }
      ];
    }
    const parties = await prisma.party.findMany({
      where: whereClause,
      orderBy: { outstanding: 'desc' }
    });
    res.json(parties);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch parties' });
  }
});

app.get('/api/customers', async (req, res) => {
  try {
    const customers = await prisma.party.findMany({ where: { OR: [{ type: 'BUYER' }, { type: 'BOTH' }] } });
    res.json(customers);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch customers' });
  }
});

app.post('/api/customers/quick-add', async (req, res) => {
  try {
    const data = req.body;
    const openingBalance = parseFloat(data.openingBalance) || 0;
    
    const result = await prisma.$transaction(async (tx) => {
      const newCustomer = await tx.party.create({
        data: {
          name: data.name,
          type: 'BUYER',
          phone: data.phone || null,
          shopName: data.shopName || null,
          city: data.city || null,
          address: data.address || null,
          openingBalance: openingBalance,
          outstanding: openingBalance,
          status: 'ACTIVE'
        }
      });
      
      if (openingBalance > 0) {
        await tx.transaction.create({
          data: {
            partyId: newCustomer.id,
            type: 'OPENING_BALANCE',
            amount: openingBalance,
            description: 'Account Opening Balance (Receivable)',
            date: new Date()
          }
        });
      }
      return newCustomer;
    });
    
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: 'Failed to quick add customer' });
  }
});

app.get('/api/suppliers', async (req, res) => {
  try {
    const { search } = req.query;
    let whereClause: any = { OR: [{ type: 'SELLER' }, { type: 'BOTH' }] };
    if (search) {
      const s = String(search);
      whereClause = {
        AND: [
          { OR: [{ type: 'SELLER' }, { type: 'BOTH' }] },
          { OR: [
            { name: { contains: s } },
            { shopName: { contains: s } },
            { phone: { contains: s } }
          ]}
        ]
      };
    }
    const suppliers = await prisma.party.findMany({
      where: whereClause,
      orderBy: { outstanding: 'asc' } // most payable first
    });
    res.json(suppliers);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch suppliers' });
  }
});

app.post('/api/parties', async (req, res) => {
  try {
    const data = req.body;
    const openingBalance = parseFloat(data.openingBalance) || 0;
    
    const result = await prisma.$transaction(async (tx) => {
      const newParty = await tx.party.create({
        data: {
          name: data.name,
          type: data.type,
          phone: data.phone,
          shopName: data.shopName,
          cnic: data.cnic,
          ntn: data.ntn,
          city: data.city,
          address: data.address,
          creditLimit: parseFloat(data.creditLimit) || 0,
          openingBalance: openingBalance,
          outstanding: openingBalance,
          status: data.status || 'ACTIVE'
        }
      });
      
      if (openingBalance !== 0) {
        await tx.transaction.create({
          data: {
            partyId: newParty.id,
            type: 'OPENING_BALANCE',
            amount: Math.abs(openingBalance), // Handle negative opening balances in logic
            description: 'Account Opening Balance',
            date: new Date()
          }
        });
      }
      return newParty;
    });
    
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: 'Failed to create party' });
  }
});

app.get('/api/parties/:id/ledger', async (req, res) => {
  try {
    const { id } = req.params;
    const party = await prisma.party.findUnique({ where: { id: Number(id) } });
    if (!party) return res.status(404).json({ error: 'Not found' });
    
    const transactions = await prisma.transaction.findMany({
      where: { partyId: Number(id) },
      orderBy: { date: 'asc' }
    });
    
    let runningBalance = 0;
    const ledgerWithBalance = transactions.map(tx => {
      if (tx.type === 'PURCHASE' || tx.type === 'SALE' || tx.type === 'OPENING_BALANCE') {
         runningBalance += tx.amount;
         return { ...tx, dr: tx.amount, cr: 0, runningBalance };
      } else if (tx.type === 'PAYMENT_IN' || tx.type === 'PAYMENT_OUT') {
         runningBalance -= tx.amount;
         return { ...tx, dr: 0, cr: tx.amount, runningBalance };
      }
      return { ...tx, runningBalance };
    });
    
    res.json({ party, ledger: ledgerWithBalance });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch ledger' });
  }
});

// (old analysis endpoint replaced by new one added at the top of supplier section)

app.get('/api/customers/:id/analysis', async (req, res) => {
  try {
    const { id } = req.params;
    const customer = await prisma.party.findUnique({ where: { id: Number(id) } });
    if (!customer) return res.status(404).json({ error: 'Customer not found' });
    
    // Ledger
    const transactions = await prisma.transaction.findMany({
      where: { partyId: Number(id) },
      orderBy: { date: 'asc' }
    });
    
    let runningBalance = 0;
    const ledger = transactions.map(tx => {
      if (tx.type === 'PURCHASE' || tx.type === 'SALE' || tx.type === 'OPENING_BALANCE') {
         runningBalance += tx.amount;
         return { ...tx, dr: tx.amount, cr: 0, runningBalance };
      } else if (tx.type === 'PAYMENT_IN' || tx.type === 'PAYMENT_OUT') {
         runningBalance -= tx.amount;
         return { ...tx, dr: 0, cr: tx.amount, runningBalance };
      }
      return { ...tx, runningBalance };
    });

    // Sales Analysis
    const salesTransactions = await prisma.transaction.findMany({
      where: { partyId: Number(id), type: 'SALE' },
      include: { Items: { include: { inventoryItem: true } } },
      orderBy: { date: 'desc' }
    });

    const itemStats: Record<string, { variant: string, millName: string, totalBags: number, totalQuantity: number, totalValue: number, unit: string }> = {};
    let totalDiscountDerived = 0;

    for (const sale of salesTransactions) {
      for (const item of sale.Items) {
        const v = item.inventoryItem.variant;
        if (!itemStats[v]) {
          itemStats[v] = { variant: v, millName: item.inventoryItem.millName || '-', totalBags: 0, totalQuantity: 0, totalValue: 0, unit: item.unit || 'Kg' };
        }
        itemStats[v].totalBags += (item.bags || 0);
        itemStats[v].totalQuantity += item.quantity;
        itemStats[v].totalValue += item.total;
      }
    }

    res.json({
      customer,
      ledger,
      itemStats: Object.values(itemStats),
      salesHistory: salesTransactions
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch customer analysis' });
  }
});

app.post('/api/parties/:id/transactions', async (req, res) => {
  try {
    const { id } = req.params;
    const { type, amount, description, paymentMethod, referenceNumber, date } = req.body;
    const parsedAmount = parseFloat(amount);
    
    const result = await prisma.$transaction(async (tx) => {
      const party = await tx.party.findUnique({ where: { id: Number(id) }});
      if(!party) throw new Error("Party not found");
      
      const newTx = await tx.transaction.create({
        data: {
          partyId: Number(id),
          type,
          amount: parsedAmount,
          description,
          paymentMethod,
          referenceNumber,
          date: date ? new Date(date) : new Date()
        }
      });
      
      let outstandingDelta = 0;
      if (type === 'SALE') outstandingDelta = parsedAmount; // customer owes us more
      if (type === 'PAYMENT_IN') outstandingDelta = -parsedAmount; // customer paid us
      if (type === 'PURCHASE') outstandingDelta = -parsedAmount; // we owe supplier more
      if (type === 'PAYMENT_OUT') outstandingDelta = parsedAmount; // we paid supplier, payable reduces
      if (type === 'OPENING_BALANCE') outstandingDelta = party.type === 'SELLER' ? -parsedAmount : parsedAmount;
      
      await tx.party.update({
        where: { id: Number(id) },
        data: { outstanding: { increment: outstandingDelta } }
      });
      
      return newTx;
    });
    
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: 'Failed to add transaction' });
  }
});

app.delete('/api/parties/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const txCount = await prisma.transaction.count({ where: { partyId: Number(id) } });
    
    if (txCount > 0) {
      return res.status(400).json({ error: 'Cannot delete party with existing transactions. Please deactivate instead.' });
    }
    
    await prisma.party.delete({ where: { id: Number(id) } });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete party' });
  }
});

// -- POS Specialized APIs --

app.get('/api/pos/items/search', async (req, res) => {
  try {
    const { q } = req.query;
    const s = String(q || '');
    
    if (!s) {
      return res.json([]);
    }

    const items = await prisma.inventoryItem.findMany({
      where: {
        status: 'ACTIVE',
        quantity: { gt: 0 },
        OR: [
          { variant: { contains: s } },
          { category: { contains: s } },
          { lotNumber: { contains: s } },
          { millName: { contains: s } },
          { yarnCount: { contains: s } },
          { color: { contains: s } },
          { notes: { contains: s } },
          { supplierName: { contains: s } }
        ]
      },
      orderBy: { quantity: 'desc' },
      take: 20
    });
    
    res.json(items);
  } catch (error) {
    res.status(500).json({ error: 'Failed to search POS items' });
  }
});

app.get('/api/pos/recent-items', async (req, res) => {
  try {
    // Just fetch the top 20 items by quantity for now, or recently updated
    const items = await prisma.inventoryItem.findMany({
      where: { status: 'ACTIVE', quantity: { gt: 0 } },
      orderBy: { updatedAt: 'desc' },
      take: 20
    });
    res.json(items);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch recent POS items' });
  }
});

app.get('/api/pos/today-summary', async (req, res) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const sales = await prisma.transaction.findMany({
      where: {
        type: 'SALE',
        date: { gte: today }
      },
      include: { Items: true }
    });

    const payments = await prisma.transaction.findMany({
      where: {
        type: 'PAYMENT_IN',
        date: { gte: today }
      }
    });

    const totalSales = sales.reduce((acc, sale) => acc + sale.amount, 0);
    const cashReceived = payments.reduce((acc, pay) => acc + pay.amount, 0);
    
    // Calculate udhar accurately by inspecting payment vs sale amounts
    const totalUdhar = totalSales - cashReceived; // Simplification for today

    let itemsSold = 0;
    sales.forEach(sale => {
      sale.Items.forEach(item => {
        itemsSold += item.quantity;
      });
    });

    const lowStockCount = await prisma.inventoryItem.count({ where: { status: 'ACTIVE', quantity: { lt: 50 } } });

    res.json({
      todaySales: totalSales,
      cashReceived,
      todayUdhar: totalUdhar > 0 ? totalUdhar : 0,
      itemsSold,
      lowStockCount
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch POS today summary' });
  }
});

app.get('/api/dashboard', async (req, res) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const totalParties = await prisma.party.count({ where: { status: 'ACTIVE' } });
    const allParties = await prisma.party.findMany({ where: { status: 'ACTIVE' } });
    const totalReceivable = allParties.filter(p => p.outstanding > 0).reduce((acc, p) => acc + p.outstanding, 0);
    const totalPayable = allParties.filter(p => p.outstanding < 0).reduce((acc, p) => acc + Math.abs(p.outstanding), 0);
    const activeCommittees = await prisma.committee.count({ where: { status: 'ACTIVE' } });
    const lowStockCount = await prisma.inventoryItem.count({ where: { status: 'ACTIVE', quantity: { lte: 10 } } });

    const todaySalesRows = await prisma.transaction.findMany({ where: { type: 'SALE', date: { gte: today } }, include: { Items: { include: { inventoryItem: true } } } });
    const dailySales = todaySalesRows.reduce((acc, sale) => acc + sale.amount, 0);
    const grossProfit = todaySalesRows.reduce((acc, sale) => {
      const itemsProfit = sale.Items.reduce((sum, item) => {
        const cost = Number(item.inventoryItem?.purchaseRate || 0) * Number(item.quantity || 0);
        return sum + (Number(item.total || 0) - cost);
      }, 0);
      return acc + itemsProfit;
    }, 0);

    const todayPurchasesAgg = await prisma.purchase.aggregate({
      where: { purchaseDate: { gte: today } },
      _sum: { totalAmount: true }
    });

    const inventory = await prisma.inventoryItem.findMany({ where: { status: 'ACTIVE' } });
    const inventoryValue = inventory.reduce((acc, item) => acc + (item.quantity * item.purchaseRate), 0);

    res.json({
      totalParties,
      totalOutstanding: totalReceivable,
      totalReceivable,
      totalPayable,
      activeCommittees,
      lowStockCount,
      grossProfit,
      dailySales,
      todayPurchases: todayPurchasesAgg._sum.totalAmount || 0,
      netCapital: inventoryValue + totalReceivable - totalPayable
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch dashboard metrics' });
  }
});


app.get('/api/inventory/:id/details', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const item = await prisma.inventoryItem.findUnique({
      where: { id },
      include: {
        PurchaseItems: { include: { purchase: { include: { party: true } } }, orderBy: { id: 'desc' }, take: 20 },
        TransactionItems: { include: { transaction: { include: { party: true } } }, orderBy: { id: 'desc' }, take: 20 }
      }
    });
    if (!item) return res.status(404).json({ error: 'Inventory item not found' });
    const stockValue = Number(item.quantity || 0) * Number(item.purchaseRate || 0);
    const potentialProfit = Number(item.quantity || 0) * Math.max(0, Number(item.sellingPrice || 0) - Number(item.purchaseRate || 0));
    const purchaseHistory = item.PurchaseItems.map(pi => ({
      id: pi.id,
      purchaseId: pi.purchase?.purchaseId,
      date: pi.purchase?.purchaseDate,
      supplier: pi.purchase?.party?.name,
      bags: pi.bags,
      weightPerUnit: pi.weightPerUnit,
      bagWeights: pi.bagWeights,
      quantity: pi.quantity,
      rate: pi.rate,
      total: pi.total,
      note: pi.note
    }));
    const saleHistory = item.TransactionItems.map(si => ({
      id: si.id,
      invoiceId: si.transaction?.invoiceId,
      date: si.transaction?.date,
      customer: si.transaction?.party?.name,
      bags: si.bags,
      weightPerUnit: si.weightPerUnit,
      bagWeights: si.bagWeights,
      quantity: si.quantity,
      rate: si.rate,
      total: si.total,
      note: si.note
    }));
    let currentBagWeights: any[] = [];
    let currentBagBreakdown: any[] = [];
    try { currentBagWeights = item.bagWeights ? JSON.parse(item.bagWeights) : []; } catch {}
    try { currentBagBreakdown = item.bagPriceBreakdown ? JSON.parse(item.bagPriceBreakdown) : []; } catch {}
    res.json({ item: { ...item, currentBagWeights, currentBagBreakdown }, metrics: { stockValue, potentialProfit, totalBags: currentBagWeights.length || item.totalBags || 0 }, purchaseHistory, saleHistory });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch inventory item details' });
  }
});

app.get('/api/inventory/stats', async (req, res) => {
  try {
    const inventory = await prisma.inventoryItem.findMany({ where: { status: 'ACTIVE' } });
    let totalStockKG = 0;
    let totalValuation = 0;
    let totalPotentialProfit = 0;
    
    inventory.forEach(item => {
      if (item.unit.toLowerCase() === 'kg' || item.unit.toLowerCase() === 'kgs') {
        totalStockKG += item.quantity;
      }
      totalValuation += Number(item.stockValue || (item.quantity * item.purchaseRate));
      totalPotentialProfit += Number(item.potentialProfit || (item.quantity * (item.sellingPrice - item.purchaseRate)));
    });

    const purchases = await prisma.purchase.aggregate({
      _sum: { totalAmount: true }
    });
    const totalPurchasesAmount = purchases._sum.totalAmount || 0;
    const totalMargin = totalValuation > 0 ? (totalPotentialProfit / totalValuation) * 100 : 0;
    
    res.json({
      totalStockKG,
      totalValuation,
      totalPotentialProfit,
      totalPurchasesAmount,
      totalMargin
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch inventory stats' });
  }
});



// -- Advanced Dashboard, Reports & Settings APIs --

type ReportDefinition = {
  key: string;
  title: string;
  category: string;
  source: string;
  period?: string;
  description: string;
};

const money = (n: any) => Number(n || 0);
const sum = (arr: any[], fn: (row: any) => number) => arr.reduce((acc, row) => acc + fn(row), 0);

const getPeriodStart = (period?: string) => {
  const now = new Date();
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (period === 'today') return start;
  if (period === 'yesterday') {
    start.setDate(start.getDate() - 1);
    return start;
  }
  if (period === 'week') {
    start.setDate(start.getDate() - 7);
    return start;
  }
  if (period === 'month') {
    return new Date(now.getFullYear(), now.getMonth(), 1);
  }
  if (period === 'year') {
    return new Date(now.getFullYear(), 0, 1);
  }
  return null;
};

const buildReportDefinitions = (): ReportDefinition[] => {
  const defs: ReportDefinition[] = [];
  const add = (category: string, source: string, items: Array<[string,string,string,string?]>) => {
    items.forEach(([key, title, description, period]) => defs.push({ key, title, category, source, period, description }));
  };

  add('Sales & Billing', 'sales', [
    ['sales-today', 'Today Sales Summary', 'All invoices generated today with paid and udhar amount.', 'today'],
    ['sales-yesterday', 'Yesterday Sales Summary', 'Previous day invoice and payment summary.', 'yesterday'],
    ['sales-week', 'Last 7 Days Sales', 'Sales trend and invoices for the last seven days.', 'week'],
    ['sales-month', 'Current Month Sales', 'Complete current month sales performance.', 'month'],
    ['sales-year', 'Current Year Sales', 'Year-to-date sales summary.', 'year'],
    ['sales-all', 'All Sales Register', 'Every sale invoice with customer and amount details.'],
    ['sales-udhar', 'Udhar Sales Report', 'Sales where remaining amount is still receivable.'],
    ['sales-cash', 'Cash Sales Report', 'Sales with received cash/payment records.'],
    ['sales-top-invoices', 'Top Sale Invoices', 'Highest-value sale bills.'],
    ['sales-item-breakdown', 'Sale Item Breakdown', 'Item-wise quantity, rate and total in sales.']
  ]);

  add('Purchase & Supplier', 'purchases', [
    ['purchase-today', 'Today Purchases', 'Purchases entered today.', 'today'],
    ['purchase-week', 'Last 7 Days Purchases', 'Purchase activity in the last seven days.', 'week'],
    ['purchase-month', 'Current Month Purchases', 'All purchases this month.', 'month'],
    ['purchase-year', 'Current Year Purchases', 'Year-to-date purchase value.', 'year'],
    ['purchase-all', 'All Purchase Records', 'Every purchase invoice and supplier reference.'],
    ['purchase-unpaid', 'Unpaid Purchases', 'Purchases with remaining payable/udhar.'],
    ['purchase-paid', 'Paid Purchases', 'Purchases that are fully or mostly paid.'],
    ['purchase-discount', 'Supplier Discount Report', 'Purchases showing supplier discounts.'],
    ['purchase-stock-in', 'Stock In From Purchases', 'Quantity received from purchase records.'],
    ['purchase-top-suppliers', 'Top Purchase Suppliers', 'Suppliers with highest purchase value.']
  ]);

  add('Inventory & Stock', 'inventory', [
    ['inventory-current-stock', 'Current Stock Report', 'All active stock items with quantity and rate.'],
    ['inventory-low-stock', 'Low Stock Items', 'Items at or below reorder level.'],
    ['inventory-out-stock', 'Out of Stock Items', 'Items with zero or negative stock.'],
    ['inventory-valuation', 'Inventory Valuation', 'Stock value based on purchase rate.'],
    ['inventory-profit-potential', 'Potential Profit Report', 'Expected profit from available stock.'],
    ['inventory-margin', 'Item Margin Report', 'Purchase rate, sale rate and margin per item.'],
    ['inventory-category', 'Category Wise Stock', 'Stock grouped by yarn/category.'],
    ['inventory-supplier-reference', 'Supplier-wise Stock', 'Inventory items linked with supplier names.'],
    ['inventory-recent-updated', 'Recently Updated Stock', 'Items recently updated or purchased.'],
    ['inventory-dead-stock', 'Dead / Slow Stock Indicator', 'Items with stock but no recent sale movement.']
  ]);

  add('Customer Receivables', 'customers', [
    ['customer-all', 'All Customers', 'Customer profiles and balances.'],
    ['customer-receivable', 'Customers Receivable', 'Customers who owe money to the business.'],
    ['customer-top-due', 'Top Due Customers', 'Highest customer udhar balances.'],
    ['customer-zero-balance', 'Zero Balance Customers', 'Customers with no current udhar.'],
    ['customer-credit-limit', 'Credit Limit Watch', 'Customers near or above credit limits.'],
    ['customer-sales-history', 'Customer Sales History', 'Customer-wise sales value.'],
    ['customer-payment-history', 'Customer Payment History', 'Payments received from customers.'],
    ['customer-city-wise', 'City Wise Customers', 'Customers grouped by city.'],
    ['customer-shop-wise', 'Shop / Company Customers', 'Customers with shop/company details.'],
    ['customer-new', 'New Customers', 'Recently added customer records.']
  ]);

  add('Supplier Payables', 'suppliers', [
    ['supplier-all', 'All Suppliers', 'Supplier profiles and current payable.'],
    ['supplier-payable', 'Suppliers Payable', 'Suppliers whom business has to pay.'],
    ['supplier-top-payable', 'Top Payable Suppliers', 'Highest supplier payable balances.'],
    ['supplier-zero-balance', 'Zero Balance Suppliers', 'Suppliers with no current payable.'],
    ['supplier-purchase-history', 'Supplier Purchase History', 'Supplier-wise purchase records.'],
    ['supplier-payment-history', 'Supplier Payment History', 'Payments made to suppliers.'],
    ['supplier-discount', 'Supplier Discount Summary', 'Discounts received from suppliers.'],
    ['supplier-city-wise', 'City Wise Suppliers', 'Suppliers grouped by city.'],
    ['supplier-item-wise', 'Items Supplied By Supplier', 'Maal supplied with quantity details.'],
    ['supplier-new', 'New Suppliers', 'Recently added suppliers.']
  ]);

  add('Khata & Ledger', 'khata', [
    ['khata-all-parties', 'All Parties Khata', 'All buyers, sellers and both type parties.'],
    ['khata-receivable-payable', 'Receivable vs Payable', 'Complete business balance comparison.'],
    ['khata-opening-balance', 'Opening Balance Report', 'Party accounts created with opening balances.'],
    ['khata-payments-in', 'Payments Received', 'All customer payment-in records.'],
    ['khata-payments-out', 'Payments Paid', 'All supplier payment-out records.'],
    ['khata-adjustments', 'Adjustments & Reversals', 'Reversal and adjustment entries.'],
    ['khata-negative-balance', 'Payable Balance Parties', 'Parties showing negative balance.'],
    ['khata-positive-balance', 'Receivable Balance Parties', 'Parties showing positive balance.'],
    ['khata-high-risk', 'High Udhar Risk', 'Customers with large receivable balances.'],
    ['khata-net-position', 'Net Business Position', 'Receivable minus payable position.']
  ]);

  add('Payments & Cash Flow', 'payments', [
    ['payment-today', 'Today Payments', 'All payments received and paid today.', 'today'],
    ['payment-week', 'Last 7 Days Payments', 'Payment flow for last seven days.', 'week'],
    ['payment-month', 'Current Month Payments', 'Current month payment summary.', 'month'],
    ['payment-in', 'Payment In Report', 'Money received from customers.'],
    ['payment-out', 'Payment Out Report', 'Money paid to suppliers.'],
    ['payment-cash', 'Cash Method Report', 'Transactions made through cash.'],
    ['payment-bank', 'Bank Method Report', 'Transactions made through bank.'],
    ['payment-reference', 'Payment Reference Report', 'Payments with reference numbers.'],
    ['payment-proof', 'Payment Proof Report', 'Payments with proof images/attachments.'],
    ['payment-net-cash', 'Net Cash Flow', 'Payment in minus payment out.']
  ]);

  add('Profit & Margin', 'profit', [
    ['profit-today', 'Today Profit Estimate', 'Profit estimate from today sales.', 'today'],
    ['profit-week', 'Last 7 Days Profit', 'Profit estimate from last seven days.', 'week'],
    ['profit-month', 'Current Month Profit', 'Profit estimate from current month.', 'month'],
    ['profit-year', 'Current Year Profit', 'Year-to-date profit estimate.', 'year'],
    ['profit-item-wise', 'Item Wise Profit', 'Profit based on sale rate minus purchase rate.'],
    ['profit-customer-wise', 'Customer Wise Profit', 'Profit estimate by customer.'],
    ['profit-category-wise', 'Category Wise Profit', 'Profit estimate by inventory category.'],
    ['profit-low-margin', 'Low Margin Items', 'Items with weak sale margin.'],
    ['profit-high-margin', 'High Margin Items', 'Items with strongest margin.'],
    ['profit-potential-stock', 'Potential Stock Profit', 'Expected profit from unsold stock.']
  ]);

  add('Committee / Besi', 'committee', [
    ['committee-active', 'Active Committees', 'All currently active committee/BC groups.'],
    ['committee-completed', 'Completed Committees', 'Completed or archived committee records.'],
    ['committee-participants', 'Committee Participants', 'Participants across all committees.'],
    ['committee-collections', 'Committee Collections', 'Paid, partial and pending collection rows.'],
    ['committee-pending', 'Committee Pending Payments', 'Participants with pending committee installments.'],
    ['committee-paid', 'Committee Paid Participants', 'Paid committee collections.'],
    ['committee-winners', 'Committee Winners History', 'Winner history for all committees.'],
    ['committee-payouts', 'Committee Payouts', 'Winner payout records and status.'],
    ['committee-monthly', 'Committee Monthly History', 'Month-wise committee summary.'],
    ['committee-pool', 'Committee Pool Summary', 'Pool value, collected and pending values.']
  ]);

  return defs;
};

const reportDefinitions = buildReportDefinitions();

const getSettingsPaths = () => {
  const dataDir = process.env.NETLIFY ? path.join('/tmp', 'iqbal-jutt-data') : path.join(process.cwd(), 'data');
  const backupDir = path.join(dataDir, 'backups');
  const settingsFile = path.join(dataDir, 'software-settings.json');
  const lastAutoFile = path.join(dataDir, '.last-auto-backup');
  const dbPath = path.join(process.cwd(), 'prisma', 'dev.db');
  return { dataDir, backupDir, settingsFile, lastAutoFile, dbPath };
};

const ensureDataFolders = () => {
  const { dataDir, backupDir } = getSettingsPaths();
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });
};

const defaultSoftwareSettings = {
  businessName: 'IQBAL JUTT TRADER',
  businessPhone: '0300-1234567',
  businessAddress: 'Main Yarn Market',
  city: 'Sanghar',
  currency: 'Rs',
  invoiceNote: 'Thank you for your business.',
  lowStockLevel: 10,
  autoBackupEnabled: true,
  backupTime: '23:30',
  allowDataReset: true,
  requireResetConfirmation: true
};

const readSoftwareSettings = () => {
  ensureDataFolders();
  const { settingsFile } = getSettingsPaths();
  if (!fs.existsSync(settingsFile)) {
    fs.writeFileSync(settingsFile, JSON.stringify(defaultSoftwareSettings, null, 2));
    return defaultSoftwareSettings;
  }
  try {
    return { ...defaultSoftwareSettings, ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')) };
  } catch {
    return defaultSoftwareSettings;
  }
};

const writeSoftwareSettings = (settings: any) => {
  ensureDataFolders();
  const { settingsFile } = getSettingsPaths();
  const safe = { ...defaultSoftwareSettings, ...settings, businessName: fixedBrandName };
  fs.writeFileSync(settingsFile, JSON.stringify(safe, null, 2));
  return safe;
};

const createDatabaseBackup = (type: 'manual' | 'auto' | 'pre-reset' = 'manual') => {
  ensureDataFolders();
  const { backupDir, dbPath } = getSettingsPaths();
  if (!fs.existsSync(dbPath)) throw new Error('Database file not found');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `${type}-backup-${stamp}.db`;
  const dest = path.join(backupDir, fileName);
  fs.copyFileSync(dbPath, dest);
  return {
    fileName,
    type,
    createdAt: new Date().toISOString(),
    sizeBytes: fs.statSync(dest).size
  };
};

const listBackups = () => {
  ensureDataFolders();
  const { backupDir } = getSettingsPaths();
  return fs.readdirSync(backupDir)
    .filter(name => name.endsWith('.db'))
    .map(name => {
      const filePath = path.join(backupDir, name);
      const stat = fs.statSync(filePath);
      return { fileName: name, createdAt: stat.mtime.toISOString(), sizeBytes: stat.size };
    })
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
};

const createAutoBackupIfDue = () => {
  try {
    const settings = readSoftwareSettings();
    if (!settings.autoBackupEnabled) return;
    const { lastAutoFile } = getSettingsPaths();
    const today = new Date().toISOString().slice(0, 10);
    const last = fs.existsSync(lastAutoFile) ? fs.readFileSync(lastAutoFile, 'utf8').trim() : '';
    if (last !== today) {
      createDatabaseBackup('auto');
      fs.writeFileSync(lastAutoFile, today);
      console.log('Daily automatic backup completed.');
    }
  } catch (err) {
    console.error('Auto backup failed:', err);
  }
};

createAutoBackupIfDue();
setInterval(createAutoBackupIfDue, 60 * 60 * 1000);

app.get('/api/dashboard/advanced', async (req, res) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);

    const [parties, inventory, todaySales, monthSales, purchases, transactions, activeCommittees, pendingCollections] = await Promise.all([
      prisma.party.findMany({ where: { status: 'ACTIVE' } }),
      prisma.inventoryItem.findMany({ where: { status: 'ACTIVE' } }),
      prisma.transaction.findMany({ where: { type: 'SALE', date: { gte: today } }, include: { Items: { include: { inventoryItem: true } }, party: true } }),
      prisma.transaction.findMany({ where: { type: 'SALE', date: { gte: monthStart } }, include: { Items: { include: { inventoryItem: true } }, party: true } }),
      prisma.purchase.findMany({ include: { items: true, party: true } }),
      prisma.transaction.findMany({ include: { party: true } }),
      prisma.committee.count({ where: { status: 'ACTIVE' } }),
      prisma.committeeCollection.count({ where: { status: { in: ['PENDING', 'PARTIAL'] } } })
    ]);

    const receivable = parties.filter(p => p.outstanding > 0).reduce((a, p) => a + p.outstanding, 0);
    const payable = parties.filter(p => p.outstanding < 0).reduce((a, p) => a + Math.abs(p.outstanding), 0);
    const inventoryValue = inventory.reduce((a, i) => a + i.quantity * i.purchaseRate, 0);
    const potentialProfit = inventory.reduce((a, i) => a + i.quantity * (i.sellingPrice - i.purchaseRate), 0);
    const totalStockKg = inventory.filter(i => String(i.unit).toLowerCase().includes('kg')).reduce((a, i) => a + i.quantity, 0);
    const lowStock = inventory.filter(i => i.quantity <= i.reorderLevel).length;
    const outStock = inventory.filter(i => i.quantity <= 0).length;
    const todaySaleValue = todaySales.reduce((a, s) => a + s.amount, 0);
    const monthSaleValue = monthSales.reduce((a, s) => a + s.amount, 0);
    const todayReceived = transactions.filter(t => t.type === 'PAYMENT_IN' && t.date >= today).reduce((a, t) => a + t.amount, 0);
    const todayPaidOut = transactions.filter(t => t.type === 'PAYMENT_OUT' && t.date >= today).reduce((a, t) => a + t.amount, 0);
    const monthPurchaseValue = purchases.filter(p => p.purchaseDate >= monthStart).reduce((a, p) => a + p.totalAmount, 0);
    const totalPurchaseValue = purchases.reduce((a, p) => a + p.totalAmount, 0);
    const profitToday = todaySales.reduce((acc, sale) => acc + sale.Items.reduce((s, item) => s + (item.total - (item.inventoryItem?.purchaseRate || 0) * item.quantity), 0), 0);
    const profitMonth = monthSales.reduce((acc, sale) => acc + sale.Items.reduce((s, item) => s + (item.total - (item.inventoryItem?.purchaseRate || 0) * item.quantity), 0), 0);

    const topCustomers = parties.filter(p => p.outstanding > 0).sort((a,b) => b.outstanding - a.outstanding).slice(0, 5);
    const topSuppliers = parties.filter(p => p.outstanding < 0).sort((a,b) => Math.abs(b.outstanding) - Math.abs(a.outstanding)).slice(0, 5);
    const lowStockItems = inventory.filter(i => i.quantity <= i.reorderLevel).sort((a,b) => a.quantity - b.quantity).slice(0, 8);

    res.json({
      cards: [
        { title: 'Today Sales', value: todaySaleValue, type: 'money', note: 'POS sale value today' },
        { title: 'Today Cash/Jama', value: todayReceived, type: 'money', note: 'Payments received today' },
        { title: 'Today Paid Out', value: todayPaidOut, type: 'money', note: 'Supplier payments today' },
        { title: 'Today Profit', value: profitToday, type: 'money', note: 'Estimated profit from today sales' },
        { title: 'Month Sales', value: monthSaleValue, type: 'money', note: 'Current month sales' },
        { title: 'Month Purchases', value: monthPurchaseValue, type: 'money', note: 'Current month purchases' },
        { title: 'Month Profit', value: profitMonth, type: 'money', note: 'Estimated current month profit' },
        { title: 'Total Purchase Value', value: totalPurchaseValue, type: 'money', note: 'All purchase records' },
        { title: 'Customer Receivable', value: receivable, type: 'money', note: 'Customers ka udhar' },
        { title: 'Supplier Payable', value: payable, type: 'money', note: 'Suppliers ko dena hai' },
        { title: 'Net Khata Position', value: receivable - payable, type: 'money', note: 'Receivable minus payable' },
        { title: 'Inventory Valuation', value: inventoryValue, type: 'money', note: 'Current stock cost value' },
        { title: 'Potential Stock Profit', value: potentialProfit, type: 'money', note: 'Expected profit on current stock' },
        { title: 'Total Stock KG', value: totalStockKg, type: 'number', note: 'Available KG stock' },
        { title: 'Active Items', value: inventory.length, type: 'number', note: 'Sellable inventory variants' },
        { title: 'Low Stock Items', value: lowStock, type: 'number', note: 'Need reorder' },
        { title: 'Out of Stock', value: outStock, type: 'number', note: 'Zero stock items' },
        { title: 'Total Parties', value: parties.length, type: 'number', note: 'Customers and suppliers' },
        { title: 'Active Committees', value: activeCommittees, type: 'number', note: 'Ongoing Besi/BC' },
        { title: 'Committee Pending', value: pendingCollections, type: 'number', note: 'Pending/partial installments' }
      ],
      topCustomers,
      topSuppliers,
      lowStockItems,
      generatedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch advanced dashboard' });
  }
});

app.get('/api/reports/catalog', (req, res) => {
  const grouped = reportDefinitions.reduce((acc: any, report) => {
    acc[report.category] = acc[report.category] || [];
    acc[report.category].push(report);
    return acc;
  }, {});
  res.json({ totalReports: reportDefinitions.length, categories: grouped, reports: reportDefinitions });
});

app.get('/api/reports/run/:key', async (req, res) => {
  try {
    const report = reportDefinitions.find(r => r.key === req.params.key);
    if (!report) return res.status(404).json({ error: 'Report not found' });
    const start = getPeriodStart(report.period);
    let rows: any[] = [];
    let summary: any[] = [];

    if (report.source === 'sales') {
      const sales = await prisma.transaction.findMany({
        where: { type: 'SALE', ...(start ? { date: { gte: start } } : {}) },
        include: { party: true, Items: { include: { inventoryItem: true } } },
        orderBy: { date: 'desc' }
      });
      rows = sales.map(s => {
        const profit = s.Items.reduce((a, i) => a + (i.total - (i.inventoryItem?.purchaseRate || 0) * i.quantity), 0);
        return {
          date: s.date,
          invoice: s.invoiceId || `INV-${String(s.id).padStart(6, '0')}`,
          customer: s.party?.name || 'Walk-in',
          phone: s.party?.phone || '-',
          items: s.Items.length,
          quantity: s.Items.reduce((a, i) => a + i.quantity, 0),
          total: s.amount,
          paid: s.amountPaid || 0,
          udhar: Math.max(0, s.amount - (s.amountPaid || 0)),
          profit
        };
      });
      if (report.key.includes('udhar')) rows = rows.filter(r => r.udhar > 0);
      if (report.key.includes('cash')) rows = rows.filter(r => r.paid > 0);
      if (report.key.includes('top')) rows = rows.sort((a,b) => b.total - a.total).slice(0, 25);
      summary = [
        { label: 'Invoices', value: rows.length },
        { label: 'Sale Value', value: sum(rows, r => r.total), type: 'money' },
        { label: 'Paid', value: sum(rows, r => r.paid), type: 'money' },
        { label: 'Udhar', value: sum(rows, r => r.udhar), type: 'money' },
        { label: 'Profit', value: sum(rows, r => r.profit), type: 'money' }
      ];
    }

    if (report.source === 'purchases') {
      const purchases = await prisma.purchase.findMany({
        where: start ? { purchaseDate: { gte: start } } : {},
        include: { party: true, items: { include: { inventoryItem: true } } },
        orderBy: { purchaseDate: 'desc' }
      });
      rows = purchases.map(p => ({
        date: p.purchaseDate,
        purchaseId: p.purchaseId || p.billNumber || p.id,
        supplier: p.party?.name || '-',
        phone: p.party?.phone || '-',
        items: p.items.length,
        quantity: p.items.reduce((a, i) => a + i.quantity, 0),
        discount: p.totalDiscount,
        total: p.totalAmount,
        paid: p.amountPaid,
        payable: p.balanceDue,
        status: p.paymentStatus || p.status
      }));
      if (report.key.includes('unpaid')) rows = rows.filter(r => r.payable > 0);
      if (report.key.includes('paid')) rows = rows.filter(r => r.payable <= 0);
      if (report.key.includes('top')) rows = rows.sort((a,b) => b.total - a.total).slice(0, 25);
      summary = [
        { label: 'Purchase Bills', value: rows.length },
        { label: 'Purchase Value', value: sum(rows, r => r.total), type: 'money' },
        { label: 'Paid', value: sum(rows, r => r.paid), type: 'money' },
        { label: 'Payable', value: sum(rows, r => r.payable), type: 'money' },
        { label: 'Discount', value: sum(rows, r => r.discount), type: 'money' }
      ];
    }

    if (report.source === 'inventory') {
      const items = await prisma.inventoryItem.findMany({ where: { status: 'ACTIVE' }, orderBy: { updatedAt: 'desc' } });
      rows = items.map(i => ({
        item: i.variant,
        category: i.category,
        lot: i.lotNumber || '-',
        mill: i.millName || '-',
        stock: i.quantity,
        unit: i.unit,
        purchaseRate: i.purchaseRate,
        saleRate: i.sellingPrice,
        margin: i.sellingPrice - i.purchaseRate,
        valuation: i.quantity * i.purchaseRate,
        potentialProfit: i.quantity * (i.sellingPrice - i.purchaseRate),
        supplier: i.supplierName || '-',
        lastPurchaseId: i.lastPurchaseId || '-',
        reorderLevel: i.reorderLevel
      }));
      if (report.key.includes('low-stock')) rows = rows.filter(r => r.stock <= r.reorderLevel);
      if (report.key.includes('out-stock')) rows = rows.filter(r => r.stock <= 0);
      if (report.key.includes('valuation')) rows = rows.sort((a,b) => b.valuation - a.valuation);
      if (report.key.includes('profit')) rows = rows.sort((a,b) => b.potentialProfit - a.potentialProfit);
      if (report.key.includes('margin')) rows = rows.sort((a,b) => b.margin - a.margin);
      summary = [
        { label: 'Items', value: rows.length },
        { label: 'Total Stock', value: sum(rows, r => r.stock) },
        { label: 'Valuation', value: sum(rows, r => r.valuation), type: 'money' },
        { label: 'Potential Profit', value: sum(rows, r => r.potentialProfit), type: 'money' },
        { label: 'Low Stock', value: rows.filter(r => r.stock <= r.reorderLevel).length }
      ];
    }

    if (['customers', 'suppliers', 'khata'].includes(report.source)) {
      const parties = await prisma.party.findMany({ where: { status: 'ACTIVE' }, orderBy: { outstanding: 'desc' } });
      rows = parties.map(p => ({
        name: p.name,
        type: p.type,
        phone: p.phone || '-',
        shop: p.shopName || '-',
        city: p.city || '-',
        openingBalance: p.openingBalance,
        receivable: p.outstanding > 0 ? p.outstanding : 0,
        payable: p.outstanding < 0 ? Math.abs(p.outstanding) : 0,
        netBalance: p.outstanding,
        createdAt: p.createdAt
      }));
      if (report.source === 'customers') rows = rows.filter(r => r.type === 'BUYER' || r.type === 'BOTH');
      if (report.source === 'suppliers') rows = rows.filter(r => r.type === 'SELLER' || r.type === 'BOTH');
      if (report.key.includes('receivable') || report.key.includes('top-due') || report.key.includes('positive')) rows = rows.filter(r => r.receivable > 0);
      if (report.key.includes('payable') || report.key.includes('top-payable') || report.key.includes('negative')) rows = rows.filter(r => r.payable > 0);
      if (report.key.includes('zero-balance')) rows = rows.filter(r => r.receivable === 0 && r.payable === 0);
      if (report.key.includes('top')) rows = rows.sort((a,b) => (b.receivable + b.payable) - (a.receivable + a.payable)).slice(0, 25);
      summary = [
        { label: 'Parties', value: rows.length },
        { label: 'Receivable', value: sum(rows, r => r.receivable), type: 'money' },
        { label: 'Payable', value: sum(rows, r => r.payable), type: 'money' },
        { label: 'Net Position', value: sum(rows, r => r.netBalance), type: 'money' }
      ];
    }

    if (report.source === 'payments') {
      const transactions = await prisma.transaction.findMany({
        where: { type: { in: ['PAYMENT_IN', 'PAYMENT_OUT'] }, ...(start ? { date: { gte: start } } : {}) },
        include: { party: true },
        orderBy: { date: 'desc' }
      });
      rows = transactions.map(t => ({
        date: t.date,
        type: t.type === 'PAYMENT_IN' ? 'Received' : 'Paid Out',
        party: t.party?.name || '-',
        phone: t.party?.phone || '-',
        method: t.paymentMethod || '-',
        reference: t.referenceNumber || '-',
        amount: t.amount,
        description: t.description || '-'
      }));
      if (report.key.includes('payment-in')) rows = rows.filter(r => r.type === 'Received');
      if (report.key.includes('payment-out')) rows = rows.filter(r => r.type === 'Paid Out');
      if (report.key.includes('cash')) rows = rows.filter(r => String(r.method).toLowerCase().includes('cash'));
      if (report.key.includes('bank')) rows = rows.filter(r => String(r.method).toLowerCase().includes('bank'));
      summary = [
        { label: 'Payments', value: rows.length },
        { label: 'Received', value: sum(rows.filter(r => r.type === 'Received'), r => r.amount), type: 'money' },
        { label: 'Paid Out', value: sum(rows.filter(r => r.type === 'Paid Out'), r => r.amount), type: 'money' },
        { label: 'Net Cash', value: sum(rows, r => r.type === 'Received' ? r.amount : -r.amount), type: 'money' }
      ];
    }

    if (report.source === 'profit') {
      const sales = await prisma.transaction.findMany({
        where: { type: 'SALE', ...(start ? { date: { gte: start } } : {}) },
        include: { party: true, Items: { include: { inventoryItem: true } } },
        orderBy: { date: 'desc' }
      });
      rows = sales.flatMap(s => s.Items.map(i => ({
        date: s.date,
        invoice: s.invoiceId || s.id,
        customer: s.party?.name || '-',
        item: i.inventoryItem?.variant || '-',
        category: i.inventoryItem?.category || '-',
        quantity: i.quantity,
        saleRate: i.rate,
        purchaseRate: i.inventoryItem?.purchaseRate || 0,
        total: i.total,
        profit: i.total - (i.inventoryItem?.purchaseRate || 0) * i.quantity,
        marginPercent: i.total ? ((i.total - (i.inventoryItem?.purchaseRate || 0) * i.quantity) / i.total) * 100 : 0
      })));
      if (report.key.includes('low-margin')) rows = rows.filter(r => r.marginPercent < 10);
      if (report.key.includes('high-margin')) rows = rows.filter(r => r.marginPercent >= 20);
      summary = [
        { label: 'Sale Lines', value: rows.length },
        { label: 'Sales', value: sum(rows, r => r.total), type: 'money' },
        { label: 'Profit', value: sum(rows, r => r.profit), type: 'money' },
        { label: 'Avg Margin %', value: rows.length ? (sum(rows, r => r.marginPercent) / rows.length) : 0 }
      ];
    }

    if (report.source === 'committee') {
      const committees = await prisma.committee.findMany({
        include: { participants: true, months: { include: { collections: true, winners: { include: { participant: true, payout: true } } } } },
        orderBy: { createdAt: 'desc' }
      });
      rows = committees.map(c => {
        const collections = c.months.flatMap(m => m.collections);
        const winners = c.months.flatMap(m => m.winners);
        return {
          committee: c.name,
          status: c.status,
          participants: c.participants.length,
          installment: c.installmentAmount,
          totalPool: c.totalPool,
          collected: collections.reduce((a, col) => a + col.paidAmount, 0),
          pending: collections.reduce((a, col) => a + col.remainingAmount, 0),
          winners: winners.length,
          startDate: c.startDate,
          endDate: c.endDate || '-'
        };
      });
      if (report.key.includes('active')) rows = rows.filter(r => r.status === 'ACTIVE');
      if (report.key.includes('completed')) rows = rows.filter(r => r.status !== 'ACTIVE');
      summary = [
        { label: 'Committees', value: rows.length },
        { label: 'Total Pool', value: sum(rows, r => r.totalPool), type: 'money' },
        { label: 'Collected', value: sum(rows, r => r.collected), type: 'money' },
        { label: 'Pending', value: sum(rows, r => r.pending), type: 'money' }
      ];
    }

    res.json({ report, summary, rows, generatedAt: new Date().toISOString() });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to run report' });
  }
});


const backupTables = [
  'User','InventoryItem','Party','Transaction','TransactionItem','Purchase','PurchaseItem',
  'Committee','CommitteeParticipant','CommitteeMonth','CommitteeCollection','CommitteeWinner','CommitteePayout','CommitteeAuditLog',
  'Expense','Quotation','QuotationItem','StaffProfile','StaffSalaryPayment'
];

const exportJsonBackup = async (type = 'manual') => {
  await ensureExtraTables();
  const data: any = {};
  for (const table of backupTables) {
    try { data[table] = await prisma.$queryRawUnsafe(`SELECT * FROM "${table}" ORDER BY id ASC`); }
    catch { try { data[table] = await prisma.$queryRawUnsafe(`SELECT * FROM ${table} ORDER BY id ASC`); } catch { data[table] = []; } }
  }
  return {
    version: 2,
    type,
    app: 'IQBAL_JUTT_TRADER_POS_ERP',
    createdAt: new Date().toISOString(),
    database: isPostgres ? 'postgresql/neon' : 'sqlite',
    data
  };
};

const clearBusinessTablesForRestore = async (tx: any) => {
  const order = ['StaffSalaryPayment','QuotationItem','Quotation','Expense','CommitteeAuditLog','CommitteePayout','CommitteeWinner','CommitteeCollection','CommitteeMonth','CommitteeParticipant','Committee','TransactionItem','Transaction','PurchaseItem','Purchase','InventoryItem','Party'];
  for (const table of order) await tx.$executeRawUnsafe(`DELETE FROM "${table}"`).catch(async () => tx.$executeRawUnsafe(`DELETE FROM ${table}`).catch(() => {}));
};

app.get('/api/settings', async (req, res) => {
  try {
    const settings = readSoftwareSettings();
    const backups = listBackups();
    const [inventoryCount, partyCount, salesCount, purchaseCount, committeeCount] = await Promise.all([
      prisma.inventoryItem.count(),
      prisma.party.count(),
      prisma.transaction.count({ where: { type: 'SALE' } }),
      prisma.purchase.count(),
      prisma.committee.count()
    ]);
    res.json({
      settings,
      backup: {
        autoBackupEnabled: settings.autoBackupEnabled,
        backupTime: settings.backupTime,
        totalBackups: backups.length,
        lastBackup: backups[0] || null,
        backups
      },
      system: { inventoryCount, partyCount, salesCount, purchaseCount, committeeCount }
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch settings' });
  }
});

app.put('/api/settings', async (req, res) => {
  try {
    const saved = writeSoftwareSettings(req.body || {});
    res.json({ success: true, settings: saved });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to save settings' });
  }
});

app.get('/api/settings/backups', (req, res) => {
  try {
    res.json({ backups: listBackups() });
  } catch (error) {
    res.status(500).json({ error: 'Failed to list backups' });
  }
});

app.post('/api/settings/backup/manual', async (req, res) => {
  try {
    const backup = await exportJsonBackup('manual');
    res.json({ success: true, message: 'Manual JSON backup created successfully', backup: { fileName: `manual-backup-${Date.now()}.json`, createdAt: backup.createdAt, sizeBytes: JSON.stringify(backup).length }, data: backup });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to create manual backup' });
  }
});

app.get('/api/settings/backup/export', async (req, res) => {
  try {
    const backup = await exportJsonBackup(String(req.query.type || 'manual'));
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="iqbal-jutt-backup-${new Date().toISOString().slice(0,10)}.json"`);
    res.send(JSON.stringify(backup, null, 2));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to export backup' });
  }
});

app.post('/api/settings/backup/restore', async (req, res) => {
  try {
    const backup = req.body || {};
    if (!backup.data || typeof backup.data !== 'object') return res.status(400).json({ error: 'Invalid backup file' });
    await ensureExtraTables();
    await prisma.$transaction(async (tx) => {
      await clearBusinessTablesForRestore(tx);
      for (const table of backupTables) {
        if (table === 'User' || table === 'StaffProfile') continue;
        const rows = Array.isArray(backup.data[table]) ? backup.data[table] : [];
        for (const row of rows) {
          const entries = Object.entries(row).filter(([_, v]) => v !== undefined);
          if (!entries.length) continue;
          const cols = entries.map(([k]) => `"${k}"`).join(', ');
          const vals = entries.map((_, i) => `$${i + 1}`).join(', ');
          await tx.$executeRawUnsafe(`INSERT INTO "${table}" (${cols}) VALUES (${vals}) ON CONFLICT DO NOTHING`, ...entries.map(([, v]) => v));
        }
      }
    }, { timeout: 20000 });
    res.json({ success: true, message: 'Backup restored successfully. Refresh the software.' });
  } catch (error: any) {
    console.error(error);
    res.status(500).json({ error: error?.message || 'Failed to restore backup' });
  }
});

app.post('/api/settings/reset-all', async (req, res) => {
  try {
    const confirmText = String(req.body?.confirm || '');
    if (confirmText !== 'RESET IQBAL JUTT') {
      return res.status(400).json({ error: 'Invalid confirmation text' });
    }
    const backup = await exportJsonBackup('pre-reset');
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('DELETE FROM Expense').catch(() => {});
      await tx.$executeRawUnsafe('DELETE FROM QuotationItem').catch(() => {});
      await tx.$executeRawUnsafe('DELETE FROM Quotation').catch(() => {});
      await tx.$executeRawUnsafe('DELETE FROM StaffSalaryPayment').catch(() => {});
      await tx.committeeAuditLog.deleteMany();
      await tx.committeePayout.deleteMany();
      await tx.committeeWinner.deleteMany();
      await tx.committeeCollection.deleteMany();
      await tx.committeeMonth.deleteMany();
      await tx.committeeParticipant.deleteMany();
      await tx.committee.deleteMany();
      await tx.transactionItem.deleteMany();
      await tx.transaction.deleteMany();
      await tx.purchaseItem.deleteMany();
      await tx.purchase.deleteMany();
      await tx.inventoryItem.deleteMany();
      await tx.party.deleteMany();
    });
    try {
      await prisma.$executeRawUnsafe("DELETE FROM sqlite_sequence WHERE name IN ('InventoryItem','Party','Transaction','TransactionItem','Purchase','PurchaseItem','Committee','CommitteeParticipant','CommitteeMonth','CommitteeCollection','CommitteeWinner','CommitteePayout','CommitteeAuditLog','Expense','Quotation','QuotationItem','StaffSalaryPayment')");
    } catch {}
    res.json({ success: true, message: 'All business data has been reset. A pre-reset backup was created first.', backup });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to reset data' });
  }
});

app.get('/api/reports/khata', async (req, res) => {
  try {
    const allParties = await prisma.party.findMany();
    
    let totalReceivable = 0;
    let totalPayable = 0;
    
    const customersReceivable: any[] = [];
    const suppliersPayable: any[] = [];
    
    allParties.forEach(party => {
      if (party.outstanding > 0) {
        totalReceivable += party.outstanding;
        if (party.type === 'BUYER' || party.type === 'BOTH') {
          customersReceivable.push(party);
        }
      } else if (party.outstanding < 0) {
        totalPayable += Math.abs(party.outstanding);
        if (party.type === 'SELLER' || party.type === 'BOTH') {
          suppliersPayable.push(party);
        }
      }
    });

    // Sort to get top
    customersReceivable.sort((a, b) => b.outstanding - a.outstanding);
    suppliersPayable.sort((a, b) => Math.abs(b.outstanding) - Math.abs(a.outstanding));

    const netBusinessBalance = totalReceivable - totalPayable;
    
    res.json({
      totalReceivable,
      totalPayable,
      netBusinessBalance,
      topCustomers: customersReceivable.slice(0, 5),
      topSuppliers: suppliersPayable.slice(0, 5)
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch khata reports' });
  }
});


// -- Extra ERP APIs: Urdu Guides, Expenses, Quotations, General Ledger, Security & Staff --
const q = (value: any) => String(value ?? '').trim();
const num = (value: any) => Number(value || 0);

const toSqlDate = (value?: any) => {
  if (!value) return null;
  const d = new Date(String(value));
  return isNaN(d.getTime()) ? null : d;
};

const getDateWhere = (startDate?: any, endDate?: any) => {
  const start = toSqlDate(startDate);
  const endRaw = toSqlDate(endDate);
  const end = endRaw ? new Date(endRaw) : null;
  if (end) end.setHours(23, 59, 59, 999);
  return { start, end };
};

const whereDateSql = (column: string, start?: Date | null, end?: Date | null) => {
  const clauses: string[] = [];
  const params: any[] = [];
  if (start) { clauses.push(`${column} >= ?`); params.push(start.toISOString()); }
  if (end) { clauses.push(`${column} <= ?`); params.push(end.toISOString()); }
  return { clause: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
};

const ensureExtraTables = async () => {
  await ensureCoreTables();
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS Expense (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'General',
    amount REAL NOT NULL DEFAULT 0,
    expenseDate DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    paymentMethod TEXT DEFAULT 'CASH',
    paidTo TEXT,
    phone TEXT,
    referenceNumber TEXT,
    notes TEXT,
    proofImage TEXT,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS Quotation (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    quotationId TEXT UNIQUE NOT NULL,
    supplierId INTEGER,
    supplierName TEXT,
    supplierPhone TEXT,
    validUntil DATETIME,
    status TEXT NOT NULL DEFAULT 'DRAFT',
    notes TEXT,
    totalAmount REAL NOT NULL DEFAULT 0,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS QuotationItem (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    quotationRowId INTEGER NOT NULL,
    inventoryItemId INTEGER,
    itemName TEXT NOT NULL,
    category TEXT,
    lotNumber TEXT,
    millName TEXT,
    quality TEXT,
    unit TEXT DEFAULT 'Kg',
    quantity REAL NOT NULL DEFAULT 0,
    expectedRate REAL NOT NULL DEFAULT 0,
    total REAL NOT NULL DEFAULT 0,
    notes TEXT,
    FOREIGN KEY(quotationRowId) REFERENCES Quotation(id) ON DELETE CASCADE
  )`);
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS StaffProfile (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    userId INTEGER UNIQUE,
    name TEXT NOT NULL,
    phone TEXT,
    cnic TEXT,
    salary REAL NOT NULL DEFAULT 0,
    profileImage TEXT,
    address TEXT,
    role TEXT NOT NULL DEFAULT 'STAFF',
    pin TEXT,
    permissions TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS StaffSalaryPayment (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    staffId INTEGER NOT NULL,
    amount REAL NOT NULL DEFAULT 0,
    salaryMonth TEXT,
    paymentDate DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    paymentMethod TEXT DEFAULT 'CASH',
    notes TEXT,
    FOREIGN KEY(staffId) REFERENCES StaffProfile(id) ON DELETE CASCADE
  )`);
  const userCount = await prisma.user.count();
  if (userCount === 0) {
    const admin = await prisma.user.create({ data: { username: 'admin', password: 'admin', role: 'ADMIN' } });
    await prisma.$executeRawUnsafe(`INSERT INTO StaffProfile (userId, name, phone, cnic, salary, role, pin, permissions, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      admin.id, 'Administrator', '', '', 0, 'ADMIN', '1234', JSON.stringify(['ALL']), 'ACTIVE'
    );
  }
};
ensureExtraTables().catch(err => console.error('Initial table setup failed:', err));

const fixedBrandName = 'IQBAL JUTT TRADER';

app.get('/api/auth/status', async (_req, res) => {
  try {
    await ensureExtraTables();
    const users = await prisma.user.count();
    const adminRows: any[] = await prisma.$queryRawUnsafe(`SELECT id, username, password, role FROM "User" WHERE LOWER(username)=LOWER(?) LIMIT 1`, 'admin');
    res.json({
      success: true,
      loginEnabled: true,
      users,
      adminExists: adminRows.length > 0,
      adminPasswordIsAdmin: adminRows[0]?.password === 'admin',
      brandName: fixedBrandName
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Auth status failed' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    await ensureExtraTables();

    const username = q(req.body?.username || 'admin');
    const password = q(req.body?.password || 'admin');
    const pin = q(req.body?.pin || '');

    if (!username || !password) {
      return res.status(401).json({ error: 'Username/password required' });
    }

    // Stable login for Netlify + Neon demo: raw SQL is more reliable here because
    // the database may be created manually from Neon SQL Editor.
    let rows: any[] = await prisma.$queryRawUnsafe(
      `SELECT id, username, password, role FROM "User" WHERE LOWER(username)=LOWER(?) LIMIT 1`,
      username
    );

    // Emergency bootstrap: admin/admin creates or restores the admin record in
    // whichever Neon database this deployed site is actually using.
    if ((!rows.length || rows[0]?.password !== 'admin') && username.toLowerCase() === 'admin' && password === 'admin') {
      await prisma.$executeRawUnsafe(
        `INSERT INTO "User" ("username","password","role") VALUES (?, ?, ?) ON CONFLICT ("username") DO UPDATE SET "password"=EXCLUDED."password", "role"=EXCLUDED."role"`,
        'admin',
        'admin',
        'ADMIN'
      );
      rows = await prisma.$queryRawUnsafe(
        `SELECT id, username, password, role FROM "User" WHERE LOWER(username)=LOWER(?) LIMIT 1`,
        'admin'
      );
    }

    const user = rows[0];
    if (!user || String(user.password || '') !== password) {
      return res.status(401).json({ error: 'Invalid username/password' });
    }

    let profileRows: any[] = await prisma.$queryRawUnsafe(`SELECT * FROM StaffProfile WHERE userId = ? LIMIT 1`, Number(user.id));

    if (!profileRows.length && String(user.role).toUpperCase() === 'ADMIN') {
      await prisma.$executeRawUnsafe(
        `INSERT INTO StaffProfile (userId, name, phone, cnic, salary, role, pin, permissions, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        Number(user.id),
        'Administrator',
        '',
        '',
        0,
        'ADMIN',
        '1234',
        JSON.stringify(['ALL']),
        'ACTIVE'
      ).catch(async () => {
        await prisma.$executeRawUnsafe(
          `UPDATE StaffProfile SET name=?, role=?, pin=?, permissions=?, status=?, updatedAt=CURRENT_TIMESTAMP WHERE userId=?`,
          'Administrator',
          'ADMIN',
          '1234',
          JSON.stringify(['ALL']),
          'ACTIVE',
          Number(user.id)
        );
      });
      profileRows = await prisma.$queryRawUnsafe(`SELECT * FROM StaffProfile WHERE userId = ? LIMIT 1`, Number(user.id));
    }

    const profile = profileRows[0] || null;
    if (profile?.status && profile.status !== 'ACTIVE') return res.status(403).json({ error: 'User is inactive' });

    // PIN is optional. If entered, it must match. Admin profile defaults to 1234.
    if (profile?.pin && pin && pin !== String(profile.pin)) {
      return res.status(401).json({ error: 'Invalid PIN' });
    }

    let permissions: any[] = [];
    try { permissions = profile?.permissions ? JSON.parse(profile.permissions) : []; } catch {}

    res.json({
      success: true,
      user: {
        id: Number(user.id),
        username: user.username,
        role: user.role,
        name: profile?.name || user.username,
        phone: profile?.phone || '',
        permissions: String(user.role).toUpperCase() === 'ADMIN' || permissions.includes('ALL') ? ['ALL'] : permissions
      }
    });
  } catch (error: any) {
    console.error('Login failed:', error);
    res.status(500).json({ error: error?.message || 'Login failed' });
  }
});

app.post('/api/auth/update-admin', async (req, res) => {
  try {
    await ensureExtraTables();
    const { username, password, pin } = req.body || {};
    const admin = await prisma.user.findFirst({ where: { role: 'ADMIN' }, orderBy: { id: 'asc' } });
    if (!admin) return res.status(404).json({ error: 'Admin user not found' });
    const data: any = {};
    if (q(username)) data.username = q(username);
    if (q(password)) data.password = q(password);
    const updated = Object.keys(data).length ? await prisma.user.update({ where: { id: admin.id }, data }) : admin;
    if (q(pin)) await prisma.$executeRawUnsafe(`UPDATE StaffProfile SET pin = ?, updatedAt = CURRENT_TIMESTAMP WHERE userId = ?`, q(pin), updated.id);
    res.json({ success: true, message: 'Login settings updated', user: { id: updated.id, username: updated.username, role: updated.role } });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to update login settings' });
  }
});

app.get('/api/dashboard/detailed', async (req, res) => {
  try {
    await ensureExtraTables();
    const { startDate, endDate } = req.query;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const start = toSqlDate(startDate) || today;
    const end = toSqlDate(endDate) || new Date();
    end.setHours(23, 59, 59, 999);
    const weekStart = new Date(today); weekStart.setDate(today.getDate() - 6);
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);

    const [parties, inventory, rangeSales, todaySales, weekSales, monthSales, rangePurchases, monthPurchases, transactions, activeCommittees, pendingCollections] = await Promise.all([
      prisma.party.findMany({ where: { status: 'ACTIVE' } }),
      prisma.inventoryItem.findMany({ where: { status: 'ACTIVE' } }),
      prisma.transaction.findMany({ where: { type: 'SALE', date: { gte: start, lte: end } }, include: { party: true, Items: { include: { inventoryItem: true } } } }),
      prisma.transaction.findMany({ where: { type: 'SALE', date: { gte: today } }, include: { Items: { include: { inventoryItem: true } } } }),
      prisma.transaction.findMany({ where: { type: 'SALE', date: { gte: weekStart } }, include: { Items: { include: { inventoryItem: true } } } }),
      prisma.transaction.findMany({ where: { type: 'SALE', date: { gte: monthStart } }, include: { Items: { include: { inventoryItem: true } } } }),
      prisma.purchase.findMany({ where: { purchaseDate: { gte: start, lte: end } }, include: { party: true, items: true } }),
      prisma.purchase.findMany({ where: { purchaseDate: { gte: monthStart } }, include: { items: true } }),
      prisma.transaction.findMany({ where: { date: { gte: start, lte: end } }, include: { party: true } }),
      prisma.committee.count({ where: { status: 'ACTIVE' } }),
      prisma.committeeCollection.count({ where: { status: { in: ['PENDING', 'PARTIAL'] } } })
    ]);
    const expenses: any[] = await prisma.$queryRawUnsafe(`SELECT * FROM Expense WHERE expenseDate >= ? AND expenseDate <= ? ORDER BY expenseDate DESC`, start.toISOString(), end.toISOString());
    const salaryPayments: any[] = await prisma.$queryRawUnsafe(`SELECT * FROM StaffSalaryPayment WHERE paymentDate >= ? AND paymentDate <= ? ORDER BY paymentDate DESC`, start.toISOString(), end.toISOString());

    const calcProfit = (sales: any[]) => sales.reduce((acc, sale) => acc + sale.Items.reduce((sum: number, item: any) => sum + (Number(item.total || 0) - Number(item.inventoryItem?.purchaseRate || 0) * Number(item.quantity || 0)), 0), 0);
    const saleTotal = (sales: any[]) => sales.reduce((a, s) => a + Number(s.amount || 0), 0);
    const received = transactions.filter(t => t.type === 'PAYMENT_IN').reduce((a, t) => a + t.amount, 0);
    const paidOut = transactions.filter(t => t.type === 'PAYMENT_OUT').reduce((a, t) => a + t.amount, 0);
    const expenseTotal = expenses.reduce((a, e) => a + Number(e.amount || 0), 0) + salaryPayments.reduce((a, s) => a + Number(s.amount || 0), 0);
    const receivable = parties.filter(p => p.outstanding > 0).reduce((a, p) => a + p.outstanding, 0);
    const payable = parties.filter(p => p.outstanding < 0).reduce((a, p) => a + Math.abs(p.outstanding), 0);
    const inventoryValue = inventory.reduce((a, i) => a + i.quantity * i.purchaseRate, 0);
    const potentialProfit = inventory.reduce((a, i) => a + i.quantity * (i.sellingPrice - i.purchaseRate), 0);
    const totalStockKg = inventory.filter(i => String(i.unit).toLowerCase().includes('kg')).reduce((a, i) => a + i.quantity, 0);
    const lowStockItems = inventory.filter(i => i.quantity <= i.reorderLevel);
    const outStock = inventory.filter(i => i.quantity <= 0);

    res.json({
      success: true,
      range: { startDate: start.toISOString(), endDate: end.toISOString() },
      cards: {
        todaySales: saleTotal(todaySales), todayProfit: calcProfit(todaySales),
        weekSales: saleTotal(weekSales), monthSales: saleTotal(monthSales), monthPurchases: monthPurchases.reduce((a,p)=>a+p.totalAmount,0),
        rangeSales: saleTotal(rangeSales), rangeProfit: calcProfit(rangeSales), rangePurchases: rangePurchases.reduce((a,p)=>a+p.totalAmount,0),
        cashReceived: received, cashPaidOut: paidOut, expenses: expenseTotal, netProfit: calcProfit(rangeSales) - expenseTotal,
        receivable, payable, netKhata: receivable - payable,
        inventoryValue, potentialProfit, totalStockKg, totalItems: inventory.length, lowStockCount: lowStockItems.length, outStockCount: outStock.length,
        activeCommittees, pendingCommitteeInstallments: pendingCollections
      },
      lists: {
        topCustomers: parties.filter(p => p.outstanding > 0).sort((a,b)=>b.outstanding-a.outstanding).slice(0, 8),
        topSuppliers: parties.filter(p => p.outstanding < 0).sort((a,b)=>Math.abs(b.outstanding)-Math.abs(a.outstanding)).slice(0, 8),
        lowStockItems: lowStockItems.slice(0, 8),
        recentSales: rangeSales.slice(0, 10),
        recentPurchases: rangePurchases.slice(0, 10),
        recentExpenses: expenses.slice(0, 10)
      }
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch detailed dashboard' });
  }
});

// Expenses
app.get('/api/expenses', async (req, res) => {
  try {
    await ensureExtraTables();
    const { search, startDate, endDate } = req.query;
    const { start, end } = getDateWhere(startDate, endDate);
    const wh = whereDateSql('expenseDate', start, end);
    let rows: any[] = await prisma.$queryRawUnsafe(`SELECT * FROM Expense ${wh.clause} ORDER BY expenseDate DESC, id DESC`, ...wh.params);
    const s = normalizeText(search);
    if (s) rows = rows.filter(r => normalizeText([r.title, r.category, r.paidTo, r.phone, r.referenceNumber, r.notes].join(' ')).includes(s));
    const total = rows.reduce((a, r) => a + Number(r.amount || 0), 0);
    res.json({ success: true, rows, summary: { count: rows.length, total } });
  } catch (error) { console.error(error); res.status(500).json({ error: 'Failed to fetch expenses' }); }
});
app.get('/api/expenses/:id', async (req, res) => {
  try { const rows: any[] = await prisma.$queryRawUnsafe(`SELECT * FROM Expense WHERE id = ?`, Number(req.params.id)); res.json(rows[0] || null); }
  catch (error) { res.status(500).json({ error: 'Failed to fetch expense' }); }
});
app.post('/api/expenses', async (req, res) => {
  try {
    await ensureExtraTables();
    const d = req.body || {};
    await prisma.$executeRawUnsafe(`INSERT INTO Expense (title, category, amount, expenseDate, paymentMethod, paidTo, phone, referenceNumber, notes, proofImage) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      q(d.title), q(d.category) || 'General', num(d.amount), (toSqlDate(d.expenseDate) || new Date()).toISOString(), q(d.paymentMethod) || 'CASH', q(d.paidTo), q(d.phone), q(d.referenceNumber), q(d.notes), d.proofImage || null);
    const rows: any[] = await prisma.$queryRawUnsafe(`SELECT * FROM Expense ORDER BY id DESC LIMIT 1`);
    res.json({ success: true, expense: rows[0] });
  } catch (error) { console.error(error); res.status(500).json({ error: 'Failed to create expense' }); }
});
app.put('/api/expenses/:id', async (req, res) => {
  try {
    const d = req.body || {};
    await prisma.$executeRawUnsafe(`UPDATE Expense SET title=?, category=?, amount=?, expenseDate=?, paymentMethod=?, paidTo=?, phone=?, referenceNumber=?, notes=?, proofImage=?, updatedAt=CURRENT_TIMESTAMP WHERE id=?`,
      q(d.title), q(d.category) || 'General', num(d.amount), (toSqlDate(d.expenseDate) || new Date()).toISOString(), q(d.paymentMethod) || 'CASH', q(d.paidTo), q(d.phone), q(d.referenceNumber), q(d.notes), d.proofImage || null, Number(req.params.id));
    const rows: any[] = await prisma.$queryRawUnsafe(`SELECT * FROM Expense WHERE id=?`, Number(req.params.id));
    res.json({ success: true, expense: rows[0] });
  } catch (error) { console.error(error); res.status(500).json({ error: 'Failed to update expense' }); }
});
app.delete('/api/expenses/:id', async (req, res) => {
  try { await prisma.$executeRawUnsafe(`DELETE FROM Expense WHERE id=?`, Number(req.params.id)); res.json({ success: true, message: 'Expense deleted' }); }
  catch (error) { res.status(500).json({ error: 'Failed to delete expense' }); }
});

// Supplier quotations
app.get('/api/quotations', async (_req, res) => {
  try { await ensureExtraTables(); const rows: any[] = await prisma.$queryRawUnsafe(`SELECT * FROM Quotation ORDER BY createdAt DESC, id DESC`); res.json({ success: true, rows }); }
  catch (error) { res.status(500).json({ error: 'Failed to fetch quotations' }); }
});
app.get('/api/quotations/:id', async (req, res) => {
  try { const quotes: any[] = await prisma.$queryRawUnsafe(`SELECT * FROM Quotation WHERE id=?`, Number(req.params.id)); const items: any[] = await prisma.$queryRawUnsafe(`SELECT * FROM QuotationItem WHERE quotationRowId=?`, Number(req.params.id)); res.json({ success: true, quotation: quotes[0] || null, items }); }
  catch (error) { res.status(500).json({ error: 'Failed to fetch quotation' }); }
});
app.post('/api/quotations', async (req, res) => {
  try {
    await ensureExtraTables();
    const d = req.body || {}; const items = Array.isArray(d.items) ? d.items : [];
    const year = new Date().getFullYear();
    const countRows: any[] = await prisma.$queryRawUnsafe(`SELECT COUNT(*) AS c FROM Quotation WHERE quotationId LIKE ?`, `QUO-${year}-%`);
    const quotationId = `QUO-${year}-${String(Number(countRows[0]?.c || 0) + 1).padStart(4, '0')}`;
    const totalAmount = items.reduce((a: number, i: any) => a + num(i.total || (num(i.quantity) * num(i.expectedRate))), 0);
    await prisma.$executeRawUnsafe(`INSERT INTO Quotation (quotationId, supplierId, supplierName, supplierPhone, validUntil, status, notes, totalAmount) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      quotationId, d.supplierId ? Number(d.supplierId) : null, q(d.supplierName), q(d.supplierPhone), d.validUntil ? new Date(d.validUntil).toISOString() : null, q(d.status) || 'DRAFT', q(d.notes), totalAmount);
    const quoteRows: any[] = await prisma.$queryRawUnsafe(`SELECT * FROM Quotation WHERE quotationId=?`, quotationId);
    const quote = quoteRows[0];
    for (const i of items) {
      const total = num(i.total || (num(i.quantity) * num(i.expectedRate)));
      await prisma.$executeRawUnsafe(`INSERT INTO QuotationItem (quotationRowId, inventoryItemId, itemName, category, lotNumber, millName, quality, unit, quantity, expectedRate, total, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        quote.id, i.inventoryItemId ? Number(i.inventoryItemId) : null, q(i.itemName), q(i.category), q(i.lotNumber), q(i.millName), q(i.quality), q(i.unit) || 'Kg', num(i.quantity), num(i.expectedRate), total, q(i.notes));
    }
    res.json({ success: true, quotation: quote });
  } catch (error) { console.error(error); res.status(500).json({ error: 'Failed to create quotation' }); }
});
app.delete('/api/quotations/:id', async (req, res) => {
  try { await prisma.$executeRawUnsafe(`DELETE FROM QuotationItem WHERE quotationRowId=?`, Number(req.params.id)); await prisma.$executeRawUnsafe(`DELETE FROM Quotation WHERE id=?`, Number(req.params.id)); res.json({ success: true }); }
  catch (error) { res.status(500).json({ error: 'Failed to delete quotation' }); }
});

// General Ledger
app.get('/api/general-ledger', async (req, res) => {
  try {
    await ensureExtraTables();
    const { startDate, endDate } = req.query; const { start, end } = getDateWhere(startDate, endDate);
    const txWhere: any = {}; if (start || end) txWhere.date = { ...(start ? { gte: start } : {}), ...(end ? { lte: end } : {}) };
    const transactions = await prisma.transaction.findMany({ where: txWhere, include: { party: true, Items: { include: { inventoryItem: true } } }, orderBy: { date: 'asc' } });
    const wh = whereDateSql('expenseDate', start, end);
    const expenses: any[] = await prisma.$queryRawUnsafe(`SELECT * FROM Expense ${wh.clause}`, ...wh.params);
    const salaryWh = whereDateSql('paymentDate', start, end);
    const salaries: any[] = await prisma.$queryRawUnsafe(`SELECT s.*, st.name AS staffName FROM StaffSalaryPayment s LEFT JOIN StaffProfile st ON st.id=s.staffId ${salaryWh.clause}`, ...salaryWh.params);
    const entries: any[] = [];
    transactions.forEach(t => {
      const debit = ['SALE', 'PAYMENT_OUT', 'OPENING_BALANCE'].includes(t.type) ? t.amount : 0;
      const credit = ['PURCHASE', 'PAYMENT_IN'].includes(t.type) ? t.amount : 0;
      entries.push({ date: t.date, module: t.type === 'SALE' ? 'Sales' : t.type === 'PURCHASE' ? 'Purchases' : 'Khata/Payment', reference: t.invoiceId || t.referenceNumber || t.id, party: t.party?.name || '-', description: t.description || t.type, debit, credit, amount: t.amount, detail: t });
    });
    expenses.forEach(e => entries.push({ date: e.expenseDate, module: 'Expenses', reference: e.referenceNumber || e.id, party: e.paidTo || '-', description: e.title, debit: Number(e.amount||0), credit: 0, amount: Number(e.amount||0), detail: e }));
    salaries.forEach(s => entries.push({ date: s.paymentDate, module: 'Staff Salary', reference: s.id, party: s.staffName || '-', description: `Salary payment ${s.salaryMonth || ''}`, debit: Number(s.amount||0), credit: 0, amount: Number(s.amount||0), detail: s }));
    entries.sort((a,b)=> new Date(a.date).getTime() - new Date(b.date).getTime());
    let balance = 0;
    const rows = entries.map(e => { balance += Number(e.debit || 0) - Number(e.credit || 0); return { ...e, balance }; });
    res.json({ success: true, rows: rows.reverse(), summary: { entries: rows.length, debit: rows.reduce((a,r)=>a+Number(r.debit||0),0), credit: rows.reduce((a,r)=>a+Number(r.credit||0),0), balance } });
  } catch (error) { console.error(error); res.status(500).json({ error: 'Failed to fetch general ledger' }); }
});

// Staff and salary
app.get('/api/staff', async (_req, res) => {
  try { await ensureExtraTables(); const rows: any[] = await prisma.$queryRawUnsafe(`SELECT sp.*, u.username, u.role AS userRole FROM StaffProfile sp LEFT JOIN "User" u ON u.id = sp.userId ORDER BY sp.createdAt DESC`); res.json({ success: true, rows: rows.map(r => ({ ...r, permissions: (()=>{try{return JSON.parse(r.permissions||'[]')}catch{return []}})() })) }); }
  catch (error) { res.status(500).json({ error: 'Failed to fetch staff' }); }
});
app.post('/api/staff', async (req, res) => {
  try {
    await ensureExtraTables(); const d = req.body || {};
    const user = await prisma.user.create({ data: { username: q(d.username) || q(d.phone) || `staff${Date.now()}`, password: q(d.password) || '1234', role: q(d.role) || 'STAFF' } });
    await prisma.$executeRawUnsafe(`INSERT INTO StaffProfile (userId, name, phone, cnic, salary, profileImage, address, role, pin, permissions, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      user.id, q(d.name), q(d.phone), q(d.cnic), num(d.salary), d.profileImage || null, q(d.address), q(d.role) || 'STAFF', q(d.pin) || '1234', JSON.stringify(d.permissions || []), q(d.status) || 'ACTIVE');
    res.json({ success: true, message: 'Staff created' });
  } catch (error: any) { console.error(error); res.status(500).json({ error: error?.message || 'Failed to create staff' }); }
});
app.put('/api/staff/:id', async (req, res) => {
  try {
    const d = req.body || {}; const id = Number(req.params.id);
    const current: any[] = await prisma.$queryRawUnsafe(`SELECT * FROM StaffProfile WHERE id=?`, id);
    if (!current[0]) return res.status(404).json({ error: 'Staff not found' });
    await prisma.$executeRawUnsafe(`UPDATE StaffProfile SET name=?, phone=?, cnic=?, salary=?, profileImage=?, address=?, role=?, pin=?, permissions=?, status=?, updatedAt=CURRENT_TIMESTAMP WHERE id=?`,
      q(d.name), q(d.phone), q(d.cnic), num(d.salary), d.profileImage || current[0].profileImage || null, q(d.address), q(d.role)||'STAFF', q(d.pin)||current[0].pin||'1234', JSON.stringify(d.permissions||[]), q(d.status)||'ACTIVE', id);
    if (current[0].userId) {
      const udata: any = {}; if (q(d.username)) udata.username = q(d.username); if (q(d.password)) udata.password = q(d.password); if (q(d.role)) udata.role = q(d.role);
      if (Object.keys(udata).length) await prisma.user.update({ where: { id: Number(current[0].userId) }, data: udata });
    }
    res.json({ success: true, message: 'Staff updated' });
  } catch (error: any) { res.status(500).json({ error: error?.message || 'Failed to update staff' }); }
});
app.delete('/api/staff/:id', async (req, res) => {
  try { const rows: any[] = await prisma.$queryRawUnsafe(`SELECT * FROM StaffProfile WHERE id=?`, Number(req.params.id)); await prisma.$executeRawUnsafe(`DELETE FROM StaffProfile WHERE id=?`, Number(req.params.id)); if (rows[0]?.userId) await prisma.user.delete({ where: { id: Number(rows[0].userId) } }).catch(()=>{}); res.json({ success: true }); }
  catch (error) { res.status(500).json({ error: 'Failed to delete staff' }); }
});
app.get('/api/staff/:id/salary', async (req, res) => {
  try { const rows: any[] = await prisma.$queryRawUnsafe(`SELECT * FROM StaffSalaryPayment WHERE staffId=? ORDER BY paymentDate DESC`, Number(req.params.id)); res.json({ success: true, rows, totalPaid: rows.reduce((a,r)=>a+Number(r.amount||0),0) }); }
  catch (error) { res.status(500).json({ error: 'Failed to fetch salary history' }); }
});
app.post('/api/staff/:id/salary', async (req, res) => {
  try { const d=req.body||{}; await prisma.$executeRawUnsafe(`INSERT INTO StaffSalaryPayment (staffId, amount, salaryMonth, paymentDate, paymentMethod, notes) VALUES (?, ?, ?, ?, ?, ?)`, Number(req.params.id), num(d.amount), q(d.salaryMonth), (toSqlDate(d.paymentDate)||new Date()).toISOString(), q(d.paymentMethod)||'CASH', q(d.notes)); res.json({ success: true, message: 'Salary payment saved' }); }
  catch (error) { res.status(500).json({ error: 'Failed to save salary payment' }); }
});


if (!process.env.NETLIFY && !process.env.AWS_LAMBDA_FUNCTION_NAME) {
  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
  });
}
