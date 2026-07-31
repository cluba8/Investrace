"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Archive,
  BookOpen,
  CheckSquare2,
  ChevronLeft,
  ChevronRight,
  FilePlus2,
  KeyRound,
  Landmark,
  LayoutDashboard,
  Menu,
  Settings,
  ShieldCheck,
  WalletCards,
  X,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { api, apiUrl } from "../src/lib/api";

const navigation = [
  { label: "总览", href: "/", icon: LayoutDashboard },
  { label: "待行动", href: "/actions", icon: CheckSquare2 },
  { label: "资产管理", href: "/assets", icon: Landmark },
  { label: "投资组合", href: "/portfolio", icon: WalletCards },
  { label: "决策记录", href: "/decisions", icon: BookOpen },
  { label: "投资纪律", href: "/disciplines", icon: ShieldCheck },
];

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [exportConfirm, setExportConfirm] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const bootstrap = useQuery({
    queryKey: ["bootstrap"],
    queryFn: api.bootstrap,
    refetchInterval: 60_000,
  });
  const notifications = useQuery({
    queryKey: ["notifications"],
    queryFn: api.notifications,
    refetchInterval: 60_000,
  });
  const actionCount = bootstrap.data?.actionQueue.length || 0;
  const failedNotifications =
    notifications.data?.items.filter(
      (item) => item.deliveries[0]?.status === "failed",
    ).length || 0;
  const actionAttentionCount = actionCount + failedNotifications;
  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) setTimeout(() => menuButton.current?.focus(), 0);
  };
  const active = (href: string) =>
    href === "/"
      ? pathname === href
      : href === "/decisions"
        ? pathname === "/decisions" ||
          /^\/decisions\/(?!new(?:\/|$))/.test(pathname)
        : pathname.startsWith(href);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 820px)");
    const sync = () => setMobile(query.matches);
    sync();
    query.addEventListener("change", sync);
    setCollapsed(
      window.localStorage.getItem("journal-sidebar-collapsed") === "true",
    );
    return () => query.removeEventListener("change", sync);
  }, []);
  useEffect(() => {
    setOpen(false);
  }, [pathname]);
  useEffect(() => {
    if (!mobile || !open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    requestAnimationFrame(() => closeButton.current?.focus());
    return () => {
      document.body.style.overflow = previous;
    };
  }, [mobile, open]);
  useEffect(() => {
    if (!exportConfirm) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const closeOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setExportConfirm(false);
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [exportConfirm]);

  const handleDrawerKeys = (event: KeyboardEvent<HTMLElement>) => {
    if (!mobile || !open) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = [
      ...sidebar.current!.querySelectorAll<HTMLElement>(
        "a[href],button:not([disabled])",
      ),
    ];
    const first = focusable[0],
      last = focusable.at(-1);
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };
  const toggleCollapsed = () =>
    setCollapsed((value) => {
      const next = !value;
      window.localStorage.setItem("journal-sidebar-collapsed", String(next));
      return next;
    });

  return (
    <div className="app-frame">
      <header
        className="mobile-header"
        aria-hidden={mobile && open}
        inert={mobile && open}
      >
        <button
          ref={menuButton}
          aria-label="打开导航"
          aria-expanded={open}
          aria-controls="primary-navigation"
          onClick={() => setOpen(true)}
        >
          <Menu />
        </button>
        <Link href="/" className="mobile-brand">
          <Logo />
          投轨
        </Link>
      </header>
      {open && (
        <button
          aria-label="关闭导航遮罩"
          className="sidebar-scrim"
          onClick={() => close(true)}
        />
      )}
      <aside
        ref={sidebar}
        id="primary-navigation"
        className={`sidebar ${open ? "open" : ""} ${collapsed ? "collapsed" : ""}`}
        aria-label="主导航"
        aria-hidden={mobile && !open}
        inert={mobile && !open}
        onKeyDown={handleDrawerKeys}
      >
        <div className="workspace-row">
          <Link
            href="/"
            className="workspace"
            onClick={() => close()}
            title={collapsed ? "投轨" : undefined}
          >
            <Logo />
            <span>
              <b>投轨</b>
              <small>个人投资工作台</small>
            </span>
          </Link>
          <button
            ref={closeButton}
            className="mobile-close"
            aria-label="关闭导航"
            onClick={() => close(true)}
          >
            <X />
          </button>
        </div>
        <Link
          className={`sidebar-create ${pathname.startsWith("/decisions/new") ? "active" : ""}`}
          href="/decisions/new"
          onClick={() => close()}
          aria-current={
            pathname.startsWith("/decisions/new") ? "page" : undefined
          }
          title={collapsed ? "新建决策" : undefined}
        >
          <FilePlus2 />
          <span>新建决策</span>
        </Link>
        <nav className="sidebar-nav" aria-label="工作台">
          <p>工作台</p>
          {navigation.map((item) => (
            <Link
              href={item.href}
              onClick={() => close()}
              className={active(item.href) ? "active" : ""}
              aria-current={active(item.href) ? "page" : undefined}
              title={collapsed ? item.label : undefined}
              key={item.href}
            >
              <item.icon />
              <span>{item.label}</span>
              {item.href === "/actions" && actionAttentionCount > 0 && (
                <NavBadge
                  value={actionAttentionCount}
                  label={
                    failedNotifications
                      ? `${actionCount} 项待处理，${failedNotifications} 封通知邮件发送失败`
                      : `${actionCount} 项待处理`
                  }
                  danger={failedNotifications > 0}
                />
              )}
            </Link>
          ))}
        </nav>
        <div className="sidebar-footer">
          <Link
            href="/settings"
            onClick={() => close()}
            className={pathname.startsWith("/settings") ? "active" : ""}
            title={collapsed ? "设置" : undefined}
          >
            <Settings />
            <span>设置</span>
          </Link>
          <Link
            href="/agent-access"
            onClick={() => close()}
            className={pathname.startsWith("/agent-access") ? "active" : ""}
            title={collapsed ? "Agent 访问" : undefined}
          >
            <KeyRound />
            <span>Agent 访问</span>
          </Link>
          <a
            href={apiUrl("/api/export")}
            onClick={(event) => {
              event.preventDefault();
              close();
              setExportConfirm(true);
            }}
            title={collapsed ? "导出全部数据" : undefined}
          >
            <Archive />
            <span>导出全部数据</span>
          </a>
          <button
            className="sidebar-collapse"
            type="button"
            onClick={toggleCollapsed}
            aria-label={collapsed ? "展开侧边栏" : "收起侧边栏"}
          >
            {collapsed ? <ChevronRight /> : <ChevronLeft />}
            <span>{collapsed ? "展开侧边栏" : "收起侧边栏"}</span>
          </button>
        </div>
      </aside>
      <section
        className={`workspace-main ${collapsed ? "sidebar-collapsed" : ""}`}
        aria-hidden={mobile && open}
        inert={mobile && open}
      >
        {children}
      </section>
      {exportConfirm && (
        <div className="modal-backdrop" onClick={() => setExportConfirm(false)}>
          <section
            className="modal export-confirm-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="export-confirm-title"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              className="modal-close"
              aria-label="关闭导出确认"
              onClick={() => setExportConfirm(false)}
            >
              ×
            </button>
            <p className="eyebrow">DATA EXPORT</p>
            <h2 id="export-confirm-title">导出全部数据？</h2>
            <p>
              将下载一份包含组合快照、券商账户、持仓、决策、成交和复盘记录的
              JSON 文件。文件可能包含你的私人投资信息，请妥善保管。
            </p>
            <div className="actions">
              <button
                type="button"
                className="secondary"
                onClick={() => setExportConfirm(false)}
              >
                取消
              </button>
              <a
                className="primary"
                href={apiUrl("/api/export")}
                onClick={() => setExportConfirm(false)}
              >
                确认导出
              </a>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function Logo() {
  return (
    <span className="logo-mark" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}
function NavBadge({
  value,
  label,
  danger = false,
}: {
  value: number;
  label: string;
  danger?: boolean;
}) {
  return (
    <span
      className={`nav-badge ${danger ? "danger" : ""}`}
      aria-label={label}
      title={label}
    >
      {value > 99 ? "99+" : value}
    </span>
  );
}
