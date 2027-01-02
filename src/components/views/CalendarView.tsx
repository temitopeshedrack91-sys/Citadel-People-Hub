import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Clock,
  Users,
  CheckCircle2,
  X,
  CalendarDays,
  Plus,
  Trash2,
} from 'lucide-react';
import { auditRepository, holidayRepository, leaveRepository } from '../../services';
import type { HolidayRecord } from '../../types';
import { useAuth } from '../../context/AuthContext';
import { useRealtimeTable } from '../../hooks/useRealtimeTable';
import { isHrOrAdminUser, isManagerUser, normalizeRole } from '../../utils/rbac';
import { buildCalendarIcs } from '../../utils/hrisAuditHelpers';
import { ChevronStepper } from '../common/ChevronStepper';

export interface CalendarEventItem {
  id: string;
  holidayId?: string;
  holidayUserId?: string | null;
  isApproved?: boolean;
  recurring?: boolean;
  date: string; // e.g. '21 Oct 2026'
  time: string;
  title: string;
  category: 'Meeting' | 'Leave' | 'Birthday' | 'Holiday' | 'TownHall';
  entity: string;
  description: string;
  monthKey: string; // e.g. '2026-10'
}

const formatDisplayDate = (isoDate: string): string => {
  const parsed = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return parsed.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

export const CalendarView: React.FC = () => {
  const { currentUser, currentRole } = useAuth();
  const [currentMonthDate, setCurrentMonthDate] = useState<Date>(() => {
    const today = new Date();
    return new Date(today.getFullYear(), today.getMonth(), 1);
  });
  const [activeCategory, setActiveCategory] = useState('All');
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [filterByMonth, setFilterByMonth] = useState(false); // Default shows all upcoming, toggleable
  const [liveLeaveEvents, setLiveLeaveEvents] = useState<CalendarEventItem[]>([]);
  const [holidays, setHolidays] = useState<HolidayRecord[]>([]);
  const [showHolidayModal, setShowHolidayModal] = useState(false);
  const [holidayTitle, setHolidayTitle] = useState('');
  const [holidayFromDate, setHolidayFromDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [holidayToDate, setHolidayToDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [holidayRegion, setHolidayRegion] = useState('All Entities');
  const [holidayRecurring, setHolidayRecurring] = useState(false);
  const [holidayNote, setHolidayNote] = useState('');
  const [holidayError, setHolidayError] = useState<string | null>(null);
  const [savingHoliday, setSavingHoliday] = useState(false);

  const isHrOrAdmin = isHrOrAdminUser(currentUser);
  const isViewer = normalizeRole(currentUser?.role) === 'VIEWER';
  const isTeamOrHr = isHrOrAdmin || isManagerUser(currentUser);

  const loadHolidays = useCallback(async () => {
    try {
      const list = await holidayRepository.getAll(
        filterByMonth
          ? {
              year: currentMonthDate.getFullYear(),
              month: currentMonthDate.getMonth() + 1,
            }
          : undefined
      );
      setHolidays(Array.isArray(list) ? list : []);
    } catch {
      setHolidays([]);
    }
  }, [currentMonthDate, filterByMonth]);

  const expandLeaveAcrossMonths = useCallback(
    (entry: {
      id: string | number;
      employeeName: string;
      leaveType: string;
      status: string;
      startDate: string;
      endDate: string;
      totalDays: number;
      entity: string;
      description: string;
    }): CalendarEventItem[] => {
      const startParts = (entry.startDate || '').split('-').map(Number);
      const endParts = (entry.endDate || entry.startDate || '').split('-').map(Number);
      if (startParts.length !== 3 || startParts.some(Number.isNaN)) {
        return [
          {
            id: `leave-${entry.id}`,
            date: formatDisplayDate(entry.startDate),
            monthKey: (entry.startDate || '').slice(0, 7),
            time: `${entry.totalDays} day${entry.totalDays === 1 ? '' : 's'}`,
            title: `${entry.employeeName} — ${entry.leaveType} (${entry.status})`,
            category: 'Leave',
            entity: entry.entity,
            description: entry.description,
          },
        ];
      }
      const startUtc = new Date(Date.UTC(startParts[0], startParts[1] - 1, startParts[2]));
      const endUtc =
        endParts.length === 3 && !endParts.some(Number.isNaN)
          ? new Date(Date.UTC(endParts[0], endParts[1] - 1, endParts[2]))
          : startUtc;
      const items: CalendarEventItem[] = [];
      const seenMonths = new Set<string>();
      const cursor = new Date(startUtc.getTime());
      let safety = 0;
      while (cursor.getTime() <= endUtc.getTime() && safety < 370) {
        safety++;
        const mk = `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}`;
        if (!seenMonths.has(mk)) {
          seenMonths.add(mk);
          const dayIso = cursor.toISOString().slice(0, 10);
          items.push({
            id: seenMonths.size === 1 ? `leave-${entry.id}` : `leave-${entry.id}-${mk}`,
            date: formatDisplayDate(dayIso),
            monthKey: mk,
            time: `${entry.totalDays} day${entry.totalDays === 1 ? '' : 's'}`,
            title: `${entry.employeeName} — ${entry.leaveType} (${entry.status})`,
            category: 'Leave',
            entity: entry.entity,
            description: entry.description,
          });
        }
        cursor.setUTCDate(cursor.getUTCDate() + 1);
      }
      return items;
    },
    []
  );

  const loadCalendarLeaves = useCallback(async () => {
    if (isViewer) {
      setLiveLeaveEvents([]);
      return;
    }
    try {
      if (isTeamOrHr) {
        const events = await leaveRepository.getTeamCalendar();
        setLiveLeaveEvents(
          events.flatMap((ev) =>
            expandLeaveAcrossMonths({
              id: ev.id,
              employeeName: ev.employeeName,
              leaveType: ev.leaveType,
              status: ev.status,
              startDate: ev.startDate,
              endDate: ev.endDate,
              totalDays: ev.totalDays,
              entity: ev.entityName || ev.departmentName || 'Team',
              description: `${ev.startDate} to ${ev.endDate} · Stage: ${ev.approvalStage || 'Review'}`,
            })
          )
        );
      } else {
        const ownLeaves = await leaveRepository.getAll();
        setLiveLeaveEvents(
          ownLeaves
            .filter((lv) => lv.status !== 'Rejected' && lv.status !== 'Cancelled')
            .flatMap((lv) =>
              expandLeaveAcrossMonths({
                id: lv.id,
                employeeName: lv.employeeName,
                leaveType: lv.leaveType,
                status: lv.status,
                startDate: lv.startDate,
                endDate: lv.endDate,
                totalDays: lv.totalDays,
                entity: lv.entityName || lv.departmentName || 'Personal',
                description: `${lv.startDate} to ${lv.endDate} · ${lv.approvalStage || lv.status}`,
              })
            )
        );
      }
    } catch {
      setLiveLeaveEvents([]);
    }
  }, [isTeamOrHr, isViewer, expandLeaveAcrossMonths]);

  useEffect(() => {
    void loadCalendarLeaves();
    void loadHolidays();
  }, [loadCalendarLeaves, loadHolidays]);

  useRealtimeTable('leave_requests', () => {
    void loadCalendarLeaves();
  });

  useRealtimeTable('holidays', () => {
    void loadHolidays();
  });

  const currentMonthLabel = useMemo(() => {
    return currentMonthDate.toLocaleDateString('en-US', {
      month: 'long',
      year: 'numeric',
    });
  }, [currentMonthDate]);

  const currentMonthKey = useMemo(() => {
    const y = currentMonthDate.getFullYear();
    const m = String(currentMonthDate.getMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
  }, [currentMonthDate]);

  const allEvents: CalendarEventItem[] = [];

  const handlePrevMonth = () => {
    setCurrentMonthDate((prev) => new Date(prev.getFullYear(), prev.getMonth() - 1, 1));
  };

  const handleNextMonth = () => {
    setCurrentMonthDate((prev) => new Date(prev.getFullYear(), prev.getMonth() + 1, 1));
  };

  const handleResetToCurrentMonth = () => {
    const today = new Date();
    setCurrentMonthDate(new Date(today.getFullYear(), today.getMonth(), 1));
  };

  const liveHolidayEvents: CalendarEventItem[] = useMemo(() => {
    const viewYear = currentMonthDate.getFullYear();
    const events: CalendarEventItem[] = [];

    for (const h of holidays) {
      const fromParts = (h.fromDate || '').split('-').map(Number);
      const toParts = (h.toDate || h.fromDate || '').split('-').map(Number);
      const baseYear = fromParts[0] || viewYear;
      const fromMonth = fromParts[1] || 1;
      const fromDay = fromParts[2] || 1;
      const startYear = h.recurring ? viewYear : baseYear;
      const maxDaysInStartMonth = new Date(startYear, fromMonth, 0).getDate();
      const clampedStartDay = Math.min(fromDay, maxDaysInStartMonth);

      const baseStartUtc = new Date(Date.UTC(baseYear, fromMonth - 1, fromDay));
      const baseEndUtc = new Date(Date.UTC(toParts[0] || baseYear, (toParts[1] || fromMonth) - 1, toParts[2] || fromDay));
      const spanDays = Math.max(0, Math.round((baseEndUtc.getTime() - baseStartUtc.getTime()) / 86400000));

      const effectiveStart = `${startYear}-${String(fromMonth).padStart(2, '0')}-${String(clampedStartDay).padStart(2, '0')}`;
      const effectiveEndUtc = new Date(Date.UTC(startYear, fromMonth - 1, clampedStartDay + spanDays));
      const effectiveTo = effectiveEndUtc.toISOString().slice(0, 10);

      const seenMonths = new Set<string>();
      const cursor = new Date(Date.UTC(startYear, fromMonth - 1, clampedStartDay));
      while (cursor.getTime() <= effectiveEndUtc.getTime()) {
        const mk = `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}`;
        if (!seenMonths.has(mk)) {
          seenMonths.add(mk);
          const dayIso = cursor.toISOString().slice(0, 10);
          events.push({
            id: seenMonths.size === 1 ? `holiday-${h.id}` : `holiday-${h.id}-${mk}`,
            holidayId: String(h.id),
            holidayUserId: h.userId ? String(h.userId) : null,
            isApproved: h.isApproved,
            recurring: h.recurring,
            date: formatDisplayDate(dayIso),
            monthKey: mk,
            time: h.isApproved ? (h.recurring ? 'Annual Public Holiday' : 'Public Holiday') : 'Pending HR Approval',
            title: h.title || h.note || 'Public Holiday',
            category: 'Holiday',
            entity: h.region || 'All Entities',
            description: `${effectiveStart}${effectiveTo && effectiveTo !== effectiveStart ? ` to ${effectiveTo}` : ''}${h.note ? ` · ${h.note}` : ''}`,
          });
        }
        cursor.setUTCDate(cursor.getUTCDate() + 1);
      }
    }

    return events;
  }, [holidays, currentMonthDate]);

  const combinedEvents = useMemo(() => {
    const base = liveLeaveEvents.length > 0 ? allEvents.filter((e) => e.category !== 'Leave') : allEvents;
    return [...liveHolidayEvents, ...liveLeaveEvents, ...base];
  }, [liveHolidayEvents, liveLeaveEvents]);

  const handleSaveHoliday = async (e: React.FormEvent) => {
    e.preventDefault();
    setHolidayError(null);
    setSavingHoliday(true);
    try {
      await holidayRepository.create({
        title: holidayTitle.trim() || undefined,
        fromDate: holidayFromDate,
        toDate: holidayToDate || holidayFromDate,
        note: holidayNote.trim() || holidayTitle.trim(),
        recurring: holidayRecurring,
        region: holidayRegion.trim() || 'All Entities',
      });
      await loadHolidays();
      setShowHolidayModal(false);
      setHolidayTitle('');
      setHolidayNote('');
      setSyncNotice(isHrOrAdmin ? 'Holiday created and approved.' : 'Holiday proposal submitted for HR approval.');
      setTimeout(() => setSyncNotice(null), 4000);
    } catch (err: any) {
      setHolidayError(err?.message || 'Unable to save holiday.');
    } finally {
      setSavingHoliday(false);
    }
  };

  const handleApproveHoliday = async (holidayId: string) => {
    try {
      await holidayRepository.approve(holidayId);
      await loadHolidays();
      setSyncNotice('Holiday approved and published to company calendar.');
      setTimeout(() => setSyncNotice(null), 4000);
    } catch (err: any) {
      setSyncNotice(err?.message || 'Unable to approve holiday.');
    }
  };

  const handleDeleteHoliday = async (holidayId: string) => {
    try {
      await holidayRepository.delete(holidayId);
      await loadHolidays();
      setSyncNotice('Holiday removed from calendar.');
      setTimeout(() => setSyncNotice(null), 4000);
    } catch (err: any) {
      setSyncNotice(err?.message || 'Unable to delete holiday.');
    }
  };

  const filteredEvents = combinedEvents.filter((e) => {
    if (activeCategory !== 'All' && e.category !== activeCategory) return false;
    if (filterByMonth && e.monthKey !== currentMonthKey) return false;
    return true;
  });

  // Generates real RFC 5545 iCalendar .ics file using actual event date/time
  const handleSyncToOutlook = async (evt: CalendarEventItem) => {
    const safeTitle = evt.title.replace(/[^a-zA-Z0-9 ]/g, '').replace(/ /g, '_');
    const icsContent = buildCalendarIcs([evt]);

    const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${safeTitle}.ics`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    await auditRepository.logAction({
      userId: currentUser.id,
      userName: currentUser.name,
      userRole: currentRole,
      module: 'Citadel Calendar',
      action: 'Exported iCalendar Event (.ics)',
      recordAffectedId: evt.id,
      recordAffectedTitle: evt.title,
      previousValue: 'None',
      newValue: 'Exported Outlook .ics',
      severity: 'Info',
    });

    setSyncNotice(`Downloaded Outlook / Apple Calendar invite (.ics) for "${evt.title}".`);
    setTimeout(() => setSyncNotice(null), 4000);
  };

  const isCurrentMonthActive =
    currentMonthDate.getFullYear() === new Date().getFullYear() &&
    currentMonthDate.getMonth() === new Date().getMonth();

  return (
    <div className="space-y-6 font-sans animate-fade-in text-slate-900">
      {syncNotice && (
        <div className="p-3.5 rounded-xl bg-[#EFF6FF] border border-[#BFDBFE] text-[#174EA6] text-xs flex items-center justify-between shadow-xs animate-fade-in font-bold">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#174EA6] shrink-0" />
            <span>{syncNotice}</span>
          </div>
          <button onClick={() => setSyncNotice(null)} className="text-[#174EA6] hover:text-[#174EA6]">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-lg sm:text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <CalendarIcon className="w-5 h-5 sm:w-6 sm:h-6 text-[#174EA6] shrink-0" />
            <span>Calendar</span>
          </h1>
          <p className="text-xs text-slate-500 font-medium mt-0.5">
            Company calendar for leadership summits, holidays, staff leaves, and team events.
          </p>
        </div>

        {/* Dynamic Month Navigation */}
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-2 bg-white px-3.5 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 shadow-2xs">
            <button
              onClick={handlePrevMonth}
              aria-label="Previous month"
              className="p-1 hover:bg-slate-100 rounded-lg text-slate-500 hover:text-slate-900 transition cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span data-testid="calendar-view-month-label">{currentMonthLabel}</span>
            <button
              onClick={handleNextMonth}
              aria-label="Next month"
              className="p-1 hover:bg-slate-100 rounded-lg text-slate-500 hover:text-slate-900 transition cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          {!isCurrentMonthActive && (
            <button
              onClick={handleResetToCurrentMonth}
              className="px-3 py-2 rounded-xl bg-[#FAF5EB] border border-[#F2E4B8] text-[#B88A24] text-xs font-bold hover:bg-[#FFF3E0] transition shadow-2xs"
            >
              Today
            </button>
          )}

          <button
            onClick={() => setFilterByMonth((prev) => !prev)}
            className={`px-3 py-2 rounded-xl text-xs font-bold border transition shadow-2xs ${
              filterByMonth
                ? 'bg-[#D4AF37] text-slate-950 border-[#C59B27]'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            {filterByMonth ? 'Month View' : 'All Upcoming'}
          </button>

          {!isViewer && (
            <button
              type="button"
              onClick={() => {
                setHolidayError(null);
                setShowHolidayModal(true);
              }}
              data-testid="add-holiday-btn"
              className="px-3.5 py-2 rounded-xl bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-bold flex items-center gap-1.5 shadow-2xs transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{isHrOrAdmin ? 'Add Holiday' : 'Request Holiday'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Reusable Chevron Stepper Category Filter */}
      {(() => {
        const calendarCategories = ['All', 'Meeting', 'Holiday', 'TownHall', 'Leave', 'Birthday'];
        const activeIndex = Math.max(1, calendarCategories.indexOf(activeCategory) + 1);
        return (
          <ChevronStepper
            variant="tabs"
            asTabList
            ariaLabel="Calendar event categories"
            steps={calendarCategories.map((cat) => ({ id: cat, title: cat }))}
            currentStep={activeIndex}
            onStepClick={(stepNumber) => {
              const target = calendarCategories[stepNumber - 1];
              if (target) setActiveCategory(target);
            }}
          />
        );
      })()}

      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-[0_2px_10px_rgba(15,23,42,0.03)] p-5 space-y-4">
        <div className="flex items-center justify-between pb-1">
          <h3 className="text-xs font-black text-slate-800 uppercase tracking-wider">
            Scheduled Happenings & Key Dates ({filteredEvents.length})
          </h3>
          {filterByMonth && (
            <span className="text-xs text-slate-500 font-semibold">
              Showing events for {currentMonthLabel}
            </span>
          )}
        </div>

        {filteredEvents.length === 0 ? (
          <div className="p-8 text-center bg-slate-50/70 rounded-xl border border-slate-100">
            <p className="text-xs text-slate-500 font-semibold">
              No events found for {currentMonthLabel} with the selected filters.
            </p>
            <button
              onClick={() => {
                setActiveCategory('All');
                setFilterByMonth(false);
              }}
              className="mt-2 text-xs font-bold text-[#174EA6] hover:underline"
            >
              Show all upcoming events
            </button>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredEvents.map((evt) => (
              <div key={evt.id} className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-3.5">
                  <div className="w-12 h-12 rounded-xl bg-slate-50 border border-slate-200 flex flex-col items-center justify-center text-center shrink-0">
                    <span className="text-[10px] font-bold text-slate-400 uppercase">
                      {evt.date.split(' ')[1]}
                    </span>
                    <span className="text-sm font-black text-[#174EA6] leading-none">
                      {evt.date.split(' ')[0]}
                    </span>
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="text-xs font-bold text-slate-900">{evt.title}</h4>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                        {evt.category}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1 font-medium">{evt.description}</p>
                    <div className="flex items-center gap-3 text-xs text-slate-500 mt-1.5 font-semibold">
                      <span className="flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 text-slate-400" />
                        <span>{evt.time}</span>
                      </span>
                      <span>•</span>
                      <span className="flex items-center gap-1">
                        <Users className="w-3 h-3 text-slate-400" />
                        <span>{evt.entity}</span>
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 self-start sm:self-center shrink-0">
                  {evt.holidayId && isHrOrAdmin && evt.isApproved === false && (
                    <button
                      type="button"
                      onClick={() => void handleApproveHoliday(evt.holidayId!)}
                      className="px-2.5 py-1.5 rounded-xl bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold cursor-pointer"
                    >
                      Approve
                    </button>
                  )}
                  {evt.holidayId &&
                    (isHrOrAdmin ||
                      (!evt.isApproved && evt.holidayUserId && String(evt.holidayUserId) === String(currentUser.id))) && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteHoliday(evt.holidayId!)}
                        aria-label={`Delete ${evt.title}`}
                        className="p-1.5 rounded-xl bg-white hover:bg-rose-50 text-slate-500 hover:text-rose-600 border border-slate-200 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  <button
                    onClick={() => handleSyncToOutlook(evt)}
                    data-testid={`btn-sync-calendar-${evt.id}`}
                    className="px-3 py-1.5 rounded-xl bg-slate-50 hover:bg-[#174EA6] text-slate-700 hover:text-white border border-slate-200/90 text-xs font-semibold flex items-center gap-1.5 transition active:scale-95 cursor-pointer shadow-2xs group"
                  >
                    <CalendarDays className="w-3.5 h-3.5 text-slate-500 group-hover:text-blue-100 transition" />
                    <span>Add to Calendar (.ics)</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {showHolidayModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Add Holiday"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
        >
          <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden">
            <div className="bg-[#0B1F3A] text-white p-4 flex items-center justify-between">
              <h3 className="text-sm font-bold">{isHrOrAdmin ? 'Create Company Holiday' : 'Propose Holiday'}</h3>
              <button
                type="button"
                onClick={() => setShowHolidayModal(false)}
                className="text-slate-300 hover:text-white p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveHoliday} className="p-4 space-y-3 text-xs">
              {holidayError && (
                <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 font-medium">
                  {holidayError}
                </div>
              )}
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Holiday Title *</label>
                <input
                  type="text"
                  required
                  value={holidayTitle}
                  onChange={(e) => setHolidayTitle(e.target.value)}
                  placeholder="e.g. Workers Day Observance"
                  className="w-full p-2 rounded-lg border border-slate-300"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">From Date *</label>
                  <input
                    type="date"
                    required
                    value={holidayFromDate}
                    onChange={(e) => setHolidayFromDate(e.target.value)}
                    className="w-full p-2 rounded-lg border border-slate-300"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">To Date *</label>
                  <input
                    type="date"
                    required
                    value={holidayToDate}
                    onChange={(e) => setHolidayToDate(e.target.value)}
                    className="w-full p-2 rounded-lg border border-slate-300"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 items-end">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Region / Entity</label>
                  <input
                    type="text"
                    value={holidayRegion}
                    onChange={(e) => setHolidayRegion(e.target.value)}
                    className="w-full p-2 rounded-lg border border-slate-300"
                  />
                </div>
                <label className="flex items-center gap-2 pb-2 font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={holidayRecurring}
                    onChange={(e) => setHolidayRecurring(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  <span>Recurring Annually</span>
                </label>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={holidayNote}
                  onChange={(e) => setHolidayNote(e.target.value)}
                  placeholder="Optional observance notes..."
                  className="w-full p-2 rounded-lg border border-slate-300"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowHolidayModal(false)}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 text-slate-700 font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingHoliday}
                  className="px-4 py-2 rounded-lg bg-[#174EA6] text-white font-semibold disabled:opacity-50"
                >
                  {savingHoliday ? 'Saving...' : 'Save Holiday'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
