import usersRolesIcon from "../assets/icon-users-roles.png";
import attendanceAdminIcon from "../assets/icon-attendance-admin.png";
import { useEffect, useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { useAuth } from "../context/AuthContext.jsx";
import { canAccessModule, canAccessTemperatureMaster } from "../utils/moduleAccess.js";

export const modules = [
  ["diesel", "Diesel Consumption", "⛽"],
  ["transport", "Transport Report", "🚚"],
  ["attendance", "Attendance", "👤"],
  ["medicine", "General Med Movement", "💊"],
  ["temperature", "Temperature Monitoring", "🌡️"],
  ["feed-med-raw", "FeedMedRaw", "🌾"],
];

export const moduleIconStyles = {
  diesel: "bg-red-100 text-red-700",
  transport: "bg-sky-100 text-sky-700",
  "feed-med-raw": "bg-amber-100 text-amber-700",
  "feed-production": "bg-amber-100 text-amber-700",
  "bird-stock": "bg-orange-100 text-orange-700",
  "egg-stock": "bg-yellow-100 text-yellow-700",
  "hatching-egg": "bg-indigo-100 text-indigo-700",
  medicine: "bg-rose-100 text-rose-700",
  temperature: "bg-emerald-100 text-emerald-700",
  packing: "bg-violet-100 text-violet-700",
  vermicompost: "bg-lime-100 text-lime-700",
  attendance: "bg-cyan-100 text-cyan-700",
  solar: "bg-yellow-100 text-yellow-700",
  vaccination: "bg-emerald-100 text-emerald-700",
};

function Sidebar({ open, close }) {
  const { user, logout } = useAuth();
  const isAdminOrDev = ["admin", "developer"].includes(user?.role);
  const canManageAssets = isAdminOrDev || user?.permissions?.asset_master;
  const canManageTransport = isAdminOrDev || user?.permissions?.transport_master;
  const canManageMedicine =
    (user?.permissions?.medicine_master === true || (isAdminOrDev && user?.permissions?.medicine_master !== false)) &&
    (Array.isArray(user?.allowedModules) ? user.allowedModules.includes("medicine") : true);
  const canManageTemperature = canAccessTemperatureMaster(user);
  const hasAttendanceMaster = isAdminOrDev || user?.permissions?.attendance_admin_master === true;
  const hasWorkerMaster = isAdminOrDev || user?.permissions?.worker_master === true;
  const canManageAnyAssetHub = canManageAssets || canManageTransport || canManageTemperature;

  const visibleModules = modules.filter(([slug]) => canAccessModule(user, slug));
    


  const linkClass = ({ isActive }) =>
    `flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition ${isActive ? "bg-emerald-600 font-semibold text-white" : "text-slate-600 hover:bg-emerald-50 hover:text-emerald-900"}`;
  return (
    <>
      {open && (
        <button
          aria-label="Close menu"
          onClick={close}
          className="fixed inset-0 z-30 bg-slate-950/40 lg:hidden"
        />
      )}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-slate-200 bg-white p-4 pb-1 transition-transform lg:translate-x-0 ${open ? "translate-x-0" : "-translate-x-full"}`}
      >
        <div className="mb-5 flex items-center justify-between px-2">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-emerald-700">
              Raghav Farms
            </p>
            <h1 className="mt-1 text-lg font-bold text-slate-900">
              Poultry Reports
            </h1>
          </div>
          <button
            onClick={close}
            className="rounded-lg p-2 text-slate-500 lg:hidden"
          >
            ✕
          </button>
        </div>
        <nav
          className="report-scroll flex-1 space-y-1 overflow-y-auto pr-1"
          onClick={close}
        >
          <NavLink to="/" end className={linkClass}>
            <span>⌂</span>All Reports
          </NavLink>
          <p className="px-3 pb-1 pt-4 text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Report sections
          </p>
          {visibleModules.map(([slug, label, icon]) => (
            <NavLink key={slug} to={`/reports/${slug}`} className={linkClass}>
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-sm ${moduleIconStyles[slug]}`}
              >
                {icon}
              </span>
              {label}
            </NavLink>
          ))}

          {(canManageAnyAssetHub || isAdminOrDev || hasAttendanceMaster || hasWorkerMaster || canManageMedicine) && (
            <>
              <p className="px-3 pb-1 pt-4 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Administration
              </p>
              {isAdminOrDev && (
                <NavLink to="/admin/users" className={linkClass}>
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-blue-100 text-blue-700">
                    <img src={usersRolesIcon} alt="" className="h-4 w-4 object-contain" />
                  </span>
                  Users & Roles
                </NavLink>
              )}
              {canManageAnyAssetHub && (
                <NavLink to="/admin/assets" className={linkClass}>
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-amber-100 text-amber-700 text-xs font-bold">
                    ⚙
                  </span>
                  Asset Management
                </NavLink>
              )}
              {hasAttendanceMaster ? (
                <NavLink to="/admin/attendance" className={linkClass}>
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-cyan-100 text-cyan-700">
                    <img src={attendanceAdminIcon} alt="" className="h-4 w-4 object-contain" />
                  </span>
                  Attendance Admin
                </NavLink>
              ) : hasWorkerMaster ? (
                <NavLink to="/admin/attendance" className={linkClass}>
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-cyan-100 text-cyan-700">
                    <img src={attendanceAdminIcon} alt="" className="h-4 w-4 object-contain" />
                  </span>
                  Worker Master
                </NavLink>
              ) : null}
              {canManageMedicine && (
                <NavLink to="/admin/medicine/master" className={linkClass}>
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-rose-100 text-rose-700 text-sm">
                    💊
                  </span>
                  Medicine Master
                </NavLink>
              )}
              {canManageMedicine && (
                <NavLink to="/admin/feed-med-raw/master" className={linkClass}>
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-amber-100 text-amber-700 text-sm">
                    🌾
                  </span>
                  Feed Med & Raw Master
                </NavLink>
              )}
            </>
          )}
        </nav>
        <div className="mt-2 border-t border-slate-200 px-2 pt-2">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 text-left">
              <p className="truncate text-sm font-semibold text-slate-800">
                {user.name}
              </p>
              {user.name?.trim().toLowerCase() !== user.role?.toLowerCase() && (
                <p className="text-xs capitalize text-slate-500">{user.role}</p>
              )}
            </div>
            <button
              onClick={logout}
              className="shrink-0 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 transition hover:border-red-200 hover:bg-red-50 hover:text-red-600"
            >
              Logout
            </button>
          </div>
          <p className="-mx-2 mt-2 border-t border-slate-100 px-2 pt-2 text-center text-[10px] font-light leading-relaxed text-slate-400">
            &copy; {new Date().getFullYear()} Raghav Farms
            <br />
            Developed by Ishant Awasthi
          </p>
        </div>
      </aside>
    </>
  );
}

export default function Layout() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    document.body.style.overflow = open ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [open]);
  return (
    <div className="flex min-h-screen flex-col bg-[#f4f7f4]">
      <Sidebar open={open} close={() => setOpen(false)} />
      <header className="sticky top-0 z-20 flex h-12 items-center border-b border-slate-200 bg-white/95 px-4 backdrop-blur lg:ml-72 lg:px-5">
        <button
          onClick={() => setOpen(true)}
          className="mr-3 rounded-lg border border-slate-200 px-2 py-1.5 lg:hidden"
        >
          ☰
        </button>
        <img
          src="/favicon.svg?v=2"
          alt=""
          className="mr-2 h-7 w-7 shrink-0 object-contain"
        />
        <span className="text-sm font-semibold text-slate-600">
          Daily Farm Reporting
        </span>
      </header>
      <main className="flex-1 p-1.5 sm:p-4 lg:ml-72 lg:p-5">
        <Outlet />
      </main>
    </div>
  );
}
