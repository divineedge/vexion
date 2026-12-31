import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setBaseUrl } from '@workspace/api-client-react';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Route, Switch, Router as WouterRouter, Redirect } from 'wouter';
import { AuthProvider } from '@/contexts/AuthContext';
import { AppLayout } from '@/components/layout/AppLayout';
import { BASE_URL } from '@/lib/apiBaseUrl';

import LoginPage from '@/pages/login';
import SignupPage from '@/pages/signup';
import DashboardPage from '@/pages/dashboard';
import KpisPage from '@/pages/kpis';
import CustomersPage from '@/pages/customers';
import InterestedPeoplePage from '@/pages/interested-people';
import CustomerDetailPage from '@/pages/customer-detail';
import PropertiesPage from '@/pages/properties';
import PropertyDetailPage from '@/pages/property-detail';
import SchedulePage from '@/pages/schedule';
import WaitlistPage from '@/pages/waitlist';
import InventoryPage from '@/pages/inventory';
import FinancialsPage from '@/pages/financials';
import ReportsPage from '@/pages/reports';
import TimeTrackingPage from '@/pages/time-tracking';
import BlueprintsPage from '@/pages/blueprints';
import BlueprintCanvasPage from '@/pages/blueprint-canvas';
import BlueprintPlanPage from '@/pages/blueprint-plan';
import BlueprintPlanningSettingsPage from '@/pages/blueprint-planning-settings';
import SettingsPage from '@/pages/settings';
import CrewsPage from '@/pages/crews';
import EfficiencyPage from '@/pages/efficiency';
import CallbacksPage from '@/pages/callbacks';
import MarketingPage from '@/pages/marketing';
import TemplatesPage from '@/pages/templates';
import PayrollPage from '@/pages/payroll';
import ServicesPage from '@/pages/services';
import ChemicalsPage from '@/pages/chemicals';
import EquipmentPage from '@/pages/equipment';
import QuotePublicPage from '@/pages/quote-public';
import { PublicQuoteForm, PublicCareersForm } from '@/pages/public-site-form';
import QuoteLinkRedirectPage from '@/pages/quote-link-redirect';
import PublicFormTemplatePage from '@/pages/public-form-template';
import WebsiteFormsPage from '@/pages/website-forms';
import EstimatesPage from '@/pages/estimates';
import VendorsPage from '@/pages/vendors';
import VendorDocumentsPage from '@/pages/vendor-documents';
import VendorInvoiceHistoryPage from '@/pages/vendor-invoice-history';
import FormsPage from '@/pages/forms';
import VisitsPage from '@/pages/visits';
import JobsPage from '@/pages/jobs';
import EstimatePublicPage from '@/pages/estimate-public';
import InvoicePublicPage from '@/pages/invoice-public';
import ReviewsPage from '@/pages/reviews';
import ReviewPublicPage from '@/pages/review-public';
import PlansDashboardPage from '@/pages/plans-dashboard';
import PlanDetailPage from '@/pages/plan-detail';
import TasksPage from '@/pages/tasks';
import FollowupQueuePage from '@/pages/followup-queue';
import CallsPage from '@/pages/calls';
import RoutesDashboardPage from '@/pages/routes';
import DispatchPage from '@/pages/dispatch';
import TaskBundlesPage from '@/pages/task-bundles';
import EmployeesPage from '@/pages/employees';
import EmployeeFilePage from '@/pages/employee-file';
import HrHiringPage from '@/pages/hr-hiring';
import PortalInboxPage from '@/pages/portal-inbox';
import { SoftwareFeatureBoundary } from '@/components/billing/SoftwareFeatureBoundary';
import BudgetPage from '@/pages/budget';
import PricingReviewPage from '@/pages/pricing-review';
import StaffMessagesPage from '@/pages/staff-messages';
import AiChatPage from '@/pages/ai-chat';
import AiEmployeesHubPage from '@/pages/ai-employees-hub';
import WhiteboardPage from '@/pages/whiteboard';
import OperatingSystemPage from '@/pages/operating-system';
import OAuthConsentPage from '@/pages/oauth-consent';
import SoftwareAdminPage from '@/pages/software-admin';
import SoftwareBillingPage from '@/pages/software-billing';

import HelpPage from '@/pages/help';
import GettingStartedPage from '@/pages/getting-started';
import AccountSecurityPage from '@/pages/account-security';
import SoftwareSupportPage from '@/pages/software-support';
import ForgotPasswordPage from '@/pages/forgot-password';
import ResetPasswordPage from '@/pages/reset-password';

import NotFound from '@/pages/not-found';
import OnboardingWalkthrough, { useOnboarding } from '@/components/onboarding/OnboardingWalkthrough';

setBaseUrl(BASE_URL);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
});

