import {
  Outlet,
  createRootRoute,
  useRouterState,
} from "@tanstack/react-router";
import { Toaster } from "@/components/ui/sonner";
import {
  SidebarProvider,
  SidebarInset,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/AppSidebar";
import { ClassEndWatcher } from "@/components/ClassEndWatcher";
import { ImpersonationBanner } from "@/components/ImpersonationBanner";
import { SessionProvider } from "@/lib/session-context";
import { ThemeProvider } from "~/components/theme-provider";

export const Route = createRootRoute({
  component: RootComponent,
});

// Auth pages render without the sidebar.
const BARE_ROUTES = new Set(["/login", "/set-password"]);

function RootComponent() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const bare = BARE_ROUTES.has(pathname);

  if (bare) {
    return (
      <>
        <Outlet />
        <Toaster />
      </>
    );
  }

  return (
    <SessionProvider>
      <ThemeProvider defaultTheme="system" storageKey="vite-ui-theme">
        <ClassEndWatcher />
        <SidebarProvider>
          <AppSidebar />
          <SidebarInset className="h-svh overflow-hidden">
            <SidebarTrigger className="bg-secondary rounded-l-none" />
            <ImpersonationBanner />
            <Outlet />
          </SidebarInset>
          <Toaster />
        </SidebarProvider>
      </ThemeProvider>
    </SessionProvider>
  );
}
