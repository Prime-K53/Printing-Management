import assert from 'node:assert/strict';
import fs from 'node:fs'; import http from 'node:http'; import os from 'node:os'; import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';

async function runTest(name: string, fn: () => Promise<string | void>) {
  const start = Date.now();
  try { const d = (await fn()) || 'OK'; console.log(`  [PASS] (${Date.now()-start}ms) ${name} — ${d}`); }
  catch (e: any) { console.error(`  [FAIL] (${Date.now()-start}ms) ${name} — ${e?.message||e}`); throw e; }
}
class Client { cookie=''; constructor(private baseUrl:string){} async req(m:string,p:string,b?:any){ const r=await fetch(`${this.baseUrl}${p}`,{method:m,headers:{...(b!==undefined?{'Content-Type':'application/json'}:{}),...(this.cookie?{Cookie:this.cookie}:{})},body:b!==undefined?JSON.stringify(b):undefined}); const sc=r.headers.get('set-cookie'); if(sc) this.cookie=sc.split(';')[0]; const t=await r.text(); let j:any=null; try{j=JSON.parse(t);}catch{} return {status:r.status,text:t,json:j}; } }

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'pms-phase3-'));
  const cfg = { ...loadServerConfig(), nodeEnv:'test', isProduction:false, attachmentsDir: tmp };
  const db: ServerDatabase = await createServerDatabase(cfg, { inMemory:true, seedDemo:true });
  const app = createApiExpressApp(db);
  const server = await new Promise<http.Server>(r => { const s=app.listen(0,'127.0.0.1',()=>r(s)); });
  const port = (server.address() as any).port;
  const admin = new Client(`http://127.0.0.1:${port}`);
  const book = new Client(`http://127.0.0.1:${port}`);
  let companyId = 1; let stockItemId=0;

  try {
    await runTest('login admin+bookkeeper', async () => {
      const a = await admin.req('POST','/api/auth/login',{identifier:'admin',password:'PrintingAdmin#2026'}); assert.equal(a.status,200); companyId=a.json?.activeCompanyId||1;
      const b = await book.req('POST','/api/auth/login',{identifier:'bookkeeper',password:'PrintingAdmin#2026'}); assert.equal(b.status,200);
    });

    await runTest('over-delivery rejected', async () => {
      stockItemId = await db.withCompanyDb(companyId, async (tx) => { const r=await tx.query<any>(`SELECT id FROM inventory_items WHERE company_id=$1 AND item_type='stationery' ORDER BY id ASC LIMIT 1`,[companyId]); return Number(r.rows[0].id); });
      await db.withCompanyDb(companyId, async (tx)=>{ await tx.query(`UPDATE inventory_items SET on_hand=100, reserved_qty=0 WHERE company_id=$1 AND id=$2`,[companyId,stockItemId]); });
      const eid = await db.withCompanyDb(companyId, async (tx)=>{ const e=await tx.query<any>(`INSERT INTO estimates (company_id,estimate_number,customer_id,estimate_date,status,subtotal,tax_rate,tax_amount,total,total_cost) VALUES ($1,$2,1,CURRENT_DATE,'accepted',100,0,0,100,0) RETURNING id`,[companyId,`EST-P3-OD-${Date.now()}`]); const id=Number(e.rows[0].id); await tx.query(`INSERT INTO estimate_lines (company_id,estimate_id,line_order,item_id,description,quantity,unit_cost,rate,amount,taxable) VALUES ($1,$2,1,$3,'S',2,0,50,100,false)`,[companyId,id,stockItemId]); return id; });
      const conv = await admin.req('POST', `/api/estimates/${eid}/convert-to-sales-order`, {}); assert.equal(conv.status,201);
      const soId = conv.json.salesOrder.id;
      await admin.req('POST', `/api/sales-orders/${soId}/confirm`, {});
      const so = await admin.req('GET', `/api/sales-orders/${soId}`); const solId = Number(so.json.salesOrder.lines[0].id);
      const dn = await admin.req('POST','/api/delivery/notes',{customerId:1,dispatchDate:new Date().toISOString().slice(0,10),lines:[{description:'S',quantityDispatched:3,salesOrderLineId:solId}]});
      assert.equal(dn.status,201);
      await admin.req('POST', `/api/delivery/notes/${dn.json.deliveryNote.id}/dispatch`, {});
      const testSig = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a0000000d4948445200000040000000200806000000aa6971de' + '00'.repeat(90), 'hex').toString('base64');
      const del = await admin.req('POST', `/api/delivery/notes/${dn.json.deliveryNote.id}/deliver`, {
        recipientName: 'Mr. X',
        signatureDataUrl: testSig,
        gps: { latitude: -13.9626, longitude: 33.7741, accuracyMeters: 10 },
      });
      assert.equal(del.status, 409, del.text);
    });

    await runTest('pre-delivery override requires flag AND permission', async () => {
      const eid = await db.withCompanyDb(companyId, async (tx)=>{ const e=await tx.query<any>(`INSERT INTO estimates (company_id,estimate_number,customer_id,estimate_date,status,subtotal,tax_rate,tax_amount,total,total_cost) VALUES ($1,$2,1,CURRENT_DATE,'accepted',100,0,0,100,0) RETURNING id`,[companyId,`EST-P3-PD-${Date.now()}`]); const id=Number(e.rows[0].id); await tx.query(`INSERT INTO estimate_lines (company_id,estimate_id,line_order,item_id,description,quantity,unit_cost,rate,amount,taxable) VALUES ($1,$2,1,$3,'S',1,0,100,100,false)`,[companyId,id,stockItemId]); return id; });
      const conv = await admin.req('POST', `/api/estimates/${eid}/convert-to-sales-order`, {}); const soId=conv.json.salesOrder.id;
      await admin.req('POST', `/api/sales-orders/${soId}/confirm`, {});
      const so = await admin.req('GET', `/api/sales-orders/${soId}`); const solId=Number(so.json.salesOrder.lines[0].id);

      // no flag, admin has permission -> blocked
      const r1 = await admin.req('POST','/api/invoices/from-fulfillment',{customerId:1,salesOrderLineIds:[solId],allowPreDeliveryOverride:true});
      assert.equal(r1.status, 409, r1.text);

      // flag on, bookkeeper lacks override permission -> blocked
      await admin.req('POST', `/api/sales-order-lines/${solId}/pre-delivery-override`, {allowed:true});
      const r2 = await book.req('POST','/api/invoices/from-fulfillment',{customerId:1,salesOrderLineIds:[solId],allowPreDeliveryOverride:true});
      assert.equal(r2.status, 409, r2.text);

      // flag on, admin has permission -> allowed
      const r3 = await admin.req('POST','/api/invoices/from-fulfillment',{customerId:1,salesOrderLineIds:[solId],allowPreDeliveryOverride:true});
      assert.equal(r3.status, 201, r3.text);
    });

    await runTest('consolidated invoice across multiple delivered SO lines', async () => {
      const mk = async () => {
        const eid = await db.withCompanyDb(companyId, async (tx)=>{ const e=await tx.query<any>(`INSERT INTO estimates (company_id,estimate_number,customer_id,estimate_date,status,subtotal,tax_rate,tax_amount,total,total_cost) VALUES ($1,$2,1,CURRENT_DATE,'accepted',50,0,0,50,0) RETURNING id`,[companyId,`EST-P3-C-${Date.now()}-${Math.random()}`]); const id=Number(e.rows[0].id); await tx.query(`INSERT INTO estimate_lines (company_id,estimate_id,line_order,item_id,description,quantity,unit_cost,rate,amount,taxable) VALUES ($1,$2,1,$3,'S',1,0,50,50,false)`,[companyId,id,stockItemId]); return id; });
        const conv = await admin.req('POST', `/api/estimates/${eid}/convert-to-sales-order`, {}); const soId=conv.json.salesOrder.id;
        await admin.req('POST', `/api/sales-orders/${soId}/confirm`, {});
        const so = await admin.req('GET', `/api/sales-orders/${soId}`); const solId=Number(so.json.salesOrder.lines[0].id);
        const dn = await admin.req('POST','/api/delivery/notes',{customerId:1,dispatchDate:new Date().toISOString().slice(0,10),lines:[{description:'S',quantityDispatched:1,salesOrderLineId:solId}]});
        await admin.req('POST', `/api/delivery/notes/${dn.json.deliveryNote.id}/dispatch`, {});
        const testSig = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a0000000d4948445200000040000000200806000000aa6971de' + '00'.repeat(90), 'hex').toString('base64');
        const dRes = await admin.req('POST', `/api/delivery/notes/${dn.json.deliveryNote.id}/deliver`, {
          recipientName: 'Mr. X',
          signatureDataUrl: testSig,
          gps: { latitude: -13.9626, longitude: 33.7741, accuracyMeters: 10 },
        });
        assert.equal(dRes.status, 200, dRes.text);
        return solId;
      };
      const a = await mk(); const b = await mk();
      const inv = await admin.req('POST','/api/invoices/from-fulfillment',{customerId:1,salesOrderLineIds:[a,b]});
      assert.equal(inv.status, 201, inv.text);
      assert.equal(inv.json.consolidatedLineCount, 2);
    });

    await runTest('audit logs written for fulfillment/override/WO status', async () => {
      const logs = await db.withCompanyDb(companyId, async (tx) => {
        const r = await tx.query<any>(`SELECT action FROM audit_log WHERE company_id=$1 AND action = ANY($2::text[])`, [companyId, ['DELIVERY_FULFILLMENT_APPLIED','SO_LINE_PRE_DELIVERY_OVERRIDE_TOGGLED','WORK_ORDER_STATUS_CHANGED']]);
        return r.rows.map((x:any)=>x.action);
      });
      assert.ok(logs.includes('DELIVERY_FULFILLMENT_APPLIED'));
      assert.ok(logs.includes('SO_LINE_PRE_DELIVERY_OVERRIDE_TOGGLED'));
      // WO status change may not have happened in this test; create one quickly
      const eid = await db.withCompanyDb(companyId, async (tx)=>{ const e=await tx.query<any>(`INSERT INTO estimates (company_id,estimate_number,customer_id,estimate_date,status,subtotal,tax_rate,tax_amount,total,total_cost) VALUES ($1,$2,1,CURRENT_DATE,'accepted',100,0,0,100,0) RETURNING id`,[companyId,`EST-P3-WO-${Date.now()}`]); const id=Number(e.rows[0].id); const custom = await tx.query<any>(`SELECT id FROM inventory_items WHERE company_id=$1 AND item_type IN ('printed_product','printing_service') ORDER BY id ASC LIMIT 1`,[companyId]); await tx.query(`INSERT INTO estimate_lines (company_id,estimate_id,line_order,item_id,description,quantity,unit_cost,rate,amount,taxable) VALUES ($1,$2,1,$3,'C',1,0,100,100,false)`,[companyId,id,Number(custom.rows[0].id)]); return id; });
      const conv = await admin.req('POST', `/api/estimates/${eid}/convert-to-sales-order`, {}); const soId=conv.json.salesOrder.id;
      await admin.req('POST', `/api/sales-orders/${soId}/confirm`, {});
      const so = await admin.req('GET', `/api/sales-orders/${soId}`); const woId = Number(so.json.salesOrder.workOrders[0].id);
      const upd = await admin.req('POST', `/api/work-orders/${woId}/status`, {status:'scheduled'}); assert.equal(upd.status,200, upd.text);
      const logs2 = await db.withCompanyDb(companyId, async (tx) => { const r=await tx.query<any>(`SELECT action FROM audit_log WHERE company_id=$1 AND action='WORK_ORDER_STATUS_CHANGED'`,[companyId]); return r.rows.length; });
      assert.ok(logs2 > 0);
    });

  } finally { server.close(); try { fs.rmSync(tmp,{recursive:true,force:true}); } catch {} }
  console.log('Phase 3 tests passed');
}
main().catch((e)=>{ console.error(e); process.exit(1); });