function ProtectedRoutes() {
  const { show, dismiss } = useOnboarding();
  return (
    <AppLayout>
      {show && <OnboardingWalkthrough onDismiss={dismiss} />}
      <SoftwareFeatureBoundary><Switch>
        <Route path="/dashboard" component={DashboardPage} />
        <Route path="/customers/:id" component={CustomerDetailPage} />
        <Route path="/customers" component={CustomersPage} />
        <Route path="/leads" component={CustomersPage} />
        <Route path="/interested-people" component={InterestedPeoplePage} />
        <Route path="/properties/:id" component={PropertyDetailPage} />
        <Route path="/properties" component={PropertiesPage} />
        <Route path="/schedule" component={SchedulePage} />
        <Route path="/waitlist" component={WaitlistPage} />
        <Route path="/inventory" component={InventoryPage} />
        <Route path="/financials" component={FinancialsPage} />
        <Route path="/invoices" component={FinancialsPage} />
        <Route path="/kpis" component={KpisPage} />
        <Route path="/reports" component={ReportsPage} />
        <Route path="/time-tracking" component={TimeTrackingPage} />
        <Route path="/blueprints/:id/plan" component={BlueprintPlanPage} />
        <Route path="/blueprint-planning" component={BlueprintPlanningSettingsPage} />
        <Route path="/blueprints/:id" component={BlueprintCanvasPage} />
        <Route path="/blueprints" component={BlueprintsPage} />
        <Route path="/settings" component={SettingsPage} />
        <Route path="/crews" component={CrewsPage} />
        <Route path="/dispatch" component={DispatchPage} />
        <Route path="/routes" component={RoutesDashboardPage} />
        <Route path="/efficiency" component={EfficiencyPage} />
        <Route path="/callbacks" component={CallbacksPage} />
        <Route path="/tasks" component={TasksPage} />
        <Route path="/followup-queue" component={FollowupQueuePage} />
        <Route path="/calls" component={CallsPage} />
        <Route path="/daily-tasks" component={TaskBundlesPage} />
        <Route path="/growth" component={MarketingPage} />
        <Route path="/marketing" component={MarketingPage} />
        <Route path="/templates" component={TemplatesPage} />
        <Route path="/payroll" component={PayrollPage} />
        <Route path="/services" component={ServicesPage} />
        <Route path="/chemicals" component={ChemicalsPage} />
        <Route path="/equipment" component={EquipmentPage} />
        <Route path="/estimates" component={EstimatesPage} />
        <Route path="/vendors/documents/process" component={VendorDocumentsPage} />
        <Route path="/vendors/documents/:invoiceId" component={VendorInvoiceHistoryPage} />
        <Route path="/vendors/documents" component={VendorInvoiceHistoryPage} />
        <Route path="/vendors" component={VendorsPage} />
        <Route path="/forms" component={FormsPage} />
        <Route path="/visits" component={VisitsPage} />
        <Route path="/jobs" component={JobsPage} />
        <Route path="/reviews" component={ReviewsPage} />
        <Route path="/plans/:id" component={PlanDetailPage} />
        <Route path="/plans" component={PlansDashboardPage} />
        <Route path="/employees/:id" component={EmployeeFilePage} />
        <Route path="/employees" component={EmployeesPage} />
        <Route path="/my-record" component={EmployeeFilePage} />
        <Route path="/hiring" component={HrHiringPage} />
        <Route path="/website-forms" component={WebsiteFormsPage} />
        <Route path="/team/:id">{(p: { id: string }) => <Redirect to={`/employees/${p.id}`} />}</Route>
        <Route path="/portal-inbox/:customerId" component={PortalInboxPage} />
        <Route path="/portal-inbox" component={PortalInboxPage} />
        <Route path="/budget" component={BudgetPage} />
        <Route path="/pricing-review" component={PricingReviewPage} />
        <Route path="/staff-messages" component={StaffMessagesPage} />
        <Route path="/ai-chat" component={AiChatPage} />
        <Route path="/ai-employees" component={AiEmployeesHubPage} />
        <Route path="/whiteboard" component={WhiteboardPage} />
        <Route path="/operating-system" component={OperatingSystemPage} />
        <Route path="/software-admin" component={SoftwareAdminPage} />
        <Route path="/software-billing" component={SoftwareBillingPage} />
        <Route path="/help" component={HelpPage} />
        <Route path="/getting-started" component={GettingStartedPage} />
        <Route path="/account-security" component={AccountSecurityPage} />
        <Route path="/software-support" component={SoftwareSupportPage} />
        <Route component={NotFound} />
      </Switch></SoftwareFeatureBoundary>
    </AppLayout>
  );
}

function Router() {
  return (
    <Switch>
      {/* Public routes — no auth required */}
      <Route path="/quote/:token" component={QuotePublicPage} />
      <Route path="/widget/quote" component={PublicQuoteForm} />
      <Route path="/quote-widget" component={PublicQuoteForm} />
      <Route path="/q/:code" component={QuoteLinkRedirectPage} />
      <Route path="/estimate/:token" component={EstimatePublicPage} />
      <Route path="/invoice/:token" component={InvoicePublicPage} />
      <Route path="/review/:token" component={ReviewPublicPage} />
      <Route path="/careers/:slug" component={PublicCareersForm} />
      <Route path="/f/:token">{(params: { token: string }) => <PublicFormTemplatePage token={params.token} />}</Route>
      <Route path="/login" component={LoginPage} />
      <Route path="/signup" component={SignupPage} />
      <Route path="/forgot-password" component={ForgotPasswordPage} />
      <Route path="/reset-password" component={ResetPasswordPage} />
      <Route path="/" component={HomeRoute} />
      <Route component={ProtectedRoutes} />
    </Switch>
  );
}

function HomeRoute() {
  const hasOAuthConsentRequest = new URLSearchParams(window.location.search).has('oauth_consent');
  return hasOAuthConsentRequest ? <OAuthConsentPage /> : <Redirect to="/dashboard" />;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <AuthProvider>
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
            <Router />
          </WouterRouter>
          <Toaster />
        </AuthProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
