// Single source of truth for application modules and role-based access.
//
// Each MODULE represents a feature/page (or a small group of related pages)
// that can be granted to a user. The dashboard sidebar and the per-user
// access editor both read from this catalog.
//
// Access rules:
//   1. FULL_ACCESS_ROLES see every module, always.
//   2. Otherwise: a user can see a module if their role is in `defaultRoles`
//      OR if the admin has explicitly granted that module to them
//      (UserModuleGrant rows -> session.user.extraModules).

import { effectiveRoles } from './roleGroups';

export type ModuleId = string;

export interface AppModule {
  id: ModuleId;          // stable key, persisted in DB grants
  label: string;         // human label (used in the access editor)
  paths: string[];       // path prefixes this module covers
  defaultRoles: string[]; // roles that get this module by default
  category?: string;
}

// Roles that always see every module — cannot be revoked via grants UI.
export const FULL_ACCESS_ROLES = [
  'ADMIN',
  'SYSTEM_ADMINISTRATOR',
  'THEATRE_MANAGER',
  'THEATRE_CHAIRMAN',
] as const;

// Convenience role groupings used by defaultRoles below.
import { AUDIT_COMMITTEE_ROLES } from './emergencyEscalation';
import { PREPARATION_ROLES } from './surgeryDrafts/access';

const CLINICAL_CORE = [
  'CHIEF_MEDICAL_DIRECTOR', 'CMAC', 'DC_MAC',
  'HEAD_OF_ANAESTHESIA', 'HEAD_OF_SURGERY', 'HEAD_OF_OBSTETRICS_GYNAECOLOGY', 'HEAD_OF_PHARMACY',
  // The heads added 8 November 2026 with the Theatre Research Board. A head
  // who cannot open the delayed-emergency board is a head whose duty sheet
  // points at a screen they are locked out of.
  'HEAD_OF_MAXILLOFACIAL', 'HEAD_OF_ENT', 'HEAD_OF_OPHTHALMOLOGY',
  'SURGEON', 'CONSULTANT_SURGEON', 'ANAESTHETIST', 'CONSULTANT_ANAESTHETIST',
  'SCRUB_NURSE', 'RECOVERY_ROOM_NURSE',
  'ANAESTHETIC_TECHNICIAN',
];

const ADMIN_VIEWERS = ['CHIEF_MEDICAL_DIRECTOR', 'CMAC', 'DC_MAC'];

/**
 * The Theatre Research Board, as a module-access list.
 *
 * The authoritative roster is RESEARCH_BOARD_ROLES in
 * src/lib/research/board.ts; this mirrors it so that modules.ts stays free of
 * a circular import. A test asserts the two agree, because a board member who
 * cannot open the screen their applications arrive on is a board member who
 * will not review anything.
 */
const RESEARCH_BOARD_ROLES = [
  'THEATRE_CHAIRMAN', 'ETHICS_COMMITTEE_CHAIRMAN', 'THEATRE_MANAGER',
  'HEAD_OF_SURGERY', 'HEAD_OF_ANAESTHESIA', 'HEAD_OF_MAXILLOFACIAL',
  'HEAD_OF_ENT', 'HEAD_OF_OBSTETRICS_GYNAECOLOGY', 'HEAD_OF_OPHTHALMOLOGY',
  'CMAC', 'HEAD_OF_OPERATIONS', 'HEAD_OF_PHARMACY',
];

