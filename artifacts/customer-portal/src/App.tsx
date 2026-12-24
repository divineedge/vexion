import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Route, Switch, Router as WouterRouter } from 'wouter';
import { Toaster } from 'sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AppShell } from '@/components/layout/app-shell';

import Login from '@/pages/login';
import Home from '@/pages/home';
import Jobs from '@/pages/jobs';
import Waitlist from '@/pages/waitlist';
import Invoices from '@/pages/invoices';
import InvoiceDetail from '@/pages/invoice-detail';
import Properties from '@/pages/properties';
import PropertyDetail from '@/pages/property-detail';
import Alerts from '@/pages/alerts';
import ServiceRequests from '@/pages/service-requests';
import MyRequests from '@/pages/my-requests';
import ServicePlans from '@/pages/service-plans';
import Estimates from '@/pages/estimates';
import Profile from '@/pages/profile';
import Messages from '@/pages/messages';
import Referrals from '@/pages/referrals';
import ShareDocument from '@/pages/share-document';

function NotFound() {
  return (
    <div className="min-h-[50vh] flex flex-col items-center justify-center text-center px-4">
      <div className="text-6xl font-bold text-muted mb-4">404</div>
      <h1 className="text-2xl font-bold text-foreground mb-2">Page not found</h1>
      <p className="text-muted-foreground">The page you are looking for doesn't exist or has been moved.</p>
    </div>
  );
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: false,
    },
  },
});

function Router() {
  return (
    <Switch>
      <Route path="/" component={Login} />
      <Route path="/business/:slug" component={Login} />
      <Route path="/share/:kind/:token" component={ShareDocument} />
      
      {/* Protected Routes inside AppShell */}
      <Route path="/home">
        <AppShell><Home /></AppShell>
      </Route>
      <Route path="/jobs">
        <AppShell><Jobs /></AppShell>
      </Route>
      <Route path="/waitlist">
        <AppShell><Waitlist /></AppShell>
      </Route>
      <Route path="/invoices">
        <AppShell><Invoices /></AppShell>
      </Route>
      <Route path="/invoices/:id">
        <AppShell><InvoiceDetail /></AppShell>
      </Route>
      <Route path="/properties">
        <AppShell><Properties /></AppShell>
      </Route>
      <Route path="/properties/:id">
        <AppShell><PropertyDetail /></AppShell>
      </Route>
      <Route path="/alerts">
        <AppShell><Alerts /></AppShell>
      </Route>
      <Route path="/service-requests">
        <AppShell><ServiceRequests /></AppShell>
      </Route>
      <Route path="/my-requests">
        <AppShell><MyRequests /></AppShell>
      </Route>
      <Route path="/plans">
        <AppShell><ServicePlans /></AppShell>
      </Route>
      <Route path="/plans/:id">
        <AppShell><ServicePlans /></AppShell>
      </Route>
      <Route path="/estimates">
        <AppShell><Estimates /></AppShell>
      </Route>
      <Route path="/profile">
        <AppShell><Profile /></AppShell>
      </Route>
      <Route path="/referrals">
        <AppShell><Referrals /></AppShell>
      </Route>
      <Route path="/messages">
        <AppShell><Messages /></AppShell>
      </Route>

      <Route>
        <AppShell><NotFound /></AppShell>
      </Route>
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <Router />
        </WouterRouter>
        <Toaster position="top-center" richColors />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
