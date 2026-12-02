'use client';

import { useSession, signOut } from 'next-auth/react';
import { useRouter, usePathname } from 'next/navigation';
import { useEffect, useState, useRef } from 'react';
import Link from 'next/link';
import PresenceReporter from '@/components/staff/PresenceReporter';
import dynamic from 'next/dynamic';
import OfflineIndicator from '@/components/OfflineIndicator';
import NexoraCredit from '@/components/NexoraCredit';
import ServiceWorkerUpdatePrompt from '@/components/ServiceWorkerUpdatePrompt';
// Deferred: the bell's panel is sizeable and nothing depends on it for first
// paint, so it stays out of the critical dashboard bundle.
const NotificationBell = dynamic(() => import('@/components/NotificationBell'), { ssr: false });
const SyncStatusBadge = dynamic(() => import('@/components/SyncStatusBadge'), { ssr: false });
import { resolveAllowedModuleIds, MODULES, isFullAccessRole } from '@/lib/modules';
import ScrollMemory from '@/components/ScrollMemory';
import { getCachedData, setCachedData, removeCachedData } from '@/lib/offlineStore';

// Non-critical chrome — these are not needed for first paint, so we code-split
// them out of the layout bundle and mount them after the page is interactive.
// ssr:false keeps them out of the server payload entirely.
const AssistantWidget = dynamic(() => import('@/components/AssistantWidget'), { ssr: false });
const OrmGoLiveBanner = dynamic(() => import('@/components/OrmGoLiveBanner'), { ssr: false });
const OrmHourlyBroadcast = dynamic(() => import('@/components/OrmHourlyBroadcast'), { ssr: false });
const CarelineBar = dynamic(() => import('@/components/CarelineBar'), { ssr: false });
// The hospital EMR, one tap under the careline strip. Client-only because it
// reads this device's "last opened" and the online state.
const HospitalEmrBar = dynamic(() => import('@/components/HospitalEmrBar'), { ssr: false });
// Reports what a page actually took, for one load in ten. See PerfBeacon for
// why it is sampled, beaconed and anonymous.
const PerfBeacon = dynamic(() => import('@/components/PerfBeacon'), { ssr: false });

// Asks a surgeon once whether they are a consultant or a resident, then never
// again. Client-only: it renders nothing for everybody else.
const SurgeonGradePrompt = dynamic(() => import('@/components/SurgeonGradePrompt'), { ssr: false });

// Asks everybody, once, which of their own days they would like marked. Same
// shape as the grade prompt above and for the same reason: there is no record
// of this anywhere, so the only source is the person.
const CelebrationPrompt = dynamic(() => import('@/components/CelebrationPrompt'), { ssr: false });

