import React, { useState } from 'react';
import { AppShell } from './components/AppShell';
import { BrandLogo } from './components/BrandLogo';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { AIAgentStudioScreen } from './components/screens/AIAgentStudioScreen';
import { BillingScreen } from './components/screens/BillingScreen';
import { CampaignsScreen } from './components/screens/CampaignsScreen';
import { ChannelsScreen } from './components/screens/ChannelsScreen';
import { ContactsScreen } from './components/screens/ContactsScreen';
import { DashboardScreen } from './components/screens/DashboardScreen';
import { InboxScreen } from './components/screens/InboxScreen';
import { KanbanScreen } from './components/screens/KanbanScreen';
import { LoginScreen } from './components/screens/LoginScreen';
import { OnboardingWizardScreen } from './components/screens/OnboardingWizardScreen';
import { OpticsScreen } from './components/screens/OpticsScreen';
import { PublicPlansScreen } from './components/screens/PublicPlansScreen';
import { ScheduleScreen } from './components/screens/ScheduleScreen';
import { SuperAdminScreen } from './components/screens/SuperAdminScreen';
import { FoclientProvider, useFoclient } from './context/FoclientContext';

function ActiveScreenRouter() {
  const { activeScreen } = useFoclient();

  switch (activeScreen) {
    case 'dashboard':
      return <DashboardScreen />;
    case 'inbox':
      return <InboxScreen />;
    case 'schedule':
      return <ScheduleScreen />;
    case 'campaigns':
      return <CampaignsScreen />;
    case 'optics':
      return <OpticsScreen />;
    case 'kanban':
      return <KanbanScreen />;
    case 'contacts':
      return <ContactsScreen />;
    case 'ai-studio':
      return <AIAgentStudioScreen />;
    case 'channels':
      return <ChannelsScreen />;
    case 'billing':
      return <BillingScreen />;
    case 'onboarding':
      return <OnboardingWizardScreen />;
    case 'super-admin':
      return <SuperAdminScreen />;
    default:
      return <DashboardScreen />;
  }
}

function AuthenticatedAppGate() {
  const { user, authReady, activeTenant } = useFoclient();
  const [publicView, setPublicView] = useState<'auth' | 'plans'>(() =>
    typeof window !== 'undefined' && window.location.pathname.includes('/planos') ? 'plans' : 'auth'
  );
  const [initialAuthMode, setInitialAuthMode] = useState<'login' | 'register'>('login');
  const [preselectedPlan, setPreselectedPlan] = useState<'STARTER' | 'GROWTH' | 'SCALE'>('GROWTH');

  if (!authReady) {
    return (
      <div className="h-screen w-full flex flex-col items-center justify-center gap-4 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 text-sm font-medium">
        <BrandLogo surface="auto" className="h-10 w-auto" />
        <span>Conectando ao FOCLIENT Cloud (Neon PostgreSQL)...</span>
      </div>
    );
  }

  if (!user) {
    if (publicView === 'plans') {
      return (
        <PublicPlansScreen
          onSelectPlan={(planId) => {
            setPreselectedPlan(planId);
            setInitialAuthMode('register');
            setPublicView('auth');
          }}
          onBackToLogin={() => {
            setInitialAuthMode('login');
            setPublicView('auth');
          }}
        />
      );
    }
    return (
      <LoginScreen
        initialMode={initialAuthMode}
        initialPlan={preselectedPlan}
        onOpenPlans={() => setPublicView('plans')}
      />
    );
  }

  // Force guided intelligent onboarding immediately after creating a new tenant account
  if (activeTenant?.onboardingCompleted === false && user.role !== 'AGENT') {
    return <OnboardingWizardScreen mandatory />;
  }

  return (
    <>
      <AppShell>
        <ActiveScreenRouter />
      </AppShell>
      <GlobalSearchModal />
    </>
  );
}

export default function App() {
  return (
    <FoclientProvider>
      <AuthenticatedAppGate />
    </FoclientProvider>
  );
}
