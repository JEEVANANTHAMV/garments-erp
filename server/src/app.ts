import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';
import path from 'path';
import fs from 'fs';
import { env } from './config/env.js';
import { pingDb } from './config/db.js';
import { authenticate } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { buildResourceRouter } from './core/crud.js';
import { masterResources } from './modules/resources/masters.js';
import { transactionResources } from './modules/resources/transactions.js';

import { authRouter } from './modules/auth/auth.routes.js';
import { adminRouter } from './modules/admin/admin.routes.js';
import { lookupRouter } from './modules/lookup/lookup.routes.js';
import { styleRouter } from './modules/style/style.routes.js';
import { bomRouter, yarnVariantRouter } from './modules/bom/bom.routes.js';
import { quotationVersionsRouter } from './modules/quotation/quotationVersions.js';
import { jobStockRouter } from './modules/stock/jobStock.routes.js';
import { genealogyRouter } from './modules/stock/genealogy.routes.js';
import { salesOrderRouter } from './modules/sales/salesOrder.routes.js';
import { inventoryRouter } from './modules/inventory/inventory.routes.js';
import { mrpRouter } from './modules/mrp/mrp.routes.js';
import { cartonRouter } from './modules/packing/packing.routes.js';
import { packingEngineRouter } from './modules/packing/packingEngine.routes.js';
import { dashboardRouter } from './modules/dashboard/dashboard.routes.js';
import { searchRouter } from './modules/search/search.routes.js';
import { reportsRouter } from './modules/reports/reports.routes.js';
import { clientReportsARouter } from './modules/reports/clientReportsA.routes.js';
import { clientReportsBRouter } from './modules/reports/clientReportsB.routes.js';
import { uploadRouter } from './modules/upload/upload.routes.js';
import { gstRouter } from './modules/gst/gst.routes.js';
import { wipRouter } from './modules/production/wip.routes.js';
import { costingRouter } from './modules/costing/costing.routes.js';
import { cadRouter } from './modules/cad/cad.routes.js';
import { colourMapRouter } from './modules/style/colourMap.routes.js';
import { fabricYarnProcurementRouter } from './modules/procurement/fabricYarnProcurement.routes.js';
import { cuttingPlanRouter } from './modules/production/cuttingPlan.routes.js';
import { fgReceiptRouter } from './modules/production/fgReceipt.routes.js';
import { layEngineRouter } from './modules/production/layEngine.routes.js';
import { shipmentRouter } from './modules/packing/shipment.routes.js';
import { ewayBillRouter } from './modules/ewaybill/ewaybill.routes.js';
import { productionStagesRouter } from './modules/production/productionStages.routes.js';
import { productionFloorRouter } from './modules/production/productionFloor.routes.js';
import { processDcRouter } from './modules/production/processDc.routes.js';
import { processDcReportsRouter } from './modules/production/processDcReports.routes.js';
import { processMasterRouter } from './modules/production/processMaster.routes.js';
import { cuttingExecutionRouter } from './modules/production/cuttingExecution.routes.js';
import { cuttingReconciliationRouter } from './modules/production/cuttingReconciliation.routes.js';
import { traceabilityRouter } from './modules/production/traceability.routes.js';
import { cuttingReportsRouter } from './modules/production/cuttingReports.routes.js';
import { knittingRouter } from './modules/knitting/knitting.routes.js';
import { processRouteRouter } from './modules/yarnProcess/processRoute.routes.js';
import { yarnProcessRouter } from './modules/yarnProcess/yarnProcess.routes.js';
import { processFlowRouter } from './modules/yarnProcess/processFlow.routes.js';
import { yarnProcessDcRouter } from './modules/yarnProcess/yarnProcessDc.routes.js';
import { yarnEngineRouter } from './modules/yarnProcess/yarnEngine.routes.js';
import { yarnEngineAfterRouter } from './modules/yarnProcess/yarnEngineAfter.routes.js';
import { gateBillRouter } from './modules/inventory/gateBill.routes.js';
import { yarnSubstitutionRouter } from './modules/stock/yarnSubstitution.routes.js';
import { knittingBillRouter } from './modules/yarnProcess/knittingBill.routes.js';
import { fabricRollCalcRouter } from './modules/fabricRoll/fabricRollCalc.routes.js';
import { fabricRollsRouter } from './modules/fabricRoll/fabricRolls.routes.js';
import { rollColourRouter } from './modules/fabricRoll/rollColour.routes.js';
import { purchaseExcessRouter } from './modules/purchaseExcess/purchaseExcess.routes.js';
import { storesRouter } from './modules/stores/stores.routes.js';
import { collarRouter } from './modules/yarnProcess/collar.routes.js';
import { knittingProductionRouter } from './modules/yarnProcess/knittingProduction.routes.js';
import { processReportsRouter } from './modules/yarnProcess/processReports.routes.js';
import { revisionRouter } from './modules/yarnProcess/revision.routes.js';
import { fabricProcessingRouter } from './modules/fabricProcessing/fabricProcessing.routes.js';
import { trimProcurementRouter } from './modules/procurement/trimProcurement.routes.js';
import { purchaseReturnRouter } from './modules/procurement/purchaseReturn.routes.js';
import { supplierBillPaymentRouter } from './modules/procurement/supplierBillPayment.routes.js';
import { purchaseDocsRouter } from './modules/purchaseDocs/purchaseDocs.routes.js';
import { tnaRouter } from './modules/tna/tna.routes.js';
import { workRouter } from './modules/work/work.routes.js';
import { orderTrackingRouter } from './modules/orderTracking/orderTracking.routes.js';
import { jobworkDivisionRouter } from './modules/production/jobworkDivision.js';
import { lineAllocationPlanRouter } from './modules/production/lineAllocationPlan.routes.js';
import { jobWorkRouter } from './modules/production/jobWork.routes.js';
import { machineProcessRouter } from './modules/machineProcess/machineProcess.routes.js';
import { sampleRouter } from './modules/sample/sample.routes.js';
import { commercialInvoiceRouter } from './modules/invoice/commercialInvoice.routes.js';
import { shippingBillRouter, exportIncentiveRouter } from './modules/invoice/shippingBill.routes.js';
import { sampleCostRouter } from './modules/sample/sampleCost.routes.js';
import { sampleAllocRouter } from './modules/sample/sampleAlloc.routes.js';
import { sampleReportsRouter } from './modules/sample/sampleReports.routes.js';
import { labRouter } from './modules/lab/lab.routes.js';
import { transportMastersRouter } from './modules/transport/transportMasters.routes.js';
import { transportRequestsRouter } from './modules/transport/transportRequests.routes.js';
import { transportTripsRouter, driverRouter } from './modules/transport/transportTrips.routes.js';
import { gateReportsRouter, transportDashboardRouter } from './modules/transport/gateReports.routes.js';
import { accountsRouter } from './modules/accounts/accounts.routes.js';
import { accountsReportsRouter } from './modules/accounts/accountsReports.routes.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(cors({ origin: env.corsOrigin, credentials: true }));
  app.use(compression());
  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));
  if (!env.isProd) app.use(morgan('dev'));

  // Ensure uploads directory exists and serve static uploads
  const uploadsDir = path.resolve(process.cwd(), 'uploads');
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }
  // export benefit evidence is served only through GET /api/export-benefits/documents/:id/file (login + company check)
  app.use('/uploads/export-benefits', (_req, res) => { res.status(404).end(); });
  // Bill tracker documents are private: only GET /api/stores/bill-docs/attachments/:id/download (authenticated, company-scoped).
  app.use('/uploads/bill-docs', (_req, res) => { res.status(404).end(); });
  // Lab photos / certificates / released reports: only through /api/lab/attachments/:id/file and /api/lab/reports/:id/pdf.
  app.use('/uploads/lab-files', (_req, res) => { res.status(404).end(); });
  // Knitting DC e-way bill documents: only GET /api/knitting/yarn-issue-dcs/:id/eway-bill/attachment (authenticated, company-scoped).
  app.use('/uploads/knit-dc-ewb', (_req, res) => { res.status(404).end(); });
  app.use('/uploads', express.static(uploadsDir));

  // ---------------------------------------------------------- health
  app.get('/api/health', async (_req, res) => {
    try {
      await pingDb();
      res.json({ status: 'ok', db: 'connected', time: new Date().toISOString() });
    } catch (err) {
      res.status(503).json({ status: 'degraded', db: 'unreachable', error: (err as Error).message });
    }
  });

  // ------------------------------------------------------------ auth
  app.use('/api/auth', authRouter);

  // Everything below requires a valid token.
  const api = express.Router();
  api.use(authenticate);

  api.use('/admin', adminRouter);
  api.use('/lookups', lookupRouter);
  api.use('/lookup', lookupRouter);
  api.use('/dashboard', dashboardRouter);
  api.use('/search', searchRouter);             // header "Search anything" (documents, styles, jobs, fabrics, parties)
  api.use('/reports', reportsRouter);
  api.use('/client-reports', clientReportsARouter); // client's own report set A (orders, budget, production, logistics)
  api.use('/client-reports', clientReportsBRouter);   // client report set B: /client-reports/b/* (purchase, stores, gate, bills, users)

  // Hand-built modules with domain logic.
  api.use('/styles', styleRouter);
  api.use('/boms', bomRouter);
  api.use('/yarn-variants', yarnVariantRouter);   // POST /yarn-variants/resolve — yarn base + count → item
  api.use('/', quotationVersionsRouter);     // /quotations/:id/versions
  api.use('/', rollColourRouter);            // /inventory/fabric-rolls/colour-fixes — correct the colour of a dyed roll (reason + approval)
  api.use('/', fabricRollsRouter);           // /inventory/fabric-rolls/* — roll split (cut) engine, approvals, transfer, labels, reports
  api.use('/', genealogyRouter);             // genealogy doc: roll lookup / split / merge, quotation rolls, snapshot, cost, tree, reports
  api.use('/', jobStockRouter);              // /yarn-stock/job-lots, /job-stock, /job-transfers, /traceability/fabric-roll|job
  api.use('/sales-orders', salesOrderRouter);
  api.use('/inventory', inventoryRouter);
  api.use('/mrp', mrpRouter);
  api.use('/uploads', uploadRouter);
  api.use('/gst', gstRouter);
  api.use('/', cartonRouter);          // /packings/:id/cartons, /cartons/:id
  api.use('/packing', packingEngineRouter); // packing engine: /packing/rules, /packing/orders, /packing/cartons, /packing/reports
  api.use('/production', wipRouter);   // /production/wip-summary, /production/daily-dashboard, etc.
  api.use('/', costingRouter);          // /production-costs/order-data/:id, /pre-costings/style-data/:id, etc.
  api.use('/', colourMapRouter);        // /colour-maps — buyer → internal colour mapping (client SRS 19-Dec-2026)
  api.use('/', cadRouter);              // /cad-requirements, /cad-requirements/:id/calculate, etc.
  api.use('/', fabricYarnProcurementRouter); // /fabric-purchase-orders, /fabric-grns, /yarn-grns, etc.
  api.use('/', layEngineRouter);              // CAD lay engine: /cutting-plans/job-program, /cutting-plans/:id/lay-workbench|generate-lay, roll allocation, spreading, genealogy (before /cutting-plans/:id)
  api.use('/', fgReceiptRouter);              // /fg-receipts — the gate into packing (16-Oct-2026)
  api.use('/', cuttingPlanRouter);            // /cutting-plans, /bundles, /fg-receipts
  api.use('/', shipmentRouter);               // /packing-lists, /shipments, /dispatches, /available-packages
  api.use('/lab', labRouter);                 // lab management: washing / garment / textile testing, dual approval (spec 02-Nov-2026)
  api.use('/', sampleReportsRouter);         // /samples (register), /samples-dashboard, /sample-reports/* (sample-to-order profitability, 23-Oct-2026)
  api.use('/', sampleRouter);                 // /sample-types, /samples/:id (request, stages, QC, approvals, revisions, attachments)
  api.use('/', sampleCostRouter);             // /samples/:id/costs, /samples/:id/cost-sources (sample cost ledger)
  api.use('/', sampleAllocRouter);            // /samples/:id/allocations, /sample-allocations (sample cost → confirmed orders)
  api.use('/', shippingBillRouter);          // /shipping-bills (from the final commercial invoice; incentives kept as finance claims)
  api.use('/', exportIncentiveRouter);       // /export-incentives (finance: claims received / credited)
  api.use('/', commercialInvoiceRouter);     // /commercial-invoices (FK-087 shipping invoice: prefill from packing lists, BUYER / IGST print + Excel)
  api.use('/', ewayBillRouter);               // /eway-bills (GST e-way bill: Masters India API or manual)
  api.use('/', productionStagesRouter);       // /fabric-issues, /lay-plans, /cut-piece-qc, /bundles/generate-detailed
  api.use('/', productionFloorRouter);        // /bundles/scan, /sewing, /finishing, /final-qc
  api.use('/embroidery', machineProcessRouter('EMBROIDERY')); // embroidery machines, designs, recipes, jobs, material, production, costing, reports
  api.use('/printing', machineProcessRouter('PRINTING'));     // printing machines, recipes (dyes / chemicals), jobs, material, production, costing, reports
  api.use('/', jobWorkRouter);                // /job-work/* (job work orders, fabric DCs, contractor stock, rates), /contractor-credit-notes, /contractor-payments
  api.use('/', processDcReportsRouter);       // /process-dcs/operation-status, /process-dcs/stock-value (before /process-dcs/:id)
  api.use('/', processDcRouter);              // /process-dcs (bundle DCs: stitching/ironing/packing), /bundle-stock/available
  api.use('/', processMasterRouter);          // /process-master (processes, operations, contractor rates), /contractor-bills
  api.use('/', cuttingExecutionRouter);       // /marker-versions, /size-consumptions, /lay-plans/:id/execute, /cut-outputs
  api.use('/', cuttingReconciliationRouter);  // /cutting-reconciliation(s), /cutting-plans/:id/losses
  api.use('/', traceabilityRouter);           // /production/io/:ioNo/styles, /io/:ioNo/traceability, /traceability/search
  api.use('/', cuttingReportsRouter);         // /cutting-reports, /cutting-reports/:key (doc §22)
  api.use('/', knittingRouter);               // /knitting/orders, /knitting/yarn-issues, /knitting/rolls, etc.
  // Yarn process module (doc §4-§20): routes, dyeing/winding/twisting, the shared
  // reserve→issue→receipt→QC engine, collar knitting, and process reporting.
  api.use('/', processRouteRouter);           // /process-routes
  api.use('/', yarnProcessRouter);            // /yarn-processes (dyeing / winding / twisting)
  api.use('/', yarnProcessDcRouter);           // /yarn-process-dcs (outward DC / pending at processor)
  api.use('/', yarnEngineRouter);             // /yarn-process/* (yarn process engine: outward / inward / QC)
  api.use('/', yarnEngineAfterRouter);        // /yarn-process/* (return / reprocess / bill / cone tracking / reports)
  api.use('/', gateBillRouter);              // /dc-lookup (DC barcode at the gate), /procurement/grn-bill-status, /alerts
  api.use('/', yarnSubstitutionRouter);      // /yarn-substitution-rules, /yarn-substitution-requests, /knitting-programs/:id/yarn-requirements, /jobs/:soId/yarn-ledger
  api.use('/', purchaseExcessRouter);       // /purchase-excess/settings, /jobs/:soId/purchase-status, /jobs/:soId/purchase-allowance
  api.use('/stores', storesRouter);           // stores transactions: opening stock, stock audit, stock / general delivery, bill tracker, special requests, scrap / rejection
  api.use('/', fabricRollCalcRouter);       // /fabric-rolls/calculate, /dia-width-rules, /fabric-rolls/gsm-variance (GSM / Dia / meter engine)
  api.use('/', knittingBillRouter);          // /knitting-bill-sources, /knitting-bills (knitting job-work bill, shown in Bills Inward)
  api.use('/', processFlowRouter);            // /process-issues, /process-receipts, /process-qc
  api.use('/', collarRouter);                 // /collars, /collar-programs, /collar-productions
  api.use('/', knittingProductionRouter);     // /knitting-productions, /knitting-rolls
  api.use('/', processReportsRouter);         // /process-traceability/:yarnId, /reports/*
  api.use('/', revisionRouter);               // /process-revisions
  api.use('/', fabricProcessingRouter);       // /fabric-processing/orders, /fabric-processing/rolls, etc.
  api.use('/', trimProcurementRouter);        // /trim-pos, /trim-grns, /trim-stock
  api.use('/', purchaseReturnRouter);         // /purchase-returns, /purchase-returns/grn/:id, etc.
  api.use('/', supplierBillPaymentRouter);    // /supplier-bills/:id/mark-paid | reverse-payment | payment-history (05-Nov-2026, before the generic resource)
  api.use('/', purchaseDocsRouter);           // /purchase-docs/:type/:id/pdf|email|mail-defaults|mail-log (PO print / PDF / mail), /settings/mail (SMTP)
  api.use('/order-tracking', orderTrackingRouter);
  api.use('/my-work', workRouter); // Order Tracker (MIS): every order stage by stage, read only
  api.use('/tna', tnaRouter);                 // /tna, /tna/:id, /tna/dashboard, /tna/templates, etc.
  api.use('/', jobworkDivisionRouter);       // /jobwork-invoices/:id/print (division billing header)
  api.use('/', lineAllocationPlanRouter);    // /sewing/line-allocation, /checking/line-allocation, /sewing/daily-plan, /checking/daily-plan
  // Gate security · transport (db/150): vehicle requests → coordinator approval → trip with driver + vehicle → driver screen
  api.use('/transport', transportMastersRouter);   // /transport/vehicles, /drivers, /request-types, /locations, /driver-candidates
  api.use('/transport', transportRequestsRouter);  // /transport/requests (+ submit / approve / reject / clarification / cancel / amendment / attachments)
  api.use('/transport', transportTripsRouter);     // /transport/trips (+ assign / reassign / cancel / close-exception), /transport/availability
  api.use('/transport', transportDashboardRouter); // /transport/dashboard (coordinator KPIs)
  api.use('/driver', driverRouter);                // /driver/trips (own trips only), /driver/stops/:id/arrive|complete
  api.use('/gate-reports', gateReportsRouter);     // /gate-reports/visitors, transport-requests, trip-sheet, vehicle- / driver-utilisation …
  // Accounts module (spec Complete Accounts & TallyPrime, 09-Nov-2026): books, vouchers from ERP documents, realisation, Tally mirror
  api.use('/accounts/reports', accountsReportsRouter);
  api.use('/accounts', accountsRouter);

  // Metadata-driven resources.
  const registry = [...masterResources, ...transactionResources];
  for (const cfg of registry) {
    api.use(`/${cfg.path}`, buildResourceRouter(cfg));
  }

  // Machine-readable list of generated resources — handy for the frontend and docs.
  api.get('/_resources', (_req, res) => {
    res.json({
      data: registry.map((r) => ({
        path: r.path, table: r.table, label: r.label, permission: r.permission,
        filters: r.filters ?? [], searchable: r.searchable ?? [],
        children: (r.children ?? []).map((c) => c.key),
      })),
    });
  });

  app.use('/api', api);
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
