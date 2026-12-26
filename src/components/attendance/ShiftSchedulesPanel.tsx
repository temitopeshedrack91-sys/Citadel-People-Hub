import React, { useMemo } from 'react';
import {
  Building2,
  Clock,
  Fingerprint,
  Plus,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Pencil,
  CalendarClock,
} from 'lucide-react';
import { CitadelAttendanceSchedule, HrmSettingRecord, ShiftRecord } from '../../types';
import { CITADEL_ATTENDANCE_SCHEDULES } from '../../data/mockData';

export interface ShiftEvaluationSnapshot {
  status: string;
  effectiveShiftStart: string;
  effectiveShiftEnd: string;
  graceCutoffTime: string;
  lateMinutes: number;
  earlyDepartureMinutes: number;
  overtimeMinutes: number;
  biometricCompliant: boolean;
}

interface ShiftSchedulesPanelProps {
  shifts: ShiftRecord[];
  hrmSetting: HrmSettingRecord;
  setHrmSetting: React.Dispatch<React.SetStateAction<HrmSettingRecord>>;
  isHrOrAdmin: boolean;
  onSaveDefaultSetting: () => Promise<void>;
  onOpenAddShift: () => void;
  onOpenEditShift: (shift: ShiftRecord) => void;
  onDeleteShift: (shift: ShiftRecord) => Promise<void>;
  evalUnit: string;
  setEvalUnit: (unit: string) => void;
  evalClockIn: string;
  setEvalClockIn: (time: string) => void;
  evalClockOut: string;
  setEvalClockOut: (time: string) => void;
  evalSource: string;
  setEvalSource: (source: string) => void;
  evalEventDay: boolean;
  setEvalEventDay: (value: boolean) => void;
  evalEventStart: string;
  setEvalEventStart: (time: string) => void;
  evalEventEnd: string;
  setEvalEventEnd: (time: string) => void;
  shiftEvaluation: ShiftEvaluationSnapshot;
}

// Timeline axis spans 06:00 (360m) to 19:00 (1140m) = 780 minutes
const AXIS_START_MIN = 6 * 60;
const AXIS_END_MIN = 19 * 60;
const AXIS_SPAN_MIN = AXIS_END_MIN - AXIS_START_MIN;
const AXIS_TICKS = ['06:00', '08:00', '10:00', '12:00', '14:00', '16:00', '18:00'];

function parseTimeToMinutes(value: string | null | undefined): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  // Match 12-hour format like "9:00 AM" or "4:00 PM"
  const twelve = trimmed.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (twelve) {
    let h = Number(twelve[1]);
    const m = Number(twelve[2]);
    const period = twelve[3].toUpperCase();
    if (period === 'PM' && h !== 12) h += 12;
    if (period === 'AM' && h === 12) h = 0;
    return h * 60 + m;
  }
  // Match 24-hour format like "09:00"
  const twentyFour = trimmed.match(/^(\d{1,2}):(\d{2})/);
  if (twentyFour) {
    return Number(twentyFour[1]) * 60 + Number(twentyFour[2]);
  }
  return null;
}

