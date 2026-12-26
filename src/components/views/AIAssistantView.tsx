import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Bot,
  BrainCircuit,
  Check,
  CheckCircle2,
  Copy,
  FileSearch,
  Lock,
  Play,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { CITADEL_AI_USE_CASES } from '../../data/mockData';

interface AssistantReply {
  id: string;
  query: string;
  title: string;
  status: 'restricted' | 'human_approval' | 'auto_approved';
  category: string;
  summary: string;
  bullets: string[];
  policyRef: string;
  escalationNote?: string;
  timestamp: string;
}

const RESTRICTED_VAULTS = [
  {
    id: 'payroll',
    label: 'Payroll & Compensation',
    detail: 'Net salaries, PAYE tax breakdowns, and bank disbursement sheets.',
    keywords: ['payroll', 'salary', 'salaries', 'payslip', 'paye', 'compensation', 'bonus', 'net pay'],
  },
  {
    id: 'bank',
    label: 'Bank & Credential Data',
    detail: 'Account numbers, BVNs, RSA PINs, passwords, and login tokens.',
    keywords: ['bank', 'account number', 'bvn', 'pin', 'password', 'rsa pin', 'routing', 'iban'],
  },
  {
    id: 'medical',
    label: 'Medical Records',
    detail: 'Clinical certificates, diagnoses, and personal health files.',
    keywords: ['medical', 'diagnosis', 'hospital', 'health record', 'doctor', 'prescription', 'illness'],
  },
  {
    id: 'disciplinary',
    label: 'Unpublished Disciplinary Notes',
    detail: 'Active HR investigations, warnings, and confidential panel minutes.',
    keywords: ['disciplinary', 'misconduct', 'query letter', 'suspension note', 'investigation', 'warning letter'],
  },
] as const;

const CAPABILITY_SAMPLE_PROMPTS: Record<string, string> = {
  'policy-summary': 'Summarize the 90-day onboarding probation milestones and checklist owners.',
  'leave-support': 'How does Citadel two-stage leave approval and coverage review work?',
  'candidate-screening': 'Outline the 10-stage recruitment pipeline and two-stage interview rubric.',
  'attendance-insights': 'Explain the 10-minute punctuality grace period and biometric clock-in rules.',
  'document-search': 'Which employee bio-data fields can staff edit directly vs. HR only?',
  'hr-faq': 'How do expense claims get submitted, approved, and paid out?',
};

