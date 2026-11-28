import React, { useState, useEffect, useCallback } from 'react';
import { History, Search, AlertTriangle, Loader2 } from 'lucide-react';
import { AuditLogEntry } from '../../types';
import { auditRepository } from '../../services';
import { Badge } from '../common/Badge';

const AUDIT_PAGE_SIZE = 50;

export const AuditLogsView: React.FC = () => {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [search, setSearch] = useState('');
  const [moduleFilter, setModuleFilter] = useState('All');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<number | null>(null);

  const loadLogs = useCallback(async (cursor: number | null = null, append = false) => {
    if (append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const moduleParam = moduleFilter !== 'All' ? moduleFilter : undefined;
      if (auditRepository.getLogsPage) {
        const page = await auditRepository.getLogsPage({
          module: moduleParam,
          limit: AUDIT_PAGE_SIZE,
          cursor,
        });
        setLogs((prev) => {
          if (!append) return page.data;
          const existingIds = new Set(prev.map((item) => String(item.id)));
          const additions = page.data.filter((item) => !existingIds.has(String(item.id)));
          return [...prev, ...additions];
        });
        setHasMore(page.hasMore);
        setNextCursor(page.nextCursor);
      } else {
        const list = await auditRepository.getLogs({ module: moduleParam });
        setLogs(list);
        setHasMore(false);
        setNextCursor(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load audit logs.');
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [moduleFilter]);

  useEffect(() => {
    void loadLogs(null, false);
  }, [loadLogs]);

  const filteredLogs = logs.filter((log) => {
    if (moduleFilter !== 'All' && log.module !== moduleFilter) return false;
    if (search) {
      const q = search.toLowerCase();
      return (
        log.action.toLowerCase().includes(q) ||
        log.userName.toLowerCase().includes(q) ||
        log.recordAffectedTitle.toLowerCase().includes(q) ||
        log.module.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const getSeverityBadge = (sev: string) => {
    switch (sev) {
      case 'Critical':
        return <Badge variant="danger">Critical</Badge>;
      case 'Warning':
        return <Badge variant="warning">Warning</Badge>;
      default:
        return <Badge variant="neutral">Info</Badge>;
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-slate-900 tracking-tight flex items-center gap-2">
          <History className="w-5 h-5 text-[#174EA6]" />
          <span>Audit Trail</span>
        </h2>
        <p className="text-xs text-slate-500 font-medium mt-0.5">
          Event logs for compliance, leave approvals, and administrative actions.
        </p>
      </div>

      {/* Filter Toolbar */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
        <div className="relative flex-1 min-w-[240px]">
          <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
          <input
            type="text"
            placeholder="Search action, actor, affected employee, or module..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 text-xs rounded-xl border border-slate-200 focus:outline-none focus:border-[#174EA6] text-slate-900 font-medium"
          />
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0 custom-scrollbar">
          {[
            'All',
            'Employee Management',
            'Leave Management',
            'Organization Settings',
            'Talent & Onboarding',
            'Documents & Policies',
          ].map((mod) => (
            <button
              key={mod}
              onClick={() => setModuleFilter(mod)}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition whitespace-nowrap cursor-pointer ${
                moduleFilter === mod
                  ? 'bg-[#174EA6] text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              {mod === 'Employee Management' ? 'Employees' : mod}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="bg-rose-50 border border-rose-200 text-rose-800 px-4 py-3 rounded-xl text-xs flex items-center justify-between gap-3">
          <span className="flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
            {error}
          </span>
          <button
            type="button"
            onClick={() => void loadLogs(null, false)}
            className="px-3 py-1 rounded-lg bg-white border border-rose-200 text-rose-700 font-semibold hover:bg-rose-100 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Logs Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="overflow-x-auto custom-scrollbar">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold uppercase tracking-wider text-[10px]">
              <tr>
                <th className="py-3 px-4 whitespace-nowrap">Timestamp</th>
                <th className="py-3 px-4 whitespace-nowrap">Actor</th>
                <th className="py-3 px-4 whitespace-nowrap">Module</th>
                <th className="py-3 px-4 whitespace-nowrap">Action & Affected Item</th>
                <th className="py-3 px-4 whitespace-nowrap">Audit Delta</th>
                <th className="py-3 px-4 text-right whitespace-nowrap">Severity</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-500">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin text-[#174EA6]" />
                      Loading audit trail...
                    </span>
                  </td>
                </tr>
              ) : filteredLogs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-500 font-medium">
                    No audit log entries match the current filter.
                  </td>
                </tr>
              ) : (
                filteredLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/70 transition">
                    <td className="py-3 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {log.timestamp}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <p className="font-bold text-slate-900">{log.userName}</p>
                      <span className="text-[10px] text-slate-400 font-mono">{log.userRole}</span>
                    </td>
                    <td className="py-3 px-4 font-semibold text-slate-700 whitespace-nowrap">{log.module}</td>
                    <td className="py-3 px-4 max-w-xs">
                      <p className="font-bold text-slate-900 truncate">{log.action}</p>
                      <p className="text-[11px] text-slate-500 truncate">{log.recordAffectedTitle}</p>
                    </td>
                    <td className="py-3 px-4 text-[11px] font-mono text-slate-600 max-w-xs">
                      <div className="truncate">
                        <span className="text-slate-400">Old:</span> {log.previousValue || '—'}
                      </div>
                      <div className="truncate">
                        <span className="text-[#174EA6] font-semibold">New:</span>{' '}
                        {log.newValue || '—'}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">{getSeverityBadge(log.severity)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {hasMore && nextCursor !== null && (
          <div className="border-t border-slate-200 bg-slate-50/70 px-4 py-3 flex items-center justify-between">
            <span className="text-[11px] text-slate-500 font-medium">
              Showing {logs.length} loaded audit events
            </span>
            <button
              type="button"
              disabled={loadingMore}
              onClick={() => void loadLogs(nextCursor, true)}
              data-testid="audit-load-more-btn"
              className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-white border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
            >
              {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {loadingMore ? 'Loading...' : 'Load Older Logs'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
