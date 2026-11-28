import { Suspense } from "react";
import { Outlet, useLocation } from "react-router-dom";
import TopBar from "./TopBar";
import Sidebar from "./Sidebar";
import Footer from "./Footer";
import ScrollToHash from "./ScrollToHash";
import OpenClawConsoleSession from "./OpenClawConsoleSession";
import RouteErrorBoundary from "../RouteErrorBoundary";
import PageMetadata from "./PageMetadata";
import { isOpenClawPath } from "./openClawNavigation";
import { routeBoundaryKey } from "../../characters/characterShowroomLogic";
import styles from "./MainLayout.module.css";

function getSidebarSection(pathname) {
  if (pathname.startsWith("/community")) return "community";
  if (isOpenClawPath(pathname)) return "openclaw";
  if (pathname.startsWith("/admin")) return "admin";
  if (pathname === "/product" || pathname.startsWith("/product/")) return "product";
  if (pathname.startsWith("/twinversedesk/")) return "desk";
  if (pathname === "/services") return "services";
  if (pathname === "/designs") return "designs";
  return null;
}

export default function MainLayout() {
  const location = useLocation();
  const sidebarSection = getSidebarSection(location.pathname);

  return (
    <div className={styles.layout}>
      <PageMetadata />
      <ScrollToHash />
      <TopBar />
      <div className={styles.body}>
        {sidebarSection && <Sidebar section={sidebarSection} />}
        <main className={`${styles.content} ${!sidebarSection ? styles.full : ""}`}>
          <OpenClawConsoleSession />
          <RouteErrorBoundary key={routeBoundaryKey(location.pathname)}>
            <Suspense fallback={<div style={{ display: "flex", justifyContent: "center", alignItems: "center", minHeight: "40vh", color: "var(--text-secondary)" }}>로딩 중...</div>}>
              <Outlet />
            </Suspense>
          </RouteErrorBoundary>
        </main>
      </div>
      <Footer />
    </div>
  );
}
