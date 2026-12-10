import { useEffect, useState } from 'react';
import { Routes, Route, Navigate, Outlet } from 'react-router-dom';
import Layout from './components/Layout.tsx';
import ProjectsPage from './pages/ProjectsPage.tsx';
import ScanDetailPage from './pages/ScanDetailPage.tsx';
import SettingsPage from './pages/SettingsPage.tsx';
import FindingsPage from './pages/FindingsPage.tsx';
import ComparisonsPage from './pages/ComparisonsPage.tsx';
import RepositoryPage from './pages/RepositoryPage.tsx';
import LoginPage from './pages/LoginPage.tsx';
import ApiKeysPage from './pages/ApiKeysPage.tsx';
import { ToastProvider } from './components/Toast.tsx';
import { api, tokenStore } from './api.ts';

/** Route guard: requires a stored token that /auth/me still accepts. */
function RequireAuth() {
  const [state, setState] = useState<'checking' | 'ok' | 'denied'>(
    tokenStore.get() ? 'checking' : 'denied'
  );
  useEffect(() => {
    if (!tokenStore.get()) return;
    let cancelled = false;
    api.auth.me()
      .then(() => { if (!cancelled) setState('ok'); })
      .catch(() => { if (!cancelled) { tokenStore.clear(); setState('denied'); } });
    return () => { cancelled = true; };
  }, []);
  if (state === 'checking') {
    return <div className="min-h-dvh flex items-center justify-center text-text-muted text-sm">Checking session…</div>;
  }
  if (state === 'denied') return <Navigate to="/login" replace />;
  return <Outlet />;
}

export default function App() {
  return (
    <ToastProvider>
      <a href="#main" className="skip-link">Skip to content</a>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<RequireAuth />}>
          <Route element={<Layout />}>
            <Route index element={<Navigate to="/projects" replace />} />
            <Route path="/projects" element={<ProjectsPage />} />
            <Route path="/projects/:projectId/comparisons" element={<ComparisonsPage />} />
            <Route path="/projects/:projectId/repository" element={<RepositoryPage />} />
            <Route path="/scans/:id" element={<ScanDetailPage />} />
            <Route path="/scans/:id/findings" element={<FindingsPage />} />
            <Route path="/api-keys" element={<ApiKeysPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Route>
        </Route>
        <Route path="*" element={<Navigate to="/projects" replace />} />
      </Routes>
    </ToastProvider>
  );
}
