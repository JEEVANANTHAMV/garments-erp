import { BrowserRouter, Routes, Route, Navigate, useParams } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from './lib/auth';
import { ToastProvider } from './hooks/useToast';
import { SelectSearch } from './components/SelectSearch';
import AppLayout from './layouts/AppLayout';
import Login from './pages/Login';
import Home from './pages/Home';
import WorkDashboard from './pages/work/WorkDashboard';

/* Masters */
import {
  PartiesPage, PartyDetailPage, ProductsPage, YarnsPage, YarnDetailPage, YarnCountsPage, FabricsPage, FabricDetailPage,
  GsmPage, DiasPage, TrimsPage,
  ColorsPage, InternalColoursPage, DepartmentsPage, PortsPage, CompanyBankAccountsPage, WarehousesPage, WarehouseBinsPage, BranchesPage, UnitsPage, SizesPage, BatchesPage,
} from './pages/masters';
import { SizeGroupsPage, SizeGroupDetailPage } from './pages/masters/SizeGroups';
import { StylesPage, StyleDetailPage } from './pages/masters/Styles';
import { BomsPage, BomDetailPage } from './pages/masters/Boms';
import BomPrintPage from './pages/masters/BomPrint';
import { DivisionsPage } from './pages/masters/Divisions';
import StyleColourMapPage from './pages/masters/StyleColourMapPage';

/* Sales */
import { EnquiriesPage, QuotationsPage } from './pages/sales';
import { SamplesHomePage } from './pages/samples/SamplesHome';
import { SampleDetailPage } from './pages/samples/SampleDetail';
import { SampleTypesPage } from './pages/samples/SampleTypes';
import { CommercialInvoicesPage, CommercialInvoiceDetailPage } from './pages/logistics/CommercialInvoices';
import { ShippingBillsPage, ShippingBillDetailPage } from './pages/logistics/ShippingBills';
import { ExportIncentivesPage } from './pages/logistics/IncentiveTracker';
import { BenefitSchemesPage } from './pages/logistics/BenefitSchemes';
import QuotationDetailPage from './pages/sales/QuotationDetail';
import PreCostingsPage from './pages/sales/PreCostings';
import PreCostingDetailPage from './pages/sales/PreCostingDetail';
import SalesOrdersPage from './pages/sales/SalesOrders';
import SalesOrderDetail from './pages/sales/SalesOrderDetail';
import ProductionCostDetailPage from './pages/production/ProductionCostDetail';

/* Time & Action */
import OrderTrackerPage from './pages/tracking/OrderTrackerPage';
import OrderTrackDetailPage from './pages/tracking/OrderTrackDetailPage';
import TnaListPage from './pages/tna/TnaListPage';
import TnaDetailPage from './pages/tna/TnaDetailPage';
import TnaDashboardPage from './pages/tna/TnaDashboardPage';
import TnaTemplatesPage from './pages/tna/TnaTemplatesPage';

/* Gate & Security */
import { GateInwardsPage, GateOutwardsPage, GateVisitorsPage } from './pages/gate';
import { GateVisitorPass } from './pages/gate/GateVisitorPass';
/* Gate security · transport (db/150, client voice notes 04-Nov-2026) */
import { TransportRequestsPage, TransportRequestForm } from './pages/transport/TransportRequests';
import { TransportRequestDetail } from './pages/transport/TransportRequestDetail';
import { TransportTripsPage, TripPlanner, TripDetail } from './pages/transport/TransportTrips';
import { TransportVehiclesPage, TransportDriversPage, TransportRequestTypesPage } from './pages/transport/TransportMasters';
import { TransportDashboard } from './pages/transport/TransportDashboard';
import { DriverMyTrips, DriverTripPage } from './pages/transport/DriverTrips';
import { GateReportsPage } from './pages/transport/GateReports';

/* Procurement */
import {
  MrpPage, PurchaseOrdersPage, GrnPage, MaterialIssuePage,
  PurchaseReturnsPage, PurchaseReturnDetailPage,
  GeneralPurchasesPage, GeneralPurchaseDetailPage,
} from './pages/procurement';

import FabricPurchaseOrdersPage from './pages/procurement/FabricPurchaseOrders';
import FabricPurchaseOrderDetailPage from './pages/procurement/FabricPurchaseOrderDetail';
import FabricGRNsPage from './pages/procurement/FabricGRNs';
import FabricGRNDetailPage from './pages/procurement/FabricGRNDetail';
import FabricRollStockPage from './pages/procurement/FabricRollStock';
import FabricRollCuttingPage from './pages/procurement/FabricRollCuttingPage';

