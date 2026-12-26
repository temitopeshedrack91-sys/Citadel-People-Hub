import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  AlertCircle,
  ArrowUpDown,
  BarChart3,
  Building2,
  CalendarClock,
  CheckCircle2,
  FileSpreadsheet,
  Filter,
  Printer,
  Search,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  auditRepository,
  employeeRepository,
  organizationRepository,
  leaveRepository,
  reportRepository,
} from '../../services';
import { useAuth } from '../../context/AuthContext';
import { useRealtimeTable } from '../../hooks/useRealtimeTable';
import {
  filterEmployeesForUser,
  filterLeaveRequestsForUser,
  isBusinessHeadUser,
  isDepartmentMatch,
  isEntityMatchForUser,
  isHrOrAdminUser,
  isManagerUser,
  maskSensitiveEmployeeData,
} from '../../utils/rbac';
import {
  buildEmployeeMasterCsv,
  entitiesMatch,
} from '../../utils/orgMatcher';
import { Employee, CitadelEntity, CitadelDepartment, LeaveRequest } from '../../types';

const ENTITY_BAR_COLORS = ['#174EA6', '#3B82F6', '#64748B', '#94A3B8'];

function formatEntityDisplayName(ent: CitadelEntity): string {
  const name = (ent.name || '').trim();
  const code = (ent.shortCode || '').trim();
  if (!code) return name;
  if (name.toLowerCase().includes(`(${code.toLowerCase()})`)) {
    return name;
  }
  return `${name} (${code})`;
}