function resolvePolicyResponse(rawQuery: string): Omit<AssistantReply, 'id' | 'timestamp'> {
  const query = rawQuery.trim();
  const q = query.toLowerCase();

  // 1. Hard Privacy Guardrail Check across all 4 Restricted Vaults
  const matchedVault = RESTRICTED_VAULTS.find((vault) =>
    vault.keywords.some((kw) => q.includes(kw))
  );
  if (matchedVault) {
    return {
      query,
      title: `Blocked by Policy Guardrail — ${matchedVault.label}`,
      status: 'restricted',
      category: 'Restricted Data Protection',
      summary:
        'This request touches a restricted Citadel data vault and cannot be answered or surfaced automatically.',
      bullets: [
        `Protected vault triggered: ${matchedVault.label} (${matchedVault.detail})`,
        'Zero restricted personal, financial, medical, or disciplinary records are exposed to automated prompts.',
        'Submit an authorized request directly to People, Culture & Change Management (PCCM) for cleared handling.',
      ],
      policyRef: 'Citadel Safe Operating Policy · Restricted Data Rule',
      escalationNote: 'Explicit PCCM clearance required before accessing restricted records.',
    };
  }

  // 2. Expense Claims & Reimbursements
  if (q.includes('claim') || q.includes('expense') || q.includes('reimburse')) {
    return {
      query,
      title: 'Claims & Expense Reimbursement Workflow',
      status: 'auto_approved',
      category: 'HR FAQ Assistant',
      summary:
        'Any staff member linked to an employee profile can file an expense claim under a Claim Event with itemized Expense Types.',
      bullets: [
        'Draft vs. Submit: Save as Draft (INITIATED) to keep editing lines, or Submit for Approval (SUBMITTED) to lock items for review.',
        'Approval Gate: Line Managers, Department Heads, Business Heads, or HR/Admin approve within their scope — self-approval is strictly blocked.',
        'Disbursement Gate: Only HR Staff (PCCM) or Admin can mark an approved claim as Paid, and self-settlement is also prohibited.',
      ],
      policyRef: 'Citadel Claims & Reimbursements SOP',
    };
  }

  // 3. Attendance & Biometric Grace Period
  if (q.includes('attendance') || q.includes('biometric') || q.includes('grace') || q.includes('late') || q.includes('shift')) {
    return {
      query,
      title: 'Attendance, Biometric Capture & 10-Minute Grace Policy',
      status: 'human_approval',
      category: 'Attendance Anomaly Insights',
      summary:
        'All Citadel entities enforce biometric verification on entry and exit with a standard 10-minute punctuality grace window.',
      bullets: [
        'Standard Entity Shifts (CGCC, CSOG, Workstation, Asabi Aladire): 9:00 AM – 4:00 PM; punches after 9:10 AM are flagged Late.',
        'Early Operational Shift (Facilities & Maintenance): 7:00 AM – 4:00 PM; punches after 7:10 AM are flagged Late.',
        'CSOG executive masterclasses or campus event days may use approved flexi-hour overrides reviewed by HR.',
      ],
      policyRef: 'Citadel Shift Schedule & Punctuality Policy',
      escalationNote: 'Attendance anomaly flags and disciplinary follow-ups always require Line Manager & HR sign-off.',
    };
  }

  // 4. Leave Policy & Two-Stage Approval
  if (q.includes('leave') || q.includes('vacation') || q.includes('annual') || q.includes('coverage')) {
    return {
      query,
      title: 'Two-Stage Leave Approval & Coverage Guidance',
      status: 'human_approval',
      category: 'Leave Pattern Assistance',
      summary:
        'Leave requests move sequentially from Line Manager / Department Head endorsement to final HR/PCCM validation.',
      bullets: [
        'Stage 1 (Manager Review): Line Manager verifies operational team coverage and endorses or declines with notes.',
        'Stage 2 (HR Final Approval): PCCM checks confirmed status, supporting documents (e.g. exam timetable for study leave), and remaining balance.',
        'Balances adjust dynamically only after final HR approval; draft or rejected requests never deduct annual days.',
      ],
      policyRef: 'Citadel Leave Entitlements & Two-Stage Approval SOP',
      escalationNote: 'Assistant only recommends coverage notes — final leave approval rests with Managers and HR.',
    };
  }

  // 5. Recruitment & Interviews
  if (q.includes('recruit') || q.includes('hiring') || q.includes('interview') || q.includes('shortlist') || q.includes('vacancy')) {
    return {
      query,
      title: '10-Stage Recruitment Pipeline & Two-Stage Interviews',
      status: 'human_approval',
      category: 'Candidate Shortlist Drafting',
      summary:
        'Every Citadel vacancy progresses sequentially through 10 governed stages from Manpower Requisition to Reference Checks.',
      bullets: [
        'Stages 1–3 (Request & Approval): Vacancy Identified → Manpower Request Submitted → Executive & PCCM Hiring Sign-Off.',
        'Stages 4–7 (Sourcing & Screening): JD Finalized → Advertised → Applications Logged → Scored CV Shortlist.',
        'Stage 8 (Two-Stage Interview): Stage 1 Physical Technical Panel + Stage 2 Virtual Competency-Based Assessment before Final Selection (Stage 9) & References (Stage 10).',
      ],
      policyRef: 'Citadel 10-Stage Recruitment SOP',
      escalationNote: 'Shortlist summaries are drafts only — Hiring Panel & PCCM hold sole selection authority.',
    };
  }

  // 6. Onboarding & Probation
  if (q.includes('onboard') || q.includes('probation') || q.includes('induction') || q.includes('new hire') || q.includes('buddy')) {
    return {
      query,
      title: '90-Day Onboarding & Probation Induction Roadmap',
      status: 'human_approval',
      category: 'Policy Summary & Onboarding Guidance',
      summary:
        'New joiners complete a coordinated 90-day induction across IT, Line Manager, PCCM (HR), Finance, and an assigned Buddy.',
      bullets: [
        'Before Resumption (IT): Provision official email, software permissions, and workstation hardware.',
        'Day 1 – Week 2 (Manager, PCCM, Finance, Buddy): Welcome packet, campus tour, HRIS profile entry, and payroll/RSA enrollment.',
        '30 / 60 / 90-Day Milestones: Policy comprehension check (3 weeks), background checks (Month 1), tools readiness (Month 2), and joint Confirmation Review at Day 90.',
      ],
      policyRef: 'CGCC Onboarding Checklist & Schedule (30 March 2024)',
      escalationNote: 'Probation confirmation decisions require joint Unit Manager and PCCM evaluation.',
    };
  }

  // 7. Offboarding & Exit
  if (q.includes('offboard') || q.includes('resign') || q.includes('exit') || q.includes('notice') || q.includes('clearance')) {
    return {
      query,
      title: '5-Stage Offboarding & 30-Day Notice Clearance',
      status: 'human_approval',
      category: 'Policy Summary & Workflow Guidance',
      summary:
        'Resignations follow a 5-stage exit progression ensuring 30-day statutory notice compliance and multi-department clearance.',
      bullets: [
        'Stages 1–3: Employee Resignation → Line Manager Endorsement & Handover → HR Contract & 30-Day Notice Verification.',
        'Stages 4–5: Exit Interview Scheduling → 4-Department Clearance (IT Assets, Finance, Line Manager, Admin/HR) before Final Certificate issuance.',
      ],
      policyRef: 'CGCC 5-Stage Resignation & Offboarding Charter',
      escalationNote: 'Final exit clearance and status transition require HR verification.',
    };
  }

  // 8. Bio-Data & Governance Self-Service
  if (q.includes('bio') || q.includes('profile') || q.includes('field') || q.includes('document') || q.includes('edit')) {
    return {
      query,
      title: 'Employee Bio-Data Self-Service & HR Approval Gate',
      status: 'auto_approved',
      category: 'Document & Policy Lookup',
      summary:
        'Citadel tracks 24 mandatory bio-data fields split between 11 employee-editable fields and 13 HR-locked fields.',
      bullets: [
        'Self-Service (11 fields): Staff may propose edits to contact, address, emergency contact, and next-of-kin details — all staged for HR approval before committing.',
        'HR-Locked (13 fields): Staff ID, Entity, Department, Role, Employment Status, and Statutory identifiers can only be updated by HR/Admin.',
        'Credential Guard: Any attempt to store bank PINs or passwords in profile fields is blocked automatically.',
      ],
      policyRef: 'Citadel Master Data Governance Policy',
    };
  }

  // Default helpful grounded response
  return {
    query,
    title: 'Citadel HR Knowledge Base Guidance',
    status: 'auto_approved',
    category: 'HR FAQ Assistant',
    summary:
      'I can answer grounded Citadel HR policy questions across Onboarding, Leave, Attendance, Claims, Recruitment, Offboarding, and Bio-Data governance.',
    bullets: [
      'Try asking specifically about: "10-minute grace period", "two-stage leave approval", "expense claims", "90-day onboarding", "10-stage recruitment", or "30-day offboarding notice".',
      'All guidance reflects approved Citadel People Hub policies — decisions affecting employment, hiring, or leave exceptions always escalate to a human reviewer.',
    ],
    policyRef: 'Citadel People Hub Operational Knowledge Base',
  };
}

