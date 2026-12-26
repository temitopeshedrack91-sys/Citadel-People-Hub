import React, { useMemo, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ShiftSchedulesPanel } from '../components/attendance/ShiftSchedulesPanel';
import { evaluateAttendancePunch } from '../domain/workbook';
import { HrmSettingRecord, ShiftRecord } from '../types';

function TestHarness({ initialShifts = [] }: { initialShifts?: ShiftRecord[] }) {
  const [shifts] = useState<ShiftRecord[]>(initialShifts);
  const [hrmSetting, setHrmSetting] = useState<HrmSettingRecord>({ checkin: '09:00', checkout: '17:00' });
  const [evalUnit, setEvalUnit] = useState('CGCC');
  const [evalClockIn, setEvalClockIn] = useState('09:08');
  const [evalClockOut, setEvalClockOut] = useState('16:05');
  const [evalSource, setEvalSource] = useState('Biometric_ZKTeco');
  const [evalEventDay, setEvalEventDay] = useState(false);
  const [evalEventStart, setEvalEventStart] = useState('10:00');
  const [evalEventEnd, setEvalEventEnd] = useState('18:00');

  const shiftEvaluation = useMemo(
    () =>
      evaluateAttendancePunch({
        entityName: evalUnit,
        departmentName: evalUnit,
        date: '2026-12-26',
        clockInTime: evalClockIn,
        clockOutTime: evalClockOut,
        verificationSource: evalSource,
        isEventDay: evalEventDay,
        eventShiftStart: evalEventStart,
        eventShiftEnd: evalEventEnd,
      }),
    [evalUnit, evalClockIn, evalClockOut, evalSource, evalEventDay, evalEventStart, evalEventEnd]
  );

  return (
    <ShiftSchedulesPanel
      shifts={shifts}
      hrmSetting={hrmSetting}
      setHrmSetting={setHrmSetting}
      isHrOrAdmin={true}
      onSaveDefaultSetting={vi.fn().mockResolvedValue(undefined)}
      onOpenAddShift={vi.fn()}
      onOpenEditShift={vi.fn()}
      onDeleteShift={vi.fn().mockResolvedValue(undefined)}
      evalUnit={evalUnit}
      setEvalUnit={setEvalUnit}
      evalClockIn={evalClockIn}
      setEvalClockIn={setEvalClockIn}
      evalClockOut={evalClockOut}
      setEvalClockOut={setEvalClockOut}
      evalSource={evalSource}
      setEvalSource={setEvalSource}
      evalEventDay={evalEventDay}
      setEvalEventDay={setEvalEventDay}
      evalEventStart={evalEventStart}
      setEvalEventStart={setEvalEventStart}
      evalEventEnd={evalEventEnd}
      setEvalEventEnd={setEvalEventEnd}
      shiftEvaluation={shiftEvaluation}
    />
  );
}

describe('ShiftSchedulesPanel (redesigned Attendance Shift Schedules & Policies)', () => {
  it('renders all 5 institutional schedules without internal workbook jargon and displays composed empty state', () => {
    render(<TestHarness />);

    expect(screen.getByText('Entity & Unit Operating Schedules')).toBeInTheDocument();
    expect(screen.getByText('Citadel Global Community Church (CGCC)')).toBeInTheDocument();
    expect(screen.getByText('Facilities & Maintenance Management')).toBeInTheDocument();
    expect(screen.getByText('No custom shifts configured')).toBeInTheDocument();

    // Ensure internal spreadsheet jargon was removed
    expect(screen.queryByText(/Workbook Sheet 7/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Workbook Sheet 8/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Sheet 7 Mandate/i)).not.toBeInTheDocument();
  });

  it('syncs the live simulator when clicking an entity schedule row and evaluates presets + biometric toggles', () => {
    render(<TestHarness />);

    // Click Facilities row -> loads 07:00 - 16:00 into simulator
    fireEvent.click(screen.getByText('Facilities & Maintenance Management'));
    const unitSelect = screen.getByTestId('eval-unit-select') as HTMLSelectElement;
    expect(unitSelect.value).toBe('Facilities');
    expect(screen.getByTestId('attendance-eval-result')).toHaveTextContent('07:00 – 16:00');
    expect(screen.getByTestId('attendance-eval-result')).toHaveTextContent('07:10');

    // Click Late punch preset -> verdict updates to Late (07:24 on 07:00 shift = 24m late)
    fireEvent.click(screen.getByRole('button', { name: 'Late punch' }));
    expect(screen.getByTestId('attendance-eval-result')).toHaveTextContent('Late');
    expect(screen.getByTestId('attendance-eval-result')).toHaveTextContent('24m late');

    // Toggle Web Check-In -> flags biometric policy warning
    fireEvent.click(screen.getByRole('button', { name: /Web Check-In/i }));
    expect(screen.getByTestId('attendance-eval-result')).toHaveTextContent('Biometric Policy Warning');

    // Toggle back to Biometric -> compliant
    fireEvent.click(screen.getByRole('button', { name: 'Biometric' }));
    expect(screen.getByTestId('attendance-eval-result')).toHaveTextContent('Biometric Verified');
  });

  it('supports CSOG event-day override in the simulator', () => {
    render(<TestHarness />);

    fireEvent.click(screen.getByText('Citadel School of Government (CSOG)'));
    const toggle = screen.getByTestId('eval-csog-event-toggle');
    fireEvent.click(toggle);

    expect(screen.getByTestId('attendance-eval-result')).toHaveTextContent('10:00 – 18:00');
    expect(screen.getByTestId('attendance-eval-result')).toHaveTextContent('10:10');
  });
});
