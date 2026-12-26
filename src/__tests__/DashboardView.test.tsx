import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DashboardView } from '../components/views/DashboardView';
import { AuthProvider } from '../context/AuthContext';

describe('DashboardView Component', () => {
  it('renders greeting header and live KPI strip without placeholder mock figures', async () => {
    render(
      <AuthProvider>
        <DashboardView
          onNavigate={vi.fn()}
          onOpenLeaveModal={vi.fn()}
          onOpenAddEmployee={vi.fn()}
        />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByText(/Good Morning|Good Afternoon|Good Evening/)).toBeInTheDocument();
    });

    await waitFor(() => {
      expect(screen.getByText('Total Employees')).toBeInTheDocument();
      expect(screen.getByText('Stage 2 HR Approvals')).toBeInTheDocument();
    });

    expect(screen.getByText('Today Attendance')).toBeInTheDocument();
    expect(screen.getByText('On Leave Today')).toBeInTheDocument();
    expect(screen.queryByText('Mia Anderson')).not.toBeInTheDocument();
    expect(screen.queryByText('Rest API Endpoint')).not.toBeInTheDocument();
  });

  it('renders live personal leave quota card and leave requests panel', async () => {
    render(
      <AuthProvider>
        <DashboardView
          onNavigate={vi.fn()}
          onOpenLeaveModal={vi.fn()}
          onOpenAddEmployee={vi.fn()}
        />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('leave-balance-card')).toBeInTheDocument();
    });
    expect(screen.getByText('Personal Leave Balance')).toBeInTheDocument();
  });

  it('routes Open Projects button to the projects module', async () => {
    const onNavigate = vi.fn();
    render(
      <AuthProvider>
        <DashboardView
          onNavigate={onNavigate}
          onOpenLeaveModal={vi.fn()}
          onOpenAddEmployee={vi.fn()}
        />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('projects-view-all')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('projects-view-all'));
    expect(onNavigate).toHaveBeenCalledWith('projects');
  });

  it('opens and closes Quick Actions modal via Escape', async () => {
    render(
      <AuthProvider>
        <DashboardView
          onNavigate={vi.fn()}
          onOpenLeaveModal={vi.fn()}
          onOpenAddEmployee={vi.fn()}
        />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('quick-actions-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('quick-actions-btn'));

    const modal = screen.getByTestId('quick-actions-modal');
    expect(modal).toBeInTheDocument();
    expect(screen.getByText('Citadel People Hub — Quick Actions')).toBeInTheDocument();

    fireEvent.keyDown(modal, { key: 'Escape' });
    expect(screen.queryByTestId('quick-actions-modal')).not.toBeInTheDocument();
  });

  it('supports interactive weekly attendance inspection, birthday Send Wish state, and Add Note modal', async () => {
    render(
      <AuthProvider>
        <DashboardView
          onNavigate={vi.fn()}
          onOpenLeaveModal={vi.fn()}
          onOpenAddEmployee={vi.fn()}
        />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('attendance-day-summary')).toBeInTheDocument();
    });

    // Default Today (Wed · 94%)
    expect(screen.getByTestId('attendance-day-summary')).toHaveTextContent(/Wed \(Today\)/i);
    expect(screen.getByTestId('attendance-day-summary')).toHaveTextContent(/94% punctual/i);

    // Click Fri (89%) -> below 90% target
    fireEvent.click(screen.getByRole('button', { name: /89%.*Fri/i }));
    expect(screen.getByTestId('attendance-day-summary')).toHaveTextContent(/89% punctual/i);
    expect(screen.getByTestId('attendance-day-summary')).toHaveTextContent(/-1% below 90% target/i);

    // Birthday Send Wish state transition
    const wishButtons = screen.getAllByRole('button', { name: /Send Wish/i });
    expect(wishButtons.length).toBeGreaterThanOrEqual(3);
    fireEvent.click(wishButtons[0]);
    expect(screen.getByRole('button', { name: /Wished/i })).toBeDisabled();

    // Add Note modal open & Escape close
    fireEvent.click(screen.getByTestId('add-note-btn'));
    const noteModal = screen.getByTestId('add-note-modal');
    expect(noteModal).toBeInTheDocument();
    fireEvent.keyDown(noteModal, { key: 'Escape' });
    expect(screen.queryByTestId('add-note-modal')).not.toBeInTheDocument();
  });
});
