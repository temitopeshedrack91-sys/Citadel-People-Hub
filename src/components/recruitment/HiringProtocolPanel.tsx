import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  MapPin,
  ShieldCheck,
  UserCheck,
  Video,
} from 'lucide-react';
import { CITADEL_RECRUITMENT_STAGES } from '../../data/mockData';

type PhaseKey = 'all' | 'Request & Approval' | 'Sourcing' | 'Assessment' | 'Finalization';

const PHASE_ORDER: Array<Exclude<PhaseKey, 'all'>> = [
  'Request & Approval',
  'Sourcing',
  'Assessment',
  'Finalization',
];

const PHASE_SHADES: Record<Exclude<PhaseKey, 'all'>, { bar: string; dot: string }> = {
  'Request & Approval': { bar: 'bg-[#0B1F3A]', dot: 'bg-[#0B1F3A]' },
  Sourcing: { bar: 'bg-[#174EA6]', dot: 'bg-[#174EA6]' },
  Assessment: { bar: 'bg-[#3B82F6]', dot: 'bg-[#3B82F6]' },
  Finalization: { bar: 'bg-slate-400', dot: 'bg-slate-400' },
};

export const HiringProtocolPanel: React.FC = () => {
  const [selectedPhase, setSelectedPhase] = useState<PhaseKey>('all');

  const { enrichedStages, totalSlaDays, phaseSummary } = useMemo(() => {
    let runningDay = 0;
    const enriched = CITADEL_RECRUITMENT_STAGES.map((stage) => {
      const startDay = runningDay + 1;
      const endDay = runningDay + stage.slaDays;
      runningDay = endDay;
      return {
        ...stage,
        startDay,
        endDay,
      };
    });

    const total = runningDay;
    const summary = PHASE_ORDER.map((phase) => {
      const items = enriched.filter((s) => s.category === phase);
      const days = items.reduce((acc, s) => acc + s.slaDays, 0);
      return {
        phase,
        stageCount: items.length,
        days,
        pct: total > 0 ? (days / total) * 100 : 0,
        stepRange:
          items.length > 0
            ? `${items[0].step}–${items[items.length - 1].step}`
            : '—',
      };
    });

    return {
      enrichedStages: enriched,
      totalSlaDays: total,
      phaseSummary: summary,
    };
  }, []);

  const visibleStages = useMemo(() => {
    if (selectedPhase === 'all') return enrichedStages;
    return enrichedStages.filter((s) => s.category === selectedPhase);
  }, [enrichedStages, selectedPhase]);

  return (
    <div className="space-y-6">
      {/* 1. End-to-End SLA Budget & Governance Bar */}
      <section
        aria-label="Hiring protocol overview"
        className="bg-white rounded-xl border border-slate-200/90 overflow-hidden"
      >
        <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-200/80">
          <div className="p-4 sm:p-5">
            <div className="flex items-center gap-2 text-[11px] font-medium text-slate-500">
              <Clock className="w-3.5 h-3.5 text-[#174EA6]" />
              <span>End-to-End Cycle Target</span>
            </div>
            <div className="mt-1.5 text-xl font-bold text-slate-900 tabular-nums tracking-tight">
              {totalSlaDays} Business Days
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Sequential SLA across {CITADEL_RECRUITMENT_STAGES.length} gated hiring stages
            </p>
          </div>

          <div className="p-4 sm:p-5">
            <div className="flex items-center gap-2 text-[11px] font-medium text-slate-500">
              <ShieldCheck className="w-3.5 h-3.5 text-[#174EA6]" />
              <span>Requisition Gate</span>
            </div>
            <div className="mt-1.5 text-sm font-semibold text-slate-900">
              Headcount &amp; Salary Band Sign-Off
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Formal Manpower Requisition required before any vacancy is published
            </p>
          </div>

          <div className="p-4 sm:p-5">
            <div className="flex items-center gap-2 text-[11px] font-medium text-slate-500">
              <UserCheck className="w-3.5 h-3.5 text-[#174EA6]" />
              <span>Stage 8 Assessment Format</span>
            </div>
            <div className="mt-1.5 text-sm font-semibold text-slate-900">
              Two-Stage Interview Board
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Physical technical interview followed by virtual competency assessment
            </p>
          </div>
        </div>

        {/* Proportional 41-Day Phase Breakdown Bar (interactive filter) */}
        <div className="px-4 py-4 sm:px-5 bg-slate-50/70 border-t border-slate-200/70 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-[11px]">
            <span className="font-medium text-slate-600">
              SLA Allocation by Recruitment Phase
            </span>
            <span className="text-slate-500">
              Select a phase to inspect its gate requirements
            </span>
          </div>

          <div className="h-2.5 rounded-full bg-slate-200/80 overflow-hidden flex gap-0.5">
            {phaseSummary.map((item) => {
              const active = selectedPhase === 'all' || selectedPhase === item.phase;
              return (
                <button
                  key={item.phase}
                  type="button"
                  onClick={() =>
                    setSelectedPhase((prev) => (prev === item.phase ? 'all' : item.phase))
                  }
                  style={{ width: `${item.pct}%` }}
                  title={`${item.phase}: ${item.days} days (Steps ${item.stepRange})`}
                  className={`h-full transition-opacity cursor-pointer ${
                    PHASE_SHADES[item.phase].bar
                  } ${active ? 'opacity-100' : 'opacity-25 hover:opacity-60'}`}
                />
              );
            })}
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 pt-0.5">
            {phaseSummary.map((item) => {
              const isSelected = selectedPhase === item.phase;
              return (
                <button
                  key={item.phase}
                  type="button"
                  onClick={() =>
                    setSelectedPhase((prev) => (prev === item.phase ? 'all' : item.phase))
                  }
                  className={`text-left px-3 py-2 rounded-lg border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[#EFF6FF] border-[#174EA6]/40'
                      : 'bg-white border-slate-200/80 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-900 truncate">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${PHASE_SHADES[item.phase].dot}`}
                      />
                      <span className="truncate">{item.phase}</span>
                    </span>
                    <span className="text-[11px] font-mono font-semibold text-slate-700 tabular-nums shrink-0">
                      {item.days}d
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5 tabular-nums">
                    Steps {item.stepRange} · {Math.round(item.pct)}% of cycle
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* 2. Unified 10-Stage Protocol Sequence (Single-DOM Responsive Ledger — zero duplication) */}
      <section className="bg-white rounded-xl border border-slate-200/90 overflow-hidden">
        <div className="px-4 py-4 sm:px-6 border-b border-slate-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold text-slate-900 tracking-tight">
              Recruitment Protocol Sequence
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Owners, mandatory gate deliverables, and cumulative business-day SLA for every hiring stage.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(['all', ...PHASE_ORDER] as PhaseKey[]).map((phase) => {
              const active = selectedPhase === phase;
              return (
                <button
                  key={phase}
                  type="button"
                  onClick={() => setSelectedPhase(phase)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#174EA6] text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200/80 hover:text-slate-900'
                  }`}
                >
                  {phase === 'all' ? 'All 10 Stages' : phase}
                </button>
              );
            })}
          </div>
        </div>

        {/* Desktop Column Headers */}
        <div className="hidden lg:grid lg:grid-cols-12 items-center px-6 py-2.5 bg-slate-50/70 border-b border-slate-200/70 text-[11px] font-medium text-slate-500">
          <div className="col-span-5 pr-4">Stage &amp; Scope</div>
          <div className="col-span-2 pr-3">Primary Owner</div>
          <div className="col-span-3 pr-4">Mandatory Gate Deliverable</div>
          <div className="col-span-2 text-right">SLA &amp; Window</div>
        </div>

        {/* Sequential Stage Rows */}
        <div className="divide-y divide-slate-100">
          {visibleStages.map((stage) => {
            const isTwoStageInterview = stage.step === 8;
            const phaseDot =
              PHASE_SHADES[stage.category as Exclude<PhaseKey, 'all'>]?.dot ?? 'bg-slate-400';

            return (
              <div
                key={stage.step}
                className={`px-4 py-4 sm:px-6 transition-colors ${
                  isTwoStageInterview ? 'bg-[#EFF6FF]/40' : 'hover:bg-slate-50/70'
                }`}
              >
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 lg:gap-0 items-start">
                  {/* Step Number + Stage Name + Description */}
                  <div className="lg:col-span-5 lg:pr-5 flex items-start gap-3 min-w-0">
                    <span
                      className={`w-7 h-7 rounded-lg font-mono text-xs font-semibold flex items-center justify-center shrink-0 mt-0.5 tabular-nums ${
                        isTwoStageInterview
                          ? 'bg-[#174EA6] text-white'
                          : 'bg-slate-100 text-slate-700 border border-slate-200/80'
                      }`}
                    >
                      {String(stage.step).padStart(2, '0')}
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-[13px] font-semibold text-slate-900 leading-snug">
                          {stage.stageName}
                        </h3>
                        <span className="lg:hidden font-mono text-xs font-semibold text-slate-800 bg-slate-100 px-2 py-0.5 rounded-md tabular-nums shrink-0">
                          {stage.slaDays}d
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 mt-0.5 text-[11px] text-slate-500">
                        <span className={`w-1.5 h-1.5 rounded-full ${phaseDot}`} />
                        <span>{stage.category}</span>
                        <span className="lg:hidden text-slate-400 tabular-nums">
                          · Day {stage.startDay}–{stage.endDay}
                        </span>
                      </div>

                      <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                        {stage.description}
                      </p>

                      {/* Dedicated Two-Stage Interview Callout ONLY on Stage 8 (no "None" spam on other 9 rows) */}
                      {isTwoStageInterview && (
                        <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <div className="px-3 py-2 rounded-lg bg-white border border-[#174EA6]/25 flex items-start gap-2">
                            <MapPin className="w-3.5 h-3.5 text-[#174EA6] shrink-0 mt-0.5" />
                            <div>
                              <span className="block text-[11px] font-semibold text-slate-900">
                                Stage 1 · Physical Technical
                              </span>
                              <span className="block text-[11px] text-slate-500">
                                On-site panel &amp; practical evaluation
                              </span>
                            </div>
                          </div>
                          <div className="px-3 py-2 rounded-lg bg-white border border-[#174EA6]/25 flex items-start gap-2">
                            <Video className="w-3.5 h-3.5 text-[#174EA6] shrink-0 mt-0.5" />
                            <div>
                              <span className="block text-[11px] font-semibold text-slate-900">
                                Stage 2 · Virtual Competency
                              </span>
                              <span className="block text-[11px] text-slate-500">
                                Structured competency-based board
                              </span>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Primary Owner */}
                  <div className="lg:col-span-2 lg:pr-3 pl-10 lg:pl-0">
                    <span className="lg:hidden block text-[10px] font-medium text-slate-400">
                      Primary Owner
                    </span>
                    <span className="text-xs font-medium text-slate-800 block leading-snug">
                      {stage.primaryActor}
                    </span>
                  </div>

                  {/* Mandatory Gate Deliverable */}
                  <div className="lg:col-span-3 lg:pr-4 pl-10 lg:pl-0">
                    <span className="lg:hidden block text-[10px] font-medium text-slate-400">
                      Mandatory Gate Deliverable
                    </span>
                    <div className="flex items-start gap-1.5 text-xs text-slate-600 leading-relaxed">
                      <CheckCircle2 className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5 hidden lg:block" />
                      <span>{stage.keyRequirement}</span>
                    </div>
                  </div>

                  {/* Desktop SLA & Cumulative Calendar Window */}
                  <div className="hidden lg:block lg:col-span-2 text-right">
                    <span className="font-mono text-xs font-semibold text-slate-900 tabular-nums whitespace-nowrap block">
                      {stage.slaDays} {stage.slaDays === 1 ? 'Day' : 'Days'}
                    </span>
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums whitespace-nowrap block mt-0.5">
                      Day {stage.startDay}–{stage.endDay}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
};