// Availability for today's cases, for whoever is on a team today.
const TeamCheckInCard = dynamic(() => import('@/components/TeamCheckInCard'), { ssr: false });
// Asked on arrival, once, in front of the page — the card below is skipped
// by exactly the people whose answer the theatre needs at 07:40. Renders
// nothing unless this person is on a case today that they have not answered.
const ArrivalAvailabilityPrompt = dynamic(
  () => import('@/components/ArrivalAvailabilityPrompt'), { ssr: false },
);
import {
  LayoutDashboard,
  Package,
  Calendar,
  CalendarDays,
  Cake,
  PartyPopper,
  FileClock,
  ClipboardList,
  FileText,
  BedDouble,
  ScrollText,
  Users,
  ArrowLeftRight,
  XCircle,
  LogOut,
  Settings,
  Building2,
  Heart,
  HeartPulse,
  Stethoscope,
  UserCheck,
  Bed,
  AlertTriangle,
  Menu,
  X,
  Activity,
  Gauge,
  ClipboardCheck,
  CalendarClock,
  Boxes,
  FileSpreadsheet,
  FileBarChart,
  BarChart3,
  Gavel,
  Radar,
  Sparkles,
  BriefcaseMedical,
  TrendingUp,
  PackageCheck,
  PackageSearch,
  AlertOctagon,
  Syringe,
  Droplet,
  Zap,
  Flame,
  Shield,
  Store,
  Ambulance,
  FileWarning,
  Wrench,
  Wallet,
  UserCog,
  Phone,
  ClipboardPlus,
  Pill,
  MonitorPlay,
  FlaskConical,
  Waves,
  MessageSquare,
  MessageSquareWarning,
  ShieldAlert,
  Eye,
  Music,
  Volume2,
  GraduationCap,
  ChefHat,
  Wind,
  Receipt,
  Shirt,
  MessageCircle,
  Star,
  Award,
  ChevronDown,
  ChevronRight,
  Scan,
  Wifi,
} from 'lucide-react';

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { data: realSession, status } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  // Optimistic shell: the last-known signed-in user, cached in IndexedDB. Lets us
  // paint the dashboard chrome instantly on a slow network instead of blocking on
  // the /api/auth/session round-trip. NextAuth still validates in the background.
  const [cachedUser, setCachedUser] = useState<any>(null);
  // Whether the IndexedDB identity lookup has finished. The redirect below must
  // NOT run before we know whether an offline identity exists, or it bounces a
  // signed-in offline user to the login screen while the lookup is in flight.
  const [identityChecked, setIdentityChecked] = useState(false);
  // Default: collapsed on phones (<1024px), expanded on desktop. Avoids the
  // sidebar covering the page on first load on small screens.
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // Which collapsible sidebar groups the user has manually toggled (label -> open).
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  // Routes we've already asked Next.js to prefetch, so we never re-request them.
  const prefetchedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    let active = true;
    getCachedData('currentUser')
      .then((rec) => {
        // Only trust a cached identity that has the role we render the shell from.
        if (active && rec?.data && (rec.data as any).role) setCachedUser(rec.data);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setIdentityChecked(true);
      });
    return () => {
      active = false;
    };
  }, []);

  // Use the live session once available; otherwise fall back to the cached user.
  const session: any = realSession ?? (cachedUser ? { user: cachedUser } : null);

  // Persist the signed-in identity so the NEXT load can paint the shell instantly
  // from cache (optimistic shell) instead of waiting on /api/auth/session.
  useEffect(() => {
    if (realSession?.user) {
      setCachedData('currentUser', realSession.user, 7 * 24 * 60 * 60 * 1000).catch(() => {});
    }
  }, [realSession]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setSidebarOpen(window.matchMedia('(min-width: 1024px)').matches);
    }
  }, []);

  // Auto-close sidebar after navigation on mobile so the page is visible.
  useEffect(() => {
    if (typeof window !== 'undefined' && !window.matchMedia('(min-width: 1024px)').matches) {
      setSidebarOpen(false);
    }
  }, [pathname]);

  useEffect(() => {
    if (status !== 'unauthenticated') return;

    // Wait until we know whether this device holds an offline identity.
    if (!identityChecked) return;

    // OFFLINE with a known identity: stay put. NextAuth reports
    // "unauthenticated" simply because /api/auth/session could not be reached,
    // which is not the same as being signed out. Redirecting here caused an
    // endless bounce — the login screen would send the user straight back to
    // /dashboard because IT trusted the cached session, and round it went, with
    // the page visibly blinking. One source of truth: the cached identity.
    if (typeof navigator !== 'undefined' && !navigator.onLine && cachedUser) return;

    // ASK THE SERVER BEFORE THROWING ANYBODY OUT.
    //
    // "unauthenticated" from useSession does NOT mean the session ended. It
    // is also what NextAuth reports when its own call to /api/auth/session
    // failed -- a dropped request on hospital Wi-Fi, a lost DNS lookup, a
    // moment of captive-portal interference. The cookie is untouched and the
    // person is still signed in; the browser merely could not ask.
    //
    // Reported from theatre: "it opened, I saw the duty roster, but it
    // signed me out and I can't sign in again." That is this redirect firing
    // on a failed fetch, mid-shift, on a valid session.
    //
    // navigator.onLine above does not catch it. It is true whenever the
    // device has ANY network interface, so a handset associated to theatre
    // Wi-Fi with a dead uplink reports itself online while every request
    // fails -- which is the exact condition this hospital has.
    //
    // So: ask once, directly. Redirect only when the SERVER says there is no
    // session. A failure to reach it means stay where you are.
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/auth/session', {
          credentials: 'include',
          cache: 'no-store',
        });
        if (cancelled) return;
        if (!res.ok) return; // could not ask: not an answer, so not a sign-out
        const session = await res.json().catch(() => null);
        if (cancelled) return;
        // A live session means useSession was wrong; it will catch up on its
        // next poll and nobody needs to see the login page.
        if (session && session.user) return;
        router.push('/auth/login');
      } catch {
        // The request itself failed. Staying put is right: a signed-in person
        // on a bad connection keeps their screen, and anything they try that
        // genuinely needs the server will say so on its own.
      }
    })();
    return () => { cancelled = true; };
  }, [status, router, identityChecked, cachedUser]);

  // Warm the always-visible top-level routes shortly after load so the very
  // first tap on them is instant. Kept small + deferred (idle) so it never
  // causes a request storm; the rest warm on hover / touch / group-expand.
  useEffect(() => {
    if (status !== 'authenticated') return;
    const singles = [
      '/dashboard',
      '/dashboard/roster',
      '/dashboard/emergency-booking',
      '/dashboard/theatre-readiness',
      '/dashboard/pacu',
      '/dashboard/theatre-meals',
      '/dashboard/feedback',
      '/dashboard/feedback/suggestions',
      '/dashboard/laundry',
      '/dashboard/settings',
    ];
    const w = window as any;
    const run = () => {
      for (const h of singles) {
        if (!prefetchedRef.current.has(h)) {
          prefetchedRef.current.add(h);
          try { router.prefetch(h); } catch { /* ignore */ }
        }
      }
    };
    const id =
      typeof w.requestIdleCallback === 'function'
        ? w.requestIdleCallback(run, { timeout: 4000 })
        : setTimeout(run, 3000);
    return () => {
      if (typeof w.cancelIdleCallback === 'function' && typeof id === 'number') {
        w.cancelIdleCallback(id);
      } else {
        clearTimeout(id as any);
      }
    };
  }, [status, router]);

  // Only block on the spinner when we have NOTHING to show yet: the session is
  // still validating AND we have no cached identity to render the shell from.
  if (status === 'loading' && !cachedUser) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="mt-4 text-gray-600 font-medium">Loading Theatre Manager…</p>
        </div>
      </div>
    );
  }

  if (!session) {
    return null;
  }

  const menuItems = [
    // === OVERVIEW ===
    { href: '/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
    { href: '/dashboard/emergency-booking', icon: Ambulance, label: '🚨 Emergency Booking', badge: 'URGENT' },
    { href: '/dashboard/emergency-escalations', icon: AlertOctagon, label: 'Delayed Emergencies', badge: 'NEW' },

    // === PATIENT REGISTRATION & SCHEDULING ===
    { href: '/dashboard/patients', icon: Users, label: 'Patients' },
    { href: '/dashboard/surgeries', icon: Calendar, label: 'Surgeries' },
    // Before a case is a case. Sits next to Surgeries because that is where
    // somebody looks when they are thinking about a list.
    { href: '/dashboard/surgery-drafts', icon: CalendarClock, label: 'Planned Cases', badge: 'NEW' },
    { href: '/dashboard/surgeries/completed', icon: FileText, label: 'Completed Surgeries' },
    { href: '/dashboard/cancellations', icon: XCircle, label: 'Cancellations' },
    // Everyone, not the admin block: anybody can be summoned, and the
    // notification the watch sends links straight here.
    { href: '/dashboard/theatre-audit/summonses', icon: Gavel, label: 'My Audit Summonses', badge: 'NEW' },

    // === PRE-OPERATIVE (Night Before & Morning Of) ===
    { href: '/dashboard/pre-operative-visit', icon: ClipboardPlus, label: 'Pre-Op Visit', badge: 'NEW' },
    { href: '/dashboard/patient-payment-guide', icon: Receipt, label: 'Patient Payment Guide', badge: 'NEW' },
    { href: '/dashboard/anaesthetist-board', icon: Stethoscope, label: 'Anaesthetist Board', badge: 'NEW' },
    { href: '/dashboard/roster/anaesthetist-coverage', icon: Stethoscope, label: 'Anaesthetist Coverage', badge: 'NEW' },
    { href: '/dashboard/roster/technician-coverage', icon: Wrench, label: 'Technician Coverage', badge: 'NEW' },
    { href: '/dashboard/preop-reviews', icon: Syringe, label: 'Pre-op Reviews' },
    { href: '/dashboard/preop-reviews/watch', icon: UserCheck, label: "Tomorrow's Reviews", badge: 'NEW' },
    { href: '/dashboard/prescription-approvals', icon: Shield, label: 'Anaesthetic Prescription Approval', badge: 'NEW' },
    { href: '/dashboard/duty-escalation', icon: ShieldAlert, label: 'Outstanding Duties', badge: 'NEW' },
    { href: '/dashboard/prescriptions', icon: FileText, label: 'Theatre Pharmacy' },
    // The scheme's own counter, added 25 November 2026. A separate entry
    // rather than a tab on the one above: the two desks hold different
    // stock and a pharmacist needs to see at a glance which one they are
    // looking at.
    { href: '/dashboard/nhia-pharmacy', icon: FileText, label: 'NHIA Pharmacy' },
    { href: '/dashboard/reports/insurance-coverage', icon: FileText, label: 'Insurance Coverage' },
    { href: '/dashboard/blood-bank', icon: Droplet, label: 'Blood Bank' },
    { href: '/dashboard/anesthesia-setup', icon: BriefcaseMedical, label: 'Anesthesia Setup' },
    { href: '/dashboard/setup-chase', icon: Wrench, label: 'Theatre Setup Checks', badge: 'NEW' },

    // === DAY-OF-SURGERY LOGISTICS ===
    { href: '/dashboard/my-practice', icon: Stethoscope, label: 'My Practice', badge: 'NEW' },
    { href: '/dashboard/inventory-desk', icon: Boxes, label: 'Inventory Desk', badge: 'NEW' },
    { href: '/dashboard/vendor-desk', icon: Store, label: 'Vendor Accounts', badge: 'NEW' },
    { href: '/dashboard/finance-desk', icon: Wallet, label: 'Finance Desk', badge: 'NEW' },
    { href: '/dashboard/roster', icon: ClipboardCheck, label: 'Duty Roster' },
    { href: '/dashboard/staff-availability', icon: Radar, label: 'Staff Availability', badge: 'NEW' },
    { href: '/dashboard/surgical-unit-calendar', icon: CalendarDays, label: 'Surgical Unit Calendar', badge: 'NEW' },
    { href: '/dashboard/theatres', icon: Building2, label: 'Theatre Allocation' },
    { href: '/dashboard/theatre-setup', icon: Stethoscope, label: 'Theatre Setup' },
    { href: '/dashboard/theatre-supply', icon: Boxes, label: 'Theatre Supply Unit', badge: 'NEW' },
    { href: '/dashboard/theatre-billing', icon: Receipt, label: 'Theatre Billing', badge: 'NEW' },
    // What a patient is told an operation will cost, before it happens. Distinct
    // from Theatre Billing, which is what they are charged afterwards.
    { href: '/dashboard/estimates', icon: Receipt, label: 'Cost Estimates', badge: 'NEW' },
    { href: '/dashboard/theatre-supply/reports', icon: FileBarChart, label: 'Supply Reports', badge: 'NEW' },
    { href: '/dashboard/theatre-supply/import', icon: FileSpreadsheet, label: 'Bulk Import', badge: 'NEW' },
    { href: '/dashboard/theatre-readiness', icon: Gauge, label: 'Theatre Readiness' },
    { href: '/dashboard/theatre-ops/capture', icon: ClipboardCheck, label: 'Record Milestones', badge: 'NEW' },
    { href: '/dashboard/duty-flyers', icon: FileText, label: 'Duty Flyers', badge: 'NEW' },
    { href: '/dashboard/theatre-wifi', icon: Wifi, label: 'Theatre Wi-Fi', badge: 'NEW' },
    { href: '/dashboard/theatre-ops', icon: ClipboardList, label: 'Theatre Operations', badge: 'NEW' },
    { href: '/dashboard/theatre-ops/check-in', icon: UserCheck, label: 'Team Check-in', badge: 'NEW' },
    { href: '/dashboard/theatre-ops/emergency-response', icon: Ambulance, label: 'Emergency Response', badge: 'NEW' },
    { href: '/dashboard/theatre-ops/performance', icon: BarChart3, label: 'Theatre Performance', badge: 'NEW' },
    { href: '/dashboard/theatre-ops/review', icon: Gavel, label: 'QA Review', badge: 'NEW' },
    { href: '/dashboard/case-readiness', icon: ClipboardList, label: 'Case Pack Readiness', badge: 'NEW' },
    { href: '/dashboard/call-for-patient', icon: Phone, label: 'Call for Patient', badge: 'NEW' },
    { href: '/dashboard/scrub-management', icon: Shirt, label: 'Scrub Management', badge: 'NEW' },

    // === INTRA-OPERATIVE ===
    { href: '/dashboard/theatre-reception', icon: ClipboardCheck, label: 'Theatre Reception', badge: 'NEW' },
    { href: '/dashboard/holding-area', icon: UserCheck, label: 'Holding Area' },
    // Beside the Holding Area on purpose: this is the other end of the same
    // handover. The ward records the porter times and releases the patient;
    // the holding area receives them.
    //
    // IN THE BASE ARRAY, NOT A ROLE-GATED PUSH. Everything here is filtered
    // by module access below, so the ward-desk module's own defaultRoles
    // decide who sees it -- including anybody an administrator grants it to.
    // A second role list here would be a second thing to keep in step.
    { href: '/dashboard/ward-desk', icon: BedDouble, label: 'Ward Desk', badge: 'NEW' },
    { href: '/dashboard/holding-area/staffing', icon: UserCheck, label: 'Holding Area Staffing', badge: 'NEW' },
    { href: '/dashboard/checklists', icon: ClipboardList, label: 'WHO Checklists' },
    { href: '/dashboard/equipment-checkout', icon: PackageCheck, label: 'Equipment Checkout' },
    { href: '/dashboard/consumable-pack-provider', icon: PackageCheck, label: 'Consumable Packs', badge: 'NEW' },
    { href: '/dashboard/consumption', icon: PackageSearch, label: 'Items Used', badge: 'NEW' },
    { href: '/dashboard/medication-tracking', icon: Pill, label: 'Med Tracking', badge: 'NEW' },

    // === HANDOVER ===
    { href: '/dashboard/nurse-handover', icon: ClipboardPlus, label: 'Nurse Handover', badge: 'WHO' },

    // === POST-OPERATIVE ===
    { href: '/dashboard/pacu', icon: Bed, label: 'PACU (Recovery)' },
    { href: '/dashboard/recovery-chase', icon: HeartPulse, label: 'Recovery Records Outstanding', badge: 'NEW' },
    { href: '/dashboard/transfers', icon: ArrowLeftRight, label: 'Patient Transfers' },

    // === EMERGENCY LAB & INVESTIGATIONS ===
    { href: '/dashboard/emergency-lab-workup', icon: FlaskConical, label: 'Emergency Lab Workup', badge: 'NEW' },
    { href: '/dashboard/laboratory', icon: FlaskConical, label: 'Laboratory Results', badge: 'NEW' },
    // Radiology had a page, a module and a duty sheet, and no way to reach
    // it: there was no sidebar entry at all, so imaging could not be
    // requested by anybody who did not know the URL.
    { href: '/dashboard/radiology', icon: Scan, label: 'Radiology', badge: 'NEW' },
    { href: '/dashboard/investigations', icon: ClipboardList, label: 'Request Investigations', badge: 'NEW' },

    // === FACILITY & SUPPORT SERVICES ===
    { href: '/dashboard/plumbing-water-supply', icon: Waves, label: 'Plumbing & Water', badge: 'NEW' },
    { href: '/dashboard/power-house/status', icon: Zap, label: 'Power Status' },
    { href: '/dashboard/power-house/maintenance', icon: Settings, label: 'Power Maintenance' },
    { href: '/dashboard/power-house/readiness', icon: Flame, label: 'Power Readiness' },
    { href: '/dashboard/oxygen-status', icon: Wind, label: 'Oxygen Status', badge: 'NEW' },
    { href: '/dashboard/oxygen-control', icon: Wind, label: 'Oxygen Control' },
    { href: '/dashboard/cssd/inventory', icon: Shield, label: 'CSSD Inventory' },
    { href: '/dashboard/cssd/sterilization', icon: Activity, label: 'Sterilization' },
    { href: '/dashboard/cssd/readiness', icon: ClipboardCheck, label: 'CSSD Readiness' },
    { href: '/dashboard/laundry', icon: Shirt, label: 'Laundry' },

    // === ALERTS & SAFETY ===
    { href: '/dashboard/alerts', icon: AlertTriangle, label: 'Alerts' },
    { href: '/dashboard/radio', icon: Volume2, label: 'Theatre Radio' },
    { href: '/dashboard/walkie-talkies', icon: Volume2, label: 'Walkie-Talkie Radios', badge: 'NEW' },
    { href: '/dashboard/fault-alerts', icon: AlertOctagon, label: 'Fault Alerts' },
    { href: '/dashboard/emergency-alerts', icon: AlertOctagon, label: 'Emergency Alerts' },
    { href: '/dashboard/mortality', icon: Heart, label: 'Mortality Registry' },
    { href: '/dashboard/anonymous-tips', icon: MessageSquareWarning, label: 'Anonymous Tips', badge: 'NEW' },
    { href: '/dashboard/feedback', icon: MessageCircle, label: 'Feedback', badge: 'NEW' },
    { href: '/dashboard/security-reports', icon: ShieldAlert, label: 'Security Reports', badge: 'NEW' },

    // === INVENTORY & SUPPLIES ===
    { href: '/dashboard/inventory', icon: Package, label: 'Inventory' },
    { href: '/dashboard/sub-stores', icon: Store, label: 'Sub-Stores' },

    // === REPORTS & ADMINISTRATION ===
    { href: '/dashboard/announcements', icon: Volume2, label: 'Announcements', badge: 'NEW' },
    { href: '/dashboard/unit-booking-letter', icon: FileText, label: 'Official Letters', badge: 'NEW' },
    { href: '/hod-letter', icon: FileText, label: 'HOD Onboarding Letter', badge: 'NEW', external: true },
    { href: '/dashboard/theatre-meals', icon: ChefHat, label: 'Theatre Meals', badge: 'NEW' },
    { href: '/dashboard/meals/order', icon: ChefHat, label: 'Order Meal', badge: 'NEW' },
    { href: '/dashboard/reports/staff-effectiveness', icon: TrendingUp, label: 'Staff Effectiveness' },
    { href: '/dashboard/reports', icon: FileText, label: 'Reports & Analytics' },
    { href: '/dashboard/case-mix', icon: BarChart3, label: 'Case Mix', badge: 'NEW' },
    { href: '/dashboard/research', icon: FlaskConical, label: 'Research & Analytics', badge: 'NEW' },
    { href: '/dashboard/presentation', icon: MonitorPlay, label: 'Presentation', badge: 'NEW' },
    { href: '/dashboard/catalog-contribute', icon: Package, label: 'Contribute Catalog', badge: 'NEW' },
    // Imprest Management and Retirement. Visibility follows the module gating
    // above, but the real check is the assigned imprest DUTY, enforced by the
    // API — a user without one is told how to obtain it rather than 404'd.
    { href: '/dashboard/imprest', icon: Wallet, label: 'Imprest Register', badge: 'NEW' },
    { href: '/dashboard/imprest/quarterly', icon: CalendarClock, label: 'Quarterly Position', badge: 'NEW' },
    { href: '/dashboard/imprest/retirement', icon: ClipboardCheck, label: 'Retirements', badge: 'NEW' },
    { href: '/dashboard/imprest/reports', icon: FileSpreadsheet, label: 'Imprest Reports', badge: 'NEW' },
    { href: '/dashboard/imprest/duties', icon: UserCog, label: 'Imprest Duties', badge: 'NEW' },
    { href: '/training/', icon: GraduationCap, label: 'Staff Training', badge: 'NEW', external: true },
    { href: '/training/downloads.html', icon: GraduationCap, label: 'Training Downloads', badge: 'MP3+PDF', external: true },
    { href: '/role-guide', icon: GraduationCap, label: 'Role Guide', badge: 'GUIDE', external: true },
    { href: '/dashboard/my-celebrations', icon: Cake, label: 'My Special Days', badge: 'NEW' },
    // The Theatre Users Committee reviewing a draft policy.
    //
    // Deliberately NOT in the adminRoles push below: THEATRE_CHAIRMAN is not
    // in that list, and the Chairman is the one person this module exists
    // for. In the base array the policy-review module's own roles decide
    // visibility -- the Chairman, Management as observers, and any deputy
    // granted the module in /dashboard/admin/access.
    { href: '/dashboard/policy-review', icon: ScrollText, label: 'Policy Review', badge: 'NEW' },
    { href: '/dashboard/settings', icon: Wrench, label: 'Settings' },
  ];

  // Add admin-only menu items
  const adminRoles = ['ADMIN', 'SYSTEM_ADMINISTRATOR', 'THEATRE_MANAGER', 'CHIEF_MEDICAL_DIRECTOR', 'CMAC', 'DC_MAC'];
  if (adminRoles.includes(session.user.role)) {
    menuItems.push({ href: '/dashboard/users', icon: Settings, label: 'User Management' });
    menuItems.push({ href: '/dashboard/disciplinary-queries', icon: FileWarning, label: 'Disciplinary Queries', badge: 'NEW' });
    menuItems.push({ href: '/dashboard/late-bookings', icon: CalendarClock, label: 'Late Bookings', badge: 'NEW' });
    // Beside it on purpose. The two boards are the same figures read from
    // opposite ends, and a recognition board filed somewhere else is a
    // recognition board nobody opens.
    menuItems.push({ href: '/dashboard/booking-performance', icon: Award, label: 'Booking Performance', badge: 'NEW' });
    menuItems.push({ href: '/dashboard/duty-performance', icon: ClipboardCheck, label: 'Duty Performance', badge: 'NEW' });
    // Beside the other two boards. This one counts what people actually DID in
    // theatre rather than whether they filed something on time, and filing it
    // somewhere else would mean the three figures about one person are read in
    // three different places.
    menuItems.push({ href: '/dashboard/operating-record', icon: Users, label: 'Operating Record', badge: 'NEW' });
    menuItems.push({ href: '/dashboard/celebrations', icon: PartyPopper, label: 'Celebrations', badge: 'NEW' });
    // Beside Late Bookings on purpose: the same question asked of a case
    // rather than of a booking time, and the two are read together.
    menuItems.push({ href: '/dashboard/case-chase', icon: ClipboardCheck, label: 'Cases Awaiting Paperwork', badge: 'NEW' });
    // "Roster Submissions" is what the page shows; "Chase Late Rosters" is what
    // somebody is looking for when they open the menu. Renamed after an admin
    // reported being unable to find anywhere to chase supervisors who had not
    // uploaded — while this item was on screen, under a name that reads as a
    // record of submissions rather than a way to go after the missing ones.
    menuItems.push({ href: '/dashboard/roster-chase', icon: FileClock, label: 'Chase Late Rosters', badge: 'NEW' });
    menuItems.push({ href: '/dashboard/theatre-audit', icon: FileWarning, label: 'Theatre Audit', badge: 'AUDIT' });
    menuItems.push({ href: '/dashboard/theatre-audit/conference', icon: Gavel, label: 'Theatre Audit Conference', badge: 'NEW' });
    menuItems.push({ href: '/dashboard/theatre-audit/pool', icon: Gavel, label: 'Weekly Audit Pool', badge: 'NEW' });
    menuItems.push({ href: '/dashboard/anonymous-tips/view', icon: Eye, label: 'Review Tips', badge: 'ADMIN' });
    // Two entries, not one screen with tabs. They are read by different people
    // for different reasons, and the combined screen opened on the patient tab
    // — so anyone looking for what the theatre users had asked for found survey
    // responses and concluded their suggestions had never arrived.
    menuItems.push({ href: '/dashboard/feedback/review', icon: Star, label: 'Patient Feedback', badge: 'ADMIN' });
    menuItems.push({ href: '/dashboard/feedback/suggestions', icon: MessageCircle, label: 'Theatre User Suggestions', badge: 'ADMIN' });
    menuItems.push({ href: '/dashboard/security-reports/view', icon: Eye, label: 'Review Security', badge: 'ADMIN' });
  }

  // Music library. Deliberately NOT the broader adminRoles list above: the API
  // accepts only ADMIN and SYSTEM_ADMINISTRATOR, and a menu entry that 403s is
  // worse than no menu entry.
  if (['ADMIN', 'SYSTEM_ADMINISTRATOR'].includes(session.user.role)) {
    menuItems.push({ href: '/dashboard/music-library', icon: Music, label: 'Theatre Music', badge: 'ADMIN' });
  }

  // Blocked cases. Everybody may REPORT one from the case itself; this board is
  // for the people who can unblock them and who answer for the delay.
  if (['ADMIN', 'SYSTEM_ADMINISTRATOR', 'THEATRE_MANAGER', 'THEATRE_CHAIRMAN', 'CMAC', 'DC_MAC'].includes(session.user.role)) {
    menuItems.push({ href: '/dashboard/case-blockers', icon: AlertTriangle, label: 'Blocked Cases', badge: 'NEW' });
  }

  // Module Access editor — only true admins / theatre manager grant overrides.
  const accessEditorRoles = ['ADMIN', 'SYSTEM_ADMINISTRATOR', 'THEATRE_MANAGER'];
  if (accessEditorRoles.includes(session.user.role)) {
    menuItems.push({ href: '/dashboard/admin/access', icon: Shield, label: 'Module Access', badge: 'ADMIN' });
    menuItems.push({ href: '/dashboard/admin/surgical-units', icon: Building2, label: 'Surgical Units', badge: 'ADMIN' });
    menuItems.push({ href: '/dashboard/admin/surgical-catalog', icon: Package, label: 'Surgical Catalog', badge: 'ADMIN' });
    // The same item entered more than once, beside the catalogue it is
    // about — which is where somebody is standing when they notice.
    menuItems.push({ href: '/dashboard/admin/catalogue-duplicates', icon: Package, label: 'Catalogue Duplicates', badge: 'ADMIN' });
    menuItems.push({ href: '/dashboard/admin/surgical-packs', icon: Package, label: 'Surgical Packs', badge: 'ADMIN' });
    // What the hospital charges patients. Same roles as the access editor:
    // changing prices is an administrative act, not a clinical one, and the
    // API enforces the same list independently.
    menuItems.push({ href: '/dashboard/settings/price-master', icon: FileSpreadsheet, label: 'Price Master', badge: 'ADMIN' });
    // The WhatsApp reminders. Administrative because it decides what the
    // hospital sends to every member of staff, and because most of the setup it
    // walks through happens at Meta rather than here.
    menuItems.push({ href: '/dashboard/settings/whatsapp', icon: MessageSquare, label: 'WhatsApp Reminders', badge: 'NEW' });
    menuItems.push({ href: '/dashboard/admin/procedure-packs', icon: FileSpreadsheet, label: 'Procedure Packs', badge: 'ADMIN' });
    // PACK REVIEW sits beside the two screens somebody tries first when
    // asking "does this operation get the right pack?" — and that neither
    // of them answers. Surgical Packs lists what CAN be applied; Procedure
    // Packs lists a mapping with nothing confirmed in it. This one shows
    // what a booking would actually produce.
    menuItems.push({ href: '/dashboard/admin/pack-preview', icon: Package, label: 'Pack Review', badge: 'NEW' });
    menuItems.push({ href: '/dashboard/estimates', icon: FileSpreadsheet, label: 'Cost Estimates' });
  } else if (['CONSUMABLE_PACK_PROVIDER', 'PHARMACIST'].includes(session.user.role)) {
    // Non-admin roles that maintain pack/drug entries can also reach the catalog + packs.
    menuItems.push({ href: '/dashboard/admin/surgical-catalog', icon: Package, label: 'Surgical Catalog' });
    menuItems.push({ href: '/dashboard/admin/surgical-packs', icon: Package, label: 'Surgical Packs' });
    menuItems.push({ href: '/dashboard/admin/pack-preview', icon: Package, label: 'Pack Review' });
  }

  // Live monitoring — visible to admins, theatre manager and chairman
  const monitoringRoles = ['ADMIN', 'SYSTEM_ADMINISTRATOR', 'THEATRE_MANAGER', 'THEATRE_CHAIRMAN'];
  if (monitoringRoles.includes(session.user.role)) {
    menuItems.push({ href: '/dashboard/live-monitoring', icon: Activity, label: 'Live Monitoring', badge: 'LIVE' });
  }

  // Public kiosk announcement TVs (open in a new tab so they can be cast to a
  // wall display). Visible to the relevant department + admins/managers.
  const labTvRoles = ['ADMIN', 'SYSTEM_ADMINISTRATOR', 'THEATRE_MANAGER', 'THEATRE_CHAIRMAN', 'LABORATORY_STAFF'];
  if (labTvRoles.includes(session.user.role)) {
    menuItems.push({ href: '/announcement-display/lab', icon: FlaskConical, label: 'Lab Announcement TV', badge: 'TV', external: true });
  }
  const pharmacyTvRoles = ['ADMIN', 'SYSTEM_ADMINISTRATOR', 'THEATRE_MANAGER', 'THEATRE_CHAIRMAN', 'PHARMACIST'];
  if (pharmacyTvRoles.includes(session.user.role)) {
    menuItems.push({ href: '/announcement-display/pharmacy', icon: Pill, label: 'Pharmacy Announcement TV', badge: 'TV', external: true });
  }
  const bloodTvRoles = ['ADMIN', 'SYSTEM_ADMINISTRATOR', 'THEATRE_MANAGER', 'THEATRE_CHAIRMAN', 'BLOODBANK_STAFF'];
  if (bloodTvRoles.includes(session.user.role)) {
    menuItems.push({ href: '/announcement-display/blood-bank', icon: Droplet, label: 'Blood Bank Announcement TV', badge: 'TV', external: true });
  }

  // Role-based menu filtering driven by the central modules catalog +
  // per-user grants in session.user.extraModules. Full-access roles see all.
  const userRole = session.user.role;
  const extraModules = session.user.extraModules || [];
  const allowedModuleIds = resolveAllowedModuleIds(userRole, extraModules);

  // Map menu hrefs to module IDs by longest-path prefix match.
  const sortedModules = [...MODULES].sort(
    (a, b) => Math.max(...b.paths.map((p) => p.length)) - Math.max(...a.paths.map((p) => p.length))
  );
  const findModule = (href: string) => {
    // Strip query/hash + trailing slash for comparison.
    const path = href.split(/[?#]/)[0].replace(/\/$/, '') || '/';
    for (const m of sortedModules) {
      for (const p of m.paths) {
        if (path === p || path.startsWith(p + '/')) return m;
      }
    }
    return null;
  };

  const filteredMenuItems = isFullAccessRole(userRole)
    ? menuItems
    : menuItems.filter((item) => {
        // External links (e.g. /training/) bypass module gating.
        if ((item as any).external) return true;
        const mod = findModule(item.href);
        if (!mod) return true; // unmapped paths default to visible
        return allowedModuleIds.has(mod.id);
      });

  // ---- Grouped sidebar layout -------------------------------------------
  // The sidebar is organised into ordered top-level links and collapsible
  // groups. Groups start collapsed (fewer DOM nodes = faster paint) and only
  // the group containing the active route auto-expands.
  const itemByHref = new Map(filteredMenuItems.map((it) => [it.href, it] as const));
  const usedHrefs = new Set<string>();
  const take = (href: string) => {
    const it = itemByHref.get(href);
    if (it) usedHrefs.add(href);
    return it;
  };

  type NavEntry =
    | { type: 'single'; href: string }
    | { type: 'group'; label: string; icon: any; hrefs: string[] };
  const NAV_LAYOUT: NavEntry[] = [
    { type: 'single', href: '/dashboard' },
    { type: 'single', href: '/dashboard/roster' },
    { type: 'single', href: '/dashboard/staff-availability' },
    { type: 'single', href: '/dashboard/emergency-booking' },
    // Their own group. Left to the trailing "More" they were reachable but
    // buried, which is a slower version of the problem that radiology had no
    // entry at all.
    { type: 'group', label: 'Laboratory & Radiology', icon: FlaskConical, hrefs: [
      '/dashboard/investigations',
      '/dashboard/laboratory',
      '/dashboard/radiology',
      '/dashboard/emergency-lab-workup',
      '/dashboard/blood-bank',
    ] },
    { type: 'group', label: 'Alerts', icon: AlertTriangle, hrefs: [
      '/dashboard/alerts',
      '/dashboard/emergency-alerts',
      '/dashboard/emergency-lab-workup',
      '/dashboard/fault-alerts',
    ] },
    { type: 'group', label: 'Surgeries', icon: Calendar, hrefs: [
      '/dashboard/surgeries',
      '/dashboard/surgery-drafts',
      '/dashboard/estimates',
      '/dashboard/cancellations',
      '/dashboard/theatre-audit/summonses',
      '/dashboard/surgeries/completed',
      '/dashboard/admin/surgical-catalog',
      '/dashboard/surgical-unit-calendar',
      '/dashboard/admin/surgical-units',
      '/dashboard/mortality',
      '/dashboard/patients',
    ] },
    { type: 'group', label: 'Nurses Board', icon: UserCheck, hrefs: [
      '/dashboard/nurse-handover',
      '/dashboard/pre-operative-visit',
      '/dashboard/checklists',
      '/dashboard/theatre-reception',
      '/dashboard/holding-area',
      // Who is on the holding area, by shift. It is not a theatre and never
      // was, but patients are received, verified and handed over there, and
      // until now no name was recorded against it at all.
      '/dashboard/holding-area/staffing',
      '/dashboard/call-for-patient',
      '/dashboard/theatres',
      '/dashboard/theatre-setup',
      '/dashboard/walkie-talkies',
      '/dashboard/inventory',
      '/dashboard/equipment-checkout',
      '/dashboard/sub-stores',
      '/dashboard/transfers',
    ] },
    { type: 'single', href: '/dashboard/theatre-readiness' },
    { type: 'single', href: '/dashboard/case-readiness' },
    { type: 'group', label: 'Anaesthetist Board', icon: Stethoscope, hrefs: [
      '/dashboard/anaesthetist-board',
      '/dashboard/roster/anaesthetist-coverage',
      '/dashboard/roster/technician-coverage',
      '/dashboard/preop-reviews',
      '/dashboard/preop-reviews/watch',
      '/dashboard/anesthesia-setup',
      '/dashboard/setup-chase',
      '/dashboard/prescription-approvals',
    ] },
    { type: 'single', href: '/dashboard/pacu' },
    { type: 'single', href: '/dashboard/recovery-chase' },
    { type: 'group', label: 'Pharmacy', icon: Pill, hrefs: [
      '/dashboard/prescriptions',
      '/dashboard/nhia-pharmacy',
      '/dashboard/reports/insurance-coverage',
      '/announcement-display/pharmacy',
      '/dashboard/medication-tracking',
    ] },
    { type: 'single', href: '/announcement-display/lab' },
    { type: 'group', label: 'Blood Bank', icon: Droplet, hrefs: [
      '/dashboard/blood-bank',
      '/announcement-display/blood-bank',
    ] },
    { type: 'group', label: 'Admin Board', icon: Shield, hrefs: [
      '/dashboard/admin/access',
      // What the hospital charges patients. Everything the surgery estimate
      // produces is derived from what is loaded here.
      '/dashboard/settings/price-master',
      '/dashboard/settings/whatsapp',
      '/dashboard/admin/procedure-packs',
      '/dashboard/admin/pack-preview',
      '/dashboard/estimates',
      '/dashboard/announcements',
      '/dashboard/unit-booking-letter',
      '/dashboard/patient-payment-guide',
      '/dashboard/presentation',
      '/dashboard/reports',
      '/dashboard/case-mix',
      '/dashboard/research',
      '/dashboard/feedback/review',
      '/dashboard/feedback/suggestions',
      '/dashboard/security-reports/view',
      '/dashboard/anonymous-tips/view',
      '/dashboard/reports/staff-effectiveness',
      '/training/',
      '/training/downloads.html',
      '/dashboard/disciplinary-queries',
      '/dashboard/late-bookings',
      '/dashboard/booking-performance',
      '/dashboard/duty-performance',
      '/dashboard/operating-record',
      '/dashboard/celebrations',
      '/dashboard/case-chase',
      '/dashboard/roster-chase',
      '/hod-letter',
      '/dashboard/live-monitoring',
      '/dashboard/theatre-audit',
      '/dashboard/theatre-audit/conference',
      '/dashboard/theatre-audit/pool',
      '/dashboard/users',
      '/role-guide',
    ] },
    // Imprest gets a named group of its own. Without an entry in this layout it
    // fell through to the trailing "More" group, which starts collapsed at the
    // very bottom — present, but not findable.
    { type: 'group', label: 'Imprest', icon: Wallet, hrefs: [
      '/dashboard/imprest',
      '/dashboard/imprest/quarterly',
      '/dashboard/imprest/retirement',
      '/dashboard/imprest/reports',
      '/dashboard/imprest/duties',
    ] },
    { type: 'group', label: 'Theatre Annex', icon: Building2, hrefs: [
      '/dashboard/oxygen-status',
      '/dashboard/oxygen-control',
      '/dashboard/meals/order',
      '/dashboard/plumbing-water-supply',
      '/dashboard/power-house/maintenance',
      '/dashboard/power-house/readiness',
      '/dashboard/power-house/status',
      '/dashboard/cssd/inventory',
      '/dashboard/cssd/readiness',
      '/dashboard/cssd/sterilization',
    ] },
    { type: 'single', href: '/dashboard/theatre-meals' },
    { type: 'group', label: 'Theatre Logistics', icon: Volume2, hrefs: [
      '/dashboard/radio',
      '/dashboard/scrub-management',
    ] },
    { type: 'group', label: 'Anonymous Tips', icon: MessageSquareWarning, hrefs: [
      '/dashboard/anonymous-tips',
      '/dashboard/security-reports',
    ] },
    { type: 'group', label: 'Consumable Packs', icon: PackageCheck, hrefs: [
      '/dashboard/consumable-pack-provider',
      '/dashboard/consumption',
      '/dashboard/catalog-contribute',
    ] },
    { type: 'single', href: '/dashboard/feedback' },
    { type: 'single', href: '/dashboard/laundry' },
    { type: 'single', href: '/dashboard/settings' },
  ];

  type NavItemT = (typeof filteredMenuItems)[number];
  const navSections = NAV_LAYOUT.map((entry) => {
    if (entry.type === 'single') {
      const it = take(entry.href);
      return it ? { kind: 'single' as const, item: it } : null;
    }
    const items = entry.hrefs.map((h) => take(h)).filter(Boolean) as NavItemT[];
    return items.length
      ? { kind: 'group' as const, label: entry.label, icon: entry.icon, items }
      : null;
  }).filter(Boolean) as Array<
    | { kind: 'single'; item: NavItemT }
    | { kind: 'group'; label: string; icon: any; items: NavItemT[] }
  >;

  // Anything not placed in the layout still shows, under a trailing "More".
  const leftovers = filteredMenuItems.filter((it) => !usedHrefs.has(it.href));
  if (leftovers.length) {
    navSections.push({ kind: 'group', label: 'More', icon: Menu, items: leftovers });
  }

  const isItemActive = (href: string) =>
    pathname === href || pathname?.startsWith(href + '/');
  const groupHasActive = (items: NavItemT[]) => items.some((it) => isItemActive(it.href));

  // Prefetch a route just-in-time (on hover / focus / touch / group-expand) so
  // the click navigates INSTANTLY, without the upfront storm of prefetching all
  // ~70 routes at once. Internal routes only; each route prefetched at most once.
  const prefetchHref = (href: string, external?: boolean) => {
    if (external || !href.startsWith('/')) return;
    if (prefetchedRef.current.has(href)) return;
    prefetchedRef.current.add(href);
    try { router.prefetch(href); } catch { /* ignore */ }
  };

  /**
   * One row of the sidebar.
   *
   * THE NAME IS NEVER CUT. It used to be `truncate`, which in a 256px bar
   * left about 115px for the text once the indent, the icon and the NEW
   * badge had taken their share -- thirteen characters. So the menu read
   * "Anaesthet... NEW" three times over and "Technicia... NEW" under it,
   * and the only way to tell the Anaesthetist Board from the Anaesthetist
   * Coverage was to click one and see where you landed. A truncated menu
   * is not a menu; it is a quiz.
   *
   * Asked for on 6 November: full names, and reduce the font if that is
   * what it takes. So:
   *
   *   the label WRAPS instead of truncating, and the row grows to fit it;
   *   the type is a size down with tight leading, which is what buys the
   *     second line its space without the rows looking loose;
   *   the indent and the side padding give back about 30px, which is most
   *     of a word;
   *   the badge cannot shrink and cannot be squeezed by a long name, and
   *     sits against the first line rather than floating beside a block;
   *   the icon is nudged down a hair so it lines up with the first line of
   *     a wrapped label rather than with the middle of the block.
   */
  const renderNavItem = (item: NavItemT, nested = false) => {
    const isActive = isItemActive(item.href);
    const pad = nested ? 'pl-9 pr-3' : 'px-4';
    const className = `flex items-start ${pad} py-2.5 transition-all duration-200 relative ${
      isActive
        ? 'bg-primary-700 border-l-4 border-accent-500 text-white'
        : 'text-primary-100 hover:bg-primary-700 hover:border-l-4 hover:border-accent-500'
    }`;
    const inner = (
      <>
        <item.icon className="w-[18px] h-[18px] mr-2.5 mt-0.5 flex-shrink-0" />
        <span className={`flex-1 min-w-0 break-words leading-snug ${
          nested ? 'text-xs' : 'text-[13px]'
        }`}>
          {item.label}
        </span>
        {item.badge && (
          <span className="ml-1.5 mt-0.5 px-1.5 py-0.5 bg-accent-500 text-white text-[10px] font-bold rounded-full flex-shrink-0 self-start">
            {item.badge}
          </span>
        )}
      </>
    );
    if ((item as any).external) {
      return (
        <a
          key={item.href}
          href={item.href}
          target="_blank"
          rel="noopener noreferrer"
          className={className}
          onClick={() => setSidebarOpen(false)}
        >
          {inner}
        </a>
      );
    }
    return (
      <Link
        key={item.href}
        href={item.href}
        prefetch={false}
        className={className}
        // Warm the route the instant the user shows intent, so the click is
        // immediate even on a slow network.
        onPointerEnter={() => prefetchHref(item.href)}
        onFocus={() => prefetchHref(item.href)}
        onTouchStart={() => prefetchHref(item.href)}
        onClick={() => setSidebarOpen(false)}
      >
        {inner}
      </Link>
    );
  };

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Reports a position while the person is on duty, so the presence record
          has something to read. Renders nothing; the SERVER decides whether to
          store anything, because the rule that keeps this to duty hours must
          hold however the request arrives. */}
      <PresenceReporter />
      {/* Mobile backdrop — tap to close the sidebar. Only on < lg where the
          sidebar overlays the content instead of pushing it. */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/50 lg:hidden"
          aria-hidden
          onClick={() => setSidebarOpen(false)}
        />
      )}
      {/* Sidebar */}
      <aside className={`fixed inset-y-0 left-0 bg-gradient-to-b from-primary-800 to-primary-900 text-white shadow-2xl transition-all duration-300 z-40 ${
        sidebarOpen ? 'w-64 max-w-[85vw]' : 'w-0'
      }`}>
        <div className={`${sidebarOpen ? 'block' : 'hidden'}`}>
          <div className="p-6 border-b border-primary-700">
            {/* Logo */}
            <div className="flex items-center justify-center mb-4">
              <img 
                src="/logo.png" 
                alt="UNTH Logo" 
                className="logo"
                onError={(e) => {
                  e.currentTarget.style.display = 'none';
                }}
              />
            </div>
            <h1 className="text-2xl font-bold text-center">Operative Resource Manager-ORM</h1>
            <p className="text-xs text-primary-200 mt-1 text-center">UNTH Ituku Ozalla</p>
          </div>

          <nav className="mt-6 pb-48 overflow-y-auto sidebar-nav">
            {navSections.map((section) => {
              if (section.kind === 'single') {
                return renderNavItem(section.item);
              }
              const open = openGroups[section.label] ?? groupHasActive(section.items);
              const GroupIcon = section.icon;
              const warmGroup = () =>
                section.items.forEach((it) => prefetchHref(it.href, (it as any).external));
              return (
                <div key={section.label}>
                  <button
                    onClick={() => {
                      const willOpen = !open;
                      setOpenGroups((g) => ({ ...g, [section.label]: willOpen }));
                      if (willOpen) warmGroup();
                    }}
                    onPointerEnter={warmGroup}
                    className="w-full flex items-start px-4 py-2.5 text-primary-100 hover:bg-primary-700 transition-colors"
                    aria-expanded={open}
                  >
                    <GroupIcon className="w-[18px] h-[18px] mr-2.5 mt-0.5 flex-shrink-0" />
                    {/* Wraps like the items below it. A group heading cut in
                        half is worse than an item cut in half: it is the
                        thing you navigate by. */}
                    <span className="flex-1 min-w-0 text-left font-semibold text-[11px] uppercase tracking-wide leading-snug break-words">
                      {section.label}
                    </span>
                    {open ? (
                      <ChevronDown className="w-4 h-4 flex-shrink-0" />
                    ) : (
                      <ChevronRight className="w-4 h-4 flex-shrink-0" />
                    )}
                  </button>
                  {open && (
                    <div className="bg-primary-900/40">
                      {section.items.map((it) => renderNavItem(it, true))}
                    </div>
                  )}
                </div>
              );
            })}
          </nav>

          <div className="fixed bottom-0 w-64 p-6 border-t border-primary-700 bg-primary-900">
            <div className="flex items-center mb-4">
              <div className="w-10 h-10 rounded-full bg-gradient-to-br from-accent-500 to-accent-600 flex items-center justify-center font-bold text-white shadow-lg">
                {session.user.name?.charAt(0)}
              </div>
              <div className="ml-3 flex-1 min-w-0">
                {/* Names in full here too. A staff list holds names far
                    longer than "Super Administrator", and a signed-in user
                    seeing somebody else's half-name is a reason to doubt
                    they are signed in as themselves. */}
                <p className="text-sm font-semibold leading-snug break-words">{session.user.name}</p>
                <p className="text-[11px] text-primary-300 leading-snug break-words">
                  {session.user.role.replace(/_/g, ' ')}
                </p>
              </div>
            </div>
            <button
              onClick={async () => {
                // Drop the locally cached session FIRST. Otherwise, on a device
                // that is offline, the sign-out request is queued rather than
                // performed and the cached session would still let the next
                // person straight back into this account.
                try {
                  await removeCachedData('session');
                  await removeCachedData('currentUser');
                } catch { /* best-effort */ }
                // Signing out must also un-enrol the fingerprint, and revoke
                // it server-side. Otherwise "Sign Out" is cosmetic: the next
                // cold start reads the credential still sitting in the
                // Keystore and signs the same person straight back in.
                try {
                  await fetch('/api/device-credentials', { method: 'DELETE', credentials: 'include' });
                } catch { /* revoke is best-effort; the local secret still goes */ }
                try {
                  const { forgetCredential } = await import('@/lib/native/biometric');
                  await forgetCredential();
                  sessionStorage.removeItem('orm.biometric.unlocked');
                  localStorage.removeItem('orm.biometric.declined');
                } catch { /* web, or nothing stored */ }
                if (!navigator.onLine) {
                  window.location.href = '/auth/login';
                  return;
                }
                signOut({ callbackUrl: '/auth/login' });
              }}
              className="flex items-center w-full px-4 py-2.5 text-sm bg-primary-700 hover:bg-primary-600 rounded-lg transition-all duration-200 font-medium shadow-md"
            >
              <LogOut className="w-4 h-4 mr-2" />
              Sign Out
            </button>
            <NexoraCredit variant="dark" className="pt-3" />
          </div>
        </div>
      </aside>

      {/* Main content */}
      <div className={`transition-all duration-300 ${sidebarOpen ? 'lg:ml-64' : 'ml-0'}`}>
        <header className="bg-white shadow-sm border-b-2 border-primary-500 sticky top-0 z-30">
          <div className="px-4 sm:px-8 py-3 sm:py-5 flex items-center justify-between gap-3">
            <div className="flex items-center space-x-3 sm:space-x-4 min-w-0">
              {/* Toggle Sidebar Button */}
              <button
                onClick={() => setSidebarOpen(!sidebarOpen)}
                className="p-2 rounded-lg bg-primary-100 hover:bg-primary-200 text-primary-800 transition-colors flex-shrink-0"
                aria-label="Toggle sidebar"
              >
                {sidebarOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
              </button>
              <div className="min-w-0">
                <h2 className="text-lg sm:text-2xl font-bold bg-gradient-to-r from-primary-600 to-secondary-600 bg-clip-text text-transparent truncate">
                  Welcome, {session.user.name}
                </h2>
                <p className="text-xs sm:text-sm text-gray-600 mt-0.5 sm:mt-1 hidden xs:block sm:block">
                  {new Date().toLocaleDateString('en-GB', { 
                    weekday: 'long', 
                    year: 'numeric', 
                    month: 'long', 
                    day: 'numeric' 
                  })}
                </p>
              </div>
            </div>
            <div className="flex items-center space-x-2 sm:space-x-3 flex-shrink-0">
              <OfflineIndicator />
              <SyncStatusBadge />
              <ServiceWorkerUpdatePrompt />
              <NotificationBell />
              <span className="px-2 sm:px-4 py-1 sm:py-2 bg-primary-100 text-primary-800 rounded-full text-xs sm:text-sm font-semibold whitespace-nowrap">
                {session.user.role.replace(/_/g, ' ')}
              </span>
            </div>
          </div>
        </header>

        {/* Remembers where each page was scrolled to, so a back link
            returns to the case you were looking at and not to the top of
            the list. Renders nothing. */}
        <ScrollMemory />

        <main
          className="dashboard-main p-4 sm:p-8 min-h-screen relative"
          style={{ backgroundColor: '#f9fafb' }}
        >
          {/* Fixed watermark logo. Using a position:fixed layer (instead of
              background-attachment:fixed on this scrolling element) avoids the
              costly full-page repaints that caused scroll jank on phones. */}
          <div
            aria-hidden
            className="pointer-events-none fixed inset-0 z-0"
            style={{
              backgroundImage: "url('/unth-orm-logo.png')",
              backgroundRepeat: 'no-repeat',
              backgroundPosition: 'center center',
              backgroundSize: '520px 520px',
            }}
          />
          {/* watermark veil — keeps content readable over logo */}
          <div
            aria-hidden
            className="pointer-events-none fixed inset-0 z-0"
            style={{ background: 'rgba(249,250,251,0.92)' }}
          />
          {/*
            IMPORTANT: do NOT give this wrapper a z-index. A positioned element
            with z-index creates a new stacking context and traps every modal
            inside it (their fixed/z-50 overlays end up below the sticky
            header z-30 and sidebar z-40). `relative` alone is enough to keep
            children above the watermark veil while letting modals render in
            the root stacking context.
          */}
          <div className="relative">
            <PerfBeacon />
            <CarelineBar />
            <HospitalEmrBar />
            {/* "Am I coming?" — in the layout because each role lands on a
                different page and the people whose answer the theatre needs
                are the least likely to go looking for the board. Renders
                nothing for anyone not on a team today, which is most people. */}
            <ArrivalAvailabilityPrompt />
            <TeamCheckInCard />
            <OrmGoLiveBanner />
            <OrmHourlyBroadcast />
            {children}
          </div>
        </main>
      </div>
      <AssistantWidget />
      {/* Rendered here, at the root of the layout rather than inside the
          content wrapper, so its fixed overlay is not trapped in a stacking
          context — see the note above. In the layout rather than on the
          dashboard page because surgeons land on /dashboard/surgeries, and a
          prompt mounted on /dashboard would never be seen by the people it is
          for. It asks once and then returns null forever. */}
      <SurgeonGradePrompt />
      <CelebrationPrompt />
    </div>
  );
}
