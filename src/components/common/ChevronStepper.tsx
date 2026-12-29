import React from 'react';
import { Check } from 'lucide-react';

export interface StepItem {
  id: string | number;
  title: string;
  subtitle?: string;
  badge?: number | string;
  testId?: string;
  isCompleted?: boolean;
}

export interface ChevronStepperProps {
  steps: StepItem[];
  currentStep: number; // 1-based index
  onStepClick?: (stepIndex: number) => void;
  variant?: 'compact' | 'detailed' | 'numbered' | 'breadcrumb' | 'tabs';
  asTabList?: boolean;
  ariaLabel?: string;
  className?: string;
}

export const ChevronStepper: React.FC<ChevronStepperProps> = ({
  steps,
  currentStep,
  onStepClick,
  variant = 'numbered',
  asTabList = false,
  ariaLabel,
  className = '',
}) => {
  const isBreadcrumb = variant === 'breadcrumb';
  const isTabs = variant === 'tabs';

  if (isBreadcrumb || isTabs) {
    return (
      <nav
        aria-label={ariaLabel || (isTabs ? 'Section Stepper' : 'Breadcrumb Stepper')}
        className={`w-full overflow-x-auto no-scrollbar ${className}`}
      >
        <div
          role={isTabs && asTabList ? 'tablist' : undefined}
          className={`inline-flex items-stretch gap-1 min-w-max ${isTabs ? 'w-full' : ''}`}
        >
          {steps.map((step, index) => {
            const stepNumber = index + 1;
            const isActive = stepNumber === currentStep;
            const isCompleted = !isTabs && (stepNumber < currentStep || step.isCompleted);
            const isFirst = index === 0;
            const isLast = index === steps.length - 1;
            const isClickable = !!onStepClick;
            const notch = isTabs ? 12 : 10;

            let clipStyle: React.CSSProperties = {};
            if (isFirst && !isLast) {
              clipStyle = {
                clipPath: `polygon(0% 0%, calc(100% - ${notch}px) 0%, 100% 50%, calc(100% - ${notch}px) 100%, 0% 100%)`,
              };
            } else if (isLast && !isFirst) {
              clipStyle = {
                clipPath: `polygon(0% 0%, 100% 0%, 100% 100%, 0% 100%, ${notch}px 50%)`,
              };
            } else if (!isFirst && !isLast) {
              clipStyle = {
                clipPath: `polygon(0% 0%, calc(100% - ${notch}px) 0%, 100% 50%, calc(100% - ${notch}px) 100%, 0% 100%, ${notch}px 50%)`,
              };
            }

            const stepStyle = isTabs
              ? isActive
                ? 'bg-[#174EA6] text-white font-bold shadow-xs'
                : 'bg-white hover:bg-[#F1F5F9] text-[#1E293B] font-semibold'
              : isActive
                ? 'bg-[#0B1F3A] text-white font-semibold'
                : isCompleted
                  ? 'bg-[#E8EEF6] hover:bg-[#DCE6F5] text-[#1E293B] font-semibold'
                  : 'bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#475569] font-medium';

            return (
              <button
                key={step.id}
                type="button"
                role={isTabs && asTabList ? 'tab' : undefined}
                aria-selected={isTabs && asTabList ? isActive : undefined}
                aria-current={!(isTabs && asTabList) && isActive ? 'page' : undefined}
                data-testid={step.testId}
                disabled={!isClickable}
                onClick={() => onStepClick && onStepClick(stepNumber)}
                style={clipStyle}
                className={`${
                  isTabs
                    ? `flex-1 py-2.5 text-xs inline-flex items-center justify-center gap-1.5 ${
                        isFirst ? 'pl-4 pr-5 rounded-l-lg' : isLast ? 'pl-5 pr-4 rounded-r-lg' : 'pl-5 pr-5'
                      }`
                    : `py-1.5 text-[11px] inline-flex items-center gap-1.5 ${
                        isFirst ? 'pl-3 pr-4 rounded-l-md' : isLast ? 'pl-4 pr-3.5 rounded-r-md' : 'pl-4 pr-4'
                      }`
                } leading-tight tracking-tight transition-colors select-none whitespace-nowrap ${stepStyle} ${
                  isClickable ? 'cursor-pointer' : 'cursor-default'
                }`}
              >
                <span>{step.title}</span>
                {step.badge !== undefined && (
                  <span
                    className={`text-[11px] tabular-nums px-1.5 py-0.25 rounded-full font-bold ${
                      isActive
                        ? 'bg-white/20 text-white'
                        : 'bg-[#EFF6FF] text-[#174EA6]'
                    }`}
                  >
                    {step.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>
    );
  }

  return (
    <nav
      aria-label={ariaLabel || 'Progress Stepper'}
      className={`w-full overflow-x-auto no-scrollbar py-1 ${className}`}
    >
      <div className="flex items-stretch gap-1 min-w-[540px] sm:min-w-0">
        {steps.map((step, index) => {
          const stepNumber = index + 1;
          const isActive = stepNumber === currentStep;
          const isCompleted = stepNumber < currentStep || step.isCompleted;
          const isFirst = index === 0;
          const isLast = index === steps.length - 1;
          const isClickable = !!onStepClick && (isCompleted || isActive);

          // SVG chevron clip-path polygons
          // Arrow point extends 14px to the right; notch indents 14px on the left
          let clipStyle: React.CSSProperties = {};
          if (isFirst) {
            clipStyle = {
              clipPath: 'polygon(0% 0%, calc(100% - 14px) 0%, 100% 50%, calc(100% - 14px) 100%, 0% 100%)',
            };
          } else if (isLast) {
            clipStyle = {
              clipPath: 'polygon(0% 0%, 100% 0%, 100% 100%, 0% 100%, 14px 50%)',
            };
          } else {
            clipStyle = {
              clipPath: 'polygon(0% 0%, calc(100% - 14px) 0%, 100% 50%, calc(100% - 14px) 100%, 0% 100%, 14px 50%)',
            };
          }

          // Active vs Completed vs Inactive styling
          let stepBg = 'bg-slate-100 text-slate-500 hover:bg-slate-200/80';
          let circleBg = 'bg-slate-200 text-slate-600 border border-slate-300';
          let titleColor = 'text-slate-600';
          let subtitleColor = 'text-slate-400';

          if (isActive) {
            stepBg = 'bg-[#174EA6] text-white shadow-sm';
            circleBg = 'bg-white text-[#174EA6] font-black border border-white';
            titleColor = 'text-white font-black';
            subtitleColor = 'text-blue-100 font-semibold';
          } else if (isCompleted) {
            stepBg = 'bg-[#EFF6FF] hover:bg-blue-100/70 text-[#0B1F3A]';
            circleBg = 'bg-[#174EA6] text-white font-bold border border-[#174EA6]';
            titleColor = 'text-[#0B1F3A] font-bold';
            subtitleColor = 'text-slate-600';
          }

          return (
            <button
              key={step.id}
              type="button"
              disabled={!isClickable}
              onClick={() => onStepClick && onStepClick(stepNumber)}
              style={clipStyle}
              className={`flex-1 min-w-0 transition-all duration-200 select-none text-left relative ${stepBg} ${
                variant === 'detailed' ? 'py-3 px-4' : 'py-2 px-2.5'
              } ${isClickable ? 'cursor-pointer active:scale-[0.99]' : 'cursor-default'}`}
              title={`Step ${stepNumber}: ${step.title}`}
            >
              <div
                className={`flex items-center gap-1.5 ${
                  !isFirst ? 'pl-2.5' : ''
                } ${!isLast ? 'pr-2.5' : ''}`}
              >
                {/* Circled Number / Check Icon */}
                <div
                  className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] shrink-0 transition-colors ${circleBg}`}
                >
                  {isCompleted && !isActive ? (
                    <Check className="w-3 h-3 stroke-[3]" />
                  ) : (
                    <span>{stepNumber}</span>
                  )}
                </div>

                {/* Step Title & Optional Subtitle */}
                <div className="truncate min-w-0">
                  <div
                    className={`text-[11px] font-black truncate leading-tight ${titleColor}`}
                  >
                    {step.title}
                  </div>
                  {variant === 'detailed' && step.subtitle && (
                    <div
                      className={`text-[10px] font-medium truncate mt-0.5 ${subtitleColor}`}
                    >
                      {step.subtitle}
                    </div>
                  )}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </nav>
  );
};

