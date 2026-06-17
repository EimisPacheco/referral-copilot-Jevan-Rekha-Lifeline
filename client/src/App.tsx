import { createBrowserRouter, RouterProvider, NavLink, Outlet } from 'react-router';
import { useState, useEffect } from 'react';
import {
  Button,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  useIsMobile,
} from '@databricks/appkit-ui/react';
import { Menu } from 'lucide-react';
import { HomeSplit } from './pages/HomeSplit';
import { ReferralSearchPage } from './pages/ReferralSearchPage';
import { CostPage } from './pages/CostPage';
import { SavedPage } from './pages/SavedPage';

const navLinkClass = ({ isActive }: { isActive: boolean }) =>
  `px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
    isActive
      ? 'bg-white/20 text-white'
      : 'text-white/80 hover:bg-white/15 hover:text-white'
  }`;

const mobileNavLinkClass = ({ isActive }: { isActive: boolean }) =>
  `block px-3 py-2 rounded-md text-sm font-medium transition-colors ${
    isActive
      ? 'bg-primary text-primary-foreground'
      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
  }`;

type NavLinkClassFn = (props: { isActive: boolean }) => string;

function NavLinks({ className, linkClass, onClick }: { className?: string; linkClass: NavLinkClassFn; onClick?: () => void }) {
  return (
    <nav className={className}>
      <NavLink to="/" end className={linkClass} onClick={onClick}>
        Chat
      </NavLink>
      <NavLink to="/search" className={linkClass} onClick={onClick}>
        Search
      </NavLink>
      <NavLink to="/saved" className={linkClass} onClick={onClick}>
        Saved
      </NavLink>
      <NavLink to="/cost" className={linkClass} onClick={onClick}>
        Cost
      </NavLink>
    </nav>
  );
}

function Layout() {
  const isMobile = useIsMobile();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useEffect(() => {
    // Collapse the mobile drawer when the viewport grows to desktop.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!isMobile) setMobileNavOpen(false);
  }, [isMobile]);

  return (
    <div className="h-screen h-dvh bg-background flex flex-col overflow-hidden">
      <header
        className="border-b px-4 md:px-6 py-2.5 flex items-center gap-4 shrink-0 shadow-sm"
        style={{ background: 'linear-gradient(100deg, #b91c1c 0%, #dc2626 45%, #e11d48 100%)', borderColor: 'rgba(255,255,255,0.15)' }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="grid place-items-center h-8 w-8 rounded-xl bg-white/15 text-white text-lg shrink-0" aria-hidden>♥</span>
          <div className="leading-tight min-w-0">
            <h1 className="text-base md:text-lg font-bold text-white truncate">Jevan Rekha <span className="font-normal text-white/70">— Lifeline</span></h1>
            <p className="text-[11px] text-white/75 hidden sm:block -mt-0.5">Find the right care, with honest evidence</p>
          </div>
        </div>
        <NavLinks className="hidden md:flex gap-1 ml-2" linkClass={navLinkClass} />
        <div className="ml-auto md:hidden">
          <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
            <Button variant="ghost" size="icon" className="text-white hover:bg-white/15 hover:text-white" onClick={() => setMobileNavOpen(true)}>
              <Menu className="h-5 w-5" />
              <span className="sr-only">Open navigation</span>
            </Button>
            <SheetContent side="left">
              <SheetHeader>
                <SheetTitle>Navigation</SheetTitle>
              </SheetHeader>
              <NavLinks className="flex flex-col gap-1" linkClass={mobileNavLinkClass} onClick={() => setMobileNavOpen(false)} />
            </SheetContent>
          </Sheet>
        </div>
      </header>

      <main className="flex-1 min-h-0 p-4 md:p-6 flex flex-col overflow-y-auto">
        <Outlet />
      </main>
    </div>
  );
}

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <HomeSplit /> },
      { path: '/search', element: <ReferralSearchPage /> },
      { path: '/saved', element: <SavedPage /> },
      { path: '/cost', element: <CostPage /> },
    ],
  },
]);

export default function App() {
  return <RouterProvider router={router} />;
}
