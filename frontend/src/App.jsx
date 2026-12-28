import { Navigate, Route, Routes } from "react-router-dom";
import Layout from "./components/Layout.jsx";
import ProtectedRoute from "./components/ProtectedRoute.jsx";
import { LoginPage, RegisterPage, SetupPage } from "./pages/AuthPages.jsx";
import OverviewPage from "./pages/OverviewPage.jsx";
import DieselPage from "./pages/DieselPage.jsx";
import ComingSoonPage from "./pages/ComingSoonPage.jsx";
import AssetAdminPage from "./pages/AssetAdminPage.jsx";
import TransportPage from "./pages/TransportPage.jsx";
import TransportAdminPage from "./pages/TransportAdminPage.jsx";
import AttendanceAdminPage from "./pages/AttendanceAdminPage.jsx";
import UserAdminPage from "./pages/UserAdminPage.jsx";
import AttendanceReportPage from "./attendance/pages/AttendanceReportPage.jsx";
import FaceAttendancePage from "./attendance/pages/FaceAttendancePage.jsx";
import WorkerAttendancePortal from "./attendance/pages/WorkerAttendancePortal.jsx";
import MedicineMasterPage from "./medicine/pages/MedicineMasterPage.jsx";
import FeedMedRawMasterPage from "./feedMedRaw/pages/FeedMedRawMasterPage.jsx";
import FeedMedRawHubPage from "./feedMedRaw/pages/FeedMedRawHubPage.jsx";
import MedicineReportPage from "./medicine/pages/MedicineReportPage.jsx";
import DailyMedicineActionPage from "./medicine/pages/DailyMedicineActionPage.jsx";
import TemperatureMasterPage from "./temperature/pages/TemperatureMaster.jsx";
import TemperatureEntryPage from "./temperature/pages/TemperatureEntryPage.jsx";
import TemperatureReportPage from "./temperature/pages/TemperatureReportPage.jsx";
import TemperatureHubPage from "./temperature/pages/TemperatureHubPage.jsx";
import { useAuth } from "./context/AuthContext.jsx";