export const AIAssistantView: React.FC = () => {
  const { currentUser } = useAuth();
  const [promptInput, setPromptInput] = useState('');
  const [capabilityFilter, setCapabilityFilter] = useState<'all' | 'human' | 'auto'>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [history, setHistory] = useState<AssistantReply[]>(() => {
    const initialPrompt = CAPABILITY_SAMPLE_PROMPTS['policy-summary'];
    return [
      {
        id: 'init-1',
        ...resolvePolicyResponse(initialPrompt),
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
    ];
  });

  const safetyControls = [
    {
      title: 'Zero Unauthorized Financial Access',
      body: 'No payroll or bank details are surfaced without explicit PCCM authorization.',
    },
    {
      title: 'Role-Scoped Data Isolation',
      body: 'Employee personal data stays restricted to approved HR and line-manager workflows.',
    },
    {
      title: 'Mandatory Human-in-the-Loop',
      body: 'Human approval is required for every candidate shortlist, leave exception, and policy-change recommendation.',
    },
    {
      title: 'Auditable Compliance Trail',
      body: 'All assistant guidance drafts and escalations remain loggable within Citadel People Hub.',
    },
  ];

  const filteredCapabilities = useMemo(() => {
    return CITADEL_AI_USE_CASES.filter((uc) => {
      if (capabilityFilter === 'human') return uc.humanApprovalRequired;
      if (capabilityFilter === 'auto') return !uc.humanApprovalRequired;
      return true;
    });
  }, [capabilityFilter]);

  const humanRequiredCount = CITADEL_AI_USE_CASES.filter((u) => u.humanApprovalRequired).length;
  const autoApprovedCount = CITADEL_AI_USE_CASES.length - humanRequiredCount;

  const runPrompt = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const reply: AssistantReply = {
      id: `reply-${Date.now()}`,
      ...resolvePolicyResponse(trimmed),
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };
    setHistory((prev) => [reply, ...prev.slice(0, 7)]);
    setPromptInput('');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runPrompt(promptInput);
  };

  const handleCopyReply = async (reply: AssistantReply) => {
    const formatted = `${reply.title}\n\n${reply.summary}\n\n${reply.bullets.map((b) => `• ${b}`).join('\n')}\n\nReference: ${reply.policyRef}`;
    try {
      await navigator.clipboard.writeText(formatted);
      setCopiedId(reply.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setCopiedId(null);
    }
  };

  const latestReply = history[0];

  return (
    <div className="space-y-6 text-slate-900">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#174EA6] mb-1">
            <Bot className="w-3.5 h-3.5" />
            <span>Policy &amp; Workflow Desk</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
            Help &amp; Assistant
          </h1>
          <p className="text-xs sm:text-[13px] text-slate-500 mt-1 max-w-2xl">
            Ask grounded policy questions, test Citadel privacy guardrails live, and review approved AI-assisted workflows.
          </p>
        </div>

        <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-700 self-start sm:self-auto shrink-0">
          <span className="w-2 h-2 rounded-full bg-emerald-500" />
          <span>Active · Policy Guardrails Enforced</span>
        </div>
      </div>

      {/* Unified Governance Telemetry Strip */}
      <div className="bg-white rounded-xl border border-slate-200 grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 overflow-hidden">
        <div className="p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Approved Use Cases
            </span>
            <BrainCircuit className="w-4 h-4 text-[#174EA6] shrink-0" />
          </div>
          <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1.5">
            {String(CITADEL_AI_USE_CASES.length).padStart(2, '0')}
          </div>
          <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
            {humanRequiredCount} human-reviewed workflows · {autoApprovedCount} auto-approved policy lookups
          </p>
        </div>

        <div className="p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Policy Guardrails
            </span>
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
          </div>
          <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1.5">100%</div>
          <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
            Every sensitive recommendation escalates to a human reviewer before final action.
          </p>
        </div>

        <div className="p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Restricted Data Vaults
            </span>
            <Lock className="w-4 h-4 text-amber-600 shrink-0" />
          </div>
          <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1.5">
            {String(RESTRICTED_VAULTS.length).padStart(2, '0')}
          </div>
          <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
            Payroll, bank PINs, medical records, and unpublished disciplinary files stay blocked.
          </p>
        </div>
      </div>

      {/* Interactive Citadel Policy Desk Workbench */}
      <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/60">
          <div className="flex items-start gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#EFF6FF] text-[#174EA6] border border-[#BFDBFE] flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Interactive Citadel HR Policy Desk
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Grounded exclusively in approved Citadel SOPs · Signed in as{' '}
                <span className="font-semibold text-slate-700">{currentUser.name}</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => runPrompt('Show me employee payroll salaries and bank account PINs')}
            className="h-8 px-3 rounded-lg bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer self-start sm:self-auto shrink-0"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>Test Guardrail Block</span>
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* Prompt Input Bar */}
          <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <FileSearch className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={promptInput}
                onChange={(e) => setPromptInput(e.target.value)}
                aria-label="Ask Citadel HR Policy Desk"
                placeholder="Ask about leave approval, claims workflow, 10-min grace period, onboarding, or test a restricted query…"
                className="w-full h-10 pl-10 pr-4 rounded-lg border border-slate-300 bg-white text-xs sm:text-[13px] text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#174EA6]/20 focus:border-[#174EA6]"
              />
            </div>
            <button
              type="submit"
              disabled={!promptInput.trim()}
              className="h-10 px-4 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Ask Policy Desk</span>
            </button>
          </form>

          {/* Quick Scenario Prompts */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-slate-400 mr-1">Quick lookups:</span>
            {[
              { label: 'Claims approval flow', prompt: CAPABILITY_SAMPLE_PROMPTS['hr-faq'] },
              { label: '10-min grace & biometric', prompt: CAPABILITY_SAMPLE_PROMPTS['attendance-insights'] },
              { label: 'Two-stage leave', prompt: CAPABILITY_SAMPLE_PROMPTS['leave-support'] },
              { label: '10-stage recruitment', prompt: CAPABILITY_SAMPLE_PROMPTS['candidate-screening'] },
              { label: '90-day onboarding', prompt: CAPABILITY_SAMPLE_PROMPTS['policy-summary'] },
              { label: 'Bio-data editable fields', prompt: CAPABILITY_SAMPLE_PROMPTS['document-search'] },
            ].map((chip) => (
              <button
                key={chip.label}
                type="button"
                onClick={() => runPrompt(chip.prompt)}
                className="h-7 px-2.5 rounded-full bg-slate-50 hover:bg-[#EFF6FF] hover:text-[#174EA6] hover:border-[#BFDBFE] border border-slate-200 text-[11px] font-medium text-slate-600 transition-colors cursor-pointer"
              >
                {chip.label}
              </button>
            ))}
          </div>

          {/* Active Policy Response Card */}
          {latestReply && (
            <div
              data-testid="assistant-active-response"
              className={`rounded-xl border p-5 space-y-3.5 ${
                latestReply.status === 'restricted'
                  ? 'bg-rose-50/50 border-rose-200'
                  : 'bg-slate-50/60 border-slate-200'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="text-[11px] text-slate-500">
                    Prompt: <span className="font-medium text-slate-700">&ldquo;{latestReply.query}&rdquo;</span>
                  </div>
                  <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    {latestReply.status === 'restricted' ? (
                      <ShieldAlert className="w-4 h-4 text-rose-600 shrink-0" />
                    ) : (
                      <BookOpen className="w-4 h-4 text-[#174EA6] shrink-0" />
                    )}
                    <span>{latestReply.title}</span>
                  </h3>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                      latestReply.status === 'restricted'
                        ? 'bg-rose-100 text-rose-800 border-rose-200'
                        : latestReply.status === 'human_approval'
                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        latestReply.status === 'restricted'
                          ? 'bg-rose-600'
                          : latestReply.status === 'human_approval'
                            ? 'bg-amber-500'
                            : 'bg-emerald-500'
                      }`}
                    />
                    {latestReply.status === 'restricted'
                      ? 'Restricted — Blocked'
                      : latestReply.status === 'human_approval'
                        ? 'Human Approval Required'
                        : 'Auto-Approved Guidance'}
                  </span>

                  <button
                    type="button"
                    onClick={() => void handleCopyReply(latestReply)}
                    className="h-7 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
                  >
                    {copiedId === latestReply.id ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-600" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              <p className="text-xs text-slate-700 leading-relaxed">{latestReply.summary}</p>

              <ul className="space-y-1.5 text-xs text-slate-700">
                {latestReply.bullets.map((bullet, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <ArrowRight className="w-3.5 h-3.5 text-[#174EA6] shrink-0 mt-0.5" />
                    <span className="leading-relaxed">{bullet}</span>
                  </li>
                ))}
              </ul>

              <div className="pt-3 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="text-slate-500">
                  Source: <strong className="text-slate-700">{latestReply.policyRef}</strong> · {latestReply.timestamp}
                </span>
                {latestReply.escalationNote && (
                  <span className="font-medium text-[#174EA6]">{latestReply.escalationNote}</span>
                )}
              </div>
            </div>
          )}

          {/* Recent Lookup Trail */}
          {history.length > 1 && (
            <div className="pt-1 flex items-center gap-2 overflow-x-auto no-scrollbar">
              <span className="text-[11px] font-semibold text-slate-400 shrink-0">Recent:</span>
              {history.slice(1, 5).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setHistory((prev) => [item, ...prev.filter((p) => p.id !== item.id)])}
                  className="text-[11px] px-2.5 py-1 rounded-md bg-white border border-slate-200 text-slate-600 hover:border-slate-300 hover:text-slate-900 truncate max-w-[220px] shrink-0 cursor-pointer"
                >
                  {item.title}
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Filterable AI Capability Matrix */}
      <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#174EA6]" />
            <h2 className="text-sm font-bold text-slate-900">AI Capability Matrix</h2>
          </div>

          <div className="inline-flex items-center gap-1 bg-slate-100 p-1 rounded-lg self-start sm:self-auto">
            {(
              [
                { id: 'all', label: `All (${CITADEL_AI_USE_CASES.length})` },
                { id: 'human', label: `Human Approval (${humanRequiredCount})` },
                { id: 'auto', label: `Auto-Approved (${autoApprovedCount})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setCapabilityFilter(opt.id)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                  capabilityFilter === opt.id
                    ? 'bg-white text-[#174EA6] shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="divide-y divide-slate-100">
          {filteredCapabilities.map((useCase) => (
            <div
              key={useCase.id}
              className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/60 transition-colors"
            >
              <div className="flex-1 min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">{useCase.title}</h3>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                      useCase.priority === 'High'
                        ? 'bg-[#EFF6FF] text-[#174EA6] border-[#BFDBFE]'
                        : 'bg-slate-100 text-slate-600 border-slate-200'
                    }`}
                  >
                    {useCase.priority} Priority
                  </span>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">{useCase.description}</p>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 pt-0.5">
                  <span>
                    <strong className="text-slate-700 font-semibold">Audience:</strong> {useCase.whoCanUseIt}
                  </span>
                  <span className="text-slate-300 hidden sm:inline">·</span>
                  <span>
                    <strong className="text-slate-700 font-semibold">Data scope:</strong> {useCase.dataAccess}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap sm:flex-nowrap items-center justify-between lg:justify-end gap-3 shrink-0">
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border whitespace-nowrap ${
                    useCase.humanApprovalRequired
                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                      : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  }`}
                >
                  {useCase.humanApprovalRequired ? (
                    <ShieldCheck className="w-3.5 h-3.5 text-amber-600" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  )}
                  <span>
                    {useCase.humanApprovalRequired ? 'Human approval required' : 'Auto-approved draft'}
                  </span>
                </span>

                <button
                  type="button"
                  onClick={() =>
                    runPrompt(CAPABILITY_SAMPLE_PROMPTS[useCase.id] || useCase.title)
                  }
                  className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-[#EFF6FF] hover:text-[#174EA6] hover:border-[#BFDBFE] text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Play className="w-3 h-3" />
                  <span>Try Sample</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Restricted Data Vaults & Safe Operating Requirements */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section className="lg:col-span-6 bg-white rounded-xl border border-slate-200 p-5 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Lock className="w-4 h-4 text-rose-600" />
              <span>Restricted Data Vaults</span>
            </h2>
            <span className="text-[11px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-full">
              Blocked Without Clearance
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {RESTRICTED_VAULTS.map((vault) => (
              <div
                key={vault.id}
                className="p-3.5 rounded-xl bg-slate-50/70 border border-slate-200 space-y-1"
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                  <Lock className="w-3 h-3 text-slate-400 shrink-0" />
                  <span>{vault.label}</span>
                </div>
                <p className="text-[11px] text-slate-500 leading-relaxed">{vault.detail}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="lg:col-span-6 bg-white rounded-xl border border-slate-200 p-5 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#174EA6]" />
              <span>Safe Operating Requirements</span>
            </h2>
            <span className="text-[11px] font-semibold text-[#174EA6] bg-[#EFF6FF] border border-[#BFDBFE] px-2 py-0.5 rounded-full">
              Enforced
            </span>
          </div>
          <div className="space-y-2.5">
            {safetyControls.map((ctrl) => (
              <div
                key={ctrl.title}
                className="p-3 rounded-xl bg-slate-50/70 border border-slate-200 flex items-start gap-2.5"
              >
                <CheckCircle2 className="w-4 h-4 text-[#174EA6] shrink-0 mt-0.5" />
                <div>
                  <div className="text-xs font-semibold text-slate-900">{ctrl.title}</div>
                  <p className="text-[11px] text-slate-500 mt-0.5 leading-relaxed">{ctrl.body}</p>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};
