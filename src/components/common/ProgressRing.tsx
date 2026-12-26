import React from 'react';

export interface ProgressRingProps {
  value: number; // e.g. 65 for 65%
  max?: number; // default 100
  label?: string; // custom centered label, default `${value}%`
  subtext?: string; // e.g. "24 of 24 days available"
  type?: 'semicircle' | 'circle';
  strokeColor?: string; // default Royal Blue #174EA6
  trackColor?: string; // default refined hairline slate #E2E8F0
  strokeWidth?: number; // default 9
  className?: string;
  dataTestId?: string;
}

/**
 * Horological Precision ProgressRing / Semicircular Gauge:
 * - Calibrated dial tick marks around the outer arc (0%, 25%, 50%, 75%, 100%)
 * - Crisp rounded progress arc with subtle endpoint marker dot
 * - Editorial serif percentage cleanly centered inside the arch
 * - Supporting ratio subtext rendered cleanly beneath the gauge so it never collides with the arc
 */
export const ProgressRing: React.FC<ProgressRingProps> = ({
  value,
  max = 100,
  label,
  subtext,
  type = 'semicircle',
  strokeColor = '#174EA6',
  trackColor = '#E2E8F0',
  strokeWidth = 9,
  className = '',
  dataTestId,
}) => {
  const percentage = Math.min(100, Math.max(0, (value / max) * 100));
  const displayLabel = label ?? `${Math.round(percentage)}%`;

  if (type === 'circle') {
    const size = 124;
    const radius = (size - strokeWidth) / 2;
    const circumference = 2 * Math.PI * radius;
    const strokeDashoffset = circumference - (percentage / 100) * circumference;

    return (
      <div
        data-testid={dataTestId || 'progress-ring-circle'}
        className={`relative inline-flex items-center justify-center ${className}`}
      >
        <svg width={size} height={size} className="transform -rotate-90">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={trackColor}
            strokeWidth={strokeWidth}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={strokeColor}
            strokeWidth={strokeWidth}
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffset}
            strokeLinecap="round"
            className="transition-all duration-700 ease-out"
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-xl font-editorial font-medium text-slate-900 tracking-tight tabular-nums">
            {displayLabel}
          </span>
          {subtext && (
            <span className="text-[11px] font-medium text-slate-500 mt-0.5">
              {subtext}
            </span>
          )}
        </div>
      </div>
    );
  }

  // Semicircle horological gauge
  // Center = (110, 102), Radius = 78, Arc length = PI * 78 ≈ 245.044
  const cx = 110;
  const cy = 102;
  const radius = 78;
  const arcLength = Math.PI * radius;
  const strokeDashoffset = arcLength - (percentage / 100) * arcLength;

  // Endpoint indicator dot on the arc (angle sweeps from PI to 0)
  const angleRad = Math.PI * (1 - percentage / 100);
  const dotX = cx + radius * Math.cos(angleRad);
  const dotY = cy - radius * Math.sin(angleRad);

  // Subtle calibrated outer dial ticks at 0%, 25%, 50%, 75%, 100%
  const tickAngles = [180, 135, 90, 45, 0];

  return (
    <div
      data-testid={dataTestId || 'progress-ring-semicircle'}
      className={`relative flex flex-col items-center justify-center w-full ${className}`}
    >
      <div className="w-full max-w-[236px] flex items-center justify-center">
        <svg
          viewBox="0 0 220 118"
          className="w-full h-auto overflow-visible"
          role="img"
          aria-label={`Progress: ${displayLabel}`}
        >
          {/* Outer subtle calibrated tick marks */}
          {tickAngles.map((deg) => {
            const rad = (deg * Math.PI) / 180;
            const rInner = radius + 11;
            const rOuter = radius + 15;
            const x1 = cx + rInner * Math.cos(rad);
            const y1 = cy - rInner * Math.sin(rad);
            const x2 = cx + rOuter * Math.cos(rad);
            const y2 = cy - rOuter * Math.sin(rad);
            return (
              <line
                key={deg}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke="#CBD5E1"
                strokeWidth="1.25"
                strokeLinecap="round"
              />
            );
          })}

          {/* Inner delicate hairline baseline */}
          <line
            x1="44"
            y1="102"
            x2="176"
            y2="102"
            stroke="#F1F5F9"
            strokeWidth="1"
          />

          {/* Background Track Arc */}
          <path
            d={`M ${cx - radius} ${cy} A ${radius} ${radius} 0 0 1 ${cx + radius} ${cy}`}
            fill="none"
            stroke={trackColor}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
          />

          {/* Active Progress Arc */}
          <path
            d={`M ${cx - radius} ${cy} A ${radius} ${radius} 0 0 1 ${cx + radius} ${cy}`}
            fill="none"
            stroke={strokeColor}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={arcLength}
            strokeDashoffset={strokeDashoffset}
            className="transition-all duration-700 ease-out"
          />

          {/* Crisp Endpoint Marker Dot */}
          {percentage > 0 && (
            <circle
              cx={dotX}
              cy={dotY}
              r={4.5}
              fill="#FFFFFF"
              stroke={strokeColor}
              strokeWidth="2.5"
              className="transition-all duration-700 ease-out"
            />
          )}

          {/* Editorial Serif Centered Percentage Value */}
          <text
            x={cx}
            y="84"
            textAnchor="middle"
            className="fill-slate-900 font-editorial tabular-nums"
            style={{ fontWeight: 500, fontSize: '34px', letterSpacing: '-0.02em' }}
          >
            {displayLabel}
          </text>
        </svg>
      </div>

      {/* Supporting Ratio Subtext — cleanly beneath the arc, zero collision */}
      {subtext && (
        <div className="mt-1 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-50 border border-slate-200/80 text-[11px] font-medium text-slate-600 tabular-nums">
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0"
            style={{ backgroundColor: strokeColor }}
            aria-hidden="true"
          />
          <span>{subtext}</span>
        </div>
      )}
    </div>
  );
};

export default ProgressRing;
