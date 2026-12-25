import { useAuth } from '../lib/auth';
import Dashboard from './Dashboard';
import WorkDashboard from './work/WorkDashboard';

/** The super administrator sees the whole business; everyone else sees their own day's work. */
export default function Home() {
  const { user } = useAuth();
  return user?.isSuperAdmin ? <Dashboard /> : <WorkDashboard />;
}
