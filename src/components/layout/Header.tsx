import React, { useState, useEffect, useRef } from 'react';
import {
  Bell,
  Building2,
  ChevronDown,
  Search,
  Menu,
  MessageSquare,
  Command,
  ChevronsRight,
  Plus,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useRealtimeTable } from '../../hooks/useRealtimeTable';
import { useOrganizationCatalog } from '../../hooks/useOrganizationCatalog';
import { notificationRepository } from '../../services';
import { SystemNotification } from '../../types';
import { entitiesMatch, findMatchingEntity } from '../../utils/orgMatcher';
import { PWAInstallButton } from '../pwa/PWAInstallButton';
import { ProfileEditModal } from '../profile/ProfileEditModal';
import { GlobalSearchModal } from '../common/GlobalSearchModal';
import { NavModule } from './Sidebar';
import { canAccessModule } from '../../utils/rbac';
import { resolveNotificationTargetModule } from '../../utils/hrisAuditHelpers';

interface HeaderProps {
  onToggleSidebar?: () => void;
  isSidebarCollapsed?: boolean;
  onToggleCollapse?: () => void;
  activeModuleTitle: string;
  activeModuleId: NavModule;
  onNavigate: (module: NavModule) => void;
  onOpenNewTask?: () => void;
  onOpenLoginModal?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  onToggleSidebar,
  isSidebarCollapsed = false,
  onToggleCollapse,
  activeModuleTitle,
  activeModuleId,
  onNavigate,
  onOpenNewTask,
  onOpenLoginModal,
}) => {
  const {
    currentUser,
    currentRole,
    currentPersona,
    selectedEntityFilter,
    setSelectedEntityFilter,
    logout,
  } = useAuth();

  const [isEntityMenuOpen, setIsEntityMenuOpen] = useState(false);
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isProfileMenuOpen, setIsProfileMenuOpen] = useState(false);
  const [isGlobalSearchOpen, setIsGlobalSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [notifications, setNotifications] = useState<SystemNotification[]>([]);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const rightActionsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (rightActionsRef.current && !rightActionsRef.current.contains(event.target as Node)) {
        setIsEntityMenuOpen(false);
        setIsNotificationsOpen(false);
        setIsProfileMenuOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsEntityMenuOpen(false);
        setIsNotificationsOpen(false);
        setIsProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleEscape);
    };
  }, []);

  const loadNotifications = React.useCallback(async () => {
    try {
      const items = await notificationRepository.getAll();
      setNotifications(items);
    } catch {
      setNotifications([]);
    }
  }, []);

  const notifReloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleNotificationReload = React.useCallback(() => {
    if (notifReloadTimerRef.current) {
      clearTimeout(notifReloadTimerRef.current);
    }
    notifReloadTimerRef.current = setTimeout(() => {
      notifReloadTimerRef.current = null;
      void loadNotifications();
    }, 200);
  }, [loadNotifications]);

  useEffect(() => {
    void loadNotifications();
    return () => {
      if (notifReloadTimerRef.current) {
        clearTimeout(notifReloadTimerRef.current);
        notifReloadTimerRef.current = null;
      }
    };
  }, [loadNotifications, currentUser.id]);

  useRealtimeTable('notifications', () => {
    scheduleNotificationReload();
  });

  useRealtimeTable('leave_requests', () => {
    scheduleNotificationReload();
  });

  const unreadCount = notifications.filter((n) => !n.isRead).length;

  const {
    entities: liveEntities,
    loading: entitiesLoading,
    error: entitiesError,
    reload: reloadEntities,
  } = useOrganizationCatalog();

  const entityOptions = [
    { id: 'all', name: 'All Citadel Entities', shortCode: 'All Entities' },
    ...liveEntities.map((ent) => ({
      id: String(ent.id),
      name: ent.name,
      shortCode: ent.shortCode || String(ent.id),
    })),
  ];

  const matchedSelectedEntity =
    selectedEntityFilter === 'all'
      ? null
      : findMatchingEntity(liveEntities, selectedEntityFilter);

  const currentEntityName =
    selectedEntityFilter === 'all'
      ? 'All Citadel Entities'
      : matchedSelectedEntity?.name || (entitiesLoading ? 'Loading entities...' : 'All Citadel Entities');

  // Shortcut: Cmd+K or Ctrl+K opens the global command search modal
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsGlobalSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setIsGlobalSearchOpen(true);
  };

  return (
    <>
      <header
        id="citadel-hub-header"
        data-testid="citadel-header"
        className="w-full bg-white/95 backdrop-blur-sm border-b border-slate-200/80 sticky top-0 z-40"
      >
        <div className="w-full px-3.5 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-3 sm:gap-6">
          {/* Left: Mobile Toggle & Brand Logo */}
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onToggleSidebar}
              className="lg:hidden p-2 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#174EA6]/30"
              title="Toggle Navigation Menu"
              aria-label="Toggle Navigation Menu"
            >
              <Menu className="w-5 h-5" />
            </button>

            {/* Brand Logo & Name */}
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className="cursor-pointer hover:opacity-90 transition flex items-center gap-2.5 shrink-0 text-left rounded-lg py-1 pr-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#174EA6]/30"
              title="Citadel People Hub Dashboard"
              aria-label="Go to Citadel People Hub Dashboard"
            >
              <img
                src="/citadel-logo.png"
                alt="The Citadel Global Community Church"
                className="h-7 w-7 object-contain rounded"
              />
              <div className="hidden min-[420px]:flex flex-col">
                <span className="font-display text-[13px] font-bold text-slate-900 tracking-tight leading-none">
                  Citadel
                </span>
                <span className="text-[10px] text-slate-500 font-medium tracking-wide mt-0.5">
                  People Hub
                </span>
              </div>
            </button>
          </div>

          {/* Center: Global Search Bar (opens Cmd+K Command Palette) */}
          <form
            onSubmit={handleSearchSubmit}
            className="relative flex-1 max-w-md hidden sm:block mx-auto"
          >
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              data-testid="header-search-input"
              aria-label="Search modules, employees, or project tasks (Cmd+K)"
              placeholder="Search modules, employees, or project tasks..."
              value={searchQuery}
              onFocus={() => setIsGlobalSearchOpen(true)}
              onClick={() => setIsGlobalSearchOpen(true)}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setIsGlobalSearchOpen(true);
              }}
              className="w-full pl-9 pr-14 py-2 bg-[#F5F7FA] hover:bg-slate-100/70 border border-[#E5E7EB] rounded-lg text-xs text-[#111827] font-medium placeholder:text-[#64748B] focus:outline-none focus:border-[#174EA6] focus:bg-white focus:ring-2 focus:ring-[#174EA6]/15 transition cursor-pointer"
            />
            <button
              type="button"
              onClick={() => setIsGlobalSearchOpen(true)}
              aria-label="Open global search (Cmd+K)"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5 text-[10px] font-mono font-semibold text-slate-500 bg-white border border-slate-200/90 px-1.5 py-0.5 rounded cursor-pointer hover:border-slate-300"
            >
              <Command className="w-2.5 h-2.5" />
              <span>K</span>
            </button>
          </form>

          {/* Right Group: Mobile Search + Entity Selector + Action Icons + Profile Pill */}
          <div ref={rightActionsRef} className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setIsGlobalSearchOpen(true)}
              data-testid="header-mobile-search-btn"
              aria-label="Open global search"
              title="Search (Cmd+K)"
              className="sm:hidden w-9 h-9 rounded-lg border border-slate-200/90 bg-white hover:bg-slate-50 text-slate-600 flex items-center justify-center transition cursor-pointer"
            >
              <Search className="w-4 h-4 text-slate-600" />
            </button>
            {/* Entity Selector Filter */}
            <div className="hidden md:flex items-center relative">
              <button
                id="btn-entity-scope-filter"
                type="button"
                aria-expanded={isEntityMenuOpen}
                aria-haspopup="menu"
                onClick={() => {
                  setIsEntityMenuOpen(!isEntityMenuOpen);
                  setIsNotificationsOpen(false);
                  setIsProfileMenuOpen(false);
                }}
                className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200/90 hover:border-slate-300 text-xs text-slate-700 font-medium transition cursor-pointer whitespace-nowrap"
              >
                <Building2 className="w-3.5 h-3.5 text-[#174EA6] shrink-0" />
                <span className="truncate max-w-[140px] text-xs font-semibold">{currentEntityName}</span>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              </button>

              {isEntityMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-full mt-2 w-72 rounded-2xl bg-white shadow-xl border border-[#E5E7EB] py-1.5 z-50 animate-fade-in"
                >
                  <div className="px-3.5 py-2 border-b border-slate-100 flex items-center justify-between text-[10px] font-bold text-[#64748B] uppercase tracking-wider">
                    <span>Select Citadel Entity Scope</span>
                    {entitiesLoading && <span className="text-[#174EA6] normal-case">Loading...</span>}
                  </div>
                  {entitiesError && (
                    <div className="px-3.5 py-2.5 bg-[#F5F7FA] border-b border-[#E5E7EB] text-[11px] text-[#111827] flex items-center justify-between gap-2">
                      <span className="truncate">{entitiesError}</span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void reloadEntities();
                        }}
                        className="font-bold underline shrink-0 cursor-pointer"
                      >
                        Retry
                      </button>
                    </div>
                  )}
                  {entityOptions.map((ent) => {
                    const isSelected =
                      ent.id === 'all'
                        ? selectedEntityFilter === 'all'
                        : entitiesMatch(selectedEntityFilter, ent.id);
                    return (
                      <button
                        type="button"
                        role="menuitem"
                        key={ent.id}
                        onClick={() => {
                          setSelectedEntityFilter(ent.id);
                          setIsEntityMenuOpen(false);
                        }}
                        className={`w-full text-left px-3.5 py-2 text-xs flex items-center justify-between hover:bg-[#F5F7FA] transition cursor-pointer ${
                          isSelected
                            ? 'bg-[#EFF6FF] font-bold text-[#174EA6]'
                            : 'text-[#111827] font-medium'
                        }`}
                      >
                        <div className="flex flex-col">
                          <span className="font-bold">{ent.name}</span>
                          <span className="text-[10px] text-[#64748B]">{ent.shortCode}</span>
                        </div>
                        {isSelected && (
                          <span className="w-2 h-2 rounded-full bg-[#174EA6]" />
                        )}
                      </button>
                    );
                  })}
                  {!entitiesLoading && !entitiesError && liveEntities.length === 0 && (
                    <div className="px-3.5 py-2 text-[11px] text-slate-500">
                      No organizational entities registered yet.
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* PWA Install Button */}
            <PWAInstallButton />

            {/* Notification Bell */}
            <div className="relative">
              <button
                type="button"
                id="btn-header-notifications"
                data-testid="header-notifications-btn"
                aria-expanded={isNotificationsOpen}
                aria-haspopup="menu"
                onClick={() => {
                  setIsNotificationsOpen(!isNotificationsOpen);
                  setIsEntityMenuOpen(false);
                  setIsProfileMenuOpen(false);
                }}
                className="w-9 h-9 rounded-lg border border-slate-200/90 bg-white hover:bg-slate-50 text-slate-600 flex items-center justify-center relative transition cursor-pointer"
                title="Notifications"
                aria-label={`View notifications (${unreadCount} unread)`}
              >
                <Bell className="w-4 h-4 text-slate-600" />
                {unreadCount > 0 && (
                  <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-[#174EA6] ring-2 ring-white" />
                )}
              </button>

              {isNotificationsOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-full mt-2 w-[calc(100vw-1.5rem)] max-w-xs sm:w-80 rounded-xl bg-white shadow-xl border border-slate-200 overflow-hidden z-50 animate-fade-in"
                  onClick={() => setIsNotificationsOpen(false)}
                >
                  <div className="px-4 py-3 bg-slate-50/80 border-b border-slate-100 flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-900">Notifications</span>
                    <span className="text-[11px] font-semibold text-[#174EA6] tabular-nums">
                      {unreadCount} unread
                    </span>
                  </div>
                  <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto custom-scrollbar">
                    {notifications.length > 0 ? (
                      notifications.slice(0, 6).map((n) => (
                        <button
                          type="button"
                          key={n.id}
                          onClick={async () => {
                            if (!n.isRead) {
                              await notificationRepository.markAsRead(n.id).catch(() => undefined);
                              void loadNotifications();
                            }
                            onNavigate(
                              resolveNotificationTargetModule(
                                currentUser,
                                `${n.category || ''} ${n.type || ''} ${n.title || ''}`
                              )
                            );
                          }}
                          className={`w-full text-left p-3.5 text-xs hover:bg-[#F5F7FA] cursor-pointer transition block ${
                            !n.isRead ? 'bg-[#EFF6FF]/60' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900">{n.title}</span>
                            <span className="text-[10px] text-slate-500 shrink-0 tabular-nums">{n.timestamp}</span>
                          </div>
                          <p className="text-xs text-slate-600 mt-0.5 line-clamp-2">{n.message}</p>
                        </button>
                      ))
                    ) : (
                      <div className="p-5 text-xs text-slate-500 text-center">
                        No notifications right now.
                      </div>
                    )}
                  </div>
                  <div className="p-2.5 bg-slate-50/80 border-t border-slate-100 text-center">
                    <button
                      type="button"
                      onClick={() => onNavigate('notifications')}
                      className="text-xs text-[#174EA6] hover:text-[#0B1F3A] hover:underline font-semibold cursor-pointer"
                    >
                      View all notifications
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Team Notes Button */}
            <button
              type="button"
              onClick={() => onNavigate('team-notes')}
              className="w-9 h-9 rounded-lg border border-slate-200/90 bg-white hover:bg-slate-50 text-slate-600 hidden sm:flex items-center justify-center transition cursor-pointer"
              title="Team Notes & Discussions"
              aria-label="Team Notes"
            >
              <MessageSquare className="w-4 h-4 text-slate-600" />
            </button>

            {/* User Profile Trigger */}
            <div className="relative">
              <button
                type="button"
                data-testid="header-user-profile-pill"
                aria-expanded={isProfileMenuOpen}
                aria-haspopup="menu"
                aria-label="Account Options"
                onClick={() => {
                  setIsProfileMenuOpen(!isProfileMenuOpen);
                  setIsEntityMenuOpen(false);
                  setIsNotificationsOpen(false);
                }}
                className="flex items-center gap-2 sm:gap-2.5 px-2 py-1 sm:px-2.5 sm:py-1.5 rounded-lg border border-slate-200/90 hover:bg-slate-50 cursor-pointer transition select-none bg-white"
                title="Account Options"
              >
                <div className="shrink-0">
                  {currentUser.avatarUrl ? (
                    <img
                      src={currentUser.avatarUrl}
                      alt={currentUser.name}
                      className="w-7 h-7 rounded-full object-cover"
                    />
                  ) : (
                    <div className="w-7 h-7 rounded-full bg-[#0B1F3A] text-white font-semibold flex items-center justify-center text-[11px]">
                      {currentUser.name
                        .split(' ')
                        .map((n) => n[0])
                        .slice(0, 2)
                        .join('')}
                    </div>
                  )}
                </div>
                <div className="hidden sm:block text-left">
                  <div className="text-xs font-semibold text-slate-900 leading-tight flex items-center gap-1">
                    <span className="truncate max-w-[130px]">{currentUser.name}</span>
                    <ChevronDown className="w-3 h-3 text-slate-400 shrink-0" />
                  </div>
                  <div className="text-[10px] text-slate-500 font-medium truncate max-w-[130px]">
                    {currentUser.jobTitle || currentPersona.badgeLabel || 'Staff Member'}
                  </div>
                </div>
              </button>

              {/* Account Dropdown Menu */}
              {isProfileMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-full mt-2 w-[calc(100vw-1.5rem)] max-w-[16rem] sm:w-64 bg-white rounded-xl shadow-xl border border-slate-200 p-1.5 z-50 animate-fade-in"
                  onClick={() => setIsProfileMenuOpen(false)}
                >
                  <div className="p-3 border-b border-slate-100 mb-1">
                    <p className="text-xs font-semibold text-slate-900 leading-none">{currentUser.name}</p>
                    <p className="text-[11px] text-slate-500 mt-1 truncate font-mono">{currentUser.email}</p>
                    <p className="mt-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#174EA6]">
                      {currentPersona.badgeLabel}
                    </p>
                  </div>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => setIsProfileOpen(true)}
                    className="w-full text-left px-3 py-2 text-xs font-medium text-slate-700 hover:bg-[#F5F7FA] rounded-lg transition flex items-center gap-2 cursor-pointer"
                  >
                    <span>
                      {currentRole === 'VIEWER' ? 'View Profile Details' : 'Edit Profile Details'}
                    </span>
                  </button>

                  <div className="my-1 border-t border-slate-100" />

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => logout()}
                    className="w-full text-left px-3 py-2 text-xs font-semibold text-[#111827] hover:bg-[#F5F7FA] rounded-lg transition cursor-pointer"
                  >
                    <span>Sign Out</span>
                  </button>
                </div>
              )}
            </div>

            {/* Secondary Header Utility Action: New Task */}
            {canAccessModule(currentUser, 'projects') && currentRole !== 'VIEWER' && (
              <button
                type="button"
                onClick={() => {
                  if (onOpenNewTask) {
                    onOpenNewTask();
                  } else {
                    onNavigate('projects');
                    setTimeout(() => {
                      window.dispatchEvent(new CustomEvent('trellis-open-new-task'));
                    }, 50);
                  }
                }}
                data-testid="header-new-task-btn"
                className="px-3 py-1.5 sm:px-3.5 sm:py-2 rounded-lg bg-[#174EA6] hover:bg-[#0B1F3A] text-white text-xs font-semibold flex items-center gap-1.5 transition active:scale-[0.98] cursor-pointer shrink-0 whitespace-nowrap min-h-[36px]"
                title="Create New Task"
              >
                <Plus className="w-3.5 h-3.5 text-white stroke-[2.25] shrink-0" />
                <span className="hidden sm:inline">New task</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Profile Edit Modal */}
      <ProfileEditModal
        isOpen={isProfileOpen}
        onClose={() => setIsProfileOpen(false)}
      />

      {/* Global Command Search Modal (Cmd+K) */}
      <GlobalSearchModal
        isOpen={isGlobalSearchOpen}
        initialQuery={searchQuery}
        onClose={() => {
          setIsGlobalSearchOpen(false);
          setSearchQuery('');
        }}
        onNavigate={onNavigate}
      />
    </>
  );
};

export default Header;