import YarnPurchaseOrdersPage from './pages/procurement/YarnPurchaseOrders';
import YarnPurchaseOrderDetailPage from './pages/procurement/YarnPurchaseOrderDetail';
import YarnGRNsPage from './pages/procurement/YarnGRNs';
import YarnGRNDetailPage from './pages/procurement/YarnGRNDetail';
import YarnStockPage from './pages/procurement/YarnStockPage';

import TrimPurchaseOrdersPage from './pages/procurement/TrimPurchaseOrders';
import TrimPurchaseOrderDetailPage from './pages/procurement/TrimPurchaseOrderDetail';
import TrimGRNsPage from './pages/procurement/TrimGRNs';
import TrimGRNDetailPage from './pages/procurement/TrimGRNDetail';

import KnittingPage from './pages/production/KnittingPage';
import KnittingProgramPage from './pages/production/KnittingProgramPage';
import KnittingYarnIssueDcPage from './pages/production/KnittingYarnIssueDcPage';
import ProcessRoutePage from './pages/production/ProcessRoutePage';
import { ProcessMasterPage, ContractorBillsPage } from './pages/production/ProcessMasterPage';
import { JobRateCardPage, ContractorAdvancesPage, ContractorDebitNotesPage } from './pages/production/ContractorPages';
import { JobWorkOrdersPage, JobWorkDashboardPage, JobWorkRatesPage, ContractorAccountsPage } from './pages/production/JobWorkOrdersPage';
import { EmbroideryMachinePage, PrintingMachinePage } from './pages/production/machineProcess';
import { OperationStatusPage, WipStockValuePage } from './pages/production/ProcessStatusPages';
import YarnProcessPage from './pages/production/YarnProcessPage';
import CollarKnittingPage from './pages/production/CollarKnittingPage';
import FabricGsmMeterPage from './pages/production/FabricGsmMeterPage';
import ProcessReportsPage from './pages/production/ProcessReportsPage';
import CuttingReportsPage from './pages/production/CuttingReportsPage';
import ProcessExecutionPage from './pages/production/ProcessExecutionPage';
import FabricProcessOutwardPage from './pages/production/fabricProcess/OutwardPage';
import FabricProcessInwardPage from './pages/production/fabricProcess/InwardPage';
import FabricProcessReturnPage from './pages/production/fabricProcess/ReturnPage';
import FabricProcessReprocessPage from './pages/production/fabricProcess/ReprocessPage';
import FabricProcessBillPage from './pages/production/fabricProcess/BillPage';
import { FabricRollTrackingPage, FabricProcessLedgerPage } from './pages/production/fabricProcess/TrackingLedgerPages';
import { FabricProcessMastersPage, FabricProcessReportsPage } from './pages/production/fabricProcess/MastersReportsPages';
import GrnBillStatusPage from './pages/procurement/GrnBillStatusPage';
import YarnProcessOutwardPage from './pages/production/yarnProcess/OutwardPage';
import YarnProcessInwardPage from './pages/production/yarnProcess/InwardPage';
import { YarnProcessReturnPage, YarnProcessReprocessPage } from './pages/production/yarnProcess/ReturnReprocessPages';
import { YarnProcessBillPage, YarnConeTrackingPage, YarnProcessReportsPage, YarnProcessTypesPage } from './pages/production/yarnProcess/BillTrackingPages';
import JobTransferPage from './pages/inventory/JobTransferPage';
import BillsInwardHub from './pages/procurement/BillsInwardHub';
import PurchaseExcessPage from './pages/procurement/PurchaseExcessPage';
import OpeningStockPage from './pages/stores/OpeningStockPage';
import StockAuditPage from './pages/stores/StockAuditPage';
import StockDeliveryPage from './pages/stores/StockDeliveryPage';
import BillTrackerPage from './pages/stores/BillTrackerPage';
import BillDetailPage from './pages/stores/BillDetailPage';
import DocumentInwardPage from './pages/stores/DocumentInwardPage';
import SpecialRequestPage from './pages/stores/SpecialRequestPage';
import ScrapRejectionPage from './pages/stores/ScrapRejectionPage';
import YarnSubstitutionPage from './pages/production/YarnSubstitutionPage';
import MaterialTracePage from './pages/production/MaterialTracePage';
import GenealogyReportsPage from './pages/production/GenealogyReportsPage';

