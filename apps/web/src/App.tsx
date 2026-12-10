import { Routes, Route, Navigate } from 'react-router-dom';
import Layout from './components/Layout.tsx';
import ProjectsPage from './pages/ProjectsPage.tsx';
import ScanDetailPage from './pages/ScanDetailPage.tsx';
import SettingsPage from './pages/SettingsPage.tsx';
import FindingsPage from './pages/FindingsPage.tsx';
import ComparisonsPage from './pages/ComparisonsPage.tsx';
import { ToastProvider } from './components/Toast.tsx';

export default function App() {
  return (
    <ToastProvider>
      <a href="#main" className="skip-link">Skip to content</a>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Navigate to="/projects" replace />} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/projects/:projectId/comparisons" element={<ComparisonsPage />} />
          <Route path="/scans/:id" element={<ScanDetailPage />} />
          <Route path="/scans/:id/findings" element={<FindingsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Route>
      </Routes>
    </ToastProvider>
  );
}