function to24h(value: string): string {
  const mins = parseTimeToMinutes(value);
  if (mins === null) return value;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function clampPct(minutes: number): number {
  const raw = ((minutes - AXIS_START_MIN) / AXIS_SPAN_MIN) * 100;
  return Math.max(0, Math.min(100, raw));
}

function mapScheduleToEvalUnit(sched: CitadelAttendanceSchedule): string {
  if (sched.id === 'sched-cgcc') return 'CGCC';
  if (sched.id === 'sched-fac') return 'Facilities';
  if (sched.id === 'sched-workstation') return 'Citadel Workstation';
  if (sched.id === 'sched-asabi') return 'Asabi Aladire';
  if (sched.id === 'sched-csog') return 'Citadel School of Government';
  return 'CGCC';
}

function formatDurationMinutes(startStr: string, endStr: string): string {
  const s = parseTimeToMinutes(startStr);
  const e = parseTimeToMinutes(endStr);
  if (s === null || e === null || e <= s) return '—';
  const diff = e - s;
  const h = Math.floor(diff / 60);
  const m = diff % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

export const ShiftSchedulesPanel: React.FC<ShiftSchedulesPanelProps> = ({
  shifts,
  hrmSetting,
  setHrmSetting,
  isHrOrAdmin,
  onSaveDefaultSetting,
  onOpenAddShift,
  onOpenEditShift,
  onDeleteShift,
  evalUnit,
  setEvalUnit,
  evalClockIn,
  setEvalClockIn,
  evalClockOut,
  setEvalClockOut,
  evalSource,
  setEvalSource,
  evalEventDay,
  setEvalEventDay,
  evalEventStart,
  setEvalEventStart,
  evalEventEnd,
  setEvalEventEnd,
  shiftEvaluation,
}) => {
  const evalGeometry = useMemo(() => {
    const shiftStart = parseTimeToMinutes(shiftEvaluation.effectiveShiftStart) ?? 9 * 60;
    const shiftEnd = parseTimeToMinutes(shiftEvaluation.effectiveShiftEnd) ?? 16 * 60;
    const graceCutoff = parseTimeToMinutes(shiftEvaluation.graceCutoffTime) ?? shiftStart + 10;
    const punchIn = parseTimeToMinutes(evalClockIn);
    const punchOut = parseTimeToMinutes(evalClockOut);

    const shiftLeft = clampPct(shiftStart);
    const shiftWidth = Math.max(2, clampPct(shiftEnd) - shiftLeft);
    // Make the 10-minute grace zone visually legible on the track while anchored to shift start
    const graceWidth = Math.max(1.8, clampPct(graceCutoff) - shiftLeft);

    const inPct = punchIn !== null ? clampPct(punchIn) : null;
    const outPct = punchOut !== null ? clampPct(punchOut) : null;

    const workedSpan =
      inPct !== null && outPct !== null && outPct > inPct
        ? { left: inPct, width: outPct - inPct }
        : null;

    return {
      shiftLeft,
      shiftWidth,
      graceWidth,
      gracePct: clampPct(graceCutoff),
      inPct,
      outPct,
      workedSpan,
      isLate: shiftEvaluation.lateMinutes > 0,
      hasOvertime: shiftEvaluation.overtimeMinutes > 0,
      hasEarlyExit: shiftEvaluation.earlyDepartureMinutes > 0,
    };
  }, [shiftEvaluation, evalClockIn, evalClockOut]);

  const applyPreset = (preset: 'on_time' | 'grace' | 'late' | 'overtime') => {
    const startMin = parseTimeToMinutes(shiftEvaluation.effectiveShiftStart) ?? 9 * 60;
    const endMin = parseTimeToMinutes(shiftEvaluation.effectiveShiftEnd) ?? 16 * 60;
    const fmt = (mins: number) =>
      `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;

    if (preset === 'on_time') {
      setEvalClockIn(fmt(startMin - 5));
      setEvalClockOut(fmt(endMin + 2));
    } else if (preset === 'grace') {
      setEvalClockIn(fmt(startMin + 8));
      setEvalClockOut(fmt(endMin + 5));
    } else if (preset === 'late') {
      setEvalClockIn(fmt(startMin + 24));
      setEvalClockOut(fmt(endMin));
    } else {
      setEvalClockIn(fmt(startMin - 2));
      setEvalClockOut(fmt(endMin + 75));
    }
  };

  const verdictTone =
    shiftEvaluation.status === 'Present'
      ? {
          dot: 'bg-emerald-500',
          text: 'text-emerald-700',
          surface: 'bg-emerald-50/70 border-emerald-200/80',
        }
      : shiftEvaluation.status === 'Late'
        ? {
            dot: 'bg-rose-500',
            text: 'text-rose-700',
            surface: 'bg-rose-50/70 border-rose-200/80',
          }
        : {
            dot: 'bg-amber-500',
            text: 'text-amber-700',
            surface: 'bg-amber-50/70 border-amber-200/80',
          };

  return (
    <div className="space-y-6">
      {/* 1. Institutional Policy Summary Strip — lifts repeated invariants out of table rows */}
      <section
        aria-label="Institutional attendance policy"
        className="bg-white rounded-xl border border-slate-200/90 px-4 py-3.5 sm:px-5"
      >
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-0 sm:divide-x sm:divide-slate-200/80">
          <div className="flex items-start gap-3 sm:pr-5">
            <div className="w-8 h-8 rounded-lg bg-[#EFF6FF] text-[#174EA6] flex items-center justify-center shrink-0 mt-0.5">
              <Clock className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-slate-500">Punctuality Grace Window</p>
              <p className="text-sm font-semibold text-slate-900 tabular-nums mt-0.5">
                10 minutes <span className="text-xs font-normal text-slate-500">universal cutoff</span>
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3 sm:px-5">
            <div className="w-8 h-8 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0 mt-0.5">
              <Fingerprint className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-slate-500">Biometric Verification</p>
              <p className="text-sm font-semibold text-slate-900 mt-0.5">
                ZKTeco SilkBio <span className="text-xs font-normal text-slate-500">mandatory entry &amp; exit</span>
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3 sm:pl-5">
            <div className="w-8 h-8 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0 mt-0.5">
              <Building2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-slate-500">Operating Coverage</p>
              <p className="text-sm font-semibold text-slate-900 tabular-nums mt-0.5">
                5 institutional schedules <span className="text-xs font-normal text-slate-500">07:00 – 16:00</span>
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Institutional Shift Timeline Matrix */}
      <section className="bg-white rounded-xl border border-slate-200/90 overflow-hidden">
        <div className="px-4 py-4 sm:px-6 border-b border-slate-200/80 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-semibold text-slate-900 tracking-tight">
                Entity &amp; Unit Operating Schedules
              </h2>
              <span className="text-[11px] font-medium text-slate-500 tabular-nums">
                · {CITADEL_ATTENDANCE_SCHEDULES.length} active
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Standard operating windows across Citadel entities. Select any row to inspect or test punches in the simulator below.
            </p>
          </div>

          {/* Timeline Legend */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 shrink-0">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2 rounded-sm bg-[#174EA6]/20 border border-[#174EA6]/40" />
              <span>Shift window</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2 rounded-sm bg-[#174EA6]" />
              <span>+10m grace</span>
            </span>
          </div>
        </div>

        {/* Desktop Ruler Header */}
        <div className="hidden lg:grid lg:grid-cols-12 items-center px-6 py-2.5 bg-slate-50/70 border-b border-slate-200/70 text-[11px] font-medium text-slate-500">
          <div className="col-span-4 pr-4">Entity / Operational Unit</div>
          <div className="col-span-5 px-2">
            <div className="flex items-center justify-between tabular-nums text-[10px] tracking-tight text-slate-400">
              {AXIS_TICKS.map((tick) => (
                <span key={tick}>{tick}</span>
              ))}
            </div>
          </div>
          <div className="col-span-3 pl-4 flex items-center justify-between">
            <span>Shift Window</span>
            <span>Late Cutoff</span>
          </div>
        </div>

        {/* Schedule Rows — responsive timeline rows on lg+, structured cards on mobile/tablet */}
        <div className="divide-y divide-slate-100">
          {CITADEL_ATTENDANCE_SCHEDULES.map((sched) => {
            const unitKey = mapScheduleToEvalUnit(sched);
            const isSelected = evalUnit === unitKey;
            const isEarlyShift = sched.shiftStart === '7:00 AM';
            const startMin = parseTimeToMinutes(sched.shiftStart) ?? 9 * 60;
            const endMin = parseTimeToMinutes(sched.shiftEnd) ?? 16 * 60;
            const leftPct = clampPct(startMin);
            const widthPct = Math.max(4, clampPct(endMin) - leftPct);
            const graceWidthPct = Math.max(2.2, clampPct(startMin + sched.gracePeriodMinutes) - leftPct);

            return (
              <div
                key={sched.id}
                role="button"
                tabIndex={0}
                onClick={() => {
                  setEvalUnit(unitKey);
                  setEvalClockIn(to24h(sched.shiftStart));
                  setEvalClockOut(to24h(sched.shiftEnd));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setEvalUnit(unitKey);
                    setEvalClockIn(to24h(sched.shiftStart));
                    setEvalClockOut(to24h(sched.shiftEnd));
                  }
                }}
                className={`group px-4 py-4 sm:px-6 transition-colors cursor-pointer outline-none focus-visible:bg-[#EFF6FF]/60 ${
                  isSelected
                    ? 'bg-[#EFF6FF]/45'
                    : 'hover:bg-slate-50/80'
                }`}
              >
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 lg:gap-0 items-start lg:items-center">
                  {/* Column 1: Entity & Operational Rules */}
                  <div className="lg:col-span-4 lg:pr-4 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              isSelected ? 'bg-[#174EA6]' : 'bg-slate-300 group-hover:bg-slate-400'
                            }`}
                          />
                          <h3 className="text-[13px] font-semibold text-slate-900 leading-snug">
                            {sched.entityOrUnit}
                          </h3>
                        </div>
                        <div className="flex items-center gap-2 mt-1 pl-3.5 text-[11px] text-slate-500">
                          <span>{sched.category}</span>
                          {isEarlyShift && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-[#174EA6] font-medium">Early shift</span>
                            </>
                          )}
                          {sched.id === 'sched-csog' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-600 font-medium">Event-day flexible</span>
                            </>
                          )}
                        </div>
                      </div>
                      <span className="lg:hidden text-xs font-semibold text-slate-700 tabular-nums shrink-0 bg-slate-100 px-2 py-0.5 rounded-md">
                        {sched.hoursPerDay}h
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 leading-relaxed mt-1.5 pl-3.5 line-clamp-2">
                      {sched.specialRules}
                    </p>
                  </div>

                  {/* Column 2: Visual Proportional Workday Timeline */}
                  <div className="lg:col-span-5 lg:px-2 w-full">
                    <div className="relative h-7 rounded-lg bg-slate-100/80 border border-slate-200/70 overflow-hidden">
                      {/* Subtle vertical hour gridlines */}
                      {[2, 4, 6, 8, 10].map((offsetHours) => (
                        <div
                          key={offsetHours}
                          style={{ left: `${(offsetHours / 13) * 100}%` }}
                          className="absolute inset-y-0 w-px bg-slate-200/60"
                        />
                      ))}

                      {/* Shift span bar */}
                      <div
                        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                        className={`absolute inset-y-1 rounded-md transition-colors flex items-center overflow-hidden ${
                          isSelected
                            ? 'bg-[#174EA6]/20 ring-1 ring-[#174EA6]/45'
                            : 'bg-[#174EA6]/12 ring-1 ring-[#174EA6]/25 group-hover:bg-[#174EA6]/16'
                        }`}
                      >
                        {/* Leading 10-minute grace cap */}
                        <div
                          style={{ width: `${Math.min(100, (graceWidthPct / widthPct) * 100)}%` }}
                          className="h-full bg-[#174EA6] shrink-0"
                          title={`10-minute grace window (cutoff ${sched.lateThreshold})`}
                        />
                        <span className="px-2 text-[10px] font-semibold text-[#0B1F3A] tabular-nums whitespace-nowrap truncate">
                          {sched.hoursPerDay}h operating
                        </span>
                      </div>
                    </div>
                    {/* Mobile compact axis labels */}
                    <div className="flex lg:hidden items-center justify-between mt-1 text-[10px] text-slate-400 tabular-nums">
                      <span>06:00</span>
                      <span>12:00</span>
                      <span>19:00</span>
                    </div>
                  </div>

                  {/* Column 3: Crisp Non-Wrapping Tabular Timings & Late Threshold */}
                  <div className="lg:col-span-3 lg:pl-4 flex items-center justify-between gap-3 pt-1 lg:pt-0 border-t border-slate-100 lg:border-t-0">
                    <div>
                      <span className="lg:hidden block text-[10px] text-slate-400 font-medium">
                        Shift Window
                      </span>
                      <span className="text-[13px] font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                        {to24h(sched.shiftStart)} – {to24h(sched.shiftEnd)}
                      </span>
                      <span className="hidden lg:block text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                        {sched.shiftStart} – {sched.shiftEnd}
                      </span>
                    </div>

                    <div className="text-right">
                      <span className="lg:hidden block text-[10px] text-slate-400 font-medium">
                        Late After
                      </span>
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700 tabular-nums whitespace-nowrap">
                        <span>&gt; {to24h(sched.lateThreshold)}</span>
                      </span>
                      <span className="hidden lg:block text-[11px] text-slate-400 tabular-nums whitespace-nowrap">
                        +{sched.gracePeriodMinutes}m grace
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 3. Live Punch & Grace-Period Simulator */}
      <section
        data-testid="attendance-rule-evaluator"
        className="bg-white rounded-xl border border-slate-200/90 overflow-hidden"
      >
        <div className="px-4 py-4 sm:px-6 border-b border-slate-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold text-slate-900 tracking-tight">
              Live Punctuality &amp; Grace Simulator
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Test clock-in and clock-out punches against entity schedules, biometric compliance, and CSOG event-day overrides.
            </p>
          </div>

          {/* Quick Scenario Presets */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-400 mr-1 hidden sm:inline">Test case:</span>
            {[
              { id: 'on_time' as const, label: 'On time' },
              { id: 'grace' as const, label: 'Within grace' },
              { id: 'late' as const, label: 'Late punch' },
              { id: 'overtime' as const, label: 'Overtime' },
            ].map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyPreset(preset.id)}
                className="px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-medium text-slate-700 transition-colors cursor-pointer"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div className="p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Controls */}
          <div className="lg:col-span-5 space-y-4">
            <div>
              <label htmlFor="eval-unit-select" className="block text-xs font-medium text-slate-700 mb-1.5">
                Entity / Operational Unit
              </label>
              <select
                id="eval-unit-select"
                value={evalUnit}
                onChange={(e) => setEvalUnit(e.target.value)}
                data-testid="eval-unit-select"
                className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-900 focus:border-[#174EA6] focus:ring-2 focus:ring-[#174EA6]/15 outline-none transition"
              >
                <option value="CGCC">CGCC (09:00 – 16:00)</option>
                <option value="Facilities">Facilities &amp; Maintenance (07:00 – 16:00)</option>
                <option value="Citadel Workstation">Citadel Workstation (09:00 – 16:00)</option>
                <option value="Asabi Aladire">Asabi Aladire (09:00 – 16:00)</option>
                <option value="Citadel School of Government">Citadel School of Government (Event-Day Eligible)</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="eval-clock-in" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Clock-In
                </label>
                <input
                  id="eval-clock-in"
                  type="time"
                  value={evalClockIn}
                  onChange={(e) => setEvalClockIn(e.target.value)}
                  data-testid="eval-clock-in"
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white text-xs font-mono font-medium text-slate-900 tabular-nums focus:border-[#174EA6] focus:ring-2 focus:ring-[#174EA6]/15 outline-none transition"
                />
              </div>
              <div>
                <label htmlFor="eval-clock-out" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Clock-Out
                </label>
                <input
                  id="eval-clock-out"
                  type="time"
                  value={evalClockOut}
                  onChange={(e) => setEvalClockOut(e.target.value)}
                  data-testid="eval-clock-out"
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white text-xs font-mono font-medium text-slate-900 tabular-nums focus:border-[#174EA6] focus:ring-2 focus:ring-[#174EA6]/15 outline-none transition"
                />
              </div>
            </div>

            <div>
              <span className="block text-xs font-medium text-slate-700 mb-1.5">
                Verification Source
              </span>
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-slate-100 border border-slate-200/70">
                <button
                  type="button"
                  onClick={() => setEvalSource('Biometric_ZKTeco')}
                  className={`h-8 px-2.5 rounded-md text-xs font-medium transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
                    evalSource === 'Biometric_ZKTeco'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Fingerprint className="w-3.5 h-3.5 text-[#174EA6]" />
                  <span>Biometric</span>
                </button>
                <button
                  type="button"
                  onClick={() => setEvalSource('Web_SelfService')}
                  className={`h-8 px-2.5 rounded-md text-xs font-medium transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
                    evalSource === 'Web_SelfService'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500" />
                  <span>Web Check-In</span>
                </button>
              </div>
            </div>

            {evalUnit === 'Citadel School of Government' && (
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={evalEventDay}
                    onChange={(e) => setEvalEventDay(e.target.checked)}
                    data-testid="eval-csog-event-toggle"
                    className="rounded border-slate-300 text-[#174EA6] focus:ring-[#174EA6]"
                  />
                  <span>CSOG Event-Day Schedule Override</span>
                </label>
                {evalEventDay && (
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="time"
                      value={evalEventStart}
                      onChange={(e) => setEvalEventStart(e.target.value)}
                      aria-label="Event start time"
                      className="h-9 px-2.5 rounded-lg border border-slate-200 bg-white font-mono text-xs text-slate-900"
                    />
                    <input
                      type="time"
                      value={evalEventEnd}
                      onChange={(e) => setEvalEventEnd(e.target.value)}
                      aria-label="Event end time"
                      className="h-9 px-2.5 rounded-lg border border-slate-200 bg-white font-mono text-xs text-slate-900"
                    />
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right Live Evaluation Visual Readout */}
          <div
            data-testid="attendance-eval-result"
            className="lg:col-span-7 rounded-xl border border-slate-200 bg-slate-50/55 p-4 sm:p-5 flex flex-col justify-between gap-5"
          >
            {/* Top Status & Biometric Compliance */}
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <span className="text-[11px] font-medium text-slate-500 block">Evaluation Verdict</span>
                <div className="flex items-center gap-2.5 mt-1">
                  <span className={`w-2.5 h-2.5 rounded-full ${verdictTone.dot}`} />
                  <span className={`text-xl font-bold tracking-tight ${verdictTone.text}`}>
                    {shiftEvaluation.status}
                  </span>
                  <span className="text-xs text-slate-500 tabular-nums">
                    · {formatDurationMinutes(evalClockIn, evalClockOut)} logged
                  </span>
                </div>
              </div>

              <div
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${
                  shiftEvaluation.biometricCompliant
                    ? 'bg-white text-emerald-700 border-emerald-200'
                    : 'bg-white text-rose-700 border-rose-200'
                }`}
              >
                {shiftEvaluation.biometricCompliant ? (
                  <ShieldCheck className="w-3.5 h-3.5" />
                ) : (
                  <ShieldAlert className="w-3.5 h-3.5" />
                )}
                <span>
                  {shiftEvaluation.biometricCompliant ? 'Biometric Verified' : 'Biometric Policy Warning'}
                </span>
              </div>
            </div>

            {/* Interactive Visual Punch Track */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[11px] text-slate-500">
                <span>Punch Placement vs. Active Shift</span>
                <span className="font-mono tabular-nums text-slate-700 font-medium">
                  Shift {shiftEvaluation.effectiveShiftStart} – {shiftEvaluation.effectiveShiftEnd}
                </span>
              </div>

              <div className="relative h-12 rounded-lg bg-white border border-slate-200 px-1 flex items-center overflow-hidden">
                {/* Hour ticks */}
                {[2, 4, 6, 8, 10].map((offsetHours) => (
                  <div
                    key={offsetHours}
                    style={{ left: `${(offsetHours / 13) * 100}%` }}
                    className="absolute inset-y-0 w-px bg-slate-100"
                  />
                ))}

                {/* Scheduled shift background zone */}
                <div
                  style={{ left: `${evalGeometry.shiftLeft}%`, width: `${evalGeometry.shiftWidth}%` }}
                  className="absolute top-2 bottom-2 rounded-md bg-slate-100 border border-slate-200/90"
                >
                  {/* +10m grace slice */}
                  <div
                    style={{
                      width: `${Math.min(100, (evalGeometry.graceWidth / evalGeometry.shiftWidth) * 100)}%`,
                    }}
                    className="h-full rounded-l-md bg-[#174EA6]/20 border-r border-[#174EA6]"
                    title={`Grace cutoff ${shiftEvaluation.graceCutoffTime}`}
                  />
                </div>

                {/* Actual worked span bar */}
                {evalGeometry.workedSpan && (
                  <div
                    style={{
                      left: `${evalGeometry.workedSpan.left}%`,
                      width: `${evalGeometry.workedSpan.width}%`,
                    }}
                    className={`absolute top-4 bottom-4 rounded-full transition-all duration-150 ${
                      evalGeometry.isLate ? 'bg-rose-500/80' : 'bg-[#174EA6]'
                    }`}
                  />
                )}

                {/* Clock-In pin */}
                {evalGeometry.inPct !== null && (
                  <div
                    style={{ left: `${evalGeometry.inPct}%` }}
                    title={`Clock-In: ${evalClockIn}`}
                    className={`absolute top-1.5 bottom-1.5 w-0.5 -ml-px transition-all duration-150 ${
                      evalGeometry.isLate ? 'bg-rose-600' : 'bg-emerald-600'
                    }`}
                  >
                    <span
                      className={`absolute -top-0.5 -left-1 w-2.5 h-2.5 rounded-full border-2 border-white shadow-xs ${
                        evalGeometry.isLate ? 'bg-rose-600' : 'bg-emerald-600'
                      }`}
                    />
                  </div>
                )}

                {/* Clock-Out pin */}
                {evalGeometry.outPct !== null && (
                  <div
                    style={{ left: `${evalGeometry.outPct}%` }}
                    title={`Clock-Out: ${evalClockOut}`}
                    className="absolute top-1.5 bottom-1.5 w-0.5 -ml-px bg-slate-700 transition-all duration-150"
                  >
                    <span className="absolute -bottom-0.5 -left-1 w-2.5 h-2.5 rounded-full bg-slate-800 border-2 border-white shadow-xs" />
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between text-[10px] text-slate-400 tabular-nums">
                {AXIS_TICKS.map((tick) => (
                  <span key={tick}>{tick}</span>
                ))}
              </div>
            </div>

            {/* Bottom Structured Telemetry Row */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 border-t border-slate-200/80 text-xs">
              <div>
                <span className="block text-[11px] text-slate-500">Active Shift</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {shiftEvaluation.effectiveShiftStart} – {shiftEvaluation.effectiveShiftEnd}
                </span>
              </div>
              <div>
                <span className="block text-[11px] text-slate-500">Grace Cutoff (+10m)</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {shiftEvaluation.graceCutoffTime}
                </span>
              </div>
              <div>
                <span className="block text-[11px] text-slate-500">Variance Breakdown</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {shiftEvaluation.lateMinutes}m late · {shiftEvaluation.earlyDepartureMinutes}m early · {shiftEvaluation.overtimeMinutes}m OT
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 4. Custom Work Shifts & Organization Default Window */}
      <section className="bg-white rounded-xl border border-slate-200/90 overflow-hidden">
        <div className="px-4 py-4 sm:px-6 border-b border-slate-200/80 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-semibold text-slate-900 tracking-tight">
                Custom Work Shifts
              </h2>
              <span className="text-xs font-medium text-slate-500 tabular-nums">
                ({shifts.length})
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Override entity schedules for specialized teams or rotating rosters. Fallback org window:{' '}
              <span className="font-mono font-medium text-slate-700 tabular-nums">
                {hrmSetting.checkin} – {hrmSetting.checkout}
              </span>
              .
            </p>
          </div>

          {isHrOrAdmin && (
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
              <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs">
                <span className="text-slate-500 font-medium whitespace-nowrap">Org Default</span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="time"
                    aria-label="Default check-in time"
                    value={hrmSetting.checkin}
                    onChange={(e) => setHrmSetting((prev) => ({ ...prev, checkin: e.target.value }))}
                    className="h-7 px-2 rounded-md border border-slate-200 bg-white font-mono text-xs text-slate-900 tabular-nums"
                  />
                  <span className="text-slate-400">–</span>
                  <input
                    type="time"
                    aria-label="Default check-out time"
                    value={hrmSetting.checkout}
                    onChange={(e) => setHrmSetting((prev) => ({ ...prev, checkout: e.target.value }))}
                    className="h-7 px-2 rounded-md border border-slate-200 bg-white font-mono text-xs text-slate-900 tabular-nums"
                  />
                </div>
                <button
                  type="button"
                  onClick={onSaveDefaultSetting}
                  className="h-7 px-2.5 rounded-md bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium transition-colors cursor-pointer"
                >
                  Save
                </button>
              </div>

              <button
                type="button"
                data-testid="add-shift-btn"
                onClick={onOpenAddShift}
                className="h-10 sm:h-[38px] px-3.5 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Shift</span>
              </button>
            </div>
          )}
        </div>

        {shifts.length === 0 ? (
          /* Composed Empty State */
          <div className="px-4 py-8 sm:px-6 text-center max-w-md mx-auto">
            <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto mb-3">
              <CalendarClock className="w-5 h-5" />
            </div>
            <h3 className="text-sm font-semibold text-slate-900">No custom shifts configured</h3>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Staff currently follow their entity operating schedule above or the organization default ({hrmSetting.checkin} – {hrmSetting.checkout}). Add a custom shift for security rotations, weekend desks, or split hours.
            </p>
            {isHrOrAdmin && (
              <button
                type="button"
                onClick={onOpenAddShift}
                className="mt-4 px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-[#174EA6]" />
                <span>Create first custom shift</span>
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Desktop table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50/70 border-b border-slate-200/80 text-slate-500 font-medium">
                  <tr>
                    <th className="py-3 px-6">Shift Name</th>
                    <th className="py-3 px-4">Window</th>
                    <th className="py-3 px-4">Duration</th>
                    <th className="py-3 px-4">Grace In / Out</th>
                    <th className="py-3 px-4">Assigned Staff</th>
                    {isHrOrAdmin && <th className="py-3 px-6 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {shifts.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3.5 px-6 font-semibold text-slate-900">{s.name}</td>
                      <td className="py-3.5 px-4 font-mono text-slate-800 tabular-nums whitespace-nowrap">
                        {s.startTime} – {s.endTime}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-slate-600 tabular-nums">{s.totalHours}h</td>
                      <td className="py-3.5 px-4 text-slate-600 tabular-nums">
                        {s.graceIn}m / {s.graceOut}m
                      </td>
                      <td className="py-3.5 px-4 text-slate-700 font-medium tabular-nums">
                        {s.employeesCount ?? 0}
                      </td>
                      {isHrOrAdmin && (
                        <td className="py-3.5 px-6 text-right">
                          <div className="inline-flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => onOpenEditShift(s)}
                              className="inline-flex items-center gap-1 text-slate-600 hover:text-[#174EA6] font-medium cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteShift(s)}
                              className="inline-flex items-center gap-1 text-slate-400 hover:text-rose-600 font-medium cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Delete</span>
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile stacked list */}
            <div className="md:hidden divide-y divide-slate-100">
              {shifts.map((s) => (
                <div key={s.id} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">{s.name}</h3>
                      <p className="text-xs font-mono text-slate-600 tabular-nums mt-0.5">
                        {s.startTime} – {s.endTime} · {s.totalHours}h
                      </p>
                    </div>
                    <span className="text-xs font-medium text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md tabular-nums">
                      {s.employeesCount ?? 0} staff
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span className="tabular-nums">Grace: {s.graceIn}m in / {s.graceOut}m out</span>
                    {isHrOrAdmin && (
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => onOpenEditShift(s)}
                          className="text-[#174EA6] font-medium cursor-pointer"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteShift(s)}
                          className="text-rose-600 font-medium cursor-pointer"
                        >
                          Delete
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
};
