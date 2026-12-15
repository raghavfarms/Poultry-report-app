import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext.jsx';
import { api } from '../api/client.js';
import { Alert, Spinner, inputClass } from '../components/Ui.jsx';
import WorkersPanel from '../attendance/components/WorkersPanel.jsx';
import DeploymentPanel from '../attendance/components/DeploymentPanel.jsx';
import MastersPanel from '../attendance/components/MastersPanel.jsx';
import GeofencePanel from '../attendance/components/GeofencePanel.jsx';
import AuditLogPanel from '../attendance/components/AuditLogPanel.jsx';
import { attendancePath, sortFirmsOrder, getDefaultFirmId, getStoredAttendanceFirm, setStoredAttendanceFirm } from '../attendance/services/adminApi.js';

export default function AttendanceAdminPage() {
  const { user } = useAuth();
  const isAdminOrDev = ['admin', 'developer'].includes(user?.role);
  const hasAttendanceMaster = isAdminOrDev || user?.permissions?.attendance_admin_master === true;
  const hasWorkerMaster = isAdminOrDev || user?.permissions?.worker_master === true;
  const canTransferOrDeploy = hasAttendanceMaster && ['admin', 'developer', 'office', 'supervisor', 'security', 'farm_incharge'].includes(user?.role);

  const [firms, setFirms] = useState([]);
  const [firmId, setFirmId] = useState('');
  const [tab, setTab] = useState('workers');
  const [loadingFirms, setLoadingFirms] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0);

  // Enforce workers tab for worker master users
  useEffect(() => {
    if (!hasAttendanceMaster && tab !== 'workers') {
      setTab('workers');
    }
  }, [hasAttendanceMaster, tab]);

  // Load authorized firms for attendance
  useEffect(() => {
    setLoadingFirms(true);
    api(attendancePath('firms'))
      .then(({ firms: list = [] }) => {
        const sorted = sortFirmsOrder(list);
        setFirms(sorted);
        const stored = getStoredAttendanceFirm();
        if (sorted.length === 1) {
          setFirmId(sorted[0]._id);
          setStoredAttendanceFirm(sorted[0]._id);
        } else if (stored && sorted.some((f) => String(f._id) === String(stored))) {
          setFirmId(stored);
        } else {
          const defId = getDefaultFirmId(sorted);
          if (defId) setFirmId(defId);
        }
      })
      .catch((err) => setError(err.message || 'Failed to load firms.'))
      .finally(() => setLoadingFirms(false));
  }, []);

  const handleChanged = (message) => {
    setNotice(message);
    setRevision((prev) => prev + 1);
    setTimeout(() => setNotice(''), 6000);
  };

  const activeFirm = firms.find((f) => f._id === firmId);

  if (!hasAttendanceMaster && !hasWorkerMaster) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center mt-4">
        <span className="text-3xl">🔒</span>
        <h2 className="mt-2 text-lg font-bold text-slate-800">Access Denied</h2>
        <p className="mt-1 text-sm text-slate-500">
          You do not have permission to access Worker Master or Attendance Administration.
        </p>
      </div>
    );
  }

  return (
    <div className="attendance-page space-y-4">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-cyan-700">
            {hasAttendanceMaster ? 'Attendance Administration' : 'Worker Master'}
          </p>
          <h1 className="mt-0.5 text-xl font-black text-slate-900 sm:text-2xl">
            {hasAttendanceMaster
              ? (activeFirm?.code === 'OFFICE' ? 'Staff & Office Management' : 'Worker & Shed Management')
              : (activeFirm?.code === 'OFFICE' ? 'Employee Master' : 'Worker Master')}
          </h1>
        </div>

        {/* Firm Selector */}
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <label className="shrink-0 text-xs font-bold uppercase tracking-wider text-slate-500">
            Firm:
          </label>
          {loadingFirms ? (
            <Spinner />
          ) : (
            <select
              aria-label="Select Firm"
              className={`${inputClass} !min-h-9 w-full sm:!w-48 !rounded-xl !py-1 text-sm font-semibold text-slate-800`}
              value={firmId}
              onChange={(e) => {
                const val = e.target.value;
                setFirmId(val);
                setStoredAttendanceFirm(val);
              }}
            >
              {firms.map((f) => (
                <option key={f._id} value={f._id}>
                  {f.name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      <Alert>{error}</Alert>
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800 shadow-2xs">
          ✓ {notice}
        </div>
      )}

      {/* Tab Navigation (Attendance Master only; Worker Master manages workers directly) */}
      {hasAttendanceMaster && (
        <div className="attendance-tabs no-print border-b border-slate-200">
          {[
            ['workers', activeFirm?.code === 'OFFICE' ? '👤 Employees' : '👤 Workers'],
            ['deployments', '📍 Deployments'],
            ['geofences', activeFirm?.code === 'OFFICE' ? '📍 Office Geofence' : '📍 Farm Geofences'],
            ['work-locations', activeFirm?.code === 'OFFICE' ? '🏢 Office Locations' : '🏠 Sheds & Locations'],
            ['designations', '🏷️ Designations'],
            ['audit', '📜 Audit History'],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`whitespace-nowrap border-b-2 px-5 py-2.5 text-sm font-bold transition ${
                tab === key
                  ? 'border-emerald-700 text-emerald-800'
                  : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800'
              }`}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {/* Tab Panels */}
      {tab === 'workers' && (
        <WorkersPanel key={firmId} firmId={firmId} firms={firms} revision={revision} onChanged={handleChanged} />
      )}

      {hasAttendanceMaster && tab === 'deployments' && (
        <DeploymentPanel key={firmId} firmId={firmId} revision={revision} />
      )}

      {hasAttendanceMaster && tab === 'geofences' && (
        <GeofencePanel
          key={`${firmId}-${tab}`}
          firmId={firmId}
          firms={firms}
          revision={revision}
          onChanged={handleChanged}
        />
      )}

      {hasAttendanceMaster && tab === 'work-locations' && (
        <MastersPanel
          key={`${firmId}-${tab}`}
          kind="work-locations"
          firmId={firmId}
          firms={firms}
          revision={revision}
          onChanged={handleChanged}
        />
      )}

      {hasAttendanceMaster && tab === 'designations' && (
        <MastersPanel
          kind="designations"
          firmId={firmId}
          firms={firms}
          revision={revision}
          onChanged={handleChanged}
        />
      )}

      {hasAttendanceMaster && tab === 'audit' && (
        <AuditLogPanel key={firmId} firmId={firmId} firms={firms} />
      )}
    </div>
  );
}