function AttendancePageRoute() {
  const { user } = useAuth();
  if (["admin", "developer", "office", "supervisor", "security", "farm_incharge"].includes(user?.role)) {
    return <AttendanceReportPage />;
  }
  return <Navigate to="/" replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<Navigate to="/login" replace />} />
      <Route path="/setup" element={<SetupPage />} />
      <Route
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      >
        <Route index element={<OverviewPage />} />
        <Route
          path="reports/diesel"
          element={
            <ProtectedRoute module="diesel">
              <DieselPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="reports/transport"
          element={
            <ProtectedRoute module="transport">
              <TransportPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="reports/attendance"
          element={
            <ProtectedRoute module="attendance">
              <AttendancePageRoute />
            </ProtectedRoute>
          }
        />
        <Route
          path="reports/medicine"
          element={
            <ProtectedRoute module="medicine">
              <MedicineReportPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="reports/temperature"
          element={
            <ProtectedRoute module="temperature">
              <TemperatureHubPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="reports/feed-med-raw"
          element={
            <ProtectedRoute module="feed-med-raw">
              <FeedMedRawHubPage />
            </ProtectedRoute>
          }
        />
        <Route path="temperature/report" element={<Navigate to="/reports/temperature?tab=report" replace />} />
        <Route path="temperature" element={<Navigate to="/reports/temperature" replace />} />
        <Route
          path="reports/:slug"
          element={<ProtectedRoute developer><ComingSoonPage /></ProtectedRoute>}
        />

        {/* Daily Medicine Actions & Management (Unified Hub) */}
        <Route
          path="medicine/daily"
          element={
            <ProtectedRoute module="medicine">
              <MedicineReportPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="medicine"
          element={
            <ProtectedRoute module="medicine">
              <MedicineReportPage />
            </ProtectedRoute>
          }
        />

        {/* Administration: Master Data (Admin & Developer Only) */}
        <Route
          path="admin/medicine/master"
          element={
            <ProtectedRoute medicineAdmin>
              <MedicineMasterPage />
            </ProtectedRoute>
          }
        />
        <Route path="admin/medicine" element={<Navigate to="/admin/medicine/master" replace />} />
        <Route path="admin/medicine/suppliers" element={<Navigate to="/admin/medicine/master?tab=suppliers" replace />} />
        <Route path="admin/medicine/trace" element={<Navigate to="/admin/medicine/master?tab=trace" replace />} />
        <Route path="medicine/master" element={<Navigate to="/admin/medicine/master" replace />} />
        <Route path="medicine/suppliers" element={<Navigate to="/admin/medicine/master?tab=suppliers" replace />} />
        <Route path="medicine/trace" element={<Navigate to="/admin/medicine/master?tab=trace" replace />} />

        {/* Feed Medicine & Raw Material Master */}
        <Route
          path="admin/feed-med-raw/master"
          element={
            <ProtectedRoute medicineAdmin>
              <FeedMedRawMasterPage />
            </ProtectedRoute>
          }
        />
        <Route path="feed-med-raw/master" element={<Navigate to="/admin/feed-med-raw/master" replace />} />
        <Route path="admin/feed-med-raw/suppliers" element={<Navigate to="/admin/feed-med-raw/master?tab=suppliers" replace />} />
        <Route path="feed-med-raw/suppliers" element={<Navigate to="/admin/feed-med-raw/master?tab=suppliers" replace />} />
        <Route path="admin/feed-med-raw/sheds" element={<Navigate to="/admin/feed-med-raw/master?tab=sheds" replace />} />
        <Route path="feed-med-raw/sheds" element={<Navigate to="/admin/feed-med-raw/master?tab=sheds" replace />} />
        <Route path="admin/feed-med-raw/flocks" element={<Navigate to="/admin/feed-med-raw/master?tab=flocks" replace />} />
        <Route path="feed-med-raw/flocks" element={<Navigate to="/admin/feed-med-raw/master?tab=flocks" replace />} />
        <Route path="admin/feed-med-raw/trace" element={<Navigate to="/admin/feed-med-raw/master?tab=trace" replace />} />
        <Route path="feed-med-raw/trace" element={<Navigate to="/admin/feed-med-raw/master?tab=trace" replace />} />
        <Route path="admin/feed-med-raw/transfers" element={<Navigate to="/admin/feed-med-raw/master?tab=transfers" replace />} />
        <Route path="feed-med-raw/transfers" element={<Navigate to="/admin/feed-med-raw/master?tab=transfers" replace />} />
        <Route path="admin/feed-med-raw/stock-inward" element={<Navigate to="/reports/feed-med-raw" replace />} />
        <Route path="feed-med-raw/stock-inward" element={<Navigate to="/reports/feed-med-raw" replace />} />

        {/* Worker Night Temperature Entry & QR Scanner */}
        <Route
          path="temperature/entry"
          element={
            <ProtectedRoute module="temperature">
              <TemperatureEntryPage />
            </ProtectedRoute>
          }
        />
        <Route path="worker/temperature" element={<Navigate to="/temperature/entry" replace />} />

        {/* Administration: Temperature Master -> Redirect to Asset Management tab */}
        <Route path="admin/temperature/master" element={<Navigate to="/admin/assets?tab=temperature" replace />} />
        <Route path="admin/temperature" element={<Navigate to="/admin/assets?tab=temperature" replace />} />
        <Route path="temperature/master" element={<Navigate to="/admin/assets?tab=temperature" replace />} />

        <Route
          path="admin/users"
          element={
            <ProtectedRoute admin>
              <UserAdminPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="admin/assets"
          element={
            <ProtectedRoute assetHubAdmin>
              <AssetAdminPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="admin/transport"
          element={<Navigate to="/admin/assets?tab=vehicle" replace />}
        />
        <Route
          path="admin/attendance"
          element={
            <ProtectedRoute attendanceAdmin>
              <AttendanceAdminPage />
            </ProtectedRoute>
          }
        />
      </Route>
      <Route
        path="attendance/scan"
        element={
          <ProtectedRoute attendanceStaff>
            <FaceAttendancePage />
          </ProtectedRoute>
        }
      />
      <Route
        path="worker/attendance"
        element={
          <ProtectedRoute>
            <WorkerAttendancePortal />
          </ProtectedRoute>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