// NOTE: Roles in FULL_ACCESS_ROLES are intentionally omitted from
// `defaultRoles` arrays — they bypass the check entirely.
export const MODULES: AppModule[] = [
  // Overview
  { id: 'dashboard', label: 'Dashboard (Home)', paths: ['/dashboard'], defaultRoles: ['*'], category: 'Overview' },
  // Every staff group has a duty sheet, so everyone may reach this — the
  // point is that people find their own without being granted anything.
  { id: 'duty-flyers', label: 'Duty Flyers', paths: ['/dashboard/duty-flyers'], defaultRoles: ['*'], category: 'Overview' },
  // Per-role desks. Each aggregates screens that already exist; the gating
  // below MIRRORS lib/dashboards/desks, which is what the API enforces. The
  // finance desk additionally admits imprest finance duty holders — a grant
  // the sidebar cannot see, so finance staff without one of these roles reach
  // it by link rather than by menu.
  { id: 'desk-consultant', label: 'My Practice (desk)', paths: ['/dashboard/my-practice'], defaultRoles: [...ADMIN_VIEWERS, 'CONSULTANT_SURGEON', 'SURGEON', 'CONSULTANT_ANAESTHETIST', 'ANAESTHETIST'], category: 'Overview' },
  { id: 'desk-inventory', label: 'Inventory Desk', paths: ['/dashboard/inventory-desk'], defaultRoles: ['THEATRE_STORE_KEEPER', 'PROCUREMENT_OFFICER', 'PHARMACIST', 'CSSD_SUPERVISOR', 'CONSUMABLE_PACK_PROVIDER'], category: 'Overview' },
  { id: 'desk-vendor', label: 'Vendor Accounts', paths: ['/dashboard/vendor-desk'], defaultRoles: [...ADMIN_VIEWERS, 'PROCUREMENT_OFFICER'], category: 'Overview' },
  { id: 'desk-finance', label: 'Finance Desk', paths: ['/dashboard/finance-desk'], defaultRoles: [...ADMIN_VIEWERS, 'PROCUREMENT_OFFICER'], category: 'Overview' },
  { id: 'emergency-booking', label: '🚨 Emergency Booking', paths: ['/dashboard/emergency-booking'], defaultRoles: [...CLINICAL_CORE, 'HOUSE_OFFICER', 'PORTER', 'BLOODBANK_STAFF', 'LABORATORY_STAFF', 'PHARMACIST'], category: 'Overview' },
  // The Theatre Audit Committee sees the emergencies that never started. The
  // list is AUDIT_COMMITTEE_ROLES in lib/emergencyEscalation — every discipline
  // that can hold a case up, because the cause is usually theirs to fix.
  // Seeing is not sending: the invitations route keeps that with the admins.
  { id: 'delayed-emergencies', label: 'Delayed Emergencies', paths: ['/dashboard/emergency-escalations'], defaultRoles: [...AUDIT_COMMITTEE_ROLES], category: 'Overview' },

  // Patient Registration & Scheduling
  // BOOKING_OFFICER gets these two and only these two. The clerical role exists
  // to register a patient and enter a booking; giving it the run of the
  // dashboard would make it a general account by another name, and the point of
  // a narrow role is that it can be handed out freely.
  { id: 'patients', label: 'Patients', paths: ['/dashboard/patients'], defaultRoles: [...CLINICAL_CORE, 'HOUSE_OFFICER', 'BOOKING_OFFICER'], category: 'Patient' },
  { id: 'surgeries', label: 'Surgeries', paths: ['/dashboard/surgeries'], defaultRoles: [...CLINICAL_CORE, 'HOUSE_OFFICER', 'BOOKING_OFFICER'], category: 'Patient' },
  // Planning, before a case is a case. Deliberately open to the same people
  // who can book one: a plan nobody with booking rights can see is a plan
  // that gets re-typed into the booking form from a WhatsApp message.
  // The preparation roles READ this list and write nothing — the refusal is
  // on the route (lib/surgeryDrafts/access.ts), not on the menu. They are here
  // because the point of planning a fortnight ahead is that somebody can order
  // what the case needs, and they could not see a plan until it was booked.
  { id: 'surgery-drafts', label: 'Planned Cases', paths: ['/dashboard/surgery-drafts'], defaultRoles: [...CLINICAL_CORE, 'HOUSE_OFFICER', 'BOOKING_OFFICER', ...PREPARATION_ROLES], category: 'Patient' },
  { id: 'cancellations', label: 'Cancellations', paths: ['/dashboard/cancellations'], defaultRoles: CLINICAL_CORE, category: 'Patient' },

  // Pre-operative
  { id: 'pre-operative-visit', label: 'Pre-Op Visit', paths: ['/dashboard/pre-operative-visit'], defaultRoles: ['ANAESTHETIST', 'CONSULTANT_ANAESTHETIST', 'SURGEON', 'CONSULTANT_SURGEON', 'HOUSE_OFFICER', 'SCRUB_NURSE', 'RECOVERY_ROOM_NURSE'], category: 'Pre-Op' },
  { id: 'patient-payment-guide', label: 'Patient Payment Guide', paths: ['/dashboard/patient-payment-guide'], defaultRoles: ['SURGEON', 'CONSULTANT_SURGEON', 'CONSULTANT_ANAESTHETIST', 'ANAESTHETIST', 'SCRUB_NURSE', 'RECOVERY_ROOM_NURSE', ...ADMIN_VIEWERS], category: 'Pre-Op' },
  { id: 'anaesthetist-board', label: 'Anaesthetist Review Board', paths: ['/dashboard/anaesthetist-board'], defaultRoles: ['ANAESTHETIST', 'CONSULTANT_ANAESTHETIST'], category: 'Pre-Op' },
  { id: 'preop-reviews', label: 'Pre-op Reviews', paths: ['/dashboard/preop-reviews'], defaultRoles: ['ANAESTHETIST', 'CONSULTANT_ANAESTHETIST', 'SURGEON', 'CONSULTANT_SURGEON'], category: 'Pre-Op' },
  // ANAESTHETIST is the senior registrar grade, and it is here because the
  // rule in lib/anaesthesia/caseAccess.ts has always let an anaesthetist
  // ATTACHED to a case approve it -- the bulk endpoint and the dashboard
  // card both honoured that, and only this screen did not. 52 prescriptions
  // sat pending on 1 December behind a door the registrar could not open.
  // The page shows each of them only their own cases; a registrar-grade
  // approval carries an attestation that the unit consultant was consulted.
  { id: 'prescription-approvals', label: 'Anaesthetic Prescription Approval', paths: ['/dashboard/prescription-approvals'], defaultRoles: ['CONSULTANT_ANAESTHETIST', 'ANAESTHETIST', 'PHARMACIST'], category: 'Pre-Op' },
  // WHO MAY GENERATE AN UNSIGNED REPORT ABOUT NAMED COLLEAGUES.
  //
  // Theatre management, the clinical heads, and the two offices it is
  // addressed to. Deliberately narrow: the document carries no author by
  // design, and one that anybody could produce about anybody would be a
  // weapon rather than a record. See lib/dutyEscalation/report.ts.
  { id: 'duty-escalation', label: 'Outstanding Duties', paths: ['/dashboard/duty-escalation'], defaultRoles: ['THEATRE_MANAGER', 'THEATRE_CHAIRMAN', 'CHIEF_MEDICAL_DIRECTOR', 'CMAC', 'DC_MAC', 'HEAD_OF_SURGERY', 'HEAD_OF_OBSTETRICS_GYNAECOLOGY', 'HEAD_OF_ANAESTHESIA', ...ADMIN_VIEWERS], category: 'Reports' },
  // Renamed from "Pharmacy" on 25 November 2026, when the NHIA desk was
  // added. A LABEL CHANGE ONLY: the module id, the path and every row of
  // history stay as they are, because renaming the id would orphan the
  // module grants already written against it on real accounts.
  { id: 'prescriptions', label: 'Theatre Pharmacy', paths: ['/dashboard/prescriptions'], defaultRoles: ['ANAESTHETIST', 'CONSULTANT_ANAESTHETIST', 'PHARMACIST'], category: 'Pre-Op' },
  // The scheme's own counter. Modelled on the Theatre Pharmacy screen and
  // deliberately separate from it: it holds different stock, answers to the
  // NHIA rather than to the theatre, and is the only unit that may decide
  // what the scheme will not carry.
  { id: 'nhia-pharmacy', label: 'NHIA Pharmacy', paths: ['/dashboard/nhia-pharmacy'], defaultRoles: ['NHIA_PHARMACY', 'HEAD_OF_PHARMACY'], category: 'Pre-Op' },
  { id: 'blood-bank', label: 'Blood Bank', paths: ['/dashboard/blood-bank'], defaultRoles: ['BLOODBANK_STAFF', 'SURGEON', 'CONSULTANT_SURGEON', 'ANAESTHETIST', 'CONSULTANT_ANAESTHETIST', 'HOUSE_OFFICER'], category: 'Pre-Op' },
  { id: 'anesthesia-setup', label: 'Anesthesia Setup', paths: ['/dashboard/anesthesia-setup'], defaultRoles: ['ANAESTHETIC_TECHNICIAN', 'ANAESTHETIST', 'CONSULTANT_ANAESTHETIST'], category: 'Pre-Op' },
  // Beside the setup screen it reports on, and granted to the technicians
  // themselves: a technician who can see the missing end-of-day check logs
  // it rather than receiving a letter about it.
  { id: 'setup-chase', label: 'Theatre Setup Checks', paths: ['/dashboard/setup-chase'], defaultRoles: ['ANAESTHETIC_TECHNICIAN', 'ANAESTHETIST', 'CONSULTANT_ANAESTHETIST', 'HEAD_OF_ANAESTHESIA', 'BIOMEDICAL_ENGINEER', 'BIOMEDICAL_TECHNICIAN'], category: 'Pre-Op' },

  // Day-of-surgery logistics
  { id: 'roster', label: 'Duty Roster', paths: ['/dashboard/roster'], defaultRoles: [...CLINICAL_CORE, 'THEATRE_CAFETERIA_MANAGER'], category: 'Logistics' },
  { id: 'theatres', label: 'Theatre Allocation', paths: ['/dashboard/theatres'], defaultRoles: CLINICAL_CORE, category: 'Logistics' },
  { id: 'theatre-setup', label: 'Theatre Setup', paths: ['/dashboard/theatre-setup'], defaultRoles: ['SCRUB_NURSE', 'ANAESTHETIC_TECHNICIAN', 'THEATRE_STORE_KEEPER'], category: 'Logistics' },
  { id: 'theatre-readiness', label: 'Theatre Readiness', paths: ['/dashboard/theatre-readiness'], defaultRoles: ['*'], category: 'Logistics' },
  // Theatre operations. Wide by default: recording a delay is the good
  // outcome, so anybody in the room must be able to do it.
  { id: 'theatre-ops', label: 'Theatre Operations', paths: ['/dashboard/theatre-ops'], defaultRoles: [...CLINICAL_CORE, 'HOUSE_OFFICER', 'THEATRE_STORE_KEEPER', 'CSSD_STAFF', 'CSSD_SUPERVISOR', 'PHARMACIST', 'BIOMEDICAL_ENGINEER', 'BIOMEDICAL_TECHNICIAN', 'PORTER', 'CLEANER', 'BLOODBANK_STAFF', 'LABORATORY_STAFF', 'POWER_PLANT_OPERATOR', 'WORKS_SUPERVISOR', 'ELECTRICAL_TECHNICIAN', 'OXYGEN_UNIT_SUPERVISOR'], category: 'Logistics' },
  // The theatre-ops board is for everyone who works a list; the two screens
  // below read across theatres and are narrowed to consultants + management.
  // Longest-prefix matching means these override the parent module above.
  { id: 'theatre-ops-performance', label: 'Theatre Performance', paths: ['/dashboard/theatre-ops/performance'], defaultRoles: [...ADMIN_VIEWERS, 'CONSULTANT_SURGEON', 'CONSULTANT_ANAESTHETIST'], category: 'Logistics' },
  // QA review decides whether a flagged case was avoidable. Governance only.
  { id: 'theatre-ops-review', label: 'Theatre QA Review', paths: ['/dashboard/theatre-ops/review'], defaultRoles: [...ADMIN_VIEWERS], category: 'Logistics' },
  { id: 'call-for-patient', label: 'Call for Patient', paths: ['/dashboard/call-for-patient'], defaultRoles: ['PORTER', 'SCRUB_NURSE', 'RECOVERY_ROOM_NURSE'], category: 'Logistics' },
  { id: 'scrub-management', label: 'Scrub Management', paths: ['/dashboard/scrub-management'], defaultRoles: ['SCRUB_CARE_PROVIDER', 'SCRUB_NURSE', 'RECOVERY_ROOM_NURSE', 'SURGEON', 'CONSULTANT_SURGEON', 'ANAESTHETIST', 'CONSULTANT_ANAESTHETIST', 'LAUNDRY_STAFF', 'LAUNDRY_SUPERVISOR'], category: 'Logistics' },

  // Intra-operative
  // CLEANER belongs here: /api/cleaning/start REQUIRES role CLEANER, and its
  // only UI is on this page. Without the module the one feature built purely
  // for cleaners was unreachable by cleaners — which is why between-case
  // cleaning times were never being recorded.
  { id: 'theatre-reception', label: 'Theatre Reception', paths: ['/dashboard/theatre-reception'], defaultRoles: ['SCRUB_NURSE', 'RECOVERY_ROOM_NURSE', 'SURGEON', 'CONSULTANT_SURGEON', 'ANAESTHETIST', 'CONSULTANT_ANAESTHETIST', 'CLEANER'], category: 'Intra-Op' },
  { id: 'holding-area', label: 'Holding Area', paths: ['/dashboard/holding-area'], defaultRoles: ['SCRUB_NURSE', 'PORTER', 'ANAESTHETIST', 'CONSULTANT_ANAESTHETIST', 'SURGEON', 'CONSULTANT_SURGEON'], category: 'Intra-Op' },
  // Mid-procedure requests for extra items. Both post additions to the case's
  // existing pack-amendment flow (/api/surgeries/[id]/pack), which notifies the
  // pharmacy and the consumable pack providers — so a request made while the
  // patient is on the table reaches a record instead of being shouted at the
  // theatre door. Ana-extra is the anaesthetist's; Surg-extra is the surgical
  // team's. The route only lets these roles ADD, never withdraw the packed list.
  { id: 'ana-extra', label: 'Ana-extra (intra-op requests)', paths: ['/dashboard/ana-extra'], defaultRoles: ['ANAESTHETIST', 'CONSULTANT_ANAESTHETIST', 'ANAESTHETIC_TECHNICIAN', 'HEAD_OF_ANAESTHESIA'], category: 'Intra-Op' },
  { id: 'surg-extra', label: 'Surg-extra (intra-op requests)', paths: ['/dashboard/surg-extra'], defaultRoles: ['SURGEON', 'CONSULTANT_SURGEON', 'HOUSE_OFFICER', 'REGISTRAR', 'THEATRE_MANAGER', 'SCRUB_NURSE'], category: 'Intra-Op' },
  { id: 'ward-entries', label: 'Ward Escort Log', paths: ['/dashboard/holding-area/ward-entries'], defaultRoles: ['SCRUB_NURSE', 'RECOVERY_ROOM_NURSE'], category: 'Intra-Op' },
  // The ward side of the same handover. Deliberately NOT given to the
  // theatre nursing roles: the desk is scoped to the holder's own ward, and
  // an account with no ward posting sees nothing, so handing it to a scrub
  // nurse would put a permanently empty page in their sidebar. The Ward
  // Escort Log above remains the theatre's view of the same record.
  { id: 'ward-desk', label: 'Ward Desk', paths: ['/dashboard/ward-desk'], defaultRoles: ['WARD_NURSE_IN_CHARGE', 'CLINICAL_HEALTH_ASSISTANT'], category: 'Intra-Op' },
  { id: 'checklists', label: 'WHO Checklists', paths: ['/dashboard/checklists'], defaultRoles: ['SCRUB_NURSE', 'SURGEON', 'CONSULTANT_SURGEON', 'ANAESTHETIST', 'CONSULTANT_ANAESTHETIST'], category: 'Intra-Op' },
  { id: 'equipment-checkout', label: 'Equipment Checkout', paths: ['/dashboard/equipment-checkout'], defaultRoles: ['THEATRE_STORE_KEEPER', 'SCRUB_NURSE', 'ANAESTHETIC_TECHNICIAN'], category: 'Intra-Op' },
  { id: 'medication-tracking', label: 'Med Tracking', paths: ['/dashboard/medication-tracking'], defaultRoles: ['ANAESTHETIST', 'CONSULTANT_ANAESTHETIST', 'PHARMACIST'], category: 'Intra-Op' },
  { id: 'consumable-pack-provider', label: 'Consumable Packs', paths: ['/dashboard/consumable-pack-provider'], defaultRoles: ['CONSUMABLE_PACK_PROVIDER', 'THEATRE_STORE_KEEPER'], category: 'Intra-Op' },
  // Items used for one patient, looked up by PT number. A supplier sees only
  // their own lines — the API scopes it from the signed-in account, not from
  // anything the page sends — and hospital supply staff see all of them.
  { id: 'consumption', label: 'Items Used', paths: ['/dashboard/consumption'], defaultRoles: ['CONSUMABLE_PACK_PROVIDER', 'THEATRE_STORE_KEEPER', 'PROCUREMENT_OFFICER'], category: 'Logistics' },
  // Theatre Supply Unit. Wide by default on purpose: a surgeon who cannot see
  // the shelf books blind, which is the problem the module exists to solve.
  { id: 'theatre-supply', label: 'Theatre Supply Unit', paths: ['/dashboard/theatre-supply'], defaultRoles: [...CLINICAL_CORE, 'THEATRE_STORE_KEEPER', 'PROCUREMENT_OFFICER', 'PHARMACIST', 'CSSD_STAFF', 'CSSD_SUPERVISOR', 'CONSUMABLE_PACK_PROVIDER', 'HOUSE_OFFICER'], category: 'Logistics' },
  // Billing. Narrower than the supply unit: seeing what a patient owes is a
  // cash-desk and management matter, not a clinical one.
  { id: 'theatre-billing', label: 'Theatre Billing', paths: ['/dashboard/theatre-billing'], defaultRoles: ['THEATRE_STORE_KEEPER', 'PROCUREMENT_OFFICER', 'PHARMACIST', ...ADMIN_VIEWERS], category: 'Logistics' },

  // Handover
  { id: 'nurse-handover', label: 'Nurse Handover', paths: ['/dashboard/nurse-handover'], defaultRoles: ['SCRUB_NURSE', 'RECOVERY_ROOM_NURSE'], category: 'Handover' },

  // Post-operative
  { id: 'pacu', label: 'PACU (Recovery)', paths: ['/dashboard/pacu'], defaultRoles: ['RECOVERY_ROOM_NURSE', 'ANAESTHETIST', 'CONSULTANT_ANAESTHETIST'], category: 'Post-Op' },
  // Beside PACU on purpose: it is the same records read from the other end,
  // and it is granted to the same nurses so a supervisor can close a gap
  // instead of receiving a message about it. Sending is gated separately, in
  // src/lib/recoveryChase/access.ts.
  { id: 'recovery-chase', label: 'Recovery Records Outstanding', paths: ['/dashboard/recovery-chase'], defaultRoles: ['RECOVERY_ROOM_NURSE', 'SCRUB_NURSE', 'INFECTION_CONTROL_NURSE', 'ANAESTHETIST', 'CONSULTANT_ANAESTHETIST', 'HEAD_OF_ANAESTHESIA'], category: 'Post-Op' },

  // Radiology sits in Pre-Op because that is when the great majority of these
  // are asked for, but the worklist itself spans the whole case — including the
  // intra-operative films, which are the ones that cannot wait.
  // Everybody. A nurse who cannot get on the network cannot use any of the
  // rest of this, so gating it by role would gate the thing people need
  // precisely when they have nothing else.
  { id: 'theatre-wifi', label: 'Theatre Wi-Fi', paths: ['/dashboard/theatre-wifi'], defaultRoles: ['*'], category: 'Overview' },
  { id: 'radiology', label: 'Radiology', paths: ['/dashboard/radiology'], defaultRoles: ['RADIOLOGIST', 'RADIOGRAPHER', 'SURGEON', 'CONSULTANT_SURGEON', 'HOUSE_OFFICER', 'ANAESTHETIST', 'CONSULTANT_ANAESTHETIST', ...ADMIN_VIEWERS], category: 'Pre-Op' },
  // Requesting laboratory investigations for a booked case. The API existed
  // from the beginning and nothing in the application called it, so nothing
  // ever reached the laboratory's worklist.
  { id: 'investigations', label: 'Request Investigations', paths: ['/dashboard/investigations'], defaultRoles: ['SURGEON', 'CONSULTANT_SURGEON', 'HOUSE_OFFICER', 'ANAESTHETIST', 'CONSULTANT_ANAESTHETIST', 'BOOKING_OFFICER', 'SCRUB_NURSE', 'LABORATORY_STAFF', 'EMERGENCY_LAB_SCIENTIST', ...ADMIN_VIEWERS], category: 'Pre-Op' },

  // Infection control is Post-Op because surveillance is: a wound is looked at
  // on day 3, day 7 and day 30, long after the list has moved on. The audits
  // live with it because they are what the rate is explained by.
  { id: 'infection-control', label: 'Infection Control & QA', paths: ['/dashboard/infection-control'], defaultRoles: ['INFECTION_CONTROL_NURSE', 'SCRUB_NURSE', 'RECOVERY_ROOM_NURSE', 'SURGEON', 'CONSULTANT_SURGEON', 'HOUSE_OFFICER', 'CSSD_SUPERVISOR', ...ADMIN_VIEWERS], category: 'Post-Op' },
  { id: 'transfers', label: 'Patient Transfers', paths: ['/dashboard/transfers'], defaultRoles: ['PORTER', 'RECOVERY_ROOM_NURSE'], category: 'Post-Op' },

  // Lab
  { id: 'emergency-lab-workup', label: 'Emergency Lab Workup', paths: ['/dashboard/emergency-lab-workup'], defaultRoles: ['LABORATORY_STAFF', 'EMERGENCY_LAB_SCIENTIST', 'HAEMATOLOGY_SCIENTIST', 'CHEMICAL_PATHOLOGY_SCIENTIST', 'MICROBIOLOGY_SCIENTIST', 'LABORATORY_TECHNICIAN', 'SURGEON', 'CONSULTANT_SURGEON', 'ANAESTHETIST'], category: 'Lab' },
  // The laboratory's own worklist: results for patients going to theatre, by
  // bench, elective and emergency alike. Surgeons and anaesthetists see it
  // because the result is what they are waiting for.
  { id: 'laboratory', label: 'Laboratory Results', paths: ['/dashboard/laboratory'], defaultRoles: ['LABORATORY_STAFF', 'EMERGENCY_LAB_SCIENTIST', 'HAEMATOLOGY_SCIENTIST', 'CHEMICAL_PATHOLOGY_SCIENTIST', 'MICROBIOLOGY_SCIENTIST', 'LABORATORY_TECHNICIAN', 'BLOODBANK_STAFF', 'SURGEON', 'CONSULTANT_SURGEON', 'ANAESTHETIST', 'CONSULTANT_ANAESTHETIST', 'HOUSE_OFFICER', ...ADMIN_VIEWERS], category: 'Lab' },

  // Facility & support services
  { id: 'plumbing-water-supply', label: 'Plumbing & Water', paths: ['/dashboard/plumbing-water-supply'], defaultRoles: ['PLUMBER', 'PLUMBING_SUPERVISOR', 'WATER_SUPPLY_SUPERVISOR', 'WORKS_SUPERVISOR'], category: 'Facility' },
  { id: 'power-house', label: 'Power House', paths: ['/dashboard/power-house'], defaultRoles: ['POWER_PLANT_OPERATOR', 'WORKS_SUPERVISOR'], category: 'Facility' },
  { id: 'cssd', label: 'CSSD', paths: ['/dashboard/cssd'], defaultRoles: ['CSSD_STAFF', 'CSSD_SUPERVISOR'], category: 'Facility' },
  { id: 'laundry', label: 'Laundry', paths: ['/dashboard/laundry', '/dashboard/laundry-supervisor'], defaultRoles: ['LAUNDRY_STAFF', 'LAUNDRY_SUPERVISOR', 'SCRUB_CARE_PROVIDER'], category: 'Facility' },
  { id: 'oxygen-control', label: 'Oxygen Control', paths: ['/dashboard/oxygen-control', '/dashboard/oxygen-supervisor'], defaultRoles: ['OXYGEN_UNIT_SUPERVISOR'], category: 'Facility' },
  // Read-only, and open to every role on purpose. oxygen-control above is
  // the oxygen room's WORKSPACE -- filing reports, raising alerts -- and is
  // correctly scoped to them. But "is there oxygen in Theatre 2 right now"
  // is not a workspace question: it is asked by the surgeon deciding whether
  // to start, the anaesthetic technician setting up, the recovery nurse and
  // the porter who just wheeled a cylinder past a dead outlet. Scoping the
  // ANSWER to the people who already know it is how a theatre sets up
  // against a posting that went stale three hours ago.
  { id: 'oxygen-status', label: 'Oxygen Status', paths: ['/dashboard/oxygen-status'], defaultRoles: ['*'], category: 'Facility' },
  { id: 'works-supervisor', label: 'Works Supervisor', paths: ['/dashboard/works-supervisor'], defaultRoles: ['WORKS_SUPERVISOR', 'PLUMBER', 'POWER_PLANT_OPERATOR'], category: 'Facility' },

  // The page has existed since 27 August and was reachable only by typing the
  // URL, because it was never registered here — so in practice nobody could
  // find it and the library stayed empty. Registering costs nothing at load:
  // the App Router code-splits per route, so this entry is a link and the
  // page's JavaScript is fetched only when somebody opens it.
  //
  // Administrators only. It writes files to the theatre server's disk.
  { id: 'music-library', label: 'Theatre Music', paths: ['/dashboard/music-library'], defaultRoles: ['ADMIN', 'SYSTEM_ADMINISTRATOR'], category: 'Facility' },

  // Alerts & safety
  { id: 'alerts', label: 'Alerts', paths: ['/dashboard/alerts'], defaultRoles: ['*'], category: 'Alerts' },
  { id: 'radio', label: 'Theatre Radio', paths: ['/dashboard/radio'], defaultRoles: ['*'], category: 'Alerts' },
  { id: 'walkie-talkies', label: 'Walkie-Talkie Radios', paths: ['/dashboard/walkie-talkies'], defaultRoles: ['*'], category: 'Alerts' },
  // ANAESTHETIC_TECHNICIAN reports here as well as reads: they are the people
  // who find faulty anaesthetic equipment, and previously had no way to say so.
  { id: 'fault-alerts', label: 'Fault Alerts', paths: ['/dashboard/fault-alerts'], defaultRoles: ['BIOMEDICAL_ENGINEER', 'BIOMEDICAL_TECHNICIAN', 'WORKS_SUPERVISOR', 'ELECTRICAL_TECHNICIAN', 'PLUMBER', 'ANAESTHETIC_TECHNICIAN'], category: 'Alerts' },
  { id: 'emergency-alerts', label: 'Emergency Alerts', paths: ['/dashboard/emergency-alerts'], defaultRoles: [...CLINICAL_CORE], category: 'Alerts' },
  { id: 'mortality', label: 'Mortality Registry', paths: ['/dashboard/mortality'], defaultRoles: [...ADMIN_VIEWERS, 'SURGEON', 'CONSULTANT_SURGEON', 'ANAESTHETIST', 'CONSULTANT_ANAESTHETIST'], category: 'Alerts' },
  { id: 'anonymous-tips', label: 'Anonymous Tips (Submit)', paths: ['/dashboard/anonymous-tips'], defaultRoles: ['*'], category: 'Alerts' },
  { id: 'security-reports', label: 'Security Reports (Submit)', paths: ['/dashboard/security-reports'], defaultRoles: ['*'], category: 'Alerts' },

  // Inventory
  { id: 'inventory', label: 'Inventory', paths: ['/dashboard/inventory'], defaultRoles: ['THEATRE_STORE_KEEPER', 'PROCUREMENT_OFFICER', 'SCRUB_NURSE'], category: 'Inventory' },
  { id: 'sub-stores', label: 'Sub-Stores', paths: ['/dashboard/sub-stores'], defaultRoles: ['THEATRE_STORE_KEEPER', 'PROCUREMENT_OFFICER'], category: 'Inventory' },

  // Reports & administration
  { id: 'announcements', label: 'Announcements', paths: ['/dashboard/announcements'], defaultRoles: ['*'], category: 'Reports' },
  { id: 'theatre-meals', label: 'Theatre Meals', paths: ['/dashboard/theatre-meals'], defaultRoles: ['THEATRE_CAFETERIA_MANAGER'], category: 'Reports' },
  { id: 'staff-effectiveness', label: 'Staff Effectiveness', paths: ['/dashboard/reports/staff-effectiveness'], defaultRoles: ADMIN_VIEWERS, category: 'Reports' },
  { id: 'reports', label: 'Reports & Analytics', paths: ['/dashboard/reports'], defaultRoles: ADMIN_VIEWERS, category: 'Reports' },
  // The NHIA desk is in the roles deliberately: the list of items that keep
  // coming back is theirs to act on, and a report they cannot open is a
  // report nobody acts on.
  { id: 'insurance-coverage', label: 'Insurance Coverage', paths: ['/dashboard/reports/insurance-coverage'], defaultRoles: [...ADMIN_VIEWERS, 'NHIA_PHARMACY', 'PHARMACIST', 'HEAD_OF_PHARMACY'], category: 'Reports' },
  // Operative workload by size, month, subspecialty and unit. Same audience
  // as the other reports: it is a management view of the whole hospital's
  // theatre activity, not a clinical screen.
  { id: 'case-mix', label: 'Case Mix', paths: ['/dashboard/case-mix'], defaultRoles: ADMIN_VIEWERS, category: 'Reports' },
  // Every clinician reaches the research module; what they can SEE inside it
  // is their own cases unless the Theatre Research Board has granted wider
  // scope (src/lib/research/scope.ts). The board itself is listed because
  // the applications are reviewed on this screen.
  { id: 'research', label: 'Research & Analytics', paths: ['/dashboard/research'], defaultRoles: [...ADMIN_VIEWERS, ...RESEARCH_BOARD_ROLES, 'SURGEON', 'CONSULTANT_SURGEON', 'ANAESTHETIST', 'CONSULTANT_ANAESTHETIST', 'HOUSE_OFFICER'], category: 'Reports' },
  { id: 'presentation', label: 'Presentation', paths: ['/dashboard/presentation'], defaultRoles: ADMIN_VIEWERS, category: 'Reports' },
  { id: 'training', label: 'Staff Training', paths: ['/training'], defaultRoles: ['*'], category: 'Reports' },
  { id: 'settings', label: 'Settings', paths: ['/dashboard/settings'], defaultRoles: ['*'], category: 'Reports' },
  // Listed BEFORE nothing in particular, but gated separately from Settings:
  // 'settings' is open to everyone, and what the hospital charges patients is
  // not an ordinary clinical setting. The API enforces the same roles, so the
  // menu entry is convenience rather than the boundary.
  { id: 'price-master', label: 'Price Master', paths: ['/dashboard/settings/price-master'], defaultRoles: [], category: 'Admin' },

  // Automatic reminders on WhatsApp. Empty defaultRoles, as with the other
  // administrative screens: the full-access roles reach it by bypass and
  // anybody else has to be granted it deliberately. Deciding what the hospital
  // sends to every member of staff is not something to hand out by default.
  { id: 'whatsapp-reminders', label: 'WhatsApp Reminders', paths: ['/dashboard/settings/whatsapp'], defaultRoles: [], category: 'Admin' },

  // Imprest Management and Retirement
  // ---------------------------------
  // `defaultRoles: []` on purpose: imprest access follows an assigned imprest
  // DUTY (ImprestRoleAssignment), never a clinical role. The API enforces this
  // independently — see lib/imprest/access.ts — so the sidebar entry appearing
  // for an admin never implies the route will serve them.
  { id: 'imprest', label: 'Imprest Register', paths: ['/dashboard/imprest'], defaultRoles: [], category: 'Imprest' },
  { id: 'imprest-expenditure', label: 'Expenditure', paths: ['/dashboard/imprest/expenditure'], defaultRoles: [], category: 'Imprest' },
  { id: 'imprest-retirement', label: 'Retirement', paths: ['/dashboard/imprest/retirement'], defaultRoles: [], category: 'Imprest' },
  { id: 'imprest-duties', label: 'Imprest Duties', paths: ['/dashboard/imprest/duties'], defaultRoles: [], category: 'Imprest' },

  // Admin-only modules (cannot be granted; gated separately)
  { id: 'users', label: 'User Management', paths: ['/dashboard/users'], defaultRoles: [], category: 'Admin' },
  { id: 'surgical-catalog', label: 'Surgical Catalog', paths: ['/dashboard/admin/surgical-catalog'], defaultRoles: ['CONSUMABLE_PACK_PROVIDER', 'PHARMACIST', 'NHIA_PHARMACY'], category: 'Admin' },
  // Where one item sits in the catalogue under several names. Readable by
  // the two pharmacies and the pack providers, because they are the ones
  // who notice; only an administrator or the theatre manager may retire a
  // row, which the route enforces rather than the menu.
  { id: 'catalogue-duplicates', label: 'Catalogue Duplicates', paths: ['/dashboard/admin/catalogue-duplicates'], defaultRoles: ['ADMIN', 'SYSTEM_ADMINISTRATOR', 'THEATRE_MANAGER', 'CONSUMABLE_PACK_PROVIDER', 'PHARMACIST', 'NHIA_PHARMACY'], category: 'Admin' },
  { id: 'surgical-packs', label: 'Surgical Packs', paths: ['/dashboard/admin/surgical-packs'], defaultRoles: ['CONSUMABLE_PACK_PROVIDER', 'PHARMACIST'], category: 'Admin' },
  { id: 'disciplinary-queries', label: 'Disciplinary Queries', paths: ['/dashboard/disciplinary-queries'], defaultRoles: [], category: 'Admin' },
  { id: 'late-bookings', label: 'Late Bookings', paths: ['/dashboard/late-bookings'], defaultRoles: [], category: 'Admin' },
  { id: 'booking-performance', label: 'Booking Performance', paths: ['/dashboard/booking-performance'], defaultRoles: [], category: 'Admin' },
  { id: 'duty-performance', label: 'Duty Performance', paths: ['/dashboard/duty-performance'], defaultRoles: [], category: 'Admin' },
  // What each surgeon, assistant and anaesthetist ACTUALLY did, from the team
  // confirmed after each case. defaultRoles is empty like its neighbours: this
  // names individuals against a count of their work, and who may read it is
  // decided in the route, which also lets any signed-in person read their own
  // record without being able to read anybody else's.
  { id: 'operating-record', label: 'Operating Record', paths: ['/dashboard/operating-record'], defaultRoles: [], category: 'Admin' },
  { id: 'anonymous-tips-review', label: 'Review Anonymous Tips', paths: ['/dashboard/anonymous-tips/view'], defaultRoles: [], category: 'Admin' },
  { id: 'security-reports-review', label: 'Review Security Reports', paths: ['/dashboard/security-reports/view'], defaultRoles: [], category: 'Admin' },
  { id: 'theatre-audit', label: 'Theatre Audit', paths: ['/dashboard/theatre-audit'], defaultRoles: [...ADMIN_VIEWERS], category: 'Admin' },

  // The Theatre Users Committee reviewing a draft policy.
  //
  // THIS IS THE OWNER'S SIDE ONLY -- import, the round, invitations,
  // participation, the proposed changes and the exports. The committee
  // members who answer do NOT come through here: they open /policy-review,
  // outside /dashboard, with a token from WhatsApp or with their own
  // sign-in. Putting the reviewer flow under this path would have had
  // canAccessPath() refuse a surgeon the one page the general link exists
  // to give them.
  //
  // ADMIN_VIEWERS appear here as OBSERVERS, which this list cannot express:
  // they may read a synthesis the Chairman has released, and nothing else.
  // That split is enforced server-side in src/lib/policy/access.ts, which
  // is also where a named deputy is granted the module one person at a time
  // rather than by widening this line.
  { id: 'policy-review', label: 'Policy Review', paths: ['/dashboard/policy-review'], defaultRoles: ['THEATRE_CHAIRMAN', ...ADMIN_VIEWERS], category: 'Admin' },
];