import CadRequirementsPage from './pages/production/CadRequirements';
import CadRequirementDetailPage from './pages/production/CadRequirementDetail';
import { CuttingPlansPage, CuttingPlanDetailPage } from './pages/production/CuttingPlanDetail';
import { FabricIssuePage } from './pages/production/FabricIssuePage';
import { LaySpreadingPage } from './pages/production/LaySpreadingPage';
import { CutQcBundlesPage } from './pages/production/CutQcBundlesPage';
import { CuttingReconciliationPage } from './pages/production/CuttingReconciliationPage';
import { SewingFinishingFloorPage } from './pages/production/SewingFinishingFloorPage';
import { TraceabilitySearchPage } from './pages/production/TraceabilitySearchPage';
import { SewingLineAllocationPage, IroningLineAllocationPage, PackingLineAllocationPage } from './pages/production/SewingLineAllocationPage';
import { CheckingLineAllocationPage } from './pages/production/CheckingLineAllocationPage';
import { SewingDailyPlanPage, CheckingDailyPlanPage, IroningDailyPlanPage, PackingDailyPlanPage } from './pages/production/CheckingDailyPlanPage';
import { SewingDailyOutputPage, CheckingQcEntryPage } from './pages/production/SewingDailyOutputPage';
import { PlanningReportsPage } from './pages/production/PlanningReportsPage';
import { SewingLinesPage, CheckingLinesPage, IroningLinesPage, PackingLinesPage } from './pages/production/ProductionLinesPage';
import {
  PackingListPage, PackingListDetailPage,
  ShipmentPlanPage,
  ShipmentListPage, ShipmentDetailPage,
  DispatchListPage, DispatchDetailPage,
} from './pages/logistics/PackingListShipment';

/* Inventory */
import { StockPage, StockLedgerPage } from './pages/inventory';

/* Production */
import {
  ProductionPlansPage, ProductionOrdersPage,
  CuttingPage, StitchingPage, PrintingPage, EmbroideryPage,
  WashingPage, FinishingPage, ProcessTransactionsPage,
  DailyProductionPlansPage, DailyOutputsPage, WipDashboardPage,
  LineAllocationsPage, SewingOperationsPage,
  JobWorkChallansPage, JobWorkReceiptsPage, JobWorkInsPage, JobWorkInvoicesPage,
  StockTransfersPage, FgReceiptsPage, ProductionCostsPage,
} from './pages/production';

/* Quality */
import { QcInspectionsPage, DefectsPage } from './pages/quality';
import { LabDashboardPage } from './pages/lab/LabDashboard';
import { LabRequestsPage, LabRequestFormPage, LabRequestDetailPage } from './pages/lab/LabRequests';
import { LabSamplesPage, LabSampleInwardPage, LabSampleDetailPage } from './pages/lab/LabSamples';
import { LabTrialsPage, LabTrialCreatePage, LabTrialWorkspacePage } from './pages/lab/LabTrials';
import { LabReportsPage, LabReviewQueuePage, LabReportViewerPage } from './pages/lab/LabReports';
import { LabMachinesPage, LabParametersPage, LabTestPlansPage } from './pages/lab/LabMasters';

/* Logistics & Export */
import {
  PackingsPage, ContainersPage,
  CertificatesPage,
} from './pages/logistics';
import { PackingEngineApp } from './pages/logistics/packing';
import { EwayBillRegisterPage, EwayBillEditorPage } from './pages/logistics/EwayBills';

/* Finance */
import {
  VouchersPage, ReceiptsPage, PaymentsPage,
  LedgerAccountsPage, TaxRatesPage,
} from './pages/finance';

/* Accounts (books + Tally, 09-Nov-2026) */
import {
  VouchersPage as AccVouchersPage, VoucherDetailPage as AccVoucherDetailPage, AccountsDashboardPage, AccountsInboxPage,
  RealisationsPage, RealisationDetailPage, AccountsLedgersPage, AccountsSettingsPage, TallyPage, AccountsReportsPage,
} from './pages/accounts';

/* Reports */
import { ReportsPage, AuditPage } from './pages/reports';
import ClientReportsAPage from './pages/reports/ClientReportsA';
import ClientReportsBPage from './pages/reports/ClientReportsB';

/* Admin */
import { UsersPage, RolesPage, CompanyPage, SettingsPage, MenuAccessPage } from './pages/admin';

/* ------------------------------------------------------------------ */

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  },
});

/** Old links to a screen that was merged into another (keeps the :id). */
function RedirectTo({ base }: { base: string }) {
  const { id } = useParams();
  return <Navigate to={id ? `${base}/${id}` : base} replace />;
}