export const ReportsView: React.FC = () => {
  const { currentUser, currentRole } = useAuth();
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [entities, setEntities] = useState<CitadelEntity[]>([]);
  const [departments, setDepartments] = useState<CitadelDepartment[]>([]);
  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);
  const [workforceSummary, setWorkforceSummary] = useState<Record<string, any> | null>(null);
  const [leaveSummary, setLeaveSummary] = useState<Record<string, any> | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [showPrintModal, setShowPrintModal] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  // Interactive Explorer Controls
  const [selectedEntityId, setSelectedEntityId] = useState<string>('ALL');
  const [deptSearch, setDeptSearch] = useState('');
  const [sortBy, setSortBy] = useState<'headcount' | 'name'>('headcount');
  const [hideEmptyDepts, setHideEmptyDepts] = useState(false);

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const isHrOrAdmin = isHrOrAdminUser(currentUser);
  const isBizHead = isBusinessHeadUser(currentUser);
  const isMgr = isManagerUser(currentUser);
  const isDeptHead = currentRole === 'DEPARTMENT_HEAD';
  const canViewReports = isHrOrAdmin || isBizHead || isDeptHead;

  const fetchData = React.useCallback(async () => {
    if (!isMountedRef.current) return;
    setReportError(null);
    if (!canViewReports) {
      setReportError('Forbidden: Elevated HR, Business Head, or Manager privileges are required to view reports.');
      setLoading(false);
      return;
    }

    try {
      const [empList, entList, deptList, leaveList, wfRep, lvRep] = await Promise.all([
        employeeRepository.getAll(),
        organizationRepository.getEntities(),
        organizationRepository.getDepartments(),
        leaveRepository.getAll(),
        reportRepository.getWorkforceReport(),
        reportRepository.getLeaveReport(),
      ]);

      const scopedEmployees = filterEmployeesForUser(currentUser, empList).map((emp) =>
        maskSensitiveEmployeeData(currentUser, emp)
      );
      const scopedLeaves = filterLeaveRequestsForUser(currentUser, leaveList);
      const scopedEntities = isBizHead
        ? entList.filter((ent) =>
            isEntityMatchForUser(currentUser, { entityId: ent.id, entityName: ent.name })
          )
        : isMgr && !isHrOrAdmin
          ? entList.filter((ent) =>
              scopedEmployees.some(
                (e) =>
                  entitiesMatch(e.entityId, ent.id) ||
                  entitiesMatch(e.entityName, ent.shortCode) ||
                  entitiesMatch(e.entityName, ent.name)
              )
            )
          : entList;
      const scopedDepartments = isBizHead
        ? deptList.filter((d) => isEntityMatchForUser(currentUser, d))
        : isMgr && !isHrOrAdmin
          ? deptList.filter(
              (d) =>
                scopedEmployees.some(
                  (e) =>
                    e.departmentId === d.id || isDepartmentMatch(e.departmentName, d.name)
                ) || isDepartmentMatch(currentUser.departmentName, d.name)
            )
          : deptList;

      if (!isMountedRef.current) return;
      setEmployees(scopedEmployees);
      setEntities(scopedEntities);
      setDepartments(scopedDepartments);
      setLeaves(scopedLeaves);
      setWorkforceSummary(wfRep);
      setLeaveSummary(lvRep);
    } catch (err: any) {
      if (isMountedRef.current) {
        setReportError(err?.message || 'Unable to load reports.');
      }
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
      }
    }
  }, [canViewReports, currentUser, isBizHead, isHrOrAdmin, isMgr]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  useRealtimeTable('employees', () => {
    void fetchData();
  });

  useRealtimeTable('leave_requests', () => {
    void fetchData();
  });

  const matchEntity = (emp: { entityId?: string; entityName?: string }, ent: CitadelEntity) =>
    entitiesMatch(emp.entityId, ent.id) ||
    entitiesMatch(emp.entityName, ent.shortCode) ||
    entitiesMatch(emp.entityName, ent.name);

  // Core Workforce Metrics
  const totalStaff = employees.length;
  const authoritativeTotalStaff = isHrOrAdmin
    ? Number(workforceSummary?.totalEmployees ?? workforceSummary?.totalStaff ?? totalStaff)
    : totalStaff;

  const activePersonnelCount = employees.filter(
    (e) => e.status === 'Active' || e.status === 'Confirmed'
  ).length;
  const activeRatePct = totalStaff > 0 ? Math.round((activePersonnelCount / totalStaff) * 100) : 0;

  const approvedLeaves = leaves.filter((l) => l.status === 'Approved');
  const pendingLeaves = leaves.filter(
    (l) => l.status === 'Submitted' || l.status === 'Pending Review'
  );
  const totalLeaveRequestsCount =
    isHrOrAdmin && leaveSummary?.requestsByStatus
      ? Object.values(leaveSummary.requestsByStatus as Record<string, number>).reduce(
          (sum, count) => sum + Number(count || 0),
          0
        )
      : isHrOrAdmin
        ? Number(leaveSummary?.totalRequests ?? leaves.length)
        : leaves.length;

  // Entity Metrics
  const entityMetrics = useMemo(() => {
    return entities.map((ent, idx) => {
      const entStaff = employees.filter((e) => matchEntity(e, ent));
      const entActive = entStaff.filter(
        (e) => e.status === 'Active' || e.status === 'Confirmed'
      ).length;
      const entLeaves = leaves.filter(
        (l) =>
          (l.entityName || '').toLowerCase().includes((ent.shortCode || '').toLowerCase()) ||
          (l.entityName || '').toLowerCase() === (ent.name || '').toLowerCase()
      );
      const entPending = entLeaves.filter(
        (l) => l.status === 'Submitted' || l.status === 'Pending Review'
      ).length;
      const sharePct = totalStaff > 0 ? (entStaff.length / totalStaff) * 100 : 0;
      return {
        entity: ent,
        displayName: formatEntityDisplayName(ent),
        color: ENTITY_BAR_COLORS[idx % ENTITY_BAR_COLORS.length],
        staffCount: entStaff.length,
        activeCount: entActive,
        leaveCount: entLeaves.length,
        pendingCount: entPending,
        sharePct,
      };
    });
  }, [entities, employees, leaves, totalStaff]);

  // Department Distribution Rows (ALL departments — no silent 10-row truncation)
  const departmentRows = useMemo(() => {
    const selectedEnt = entities.find((e) => String(e.id) === String(selectedEntityId));
    const q = deptSearch.trim().toLowerCase();

    return departments
      .map((d) => {
        const count = employees.filter(
          (e) => e.departmentId === d.id || isDepartmentMatch(e.departmentName, d.name)
        ).length;
        const pct = totalStaff > 0 ? (count / totalStaff) * 100 : 0;
        const hod = (d.headOfDepartment || d.headOfDepartmentName || '').trim();
        const isVacantHod = !hod || hod.toLowerCase() === 'to be appointed';
        return {
          ...d,
          count,
          pct,
          hodLabel: isVacantHod ? 'To Be Appointed' : hod,
          isVacantHod,
        };
      })
      .filter((d) => {
        if (selectedEnt) {
          const matchesEnt =
            entitiesMatch(d.entityId, selectedEnt.id) ||
            entitiesMatch(d.entityName, selectedEnt.shortCode) ||
            entitiesMatch(d.entityName, selectedEnt.name);
          if (!matchesEnt) return false;
        }
        if (hideEmptyDepts && d.count === 0) return false;
        if (q) {
          return (
            d.name.toLowerCase().includes(q) ||
            (d.entityName || '').toLowerCase().includes(q) ||
            d.hodLabel.toLowerCase().includes(q)
          );
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'headcount') {
          if (b.count !== a.count) return b.count - a.count;
          return a.name.localeCompare(b.name);
        }
        return a.name.localeCompare(b.name);
      });
  }, [departments, employees, entities, selectedEntityId, deptSearch, hideEmptyDepts, sortBy, totalStaff]);

  const staffedDeptCount = useMemo(() => {
    return departments.filter((d) =>
      employees.some((e) => e.departmentId === d.id || isDepartmentMatch(e.departmentName, d.name))
    ).length;
  }, [departments, employees]);

  const appointedHodCount = useMemo(() => {
    return departments.filter((d) => {
      const hod = (d.headOfDepartment || d.headOfDepartmentName || '').trim();
      return Boolean(hod) && hod.toLowerCase() !== 'to be appointed';
    }).length;
  }, [departments]);

  // SVG Ring Math for Workforce Active Share & Leave Resolution
  const ringR = 34;
  const ringC = 2 * Math.PI * ringR;
  const activeRingOffset = ringC - (activeRatePct / 100) * ringC;
  const leaveApprovalRate =
    totalLeaveRequestsCount > 0
      ? Math.round((approvedLeaves.length / totalLeaveRequestsCount) * 100)
      : 100;
  const leaveRingOffset = ringC - (leaveApprovalRate / 100) * ringC;

  // Formula-safe RFC 4180 CSV Generator
  const handleExportCSV = async () => {
    const csvContent = buildEmployeeMasterCsv(employees, { includeSensitive: isHrOrAdmin });
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const dateStr = new Date().toISOString().split('T')[0];
    link.download = `Citadel_Workforce_Census_${dateStr}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    await auditRepository.logAction({
      userId: currentUser.id,
      userName: currentUser.name,
      userRole: currentRole,
      module: 'Reports & Analytics',
      action: 'Exported CSV Workforce Census',
      recordAffectedId: `rep-${Date.now()}`,
      recordAffectedTitle: `Citadel Workforce Census (${employees.length} records)`,
      previousValue: 'None',
      newValue: 'Exported CSV file',
      severity: 'Info',
    });

    setExportNotice(`Generated and downloaded CSV census for ${employees.length} staff records.`);
    setTimeout(() => setExportNotice(null), 4000);
  };

  const handlePrintPDF = async () => {
    await auditRepository.logAction({
      userId: currentUser.id,
      userName: currentUser.name,
      userRole: currentRole,
      module: 'Reports & Analytics',
      action: 'Generated Executive PDF Report',
      recordAffectedId: `rep-${Date.now()}`,
      recordAffectedTitle: 'Citadel Executive Workforce Dossier',
      previousValue: 'None',
      newValue: 'Printed / PDF export',
      severity: 'Info',
    });

    setShowPrintModal(true);
  };

  return (
    <div className="space-y-6 text-slate-900">
      {/* Error & Export Banners */}
      {reportError && (
        <div
          role="alert"
          className="px-4 py-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-center gap-2.5"
        >
          <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
          <span>{reportError}</span>
        </div>
      )}

      {exportNotice && (
        <div
          role="status"
          className="px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{exportNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setExportNotice(null)}
            className="text-emerald-700 hover:text-emerald-900 p-1 cursor-pointer"
            aria-label="Dismiss notice"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Executive Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#174EA6] mb-1">
            <BarChart3 className="w-3.5 h-3.5" />
            <span>Workforce Intelligence &amp; Census</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
            {isBizHead
              ? `${currentUser.entityName || 'Entity'} HR Reports`
              : isMgr && !isHrOrAdmin
                ? `${currentUser.departmentName || 'Team'} HR Reports`
                : 'Reports & Analytics'}
          </h1>
          <p className="text-xs sm:text-[13px] text-slate-500 mt-1 max-w-2xl">
            {isBizHead
              ? `Workforce breakdown, leave utilization, and department ratios scoped to ${currentUser.entityName}.`
              : isMgr && !isHrOrAdmin
                ? `Direct report and departmental workforce metrics scoped to ${currentUser.departmentName || 'your reporting team'}.`
                : 'Live headcount distribution across Citadel entities, departmental staffing ratios, and two-stage leave telemetry.'}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap self-start sm:self-auto shrink-0">
          <button
            type="button"
            disabled={!canViewReports}
            onClick={handleExportCSV}
            className="h-9 px-3.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#174EA6]" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            disabled={!canViewReports}
            onClick={handlePrintPDF}
            className="h-9 px-4 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print Report</span>
          </button>
        </div>
      </div>

      {canViewReports && (
        <>
          {/* Unified Workforce Telemetry Strip */}
          <div className="bg-white rounded-xl border border-slate-200 grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 overflow-hidden">
            <div className="p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  {isHrOrAdmin ? 'Total Workforce' : 'Scoped Workforce'}
                </span>
                <Users className="w-4 h-4 text-[#174EA6] shrink-0" />
              </div>
              <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1.5">
                {authoritativeTotalStaff}
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                {activePersonnelCount} active · {entities.length} entit{entities.length === 1 ? 'y' : 'ies'}
              </p>
            </div>

            <div className="p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Staffed Departments
                </span>
                <Building2 className="w-4 h-4 text-slate-500 shrink-0" />
              </div>
              <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1.5">
                {staffedDeptCount}
                <span className="text-sm font-medium text-slate-400"> / {departments.length}</span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                {appointedHodCount} of {departments.length} HODs appointed
              </p>
            </div>

            <div className="p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Leave Requests
                </span>
                <CalendarClock className="w-4 h-4 text-emerald-600 shrink-0" />
              </div>
              <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1.5">
                {totalLeaveRequestsCount}
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                {approvedLeaves.length} approved · {leaveApprovalRate}% cleared
              </p>
            </div>

            <div className="p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Pending Two-Stage
                </span>
                <UserCheck
                  className={`w-4 h-4 shrink-0 ${pendingLeaves.length > 0 ? 'text-amber-600' : 'text-slate-400'}`}
                />
              </div>
              <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1.5">
                {pendingLeaves.length}
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {pendingLeaves.length > 0 ? 'Awaiting manager or HR sign-off' : 'No pending leave bottlenecks'}
              </p>
            </div>
          </div>

          {/* Interactive Entity Composition + Visual Gauges Deck */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            {/* Left 8 Cols: Entity Composition Bar + Clickable Entity Breakdown Cards */}
            <section className="xl:col-span-8 bg-white rounded-xl border border-slate-200 p-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    Entity Workforce Composition
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Click any entity card below to cross-filter the departmental distribution table.
                  </p>
                </div>
                {selectedEntityId !== 'ALL' && (
                  <button
                    type="button"
                    onClick={() => setSelectedEntityId('ALL')}
                    className="h-7 px-2.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-semibold text-slate-700 cursor-pointer"
                  >
                    Reset Entity Filter
                  </button>
                )}
              </div>

              {/* Stacked Proportional Headcount Bar */}
              {entityMetrics.length > 0 && (
                <div className="space-y-2">
                  <div
                    className="h-3 w-full rounded-full bg-slate-100 overflow-hidden flex gap-0.5"
                    role="img"
                    aria-label="Proportional workforce share across Citadel entities"
                  >
                    {entityMetrics.map((m) =>
                      m.staffCount > 0 ? (
                        <button
                          key={m.entity.id}
                          type="button"
                          onClick={() =>
                            setSelectedEntityId(
                              String(selectedEntityId) === String(m.entity.id)
                                ? 'ALL'
                                : String(m.entity.id)
                            )
                          }
                          title={`${m.displayName}: ${m.staffCount} staff (${m.sharePct.toFixed(1)}%)`}
                          style={{
                            width: `${Math.max(m.sharePct, 4)}%`,
                            backgroundColor: m.color,
                          }}
                          className="h-full transition-opacity hover:opacity-85 cursor-pointer"
                        />
                      ) : null
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-600">
                    {entityMetrics.map((m) => (
                      <div key={m.entity.id} className="inline-flex items-center gap-1.5 tabular-nums">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: m.color }}
                        />
                        <span className="font-semibold text-slate-800">{m.entity.shortCode}</span>
                        <span>{m.sharePct.toFixed(1)}%</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Clickable Entity Cards */}
              {entityMetrics.length > 0 ? (
                <div
                  className={`grid grid-cols-1 gap-3.5 ${
                    entityMetrics.length === 1
                      ? 'md:grid-cols-1'
                      : entityMetrics.length === 2
                        ? 'md:grid-cols-2'
                        : 'md:grid-cols-3'
                  }`}
                >
                  {entityMetrics.map((m) => {
                    const isSelected = String(selectedEntityId) === String(m.entity.id);
                    const entActivePct =
                      m.staffCount > 0 ? Math.round((m.activeCount / m.staffCount) * 100) : 0;
                    return (
                      <button
                        key={m.entity.id}
                        type="button"
                        onClick={() =>
                          setSelectedEntityId(isSelected ? 'ALL' : String(m.entity.id))
                        }
                        className={`text-left rounded-xl border p-4 transition-colors cursor-pointer flex flex-col justify-between gap-3 ${
                          isSelected
                            ? 'bg-[#EFF6FF]/60 border-[#174EA6] ring-1 ring-[#174EA6]/20'
                            : 'bg-slate-50/50 border-slate-200 hover:border-slate-300 hover:bg-white'
                        }`}
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-mono font-bold text-[#174EA6]">
                              {m.entity.shortCode}
                            </span>
                            <span className="text-[11px] font-semibold text-slate-500 tabular-nums">
                              {m.sharePct.toFixed(1)}% share
                            </span>
                          </div>
                          <h3 className="text-xs font-bold text-slate-900 mt-1 leading-snug">
                            {m.displayName}
                          </h3>
                          <div className="mt-2.5 flex items-baseline gap-1.5 tabular-nums">
                            <span className="text-2xl font-bold text-slate-900">{m.staffCount}</span>
                            <span className="text-xs font-medium text-slate-500">Staff</span>
                          </div>
                        </div>

                        <div className="space-y-2 pt-2.5 border-t border-slate-200/80 text-[11px] tabular-nums">
                          <div className="h-1.5 w-full bg-slate-200/70 rounded-full overflow-hidden">
                            <div
                              className="h-full rounded-full transition-all duration-300"
                              style={{ width: `${entActivePct}%`, backgroundColor: m.color }}
                            />
                          </div>
                          <div className="flex items-center justify-between text-slate-600">
                            <span>Active Personnel</span>
                            <span className="font-semibold text-emerald-700">{m.activeCount}</span>
                          </div>
                          <div className="flex items-center justify-between text-slate-600">
                            <span>Leave Requests</span>
                            <span className="font-semibold text-slate-900">
                              {m.leaveCount}
                              {m.pendingCount > 0 && (
                                <span className="ml-1.5 text-amber-700 font-semibold">
                                  ({m.pendingCount} pending)
                                </span>
                              )}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                  {loading ? 'Loading entity breakdown…' : 'No entity data available in your scope.'}
                </div>
              )}
            </section>

            {/* Right 4 Cols: SVG Operational Health Gauges */}
            <section className="xl:col-span-4 bg-white rounded-xl border border-slate-200 p-5 flex flex-col justify-between gap-4">
              <div>
                <h2 className="text-sm font-bold text-slate-900">Workforce &amp; Leave Health</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Real-time active staffing ratio and leave clearance rate.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3 my-auto">
                {/* Ring 1: Active Staff Ratio */}
                <div className="p-4 rounded-xl bg-slate-50/70 border border-slate-200 flex flex-col items-center text-center">
                  <div className="relative w-20 h-20 flex items-center justify-center">
                    <svg className="w-20 h-20 -rotate-90" viewBox="0 0 80 80" aria-hidden="true">
                      <circle cx="40" cy="40" r={ringR} fill="none" stroke="#E2E8F0" strokeWidth="6" />
                      <circle
                        cx="40"
                        cy="40"
                        r={ringR}
                        fill="none"
                        stroke="#174EA6"
                        strokeWidth="6"
                        strokeLinecap="round"
                        strokeDasharray={ringC}
                        strokeDashoffset={activeRingOffset}
                      />
                    </svg>
                    <span className="absolute text-sm font-bold text-slate-900 tabular-nums">
                      {activeRatePct}%
                    </span>
                  </div>
                  <span className="text-xs font-semibold text-slate-900 mt-2">Active Ratio</span>
                  <span className="text-[11px] text-slate-500 tabular-nums">
                    {activePersonnelCount} of {totalStaff} staff
                  </span>
                </div>

                {/* Ring 2: Leave Resolution Rate */}
                <div className="p-4 rounded-xl bg-slate-50/70 border border-slate-200 flex flex-col items-center text-center">
                  <div className="relative w-20 h-20 flex items-center justify-center">
                    <svg className="w-20 h-20 -rotate-90" viewBox="0 0 80 80" aria-hidden="true">
                      <circle cx="40" cy="40" r={ringR} fill="none" stroke="#E2E8F0" strokeWidth="6" />
                      <circle
                        cx="40"
                        cy="40"
                        r={ringR}
                        fill="none"
                        stroke="#059669"
                        strokeWidth="6"
                        strokeLinecap="round"
                        strokeDasharray={ringC}
                        strokeDashoffset={leaveRingOffset}
                      />
                    </svg>
                    <span className="absolute text-sm font-bold text-slate-900 tabular-nums">
                      {leaveApprovalRate}%
                    </span>
                  </div>
                  <span className="text-xs font-semibold text-slate-900 mt-2">Leave Cleared</span>
                  <span className="text-[11px] text-slate-500 tabular-nums">
                    {approvedLeaves.length} approved · {pendingLeaves.length} open
                  </span>
                </div>
              </div>

              <div className="rounded-lg bg-[#EFF6FF]/60 border border-[#BFDBFE] p-3 text-[11px] text-slate-700 flex items-center justify-between gap-2">
                <span>HOD Leadership Appointments</span>
                <span className="font-bold text-[#174EA6] tabular-nums">
                  {appointedHodCount}/{departments.length} filled
                </span>
              </div>
            </section>
          </div>

          {/* Interactive Departmental Distribution Explorer (All Departments) */}
          <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Departmental Distribution &amp; Staff Ratio
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  Showing {departmentRows.length} of {departments.length} active departments
                  {selectedEntityId !== 'ALL' && ' (filtered by entity)'}.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={deptSearch}
                    onChange={(e) => setDeptSearch(e.target.value)}
                    placeholder="Search department or HOD…"
                    aria-label="Search departments"
                    className="h-8 pl-8 pr-3 rounded-lg border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#174EA6] w-48"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => setSortBy(sortBy === 'headcount' ? 'name' : 'headcount')}
                  className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />
                  <span>{sortBy === 'headcount' ? 'Sort: Headcount' : 'Sort: A–Z'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setHideEmptyDepts(!hideEmptyDepts)}
                  className={`h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                    hideEmptyDepts
                      ? 'bg-[#EFF6FF] border-[#BFDBFE] text-[#174EA6]'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Filter className="w-3.5 h-3.5" />
                  <span>{hideEmptyDepts ? 'Staffed Only' : 'All Units'}</span>
                </button>
              </div>
            </div>

            {/* Single-DOM Responsive 12-Column Ledger */}
            <div className="hidden md:grid md:grid-cols-12 gap-3 px-5 py-2.5 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <div className="md:col-span-3">Department</div>
              <div className="md:col-span-3">Entity</div>
              <div className="md:col-span-2">Head of Department</div>
              <div className="md:col-span-1 text-center">Staff</div>
              <div className="md:col-span-3 text-right">Workforce Share</div>
            </div>

            {departmentRows.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-500">
                No departments match the current filter criteria.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {departmentRows.map((d) => (
                  <div
                    key={d.id}
                    className="grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-3 px-5 py-3.5 items-center hover:bg-slate-50/70 transition-colors text-xs"
                  >
                    <div className="md:col-span-3 font-semibold text-slate-900">{d.name}</div>
                    <div className="md:col-span-3 text-slate-600">{d.entityName}</div>
                    <div className="md:col-span-2">
                      {d.isVacantHod ? (
                        <span className="inline-flex px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 border border-slate-200 text-[11px] font-medium">
                          To Be Appointed
                        </span>
                      ) : (
                        <span className="font-medium text-slate-800">{d.hodLabel}</span>
                      )}
                    </div>
                    <div className="md:col-span-1 md:text-center font-bold text-slate-900 tabular-nums">
                      <span className="md:hidden text-slate-400 font-normal mr-1">Headcount:</span>
                      {d.count}
                    </div>
                    <div className="md:col-span-3 flex items-center md:justify-end gap-3">
                      <div className="flex-1 max-w-[140px] h-1.5 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#174EA6] rounded-full transition-all duration-300"
                          style={{ width: `${Math.min(100, d.pct)}%` }}
                        />
                      </div>
                      <span className="font-mono font-semibold text-[#174EA6] tabular-nums w-12 text-right">
                        {d.pct.toFixed(1)}%
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {/* Printable Executive Dossier Modal */}
      {showPrintModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-3 sm:p-5 overflow-y-auto animate-fade-in print:p-0 print:bg-white">
          <div className="w-full max-w-3xl bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden my-auto max-h-[90vh] flex flex-col print:shadow-none print:border-none print:m-0">
            <div className="bg-slate-50 border-b border-slate-200 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
              <div>
                <span className="text-[11px] font-semibold text-[#174EA6] uppercase tracking-wider block">
                  Citadel People Hub · PCCM Executive Dossier
                </span>
                <h3 className="text-base font-bold text-slate-900 mt-0.5">
                  Comprehensive Workforce Analytics &amp; Census Report
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Generated on {new Date().toLocaleDateString('en-US', { dateStyle: 'long' })} · Authorized by{' '}
                  {currentUser.name}
                </p>
              </div>

              <div className="flex items-center gap-2 print:hidden shrink-0">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="h-9 px-3.5 bg-[#174EA6] hover:bg-[#0B1F3A] text-white font-semibold text-xs rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print / Save PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowPrintModal(false)}
                  className="p-2 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-200/70 transition-colors cursor-pointer"
                  aria-label="Close print preview"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-5 sm:p-6 space-y-6 text-xs text-slate-800 print:text-black overflow-y-auto flex-1 custom-scrollbar">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 border-b pb-5 border-slate-200">
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200">
                  <span className="text-[10px] uppercase font-semibold text-slate-500 block">Total Headcount</span>
                  <span className="text-xl font-bold text-slate-900 tabular-nums mt-0.5 block">
                    {totalStaff} Personnel
                  </span>
                </div>
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200">
                  <span className="text-[10px] uppercase font-semibold text-slate-500 block">Active Entities</span>
                  <span className="text-xl font-bold text-slate-900 tabular-nums mt-0.5 block">
                    {entities.length} Group Entities
                  </span>
                </div>
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200">
                  <span className="text-[10px] uppercase font-semibold text-slate-500 block">Approved Leave</span>
                  <span className="text-xl font-bold text-emerald-700 tabular-nums mt-0.5 block">
                    {approvedLeaves.length} Request{approvedLeaves.length === 1 ? '' : 's'}
                  </span>
                </div>
              </div>

              <div>
                <h4 className="font-bold text-slate-900 uppercase tracking-wider text-[11px] mb-3">
                  1. {isBizHead ? 'Business Entity Distribution' : 'Organizational Distribution'}
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {entityMetrics.map((m) => (
                    <div key={m.entity.id} className="border border-slate-200 rounded-xl p-3.5">
                      <span className="font-mono font-semibold text-slate-500 block text-[11px]">
                        {m.entity.shortCode}
                      </span>
                      <span className="text-base font-bold text-[#174EA6] mt-0.5 block tabular-nums">
                        {m.staffCount} Staff ({m.sharePct.toFixed(1)}%)
                      </span>
                      <span className="text-[11px] text-slate-600">{m.displayName}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <h4 className="font-bold text-slate-900 uppercase tracking-wider text-[11px] mb-3">
                  2. Personnel Census Snapshot
                </h4>
                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                  <table className="w-full text-left text-[11px] border-collapse min-w-[540px]">
                    <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                      <tr>
                        <th className="p-2.5">Staff ID</th>
                        <th className="p-2.5">Full Name</th>
                        <th className="p-2.5">Entity</th>
                        <th className="p-2.5">Department</th>
                        <th className="p-2.5">Role</th>
                        <th className="p-2.5">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {employees.slice(0, 12).map((e) => (
                        <tr key={e.id}>
                          <td className="p-2.5 font-mono text-slate-600">{e.staffId}</td>
                          <td className="p-2.5 font-semibold text-slate-900">{e.fullName}</td>
                          <td className="p-2.5 text-slate-600">{e.entityName}</td>
                          <td className="p-2.5 text-slate-600">{e.departmentName}</td>
                          <td className="p-2.5 text-slate-600">{e.jobTitle}</td>
                          <td className="p-2.5 font-medium text-slate-800">{e.status}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="pt-4 border-t border-slate-200 flex justify-between items-center text-[10px] text-slate-400">
                <span>Citadel People Hub · Confidential HR Document</span>
                <span>Page 1 of 1</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