/**
 * Catalogue paths that are access-control PREFIXES with no page of their own.
 *
 * `/dashboard/cssd` gates `/dashboard/cssd/inventory` but is not itself
 * navigable; `/dashboard/imprest/expenditure` is a grant key, the real form
 * being at `/dashboard/imprest/<id>/expenditure/new`.
 *
 * This list exists because the offline warm-up prefetched every path in the
 * catalogue as though it were a page, so each prefix produced a 404 in the
 * console on every load. `scripts/offline-tests/test-module-paths.js` checks
 * this list against the filesystem in both directions, so it cannot drift as
 * pages are added or removed.
 */
export const PREFIX_ONLY_PATHS: string[] = [
  '/dashboard/power-house',
  '/dashboard/cssd',
  '/dashboard/laundry-supervisor',
  '/dashboard/works-supervisor',
  '/dashboard/imprest/expenditure',
];

/** Catalogue paths that really are pages — what the offline warm-up should fetch. */
export const NAVIGABLE_MODULE_PATHS: string[] = Array.from(
  new Set(MODULES.flatMap((m) => m.paths))
).filter((p) => !PREFIX_ONLY_PATHS.includes(p));

// Modules that may be granted by admins via the access editor.
// Admin-only modules are excluded — those follow role membership only.
export const GRANTABLE_MODULES = MODULES.filter(m => m.category !== 'Admin');