function RequireAuth({ children }: { children: React.ReactNode }) {
  const token = localStorage.getItem('erp.accessToken');
  if (!token) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ToastProvider>
          <BrowserRouter>
            <Routes>
              {/* Public */}
              <Route path="/login" element={<Login />} />

              {/* Protected — wrapped in the app shell */}
              <Route element={<RequireAuth><AppLayout /></RequireAuth>}>
                <Route index element={<Home />} />
                <Route path="work" element={<WorkDashboard />} />
                {/* Order Tracker (MIS): opened from the dashboard only, deliberately not in the menu */}
                <Route path="order-tracker" element={<OrderTrackerPage />} />
                <Route path="order-tracker/:id" element={<OrderTrackDetailPage />} />

                {/* Masters */}
                <Route path="masters">
                  <Route path="parties" element={<PartiesPage />} />
                  <Route path="parties/new" element={<PartyDetailPage />} />
                  <Route path="parties/:id" element={<PartyDetailPage />} />
                  <Route path="products" element={<ProductsPage />} />
                  <Route path="yarns" element={<YarnsPage />} />
                  <Route path="yarns/:id" element={<YarnDetailPage />} />
                  <Route path="yarn-counts" element={<YarnCountsPage />} />
                  <Route path="fabrics" element={<FabricsPage />} />
                  <Route path="fabrics/:id" element={<FabricDetailPage />} />
                  <Route path="gsm" element={<GsmPage />} />
                  <Route path="dias" element={<DiasPage />} />
                  <Route path="trims" element={<TrimsPage />} />
                  <Route path="colors" element={<ColorsPage />} />
                  <Route path="internal-colours" element={<InternalColoursPage />} />
                  <Route path="style-colour-maps" element={<StyleColourMapPage />} />
                  <Route path="warehouses" element={<WarehousesPage />} />
                  <Route path="warehouse-bins" element={<WarehouseBinsPage />} />
                  <Route path="branches" element={<BranchesPage />} />
                  <Route path="units" element={<UnitsPage />} />
                  <Route path="departments" element={<DepartmentsPage />} />
                  <Route path="ports" element={<PortsPage />} />
                  <Route path="company-bank-accounts" element={<CompanyBankAccountsPage />} />
                  <Route path="divisions" element={<DivisionsPage />} />
                  <Route path="size-groups" element={<SizeGroupsPage />} />
                  <Route path="sample-types" element={<SampleTypesPage />} />
                  <Route path="size-groups/:id" element={<SizeGroupDetailPage />} />
                  <Route path="sizes" element={<SizesPage />} />
                  <Route path="styles" element={<StylesPage />} />
                  <Route path="styles/:id" element={<StyleDetailPage />} />
                  <Route path="boms" element={<BomsPage />} />
                  <Route path="boms/:id" element={<BomDetailPage />} />
                  <Route path="boms/:id/print" element={<BomPrintPage />} />
                </Route>

                {/* Sales */}
                <Route path="sales">
                  <Route path="enquiries" element={<EnquiriesPage />} />
                  <Route path="samples" element={<SamplesHomePage />} />
                  <Route path="samples/new" element={<SampleDetailPage />} />
                  <Route path="samples/:id" element={<SampleDetailPage />} />
                  {/* Classic costing sheet merged into Pre-Costing (same trx_costing record) — 14-Oct-2026 */}
                  <Route path="costings" element={<RedirectTo base="/sales/pre-costings" />} />
                  <Route path="costings/:id" element={<RedirectTo base="/sales/pre-costings" />} />
                  <Route path="pre-costings" element={<PreCostingsPage />} />
                  <Route path="pre-costings/new" element={<PreCostingDetailPage />} />
                  <Route path="pre-costings/:id" element={<PreCostingDetailPage />} />
                  <Route path="quotations" element={<QuotationsPage />} />
                  <Route path="quotations/new" element={<QuotationDetailPage />} />
                  <Route path="quotations/:id" element={<QuotationDetailPage />} />
                  <Route path="orders" element={<SalesOrdersPage />} />
                  <Route path="orders/:id" element={<SalesOrderDetail />} />
                </Route>

                {/* Gate & Security */}
                <Route path="gate">
                  <Route path="inwards" element={<GateInwardsPage />} />
                  <Route path="outwards" element={<GateOutwardsPage />} />
                  <Route path="visitors" element={<GateVisitorsPage />} />
                  <Route path="visitors/:id/pass" element={<GateVisitorPass />} />
                  <Route path="reports" element={<GateReportsPage />} />
                </Route>
                <Route path="transport">
                  <Route path="dashboard" element={<TransportDashboard />} />
                  <Route path="requests" element={<TransportRequestsPage />} />
                  <Route path="requests/new" element={<TransportRequestForm />} />
                  <Route path="requests/:id" element={<TransportRequestDetail />} />
                  <Route path="requests/:id/edit" element={<TransportRequestForm />} />
                  <Route path="trips" element={<TransportTripsPage />} />
                  <Route path="trips/new" element={<TripPlanner />} />
                  <Route path="trips/:id" element={<TripDetail />} />
                  <Route path="trips/:id/plan" element={<TripPlanner />} />
                  <Route path="vehicles" element={<TransportVehiclesPage />} />
                  <Route path="drivers" element={<TransportDriversPage />} />
                  <Route path="request-types" element={<TransportRequestTypesPage />} />
                </Route>
                <Route path="driver">
                  <Route path="my-trips" element={<DriverMyTrips />} />
                  <Route path="trips/:id" element={<DriverTripPage />} />
                </Route>

                {/* Stores transactions (14-Oct) */}
                <Route path="stores">
                  <Route path="opening-stock" element={<OpeningStockPage />} />
                  <Route path="stock-audit" element={<StockAuditPage />} />
                  <Route path="stock-delivery" element={<StockDeliveryPage key="stock" kind="STOCK" />} />
                  <Route path="general-delivery" element={<StockDeliveryPage key="general" kind="GENERAL" />} />
                  <Route path="bill-tracker" element={<BillTrackerPage />} />
                  <Route path="bill-tracker/:id" element={<BillDetailPage />} />
                  <Route path="document-inward" element={<DocumentInwardPage />} />
                  <Route path="special-requests" element={<SpecialRequestPage />} />
                  <Route path="scrap-rejection" element={<ScrapRejectionPage />} />
                </Route>

                {/* Procurement */}
                <Route path="procurement">
                  <Route path="mrp" element={<MrpPage />} />
                  <Route path="purchase-orders" element={<PurchaseOrdersPage />} />
                  <Route path="general-orders" element={<GeneralPurchasesPage />} />
                  <Route path="general-orders/new" element={<GeneralPurchaseDetailPage />} />
                  <Route path="general-orders/:id" element={<GeneralPurchaseDetailPage />} />
                  <Route path="general-purchases" element={<GeneralPurchasesPage />} />
                  <Route path="general-purchases/new" element={<GeneralPurchaseDetailPage />} />
                  <Route path="general-purchases/:id" element={<GeneralPurchaseDetailPage />} />
                  <Route path="grns" element={<GrnPage />} />
                  <Route path="returns" element={<PurchaseReturnsPage />} />
                  <Route path="returns/new" element={<PurchaseReturnDetailPage />} />
                  <Route path="returns/:id" element={<PurchaseReturnDetailPage />} />
                  <Route path="supplier-bills" element={<BillsInwardHub />} />
                  <Route path="purchase-excess" element={<PurchaseExcessPage />} />
                  <Route path="grn-bill-status" element={<GrnBillStatusPage />} />

                  {/* Fabric Procurement */}
                  <Route path="fabric/orders" element={<FabricPurchaseOrdersPage />} />
                  <Route path="fabric/orders/new" element={<FabricPurchaseOrderDetailPage />} />
                  <Route path="fabric/orders/:id" element={<FabricPurchaseOrderDetailPage />} />
                  <Route path="fabric/grn" element={<FabricGRNsPage />} />
                  <Route path="fabric/grn/new" element={<FabricGRNDetailPage />} />
                  <Route path="fabric/grn/:id" element={<FabricGRNDetailPage />} />
                  <Route path="fabric/roll-stock" element={<FabricRollStockPage />} />
                  <Route path="fabric/roll-cutting" element={<FabricRollCuttingPage />} />

                  {/* Yarn Procurement */}
                  <Route path="yarn/orders" element={<YarnPurchaseOrdersPage />} />
                  <Route path="yarn/orders/new" element={<YarnPurchaseOrderDetailPage />} />
                  <Route path="yarn/orders/:id" element={<YarnPurchaseOrderDetailPage />} />
                  <Route path="yarn/grn" element={<YarnGRNsPage />} />
                  <Route path="yarn/grn/new" element={<YarnGRNDetailPage />} />
                  <Route path="yarn/grn/:id" element={<YarnGRNDetailPage />} />
                  <Route path="yarn/stock" element={<YarnStockPage />} />

                  {/* Trim Procurement */}
                  <Route path="trim/orders" element={<TrimPurchaseOrdersPage />} />
                  <Route path="trim/orders/new" element={<TrimPurchaseOrderDetailPage />} />
                  <Route path="trim/orders/:id" element={<TrimPurchaseOrderDetailPage />} />
                  <Route path="trim/grn" element={<TrimGRNsPage />} />
                  <Route path="trim/grn/new" element={<TrimGRNDetailPage />} />
                  <Route path="trim/grn/:id" element={<TrimGRNDetailPage />} />
                </Route>

                {/* Inventory */}
                <Route path="inventory">
                  <Route path="stock" element={<StockPage />} />
                  <Route path="ledger" element={<StockLedgerPage />} />
                  <Route path="issues" element={<MaterialIssuePage />} />
                  <Route path="transfers" element={<StockTransfersPage />} />
                  <Route path="job-transfers" element={<JobTransferPage />} />
                  <Route path="batches" element={<BatchesPage />} />
                </Route>

                {/* Production */}
                <Route path="production">
                  <Route path="traceability" element={<TraceabilitySearchPage />} />
                  <Route path="knitting" element={<KnittingPage />} />
                  <Route path="knitting-programs" element={<KnittingProgramPage />} />
                  <Route path="knitting-yarn-dcs" element={<KnittingYarnIssueDcPage />} />
                  <Route path="knitting-yarn-dcs/:id" element={<KnittingYarnIssueDcPage />} />
                  <Route path="process-routes" element={<ProcessRoutePage />} />
                  <Route path="yarn-processes" element={<YarnProcessPage />} />
                  <Route path="collar-knitting" element={<CollarKnittingPage />} />
                  <Route path="fabric-gsm-meter" element={<FabricGsmMeterPage />} />
                  <Route path="process-reports" element={<ProcessReportsPage />} />
                  <Route path="cutting-reports" element={<CuttingReportsPage />} />
                  <Route path="process-execution" element={<ProcessExecutionPage />} />
                  <Route path="fabric-processing" element={<Navigate to="/production/fabric-process/outward" replace />} />
                  <Route path="fabric-process/outward" element={<FabricProcessOutwardPage />} />
                  <Route path="fabric-process/inward" element={<FabricProcessInwardPage />} />
                  <Route path="fabric-process/returns" element={<FabricProcessReturnPage />} />
                  <Route path="fabric-process/reprocess" element={<FabricProcessReprocessPage />} />
                  <Route path="fabric-process/bills" element={<FabricProcessBillPage />} />
                  <Route path="fabric-process/tracking" element={<FabricRollTrackingPage />} />
                  <Route path="fabric-process/ledger" element={<FabricProcessLedgerPage />} />
                  <Route path="fabric-process/reports" element={<FabricProcessReportsPage />} />
                  <Route path="fabric-process/masters" element={<FabricProcessMastersPage />} />
                  <Route path="yarn-process/outward" element={<YarnProcessOutwardPage />} />
                  <Route path="yarn-process/inward" element={<YarnProcessInwardPage />} />
                  <Route path="yarn-process/returns" element={<YarnProcessReturnPage />} />
                  <Route path="yarn-process/reprocess" element={<YarnProcessReprocessPage />} />
                  <Route path="yarn-process/bills" element={<YarnProcessBillPage />} />
                  <Route path="yarn-process/cone-tracking" element={<YarnConeTrackingPage />} />
                  <Route path="yarn-process/reports" element={<YarnProcessReportsPage />} />
                  <Route path="yarn-process/types" element={<YarnProcessTypesPage />} />
                  <Route path="material-trace" element={<MaterialTracePage />} />
                  <Route path="genealogy-reports" element={<GenealogyReportsPage />} />
                  <Route path="fabric-issues" element={<FabricIssuePage />} />
                  <Route path="lay-spreading" element={<LaySpreadingPage />} />
                  <Route path="cut-qc-bundles" element={<CutQcBundlesPage />} />
                  <Route path="cutting-reconciliation" element={<CuttingReconciliationPage />} />
                  <Route path="sewing-finishing" element={<SewingFinishingFloorPage />} />
                  <Route path="sewing-line-allocation" element={<SewingLineAllocationPage />} />
                  <Route path="sewing-daily-plan" element={<SewingDailyPlanPage />} />
                  <Route path="checking-line-allocation" element={<CheckingLineAllocationPage />} />
                  <Route path="checking-daily-plan" element={<CheckingDailyPlanPage />} />
                  <Route path="sewing-daily-output" element={<SewingDailyOutputPage />} />
                  <Route path="sewing-lines" element={<SewingLinesPage />} />
                  <Route path="checking-lines" element={<CheckingLinesPage />} />
                  <Route path="checking-qc-entry" element={<CheckingQcEntryPage />} />
                  <Route path="ironing-lines" element={<IroningLinesPage />} />
                  <Route path="ironing-line-allocation" element={<IroningLineAllocationPage />} />
                  <Route path="ironing-daily-plan" element={<IroningDailyPlanPage />} />
                  <Route path="packing-lines" element={<PackingLinesPage />} />
                  <Route path="packing-line-allocation" element={<PackingLineAllocationPage />} />
                  <Route path="packing-daily-plan" element={<PackingDailyPlanPage />} />
                  <Route path="planning-reports" element={<PlanningReportsPage />} />
                  <Route path="wip" element={<WipDashboardPage />} />
                  <Route path="daily-plans" element={<DailyProductionPlansPage />} />
                  <Route path="daily-outputs" element={<DailyOutputsPage />} />
                  <Route path="line-allocations" element={<LineAllocationsPage />} />
                  <Route path="sewing-operations" element={<SewingOperationsPage />} />
                  <Route path="plans" element={<ProductionPlansPage />} />
                  <Route path="orders" element={<ProductionOrdersPage />} />
                  <Route path="cuttings" element={<CuttingPage />} />
                  <Route path="stitchings" element={<StitchingPage />} />
                  <Route path="printings" element={<PrintingPage />} />
                  <Route path="embroideries" element={<EmbroideryPage />} />
                  <Route path="washings" element={<WashingPage />} />
                  <Route path="finishings" element={<FinishingPage />} />
                  <Route path="process-transactions" element={<ProcessTransactionsPage />} />
                  <Route path="jobwork-challans" element={<JobWorkChallansPage />} />
                  <Route path="jobwork-receipts" element={<JobWorkReceiptsPage />} />
                  <Route path="process-master" element={<ProcessMasterPage />} />
                  <Route path="contractor-bills" element={<ContractorBillsPage />} />
                  <Route path="yarn-substitution" element={<YarnSubstitutionPage />} />
                  <Route path="job-rate-cards" element={<JobRateCardPage />} />
                  <Route path="contractor-advances" element={<ContractorAdvancesPage />} />
                  <Route path="operation-status" element={<OperationStatusPage />} />
                  <Route path="wip-stock-value" element={<WipStockValuePage />} />
                  <Route path="embroidery" element={<EmbroideryMachinePage />} />
                  <Route path="printing" element={<PrintingMachinePage />} />
                  <Route path="job-work-orders" element={<JobWorkOrdersPage />} />
                  <Route path="job-work-dashboard" element={<JobWorkDashboardPage />} />
                  <Route path="job-work-rates" element={<JobWorkRatesPage />} />
                  <Route path="contractor-accounts" element={<ContractorAccountsPage />} />
                  <Route path="contractor-debit-notes" element={<ContractorDebitNotesPage />} />
                  <Route path="jobwork-ins" element={<JobWorkInsPage />} />
                  <Route path="jobwork-invoices" element={<JobWorkInvoicesPage />} />
                  <Route path="fg-receipts" element={<FgReceiptsPage />} />
                  <Route path="costs" element={<ProductionCostsPage />} />
                  <Route path="costs/new" element={<ProductionCostDetailPage />} />
                  <Route path="costs/:id" element={<ProductionCostDetailPage />} />
                  <Route path="costing/:id" element={<ProductionCostDetailPage />} />

                  {/* CAD Auto-Consumption */}
                  <Route path="cad-requirements" element={<CadRequirementsPage />} />
                  <Route path="cad-requirements/new" element={<CadRequirementDetailPage />} />
                  <Route path="cad-requirements/:id" element={<CadRequirementDetailPage />} />

                  {/* Cutting Plans */}
                  <Route path="cutting-plans" element={<CuttingPlansPage />} />
                  <Route path="cutting-plans/new" element={<CuttingPlanDetailPage />} />
                  <Route path="cutting-plans/:id" element={<CuttingPlanDetailPage />} />
                </Route>

                {/* Time & Action (T&A) */}
                <Route path="tna">
                  <Route index element={<TnaListPage />} />
                  <Route path="dashboard" element={<TnaDashboardPage />} />
                  <Route path="templates" element={<TnaTemplatesPage />} />
                  <Route path="new" element={<TnaDetailPage />} />
                  <Route path=":id" element={<TnaDetailPage />} />
                </Route>

                {/* Quality */}
                <Route path="quality">
                  <Route path="inspections" element={<QcInspectionsPage />} />
                  <Route path="defects" element={<DefectsPage />} />
                </Route>
                <Route path="lab">
                  <Route index element={<LabDashboardPage />} />
                  <Route path="dashboard" element={<LabDashboardPage />} />
                  <Route path="requests" element={<LabRequestsPage />} />
                  <Route path="requests/create" element={<LabRequestFormPage />} />
                  <Route path="requests/:id/edit" element={<LabRequestFormPage />} />
                  <Route path="requests/:id" element={<LabRequestDetailPage />} />
                  <Route path="samples" element={<LabSamplesPage />} />
                  <Route path="samples/inward" element={<LabSampleInwardPage />} />
                  <Route path="samples/:id" element={<LabSampleDetailPage />} />
                  <Route path="trials" element={<LabTrialsPage />} />
                  <Route path="trials/create" element={<LabTrialCreatePage />} />
                  <Route path="trials/:id" element={<LabTrialWorkspacePage />} />
                  <Route path="trials/:id/recipe" element={<LabTrialWorkspacePage />} />
                  <Route path="trials/:id/testing" element={<LabTrialWorkspacePage />} />
                  <Route path="review" element={<LabReviewQueuePage level="LAB" />} />
                  <Route path="qa-approval" element={<LabReviewQueuePage level="QA" />} />
                  <Route path="reports" element={<LabReportsPage />} />
                  <Route path="reports/:id" element={<LabReportViewerPage />} />
                  <Route path="masters/test-plans" element={<LabTestPlansPage />} />
                  <Route path="masters/parameters" element={<LabParametersPage />} />
                  <Route path="masters/machines" element={<LabMachinesPage />} />
                </Route>

                {/* Logistics & Export */}
                <Route path="logistics">
                  <Route path="packings" element={<PackingsPage />} />
                  <Route path="packing/*" element={<PackingEngineApp />} />
                  <Route path="dispatches" element={<DispatchListPage />} />
                  <Route path="dispatches/new" element={<DispatchDetailPage />} />
                  <Route path="dispatches/:id" element={<DispatchDetailPage />} />
                  <Route path="containers" element={<ContainersPage />} />
                  <Route path="packing-lists" element={<PackingListPage />} />
                  <Route path="packing-lists/new" element={<PackingListDetailPage />} />
                  <Route path="packing-lists/:id" element={<PackingListDetailPage />} />
                  <Route path="shipment-plans" element={<ShipmentPlanPage />} />
                  <Route path="shipments" element={<ShipmentListPage />} />
                  <Route path="shipments/new" element={<ShipmentDetailPage />} />
                  <Route path="shipments/:id" element={<ShipmentDetailPage />} />
                  <Route path="eway-bills" element={<EwayBillRegisterPage />} />
                  <Route path="eway-bills/new" element={<EwayBillEditorPage />} />
                  <Route path="eway-bills/:id" element={<EwayBillEditorPage />} />
                </Route>
                <Route path="export">
                  <Route path="invoices" element={<CommercialInvoicesPage />} />
                  <Route path="invoices/new" element={<CommercialInvoiceDetailPage />} />
                  <Route path="invoices/:id" element={<CommercialInvoiceDetailPage />} />
                  {/* packing lists / shipments live under /logistics; these were duplicate paths */}
                  <Route path="packing-lists" element={<RedirectTo base="/logistics/packing-lists" />} />
                  <Route path="packing-lists/:id" element={<RedirectTo base="/logistics/packing-lists" />} />
                  <Route path="shipping-bills" element={<ShippingBillsPage />} />
                  <Route path="shipping-bills/new" element={<ShippingBillDetailPage />} />
                  <Route path="shipping-bills/:id" element={<ShippingBillDetailPage />} />
                  <Route path="incentives" element={<ExportIncentivesPage area="Export" />} />
                  <Route path="benefit-schemes" element={<BenefitSchemesPage />} />
                  <Route path="shipments" element={<RedirectTo base="/logistics/shipments" />} />
                  <Route path="shipments/:id" element={<RedirectTo base="/logistics/shipments" />} />
                  <Route path="certificates" element={<CertificatesPage />} />
                </Route>

                {/* Finance */}
                <Route path="finance">
                  <Route path="vouchers" element={<VouchersPage />} />
                  <Route path="receipts" element={<ReceiptsPage />} />
                  <Route path="payments" element={<PaymentsPage />} />
                  <Route path="incentives" element={<ExportIncentivesPage />} />
                  <Route path="ledger-accounts" element={<LedgerAccountsPage />} />
                  <Route path="tax-rates" element={<TaxRatesPage />} />
                </Route>

                {/* Accounts */}
                <Route path="accounts">
                  <Route index element={<AccountsDashboardPage />} />
                  <Route path="inbox" element={<AccountsInboxPage />} />
                  <Route path="vouchers" element={<AccVouchersPage />} />
                  <Route path="vouchers/new" element={<AccVoucherDetailPage />} />
                  <Route path="vouchers/:id" element={<AccVoucherDetailPage />} />
                  <Route path="realisations" element={<RealisationsPage />} />
                  <Route path="realisations/new" element={<RealisationDetailPage />} />
                  <Route path="realisations/:id" element={<RealisationDetailPage />} />
                  <Route path="ledgers" element={<AccountsLedgersPage />} />
                  <Route path="settings" element={<AccountsSettingsPage />} />
                  <Route path="tally" element={<TallyPage />} />
                  <Route path="reports" element={<AccountsReportsPage />} />
                </Route>

                {/* Reports */}
                <Route path="reports" element={<ReportsPage />} />
                <Route path="reports/audit" element={<AuditPage />} />
                <Route path="reports/client-a" element={<ClientReportsAPage />} />
                <Route path="reports/client-b" element={<ClientReportsBPage />} />

                {/* Admin */}
                <Route path="admin">
                  <Route path="users" element={<UsersPage />} />
                  <Route path="roles" element={<RolesPage />} />
                  <Route path="company" element={<CompanyPage />} />
                  <Route path="settings" element={<SettingsPage />} />
                  <Route path="menu-access" element={<MenuAccessPage />} />
                </Route>

                {/* Catch-all */}
                <Route path="*" element={<Navigate to="/" replace />} />
              </Route>
            </Routes>
          </BrowserRouter>
          <SelectSearch />
        </ToastProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}