export function isFullAccessRole(role: string | undefined | null): boolean {
  return !!role && (FULL_ACCESS_ROLES as readonly string[]).includes(role);
}

/**
 * Returns the set of module IDs visible to the user.
 * - Full-access roles get every module.
 * - Otherwise: union of (modules whose defaultRoles contain the user's role
 *   OR is '*') and (per-user grants).
 */
export function resolveAllowedModuleIds(
  role: string | undefined | null,
  extraModules: string[] = []
): Set<string> {
  if (isFullAccessRole(role)) {
    return new Set(MODULES.map(m => m.id));
  }
  // A senior role also gets everything its junior role gets, so a consultant
  // surgeon never sees fewer modules than a resident surgeon.
  const roles = effectiveRoles(role);
  const ids = new Set<string>();
  for (const m of MODULES) {
    if (m.defaultRoles.includes('*') || roles.some((r) => m.defaultRoles.includes(r))) {
      ids.add(m.id);
    }
  }
  for (const id of extraModules) ids.add(id);
  return ids;
}

/**
 * True if the user may use the given module — role default OR admin grant.
 * Use this in API routes instead of hard-coding role lists, so that access
 * granted in /dashboard/admin/access actually takes effect server-side.
 */
export function hasModuleAccess(
  role: string | undefined | null,
  extraModules: string[] | undefined | null,
  moduleId: ModuleId
): boolean {
  return resolveAllowedModuleIds(role, extraModules ?? []).has(moduleId);
}

/**
 * True if the given path is reachable for this role + grants.
 * Unmapped paths default to allowed (we only restrict paths a module claims).
 */
export function canAccessPath(
  role: string | undefined | null,
  extraModules: string[],
  path: string
): boolean {
  if (isFullAccessRole(role)) return true;
  // Find the most specific module claiming this path.
  let claimed: AppModule | undefined;
  for (const m of MODULES) {
    for (const p of m.paths) {
      if (path === p || path.startsWith(p + '/')) {
        if (!claimed || m.paths.find(pp => pp.length > (claimed!.paths[0]?.length ?? 0))) {
          claimed = m;
        }
      }
    }
  }
  if (!claimed) return true; // path not mapped to any module
  if (claimed.defaultRoles.includes('*')) return true;
  if (effectiveRoles(role).some((r) => claimed!.defaultRoles.includes(r))) return true;
  return extraModules.includes(claimed.id);
}
