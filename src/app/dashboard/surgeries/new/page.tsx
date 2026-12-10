'use client';

import DepositNotice from '@/components/DepositNotice';
import SavedCaseDeposit from '@/components/SavedCaseDeposit';
import {
  pick,
  forServer,
  isWorthResuming,
  CONSENT_DRAFT_KEY,
  type BookingDraft,
} from '@/lib/booking/draftState';
import {
  BOOKABLE_PAYER_CATEGORIES, PAYER_DESCRIPTION, PAYER_LABEL,
  PAYER_REQUIRED_MESSAGE, isInsuredPayer,
} from '@/lib/payer/categories';
import {
  ADMISSION_TYPE_OPTIONS,
  ADMISSION_MISSING_MESSAGE,
  admissionTypeChosen,
  admissionTypeFromDraft,
  isDayCaseFrom,
  postOpDestinationFor,
  type AdmissionType,
} from '@/lib/booking/admissionType';
import { planUpload, compressionSummary } from '@/lib/consentCompression';
import { compressConsentImage, readFileUnchanged } from '@/lib/consentCompressionBrowser';
import SpecialNeedsPicker, {
  type ChosenNeed,
  type CatalogueItem,
} from '@/components/SpecialNeedsPicker';
import { bundleFor, needsLocalAnaestheticChoice } from '@/lib/specialNeeds/bundle';
import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { takeQueuedResume, hasQueuedResume } from '@/lib/booking/resumeQueued';
import { discardQueuedCreate } from '@/lib/offlineStore';
import ScheduleConflictDialog from '@/components/scheduling/ScheduleConflictDialog';
import { ArrowLeft, Calendar, User, Stethoscope, AlertCircle, Users, Plus, Trash2, AlertTriangle, Zap, CheckCircle, Package, Pill, FileText, Copy, Check, X, UserPlus, FileSignature, Phone, Camera, PenLine } from 'lucide-react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
const SmartTextInput = dynamic(() => import('@/components/SmartTextInput'), { ssr: false });
import SurgicalTeamMemberPicker from '@/components/SurgicalTeamMemberPicker';
import PhoneLink from '@/components/PhoneLink';
import ConsentFormFields, { consentSignatureGap, emptyConsentForm, isConsentSigned, type ConsentForm } from '@/components/ConsentFormFields';
import {
  consentSatisfiesBooking,
  PAPER_DECLARATION_DETAIL,
  PAPER_DECLARATION_LABEL,
} from '@/lib/consent/paperDeclaration';
import { formatAge } from '@/lib/age';
import {
  assistantsAsTeamMembers, gradeForAccountRole, mergeTeamMembers, primaryAssistantId,
  TEAM_GRADES, type TeamGrade,
} from '@/lib/surgery/assistants';
import { queryElectiveTime } from '@/lib/theatreOps/clock';
import { isAneLocation } from '@/lib/theatre/sites';
import { NoPaperPrescriptionWarning } from '@/components/NoPaperPrescriptionWarning';
import SurgicalPackPicker, { type PackPickerPayload } from '@/components/SurgicalPackPicker';
import ProcedurePicker from '@/components/ProcedurePicker';
import { raiseBlock } from '@/lib/blockers/raise';
import { SUBSPECIALTIES } from '@/lib/procedures/catalogue';
import { surgeonMatchesSubspecialty } from '@/lib/subspecialtyMatch';
import { isOfflineQueued, queuedMessage } from '@/lib/offlineResponse';
import { MIN_OVERRIDE_REASON } from '@/lib/preopRequirements';
import { notify } from '@/lib/notifications';
import { bookingGate, isFormUsable, type PriorCase } from '@/lib/bookingGate';
import PatientContactRequired from '@/components/PatientContactRequired';
import BookingGateNotice from '@/components/BookingGateNotice';
import {
  BOOKING_STEP_LABELS,
  LAST_BOOKING_STEP,
  bookingStepIdAt,
  bookingStepIndexOf,
} from '@/lib/booking/bookingSteps';

type SurgeryType = 'ELECTIVE' | 'URGENT' | 'EMERGENCY';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dayName = (d: number) => DAY_NAMES[d] || `Day ${d}`;

interface Patient {
  id: string;
  name: string;
  // A patient has one of these two, not necessarily the folder number.
  folderNumber: string | null;
  ptNumber: string | null;
  age: number;
  ageUnit?: string;
  gender: string;
  ward: string;
  /**
   * How this person is reached. Carried on the picker row rather than fetched
   * when one is chosen, so the form can say whether the patient is reachable
   * the instant they are selected — a round trip here is a second of somebody
   * staring at a form that has not yet told them it is going to refuse.
   */
  phoneNumber?: string | null;
  caregiverName?: string | null;
  caregiverPhone?: string | null;
}

interface Surgeon {
  id: string;
  fullName: string;
  role?: string;
  staffCode?: string | null;
  /** Free text on the staff record, e.g. "Surgery (Ophthalmic)". Mapped to a
   *  booking subspecialty by lib/subspecialtyMatch. */
  department?: string | null;
}

interface TeamMember {
  name: string;
  role: 'CONSULTANT' | 'SENIOR_REGISTRAR' | 'REGISTRAR' | 'HOUSE_OFFICER';
  userId?: string | null;   // Linked staff record (when picked from DB)
  staffCode?: string | null;
}

/**
 * Another unit joining this case, and the surgeon coming from it.
 *
 * surgeonId may be null and the booking still stands: a visiting surgeon from
 * another hospital has no account here and is exactly the case joint booking
 * exists for. A null costs the dashboard entry, never the name on the list —
 * which is why the form says so rather than refusing the row.
 */
interface ParticipatingUnit {
  unit: string;
  surgeonName: string;
  surgeonId: string | null;
  staffCode?: string | null;
  /** What this unit is being asked for: "vascular control", "flap cover". */
  role: string;
}

type OnDutyMember = {
  userId: string;
  name: string;
  role: string;
  staffCode: string | null;
  phoneNumber: string | null;
  seniorityLevel: string | null;
};

type AnaesthetistContact = {
  userId: string;
  name: string;
  phone: string | null;
  seniority: string | null;
  role: string | null;
};

/**
 * The anaesthetists rostered to THIS list's surgical specialty for the day, as
 * distinct from whoever holds the shift. A CTU list is anaesthetised by the
 * cardiothoracic team; the on-duty lookup answers a different question, so both
 * are shown.
 */
type AnaesthetistTeam = {
  subspecialty: string | null;
  consultant: AnaesthetistContact | null;
  seniorRegistrar: AnaesthetistContact | null;
  registrar: AnaesthetistContact | null;
  members: AnaesthetistContact[];
  source: 'subspecialty' | 'on-call' | 'none';
};

type OnDutyTeam = {
  date: string;
  shift: string;
  team: {
    anaesthetist: OnDutyMember | null;
    anaestheticTechnician: OnDutyMember | null;
    scrubNurse: OnDutyMember | null;
    cleaner: OnDutyMember | null;
    porter: OnDutyMember | null;
  };
  candidates?: {
    anaesthetists: OnDutyMember[];
    anaestheticTechnicians: OnDutyMember[];
    nurses: OnDutyMember[];
    cleaners: OnDutyMember[];
    porters: OnDutyMember[];
  };
  rostersFound: number;
};

interface Theatre {
  id: string;
  name: string;
  location: string;
  status: string;
}

interface SurgicalUnitSchedule {
  id: string;
  dayOfWeek: number;
  theatreId: string;
  theatreName: string;
}

interface SurgicalUnit {
  id: string;
  name: string;
  subspecialty: string;
  location: string;
  active: boolean;
  schedules: SurgicalUnitSchedule[];
}

// Pre-anaesthetic comorbidity tick-list (categorised) and common current-medications list.
// Selections are saved to Patient.comorbidities / Patient.otherMedications and shown
// to the pharmacist as a Clinical Summary on the Pharmacy page.
const COMORBIDITY_GROUPS: { category: string; items: string[] }[] = [
  { category: 'Cardiovascular', items: ['Hypertension', 'Ischemic heart disease', 'Heart failure', 'Arrhythmias', 'Valvular heart disease', 'Cardiomyopathy', 'Peripheral vascular disease', 'Previous myocardial infarction', 'Stroke / TIA history', 'Implanted cardiac device (pacemaker / ICD)'] },
  { category: 'Respiratory / Pulmonary', items: ['Asthma', 'COPD', 'Obstructive sleep apnea', 'Pulmonary fibrosis', 'TB history', 'Active respiratory infection', 'Smoking history', 'Previous pulmonary embolism'] },
  { category: 'Endocrine / Metabolic', items: ['Diabetes mellitus', 'Hyperthyroidism', 'Hypothyroidism', 'Obesity / metabolic syndrome', 'Hypoglycemia history'] },
  { category: 'Renal', items: ['Chronic kidney disease', 'Acute kidney injury', 'Dialysis dependence', 'Electrolyte disturbance'] },
  { category: 'Hepatic', items: ['Chronic liver disease', 'Hepatitis', 'Cirrhosis', 'Portal hypertension', 'Alcohol-related liver disease'] },
  { category: 'Hematologic', items: ['Anemia', 'Coagulopathy', 'Thrombocytopenia', 'Sickle cell disease', 'Bleeding disorder', 'Thromboembolic disease'] },
  { category: 'Neurologic', items: ['Stroke history', 'Seizure disorder', 'Parkinson disease', 'Dementia', 'Neuromuscular disorder', 'Peripheral neuropathy'] },
  { category: 'Infectious', items: ['HIV', 'Hepatitis B', 'Hepatitis C', 'Sepsis', 'Active infection', 'Tuberculosis'] },
  { category: 'Nutritional', items: ['Malnutrition', 'Cachexia', 'Hypoalbuminemia', 'Vitamin deficiency'] },
  { category: 'Gastrointestinal', items: ['Peptic ulcer disease', 'GERD', 'Inflammatory bowel disease', 'Previous abdominal surgery'] },
  { category: 'Musculoskeletal / Functional', items: ['Reduced mobility', 'Frailty', 'Contractures', 'Arthritis'] },
  { category: 'Psychiatric / Cognitive', items: ['Depression', 'Anxiety', 'Psychosis', 'Substance abuse', 'Cognitive impairment'] },
  { category: 'Substance Use', items: ['Smoking', 'Alcohol use', 'Opioid dependence', 'Recreational drug use'] },
  { category: 'Connective tissue / Other', items: ['Steroid use', 'Connective tissue disorder', 'Allergy / atopy'] },
];

const CURRENT_MEDICATION_OPTIONS: string[] = [
  'Anticoagulants (e.g. Warfarin, DOACs, Heparin)',
  'Antiplatelets (e.g. Aspirin, Clopidogrel)',
  'Steroids',
  'Antihypertensives (ACEi / ARB / CCB / Beta-blocker / Diuretic)',
  'Insulin',
  'Oral hypoglycemics',
  'Immunosuppressants',
  'Bronchodilators / inhalers',
  'Antiepileptics',
  'Antidepressants / SSRIs / SNRIs',
  'Antipsychotics',
  'Opioid analgesics',
  'NSAIDs',
  'Herbal / traditional medications',
];


export default function NewSurgeryPage() {
  const router = useRouter();
  const [patients, setPatients] = useState<Patient[]>([]);
  const [surgeons, setSurgeons] = useState<Surgeon[]>([]);
  // Typing a few letters of a name beats scrolling 194 of them on a phone.
  const [surgeonSearch, setSurgeonSearch] = useState('');
  const [consultantSearch, setConsultantSearch] = useState('');
  // The escape hatch. Subspecialty filtering is a convenience, and the moment
  // it becomes a wall — a visiting surgeon, a joint case, a department typed
  // in wrongly years ago — this turns it off.
  const [showAllSurgeons, setShowAllSurgeons] = useState(false);
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  /**
   * A case two or more units operate on together.
   *
   * Kept as its own flag rather than inferred from the list being non-empty,
   * so "booked as a joint case, other units not named yet" can be told apart
   * from a finished single-unit case. The first is a booking somebody has to
   * come back to; the second is done.
   */
  const [isMultidisciplinary, setIsMultidisciplinary] = useState(false);
  const [participatingUnits, setParticipatingUnits] = useState<ParticipatingUnit[]>([]);
  /**
   * "This unit has no registrar / no senior registrar."
   *
   * A compulsory field with no way to say "there is nobody" is a field people
   * defeat: several units genuinely have neither post filled, and without
   * these the surgeon picks the nearest name to get past the form. The unit
   * card would then name somebody who was never on the case — worse than a
   * blank, because a blank is visibly missing and a wrong name is not.
   */
  const [noUnitRegistrar, setNoUnitRegistrar] = useState(false);
  const [noUnitSeniorRegistrar, setNoUnitSeniorRegistrar] = useState(false);
  // The third vacant post. House officers were required on every case
  // with no way to say the post was empty, so a unit without one could
  // not book at all.
  const [noUnitHouseOfficer, setNoUnitHouseOfficer] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // Codes shown to the surgeon after a successful booking, to hand to the patient.
  const [bookedCodes, setBookedCodes] = useState<{
    consumablePackCode?: string | null;
    pharmacyDrugCode?: string | null;
    patientName?: string | null;
    folderNumber?: string | null;
    surgeryId?: string | null;
    /// Things that did not save alongside the booking. The case is booked
    /// either way; these are named so somebody can put them right.
    warnings?: string[];
    /// Sections not yet completed, when the case was booked from section 3.
    /// The case IS on the theatre list; these are due before the morning.
    outstanding?: string[];
  } | null>(null);

  // The identical case the server found already on the list. Holding it here
  // (rather than showing an error) is what turns "press it again" into a
  // decision: the surgeon is shown what exists and chooses.
  const [alreadyBooked, setAlreadyBooked] = useState<{
    id: string;
    scheduledTime?: string | null;
    createdAt?: string | null;
    procedureName?: string | null;
    bookedByName?: string | null;
    consumablePackCode?: string | null;
    pharmacyDrugCode?: string | null;
    patient?: { name?: string | null; folderNumber?: string | null } | null;
  } | null>(null);
  /** False when the clash is a DIFFERENT procedure on the same patient and day. */
  const [alreadyBookedSameProcedure, setAlreadyBookedSameProcedure] = useState(true);
  // ── One section at a time, and it survives an interruption ───────────────
  // The form asks for a great deal, and it used to be all or nothing: a phone
  // that slept or a nurse called away meant starting again at the patient
  // search. Now each section is completed, saved, and the next one opens.
  //
  // Sections are HIDDEN, not unmounted. The submit handler reads its answers
  // out of the DOM with FormData — deliberately, because that is what makes it
  // immune to stale React state — so a section that is not mounted is a section
  // whose answers quietly vanish from the booking.
  // One list, shared with the draft route, so the name this form saves and
  // the name that route accepts cannot drift apart.
  const STEP_NAMES = BOOKING_STEP_LABELS;
  const LAST_STEP = LAST_BOOKING_STEP;
  /**
   * From here the case can be put on the theatre list, with the rest to follow.
   *
   * Index 2 is Team — by then there is a patient, a procedure, a date, a
   * theatre and a surgeon, which is everything theatre needs in order to know
   * a patient is coming. What follows is preparation, and preparation has its
   * own deadline: before the patient is called in the morning.
   *
   * The case for this is in the record. A CTU list of three cases for 21
   * August existed nowhere in either database at midnight, because the surgeon
   * had registered the patients at 10:12 and 10:44 and then died in the safety
   * section — one draft, stuck at step "preop", and a theatre that knew
   * nothing about any of it. Under this flow all three would have been visible
   * from mid-morning, flagged for exactly what they were missing.
   */
  const EARLY_SUBMIT_STEP = 2;
  /**
   * Set by the "Book now" button immediately before the form submits. A ref
   * rather than state because handleSubmit must see it in the same tick — a
   * state update would not have landed by the time the submit handler runs.
   */
  const bookEarlyRef = useRef(false);
  const [step, setStep] = useState(0);
  const stepClass = (n: number) => (n === step ? '' : 'hidden');


  const [draftSavedAt, setDraftSavedAt] = useState<Date | null>(null);
  const [draftSaving, setDraftSaving] = useState(false);
  const [resumable, setResumable] = useState<{ step: string; patientName: string | null; updatedAt: string; data?: BookingDraft } | null>(null);

  const lastPayloadRef = useRef<Record<string, unknown> | null>(null);
  const [searchPatient, setSearchPatient] = useState('');
  // Patients the SERVER matched for the current search text. Kept apart from
  // `patients` (the locally held recent list) so that going offline degrades to
  // "the recent ones, instantly" rather than to an empty picker.
  const [remoteMatches, setRemoteMatches] = useState<Patient[]>([]);
  const [searchState, setSearchState] = useState<'idle' | 'searching' | 'done' | 'unavailable'>('idle');
  const [selectedPatientId, setSelectedPatientId] = useState('');

  // ---- The two gates in front of this form -----------------------------
  // Nothing below the patient may be filled in until a patient is chosen, and
  // a patient whose last operation was never marked completed cannot simply be
  // booked again — that puts one person on the theatre list twice, and
  // afterwards nobody can tell which entry is real.
  //
  // null means "not checked yet", which keeps the form SHUT. Opening it while
  // the answer is unknown and shutting it a moment later is worse than
  // waiting: somebody types into a field that then goes dead under them.
  const [priorCases, setPriorCases] = useState<PriorCase[] | null>(null);
  const [completingCase, setCompletingCase] = useState<string | null>(null);
  const [gateError, setGateError] = useState<string | null>(null);
  /**
   * The lookup failed and is not going to answer on its own.
   *
   * Kept apart from `priorCases === null`. The two used to be the same thing,
   * which left the form dead behind a spinner that said "Checking this
   * patient…" for ever and an error message the notice never rendered. A
   * surgeon lost twenty minutes to that on 29 October.
   */
  const [gateFailed, setGateFailed] = useState(false);
  const [gateRetrying, setGateRetrying] = useState(false);
  /** Deliberately carrying on without the check. Cleared on a new patient. */
  const [gateOverride, setGateOverride] = useState(false);

  /**
   * Ask whether this patient has an operation that was never finished.
   *
   * Retried a couple of times before giving up, because the failure this is
   * built for is a momentary one — a server under load, a connection pool at
   * its limit — and the surgeon should not have to press anything for a fault
   * that clears itself in two seconds.
   */
  const checkPriorCases = useCallback(async (patientId: string, attempt = 0) => {
    if (!patientId) { setPriorCases(null); setGateFailed(false); return; }
    if (attempt === 0) {
      setPriorCases(null);
      setGateError(null);
      setGateFailed(false);
    }

    const giveUp = (why: string) => {
      if (attempt < 2) {
        // 600ms, then 1800ms. Long enough for a pool to free a connection,
        // short enough that nobody reaches for the button first.
        const wait = 600 * Math.pow(3, attempt);
        window.setTimeout(() => { void checkPriorCases(patientId, attempt + 1); }, wait);
        return;
      }
      setGateError(why);
      setGateFailed(true);
    };

    try {
      const r = await fetch(`/api/patients/${patientId}/open-surgeries`, { cache: 'no-store' });
      if (!r.ok) {
        giveUp(
          r.status >= 500
            ? `The server could not answer the check (HTTP ${r.status}). This is usually momentary.`
            : `The check was refused (HTTP ${r.status}).`,
        );
        return;
      }
      const d = await r.json();
      setPriorCases(Array.isArray(d.cases) ? d.cases : []);
      setPrevious(d.previous ?? null);
      setGateError(null);
      setGateFailed(false);
    } catch {
      giveUp('Could not reach the server to run the check.');
    }
  }, []);

  /** The surgeon pressing "Try the check again". */
  const retryPriorCases = useCallback(async () => {
    if (!selectedPatientId) return;
    setGateRetrying(true);
    try {
      await checkPriorCases(selectedPatientId);
    } finally {
      setGateRetrying(false);
    }
  }, [selectedPatientId, checkPriorCases]);

  // ---- Details that go stale between admissions -------------------------
  //
  // Name, age and ward are captured once, at the first admission, and then
  // reprinted on every list, wristband and consent form afterwards. A patient
  // booked again six months later is very often on a different ward, and a
  // child's age has simply moved on. Until now the only way to correct that
  // was to leave the booking, find the patient record, edit it and come back —
  // so in practice nobody did, and the theatre list carried the old ward.
  //
  // Offered here, on the booking itself, at the one moment somebody is looking
  // at this patient and knows where they actually are.
  const [previous, setPrevious] = useState<
    { count: number; lastProcedure: string | null; lastDate: string | null } | null
  >(null);
  const [editDetails, setEditDetails] = useState(false);
  const [details, setDetails] = useState({ name: '', age: '', ageUnit: 'years', ward: '' });
  const [savingDetails, setSavingDetails] = useState(false);
  const [detailsMsg, setDetailsMsg] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);

  const selectedPatient = patients.find((p) => p.id === selectedPatientId);

  useEffect(() => {
    // The override belongs to the patient it was granted for. Carrying it to
    // the next patient would silently skip the check for somebody nobody ever
    // decided to skip it for.
    setGateOverride(false);
    void checkPriorCases(selectedPatientId);
  }, [selectedPatientId, checkPriorCases]);

  // Load the chosen patient's details into the editor, and close it again when
  // the patient changes — a half-typed ward must never carry to another person.
  useEffect(() => {
    const p = patients.find((x) => x.id === selectedPatientId);
    setEditDetails(false);
    setDetailsMsg(null);
    if (!p) { setDetails({ name: '', age: '', ageUnit: 'years', ward: '' }); return; }
    setDetails({
      name: p.name ?? '',
      age: p.age == null ? '' : String(p.age),
      ageUnit: p.ageUnit ?? 'years',
      ward: p.ward ?? '',
    });

    // WHO PAYS, carried from the patient record.
    //
    // It is a fact about the person, asked once when they were registered,
    // so the booking should not ask again — asking twice is how the two
    // answers end up different. It stays EDITABLE here: a scheme lapses, a
    // card expires, and the booking is the last moment anybody checks.
    //
    // The patient's answer overwrites whatever is in the box, because
    // changing the patient changes whose cover this is. A half-chosen
    // category must never carry to another person, exactly as a half-typed
    // ward must not.
    const fromPatient = (p as { payerCategory?: string | null }).payerCategory;
    setPayerCategory(fromPatient && fromPatient !== 'UNSPECIFIED' ? fromPatient : 'PRIVATE');
    setPayerSchemeId((p as { payerSchemeId?: string | null }).payerSchemeId ?? '');
    setPayerIsNyscCorps(!!(p as { payerIsNyscCorps?: boolean | null }).payerIsNyscCorps);
  }, [selectedPatientId, patients]);

  /** Write the corrected details back to the patient record. */
  const saveDetails = async () => {
    if (!selectedPatientId) return;
    const age = details.age.trim() === '' ? null : Number(details.age);
    if (!details.name.trim()) { setDetailsMsg({ tone: 'bad', text: 'A name is required.' }); return; }
    if (age !== null && (!Number.isFinite(age) || age < 0)) {
      setDetailsMsg({ tone: 'bad', text: 'Age must be a number.' }); return;
    }
    setSavingDetails(true);
    setDetailsMsg(null);
    try {
      const r = await fetch(`/api/patients/${selectedPatientId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: details.name.trim(),
          ...(age === null ? {} : { age }),
          ageUnit: details.ageUnit,
          ward: details.ward.trim(),
        }),
      });
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        setDetailsMsg({ tone: 'bad', text: d.error ?? 'Those details could not be saved.' });
        return;
      }
      const saved = await r.json();
      // Update the list in place so the selector, the summary and anything
      // else reading `patients` all show the corrected details at once.
      setPatients((prev) => prev.map((p) => (p.id === saved.id ? { ...p, ...saved } : p)));
      setDetailsMsg({ tone: 'ok', text: 'Patient details updated.' });
      setEditDetails(false);
    } catch {
      setDetailsMsg({ tone: 'bad', text: 'Could not reach the server to save those details.' });
    } finally {
      setSavingDetails(false);
    }
  };

  /** Close an unfinished case so this booking can go ahead. */
  const completePriorCase = async (surgeryId: string) => {
    setCompletingCase(surgeryId);
    setGateError(null);
    try {
      const r = await fetch(`/api/surgeries/${surgeryId}/complete`, { method: 'POST' });
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        setGateError(d.error ?? 'That operation could not be marked completed.');
        return;
      }
      await checkPriorCases(selectedPatientId);
    } finally {
      setCompletingCase(null);
    }
  };

  const gate = bookingGate({
    patientId: selectedPatientId,
    priorCases,
    patientName: patients.find((p) => p.id === selectedPatientId)?.name ?? null,
    lookupFailed: gateFailed,
    proceedAnyway: gateOverride,
  });
  const formUsable = isFormUsable(gate);
  const [otherSpecialNeeds, setOtherSpecialNeeds] = useState('');
  // Compulsory pre-operative safety labs & risk assessments (Part of booking).
  const [preop, setPreop] = useState({
    recentHb: '', hbSampleAt: '', potassium: '', sodium: '', creatinine: '',
    hbsAgStatus: '', hcvStatus: '', hivStatus: '',
    bpSystolic: '', bpDiastolic: '',
    bleedingRiskLevel: '', nutritionalStatusAtBooking: '', pressureSoreRiskAtBooking: '',
  });
  const setPreopField = (k: keyof typeof preop, v: string) => setPreop((p) => ({ ...p, [k]: v }));
  const [postOpDestination, setPostOpDestination] = useState('');
  // INPATIENT OR DAY CASE. No default: '' means nobody has answered yet,
  // and the form refuses to send until somebody has. The boolean the
  // database holds is derived, never set directly, so the two cannot drift.
  // See src/lib/booking/admissionType.ts for why a checkbox was not enough.
  const [admissionType, setAdmissionType] = useState<AdmissionType | ''>('');
  const isDayCase = isDayCaseFrom(admissionType);
  /**
   * THIS SCREEN BOOKS ELECTIVE CASES. It is not a choice any more.
   *
   * It used to open with a three-way Elective / Urgent / Emergency selector,
   * which asked the booker to classify the case on the one screen where the
   * answer is already known: emergencies have their own fast-track module, built
   * for the minutes an emergency actually has. Offering the choice here meant an
   * emergency could be entered through the long elective form — reaching theatre
   * later, and by the slower of two paths.
   *
   * A constant rather than state: nothing can set it, so nothing can drift.
   */
  const surgeryType: SurgeryType = 'ELECTIVE';
  // Why a case is being booked without its full documentation. Recorded against
  // the case in the booker's name.
  const [preopOverrideReason, setPreopOverrideReason] = useState('');
  const [needsOverride, setNeedsOverride] = useState(false);
  const [anesthesiaType, setAnesthesiaType] = useState<string>('');
  /// Controlled now, because the consumable bundle is derived from them.
  /// Left uncontrolled they would still submit correctly but nothing could
  /// react to them, and the bundle is the whole point.
  /**
   * WHO PAYS. Required, and never defaulted.
   *
   * It decides which counter this case's drugs and consumables are sent to,
   * so a guess here is a trolley that goes to the wrong room rather than a
   * figure on a bill. There is no pre-selected option for the same reason
   * the magnitude has none: a default is an answer nobody gave.
   */
  const [payerCategory, setPayerCategory] = useState<string>('');
  const [payerSchemeId, setPayerSchemeId] = useState<string>('');
  const [payerIsNyscCorps, setPayerIsNyscCorps] = useState(false);
  const [magnitude, setMagnitude] = useState<string>('');
  const [needBloodTransfusion, setNeedBloodTransfusion] = useState(false);
  // How many units. Empty is NOT nought: it means the booker did not say, and
  // the pack rules add the single-unit cover rather than inventing an amount.
  const [bloodUnits, setBloodUnits] = useState('');
  /// Which local anaesthetic, when the anaesthesia is local. NEVER
  /// defaulted: plain and with-adrenaline are not interchangeable.
  const [localAnaestheticId, setLocalAnaestheticId] = useState<string>('');
  const [specialNeeds, setSpecialNeeds] = useState<ChosenNeed[]>([]);
  /// Bundle lines the surgeon took out. Held in a ref rather than state so
  /// removing one does not itself re-run the effect that would restore it.
  const removedBundleIdsRef = useRef<string[]>([]);
  const [catalogueIndex, setCatalogueIndex] = useState<CatalogueItem[]>([]);
  /// What the theatre has configured for each size of case, from Settings.
  /// Null until it has been fetched, which is different from "configured
  /// as empty": applying an empty bundle before the answer arrives would
  /// strip the lines a moment after showing them.
  const [dbBundles, setDbBundles] = useState<Record<string, { itemId: string; quantity: number }[]> | null>(null);
  const [scheduledDate, setScheduledDate] = useState('');
  const [scheduledTime, setScheduledTime] = useState('');
  /// Set when the form moved the start time off a slot that had been taken
  /// while the surgeon was still typing. Shown once, so the change is never
  /// silent — a time that moves without saying so is worse than a clash.
  const [autoMovedTime, setAutoMovedTime] = useState<{ from: string; to: string } | null>(null);
  const [estimatedDuration, setEstimatedDuration] = useState('');
  // The day's list for the chosen theatre, so the form can offer the next
  // free start rather than leaving the surgeon to work it out.
  const [listPlan, setListPlan] = useState<{ suggestedStart: string; cases: Array<{ start: string; end: string }> } | null>(null);

  // Opened whenever a scheduling blocker appears — and openable on demand,
  // because looking at the list BEFORE choosing a time is better than being
  // refused after it.
  const [conflictOpen, setConflictOpen] = useState(false);
  // Carried from the dialog back into the submission: the surgeon has seen
  // the patient's other case and decided this is a separate operation.
  const [allowDuplicateCase, setAllowDuplicateCase] = useState(false);
  const [unit, setUnit] = useState('');
  const [subspecialty, setSubspecialty] = useState('');
  // Held in state so the picker can drive it; still submitted as a form field.
  const [procedureName, setProcedureName] = useState('');
  // Further procedures in the same operation; the principal one stays above.
  const [extraProcedures, setExtraProcedures] = useState<string[]>([]);
  const [selectedSurgeonId, setSelectedSurgeonId] = useState('');
  // One or more unit supervising consultants may be attached to a booking.
  const [supervisingConsultantIds, setSupervisingConsultantIds] = useState<string[]>([]);
  /// Who is assisting. Drawn from a WIDER pool than the operating surgeon:
  /// a case is commonly assisted by a registrar or by the house officer, and
  /// restricting this to consultants would leave the field empty on most
  /// lists and the assistant unrecorded.
  ///
  /// SEVERAL, because most lists here are done by two or three surgeons.
  /// This picker used to REPLACE on every choice — it had a search, an Add
  /// control and removable chips, and held one — so the second and third
  /// surgeon were either not recorded or put in a different section under a
  /// grade, with nothing saying they were operating.
  ///
  /// Surgery.assistantSurgeonId is still one column and still gets the first
  /// of them, so the thirty-odd screens that name "the assistant" are
  /// unchanged. The whole list is written to surgical_team_members, which is
  /// the table buildCaseTeam() reads and the one the "is this case mine?"
  /// clause already searches — so every assistant sees the case on their own
  /// dashboard and can answer for it. See lib/surgery/assistants.ts.
  const [assistantIds, setAssistantIds] = useState<string[]>([]);
  /// Each assistant's grade, keyed by account id. Defaulted from their
  /// account role and shown on the chip, because there is no REGISTRAR
  /// account role in this system to read it from — 194 accounts are plain
  /// SURGEON, covering registrars and senior registrars alike.
  const [assistantGrades, setAssistantGrades] = useState<Record<string, TeamGrade>>({});
  const [assistantSearch, setAssistantSearch] = useState('');
  const [assistantPool, setAssistantPool] = useState<Surgeon[]>([]);
  const [consentForm, setConsentForm] = useState<ConsentForm>(emptyConsentForm());
  /// What this form last filled in for the patient, so a correction made by
  /// hand is never overwritten by a later re-fill. Comparing against the
  /// last value written is the only way to tell "still as we left it" from
  /// "somebody changed it on purpose".
  const autoConsentRef = useRef({ patientName: '', procedureText: '', surgeonName: '' });
  const [theatres, setTheatres] = useState<Theatre[]>([]);
  const [selectedTheatreId, setSelectedTheatreId] = useState('');
  const [locations, setLocations] = useState<string[]>([]);
  const [selectedLocation, setSelectedLocation] = useState('');
  const [surgicalUnits, setSurgicalUnits] = useState<SurgicalUnit[]>([]);
  const [autoSuggestNote, setAutoSuggestNote] = useState('');
  const [onDuty, setOnDuty] = useState<OnDutyTeam | null>(null);
  const [onDutyLoading, setOnDutyLoading] = useState(false);
  const [onDutyError, setOnDutyError] = useState('');
  // Anaesthetists rostered to this list's specialty for the day.
  const [anaesTeam, setAnaesTeam] = useState<AnaesthetistTeam | null>(null);
  const [anaesTeamLoading, setAnaesTeamLoading] = useState(false);

  // Clinical Summary (comorbidities + current medications)
  const [comorbidities, setComorbidities] = useState<string[]>([]);
  const [otherComorbidities, setOtherComorbidities] = useState('');
  const [currentMedications, setCurrentMedications] = useState<string[]>([]);
  const [otherMedications, setOtherMedications] = useState('');

  // Pre-pack plan: surgical consumables (visible to Consumable Pack Provider)
  const [consumableTemplates, setConsumableTemplates] = useState<any[]>([]);
  const [consumableLoading, setConsumableLoading] = useState(false);
  const [selectedConsumables, setSelectedConsumables] = useState<Record<string, { quantity: number; notes?: string }>>({});
  const [packPick, setPackPick] = useState<PackPickerPayload>({ consumableRequests: [], drugDressingRequests: [] });

  // Pre-pack plan: drugs / IV fluids / wound dressing agents (visible to Pharmacy)
  const [drugDressingTemplates, setDrugDressingTemplates] = useState<any[]>([]);
  const [drugDressingLoading, setDrugDressingLoading] = useState(false);
  const [selectedDrugs, setSelectedDrugs] = useState<Record<string, { quantity: number; dosage?: string; route?: string; notes?: string }>>({});

  // Informed Consent upload (file → base64 → posted with surgery)
  const [consentFile, setConsentFile] = useState<{ name: string; mimeType: string; base64: string; size: number } | null>(null);
  /// Shown while the photograph is being re-encoded. On an older phone a
  /// 12 MP image takes a second or two, and a button that does nothing for
  /// two seconds gets pressed again.
  const [consentCompressing, setConsentCompressing] = useState(false);
  /**
   * THE THIRD ROUTE: the form is signed, on paper, in the folder on the ward.
   *
   * Which is how most consent in this hospital actually exists. The form
   * recognised a photograph and an on-screen signature and nothing else, so a
   * surgeon who had properly consented a patient an hour earlier could not
   * book the case without walking back to the ward for the folder and a
   * camera. What that produced was not better consent — it was cases theatre
   * never heard about, which is the failure this module exists to stop.
   *
   * A DECLARATION, not a document, and it buys exactly one thing: the case
   * goes on the list. The holding area still wants the form, and the nurse
   * opens the folder at the pre-operative visit. See
   * lib/consent/paperDeclaration.ts for what happens when she finds nothing.
   */
  const [consentOnPaper, setConsentOnPaper] = useState(false);
  /// "4.8 MB -> 740 KB", so somebody can see it worked.
  const [consentNote, setConsentNote] = useState('');
  const [consentError, setConsentError] = useState<string>('');

  const toggleListItem = (list: string[], setList: (v: string[]) => void, item: string) => {
    setList(list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);
  };

  useEffect(() => {
    fetchPatients();
    fetchSurgeons();
    fetchAssistantPool();
    fetchCatalogue();
    fetchTheatres();
    fetchLocations();
    fetchSurgicalUnits();
    fetchConsumableTemplates();
    fetchDrugDressingTemplates();
  }, []);

  // If we returned here right after registering a new patient, pre-select them
  // so the user can carry on scheduling without searching the list again.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const pid = new URLSearchParams(window.location.search).get('patientId');
    if (pid) setSelectedPatientId(pid);
  }, []);

  async function fetchConsumableTemplates(specialty?: string) {
    setConsumableLoading(true);
    try {
      const url = `/api/admin/consumable-templates?activeOnly=true${specialty ? `&specialty=${encodeURIComponent(specialty)}` : ''}`;
      const r = await fetch(url);
      if (r.ok) setConsumableTemplates(await r.json());
    } catch {} finally { setConsumableLoading(false); }
  }
  async function fetchDrugDressingTemplates() {
    setDrugDressingLoading(true);
    try {
      const r = await fetch('/api/admin/drug-dressing-templates?activeOnly=true');
      if (r.ok) setDrugDressingTemplates(await r.json());
    } catch {} finally { setDrugDressingLoading(false); }
  }

  function toggleConsumable(t: any) {
    setSelectedConsumables((prev) => {
      const next = { ...prev };
      if (next[t.id]) delete next[t.id];
      else next[t.id] = { quantity: t.defaultQuantity ?? 1 };
      return next;
    });
  }
  function setConsumableQty(id: string, q: number) {
    setSelectedConsumables((p) => ({ ...p, [id]: { ...p[id], quantity: Math.max(1, q) } }));
  }
  function toggleDrug(t: any) {
    setSelectedDrugs((prev) => {
      const next = { ...prev };
      if (next[t.id]) delete next[t.id];
      else next[t.id] = { quantity: t.defaultQuantity ?? 1, dosage: t.defaultDosage, route: t.defaultRoute };
      return next;
    });
  }
  function setDrugField(id: string, field: 'quantity' | 'dosage' | 'route' | 'notes', value: any) {
    setSelectedDrugs((p) => ({
      ...p,
      [id]: { ...p[id], [field]: field === 'quantity' ? Math.max(1, Number(value) || 1) : value },
    }));
  }

  async function handleConsentFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    setConsentError('');
    setConsentNote('');
    const file = e.target.files?.[0];
    if (!file) { setConsentFile(null); return; }

    // COMPRESSED BEFORE IT IS READ, using the same policy as the structured
    // consent page rather than a second one written here.
    //
    // A phone produces 4–12 MB per photograph, it is posted as base64 which
    // costs a third on top, and theatre wifi has been measured in hundreds
    // of bytes per second. This form previously read the file whole: it
    // accepted up to 10 MB, which arrives as ~13 MB of JSON and simply does
    // not finish. The booking is then abandoned halfway, which is how a
    // case reaches the morning with no consent attached.
    //
    // planUpload decides; it leaves a PDF alone, passes an already-small
    // photograph through untouched, and only re-encodes what needs it.
    const plan = planUpload(file.size, file.type);

    if (plan.action === 'REJECT') {
      setConsentError(plan.reason);
      setConsentFile(null);
      return;
    }

    setConsentCompressing(true);
    try {
      const prepared =
        plan.action === 'COMPRESS'
          ? await compressConsentImage(file)
          : await readFileUnchanged(file);

      const kept = {
        name: prepared.name,
        mimeType: prepared.mimeType,
        base64: prepared.base64,
        size: prepared.size,
      };
      setConsentFile(kept);
      // Held on the device so a refresh or a crash does not cost a trip
      // back to the patient. It is deliberately not sent to the draft
      // endpoint, which would truncate it — see lib/booking/draftState.
      try {
        localStorage.setItem(CONSENT_DRAFT_KEY, JSON.stringify(kept));
      } catch {
        /* storage full or blocked; the photograph simply is not kept */
      }

      if (prepared.compressedFrom) {
        setConsentNote(compressionSummary(prepared.compressedFrom, prepared.size));
      }
    } catch (err) {
      // The message from compressConsentImage is written for the person
      // holding the phone — take it again, closer, without shadow — so it
      // is shown as it is rather than replaced with something generic.
      setConsentError(err instanceof Error ? err.message : 'Failed to read file.');
      setConsentFile(null);
    } finally {
      setConsentCompressing(false);
    }
  }

  // Reload consumable catalog when subspecialty changes (so the picker can be specialty-filtered)
  useEffect(() => {
    if (subspecialty) fetchConsumableTemplates(subspecialty);
  }, [subspecialty]);

  // The day's list for the chosen theatre. Fetched from the server so the
  // suggestion here and the validation there come from the same function —
  // a form computing its own would eventually offer a time the server rejects.
  useEffect(() => {
    if (!scheduledDate) { setListPlan(null); return; }
    const params = new URLSearchParams({ date: scheduledDate });
    if (selectedTheatreId) params.set('theatreId', selectedTheatreId);
    else if (unit) params.set('unit', unit);
    else { setListPlan(null); return; }

    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/theatre-ops/list-plan?${params.toString()}`);
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled) return;
        setListPlan(data);
        // Take the next free slot when the field is empty, AND move off a
        // time that is no longer free.
        //
        // The second half is the one that matters. A surgeon opens the form,
        // the theatre is empty, 09:00 is offered and accepted — and by the
        // time they finish filling in the patient, somebody else has taken
        // 09:00. Leaving it as typed means booking a clash that the server
        // then refuses, after all the work. Moving it forward is the only
        // answer that is still true when they press Book.
        //
        // A time LATER than the suggestion is left alone: that is a surgeon
        // deliberately booking an afternoon slot, and overwriting it would
        // be the old behaviour everybody disliked.
        setScheduledTime((current) => {
          if (!current) return data.suggestedStart;
          if (!data.suggestedStart) return current;
          if (current < data.suggestedStart) {
            setAutoMovedTime({ from: current, to: data.suggestedStart });
            return data.suggestedStart;
          }
          return current;
        });
      } catch { /* offline — the field simply stays as the surgeon left it */ }
    })();
    return () => { cancelled = true; };
  }, [scheduledDate, selectedTheatreId, unit]);

  /**
   * Apply the magnitude bundle whenever the inputs it depends on change.
   *
   * REPLACES ONLY THE BUNDLED LINES. Anything the surgeon chose themselves
   * survives untouched — changing a case from intermediate to major must
   * not quietly discard the mesh they picked five minutes ago.
   *
   * A line the surgeon REMOVED is not put back either, which is why
   * removals are tracked rather than just absent: taking something out of a
   * standard pack is a decision, and a bundle that restores it on the next
   * keystroke is a bundle nobody can override.
   */
  /**
   * Carry what the booking already knows into the consent form.
   *
   * The patient's name, the procedure and the operating surgeon are on
   * this screen already. Making somebody retype them into the consent is
   * how a consent ends up naming a different operation from the one on
   * the list — and a consent that disagrees with the theatre list is the
   * one thing that stops a case at the holding area.
   *
   * ONLY WHILE IT IS STILL WHAT WE PUT THERE. If the field has been
   * edited by hand it is left alone, because a surgeon writing the full
   * procedure out in longhand for the consent is doing exactly what the
   * form asks ("no abbreviations") and must not have it overwritten when
   * they later change the surgeon on the list.
   *
   * THE DOCTOR'S NAME BESIDE THE SIGNATURE IS DELIBERATELY NOT FILLED.
   * Whoever signs must type their own name. Pre-printing a name next to a
   * signature box attributes a signature to a person who may not be the
   * one taking the consent.
   */
  useEffect(() => {
    const patientName = patients.find((p) => p.id === selectedPatientId)?.name ?? '';
    const surgeonName = surgeons.find((x) => x.id === selectedSurgeonId)?.fullName ?? '';
    const procedureText = [procedureName, ...extraProcedures]
      .map((t) => (t ?? '').trim())
      .filter(Boolean)
      .join(' + ');

    setConsentForm((prev) => {
      const last = autoConsentRef.current;
      const keep = (current: string, previousAuto: string, next: string) =>
        // Blank, or untouched since we filled it: ours to update.
        current.trim() === '' || current === previousAuto ? next : current;

      const updated: ConsentForm = {
        ...prev,
        patientName: keep(prev.patientName, last.patientName, patientName),
        procedureText: keep(prev.procedureText, last.procedureText, procedureText),
        surgeonName: keep(prev.surgeonName, last.surgeonName, surgeonName),
      };

      autoConsentRef.current = { patientName, procedureText, surgeonName };

      // Returning prev unchanged where nothing moved keeps this from
      // re-rendering the signature pads, which would clear them.
      if (
        updated.patientName === prev.patientName &&
        updated.procedureText === prev.procedureText &&
        updated.surgeonName === prev.surgeonName
      ) {
        return prev;
      }
      return updated;
    });
  }, [selectedPatientId, patients, selectedSurgeonId, surgeons, procedureName, extraProcedures]);

  // Fetch what the theatre has configured. Once, on mount: a bundle
  // changed mid-booking should not rewrite a form somebody is typing into.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/special-needs/bundles', { credentials: 'include' });
        if (!res.ok) {
          if (!cancelled) setDbBundles({});
          return;
        }
        const data = await res.json();
        const byMagnitude: Record<string, { itemId: string; quantity: number }[]> = {};
        (data.bundles ?? []).forEach((b: { magnitude: string; lines: { itemId: string; quantity: number }[] }) => {
          if (b.lines?.length) {
            byMagnitude[b.magnitude] = b.lines.map((l) => ({
              itemId: l.itemId,
              quantity: l.quantity,
            }));
          }
        });
        if (!cancelled) setDbBundles(byMagnitude);
      } catch {
        // Offline, or the endpoint is unreachable. Fall back to the
        // built-in lists rather than booking a case that carries nothing.
        if (!cancelled) setDbBundles({});
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (catalogueIndex.length === 0) return;
    // Wait for the answer. Applying the built-in list first and the
    // configured one a moment later makes the lines visibly jump.
    if (dbBundles === null) return;

    const resolved: ChosenNeed[] = [];

    // WHAT THE THEATRE CONFIGURED WINS. These rows are what an
    // administrator set in Settings, and until this existed those edits
    // changed nothing at all — the form read the built-in list instead.
    const configured = dbBundles[magnitude];
    if (configured?.length) {
      const known = new Set(catalogueIndex.map((c) => c.id));
      configured.forEach((l) => {
        if (known.has(l.itemId)) {
          resolved.push({ itemId: l.itemId, quantity: l.quantity, fromBundle: true });
        }
      });
    }

    // The built-in list is the fallback for a magnitude nobody has
    // configured, so a case never silently carries nothing.
    const lines = bundleFor({
      magnitude,
      // Already covered by the configured rows, if there are any.
      transfusionAnticipated: needBloodTransfusion,
      anaesthesiaType: anesthesiaType,
      localAnaestheticName:
        catalogueIndex.find((c) => c.id === localAnaestheticId)?.name ?? null,
    });

    const alreadyResolved = new Set(resolved.map((r) => r.itemId));
    for (const line of lines) {
      // When the theatre has configured this magnitude, only the two
      // CONDITIONAL groups come from the built-in list — transfusion
      // adjuncts and the named local anaesthetic. Those follow decisions
      // on this form rather than the size of the case, so they are not in
      // the table and must still be added on top.
      if (
        configured?.length &&
        line.category !== 'TRANSFUSION_ADJUNCT' &&
        line.category !== 'LOCAL_ANAESTHETIC' &&
        !(line.category === 'GIVING_SET' && /blood/i.test(line.name))
      ) {
        continue;
      }
      const match = catalogueIndex.find(
        (c) =>
          c.category === line.category &&
          c.name === line.name &&
          (line.size === undefined || c.size === line.size),
      );
      // A bundle line with nothing behind it is silently skipped here and
      // caught by specialNeedsBundle.test.ts, which checks every line
      // against the catalogue. Blocking the booking over it would punish
      // the surgeon for a seeding gap.
      if (match && !alreadyResolved.has(match.id)) {
        resolved.push({ itemId: match.id, quantity: line.quantity, fromBundle: true });
        alreadyResolved.add(match.id);
      }
    }

    setSpecialNeeds((prev) => {
      const removed = new Set(removedBundleIdsRef.current);
      const keptManual = prev.filter((p) => !p.fromBundle);
      const manualIds = new Set(keptManual.map((k) => k.itemId));
      const bundled = resolved.filter((r) => !manualIds.has(r.itemId) && !removed.has(r.itemId));
      return [...bundled, ...keptManual];
    });
  }, [magnitude, needBloodTransfusion, anesthesiaType, localAnaestheticId, catalogueIndex, dbBundles]);

  // Auto-fetch on-duty team when scheduledDate + scheduledTime are both set.
  useEffect(() => {
    if (!scheduledDate || !scheduledTime) {
      setOnDuty(null);
      setOnDutyError('');
      return;
    }
    const controller = new AbortController();
    const run = async () => {
      setOnDutyLoading(true);
      setOnDutyError('');
      try {
        const dateTime = `${scheduledDate}T${scheduledTime}`;
        const params = new URLSearchParams({ date: dateTime });
        if (selectedTheatreId) params.set('theatreId', selectedTheatreId);
        const url = `/api/roster/on-duty?${params.toString()}`;
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || `Failed to fetch on-duty team (HTTP ${res.status})`);
        }
        setOnDuty(await res.json());
      } catch (err: any) {
        if (err.name === 'AbortError') return;
        setOnDuty(null);
        setOnDutyError(err.message || 'Failed to fetch on-duty team');
      } finally {
        setOnDutyLoading(false);
      }
    };
    run();
    return () => controller.abort();
  }, [scheduledDate, scheduledTime, selectedTheatreId]);

  /**
   * The specialty's anaesthetist team for the day, from the published roster.
   *
   * Keyed on date + unit/subspecialty rather than the shift: a Tuesday CTU list
   * wants the cardiothoracic anaesthetists rostered that Tuesday, whoever is
   * holding the shift. Needs no time, so it resolves as soon as a date and a
   * unit are chosen.
   */
  useEffect(() => {
    if (!scheduledDate || (!unit && !subspecialty)) { setAnaesTeam(null); return; }
    const controller = new AbortController();
    const run = async () => {
      setAnaesTeamLoading(true);
      try {
        const params = new URLSearchParams({ date: scheduledDate });
        if (subspecialty) params.set('subspecialty', subspecialty);
        if (unit) params.set('unit', unit);
        const res = await fetch(`/api/roster/anaesthetist-team?${params.toString()}`, { signal: controller.signal });
        setAnaesTeam(res.ok ? await res.json() : null);
      } catch (err: any) {
        if (err.name !== 'AbortError') setAnaesTeam(null);
      } finally {
        setAnaesTeamLoading(false);
      }
    };
    run();
    return () => controller.abort();
  }, [scheduledDate, unit, subspecialty]);

  // Elective cases are auto-scheduled: the first case of the day starts at 09:00
  // and each subsequent case is sequenced by the server (15-min grace + 30-min
  // turnover between cases). Lock the displayed time to 09:00 so the on-duty
  // team can be resolved; the server assigns the final sequenced start time.
  useEffect(() => {
    if (surgeryType === 'ELECTIVE') {
      setScheduledTime('09:00');
    }
  }, [surgeryType]);

  // The 200 most recently registered patients: enough that the overwhelming
  // majority of bookings are matched instantly and offline, small enough that
  // the list cannot quietly grow into a megabyte the way the unbounded one was
  // going to. Anyone older is found by typing — see the search effect below.
  const fetchPatients = async () => {
    try {
      const response = await fetch('/api/patients?limit=200');
      if (response.ok) {
        const data = await response.json();
        setPatients(Array.isArray(data) ? data : []);
      }
    } catch (error) {
      console.error('Failed to fetch patients:', error);
    }
  };

  // Offer to resume anything left unfinished. Asked once, on arrival, and
  // phrased around the PATIENT — "continue booking Eneh Abigail?" is a question
  // somebody can answer; "you have a saved draft" is not.
  useEffect(() => {
    // When the page was opened to re-enter a specific queued booking (the
    // "Saved on this device" link), that resume takes the form — do not also
    // offer the ordinary saved-draft banner on top of it.
    if (hasQueuedResume()) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/surgeries/draft');
        if (!res.ok) return;
        const { draft } = await res.json();
        if (!cancelled && draft) {
          setResumable({
            step: draft.step,
            patientName: draft.patientName ?? null,
            updatedAt: draft.updatedAt,
            // CARRIED THROUGH. Without this the banner knew only which step
            // to jump to, which is why resuming restored nothing.
            data: (draft.data ?? undefined) as BookingDraft | undefined,
          });
        }
      } catch {
        // No draft service, no resume offer. The form still works.
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Save the section just completed, then open the next one.
  //
  // The save is awaited but never blocks progress: if it fails the person
  // carries on with a warning rather than being stopped from booking a case
  // because the convenience that protects their typing is unavailable.
  /**
   * Everything worth surviving a refresh, in one place.
   *
   * The old version snapshotted FormData alone, which is only native inputs
   * carrying a name attribute — so the patient, the magnitude, the team, the
   * consent photograph and the special consumables were all absent, because
   * every one of them lives in React state.
   */
  const collectDraft = useCallback((): BookingDraft => {
    const formEl = document.querySelector('form');
    const fields: Record<string, string> = {};
    // forEach rather than for..of: this project targets ES5, where
    // iterating a FormData directly does not compile.
    if (formEl) {
      new FormData(formEl as HTMLFormElement).forEach((v, k) => {
        if (typeof v === 'string') fields[k] = v;
      });
    }

    return {
      selectedPatientId,
      procedureName,
      extraProcedures,
      unit,
      subspecialty,
      selectedTheatreId,
      selectedSurgeonId,
      supervisingConsultantIds,
      assistantIds,
      assistantGrades,
      scheduledDate,
      scheduledTime,
      estimatedDuration,
      payerCategory,
      payerSchemeId,
      payerIsNyscCorps,
      magnitude,
      anesthesiaType,
      localAnaestheticId,
      needBloodTransfusion,
      bloodUnits,
      otherSpecialNeeds,
      postOpDestination,
      isDayCase,
      admissionType,
      teamMembers,
      isMultidisciplinary,
      participatingUnits,
      noUnitRegistrar,
      noUnitSeniorRegistrar,
      noUnitHouseOfficer,
      specialNeeds,
      removedBundleIds: removedBundleIdsRef.current,
      selectedConsumables,
      selectedDrugs,
      consentFile,
      consentForm,
      consentOnPaper,
      preopOverrideReason,
      fields,
    } as BookingDraft;
  }, [
    selectedPatientId, procedureName, extraProcedures, unit, subspecialty,
    selectedTheatreId, selectedSurgeonId, supervisingConsultantIds, assistantIds, assistantGrades,
    scheduledDate, scheduledTime, estimatedDuration,
    payerCategory, payerSchemeId, payerIsNyscCorps, magnitude, anesthesiaType,
    localAnaestheticId, needBloodTransfusion, bloodUnits, otherSpecialNeeds, postOpDestination,
    isDayCase, admissionType, teamMembers, noUnitRegistrar, noUnitSeniorRegistrar,
    noUnitHouseOfficer, specialNeeds,
    selectedConsumables, selectedDrugs, consentFile, consentForm, consentOnPaper, preopOverrideReason,
  ]);

  /** Put a saved draft back into the form. */
  const applyDraft = useCallback((d: BookingDraft, atStep: number) => {
    // pick() keeps a field at its current value when the draft does not
    // mention it, so a draft written before a field existed cannot blank it.
    setSelectedPatientId(pick(d.selectedPatientId, ''));
    setProcedureName(pick(d.procedureName, ''));
    if (d.extraProcedures !== undefined) setExtraProcedures(d.extraProcedures as never);
    setUnit(pick(d.unit, ''));
    setSubspecialty(pick(d.subspecialty, ''));
    setSelectedTheatreId(pick(d.selectedTheatreId, ''));
    setSelectedSurgeonId(pick(d.selectedSurgeonId, ''));
    setSupervisingConsultantIds(pick(d.supervisingConsultantIds, []));
    setAssistantIds(pick(d.assistantIds, []));
    // Grades restore alongside the ids. A draft saved by the previous build
    // has none, and each chip then falls back to the account-role default
    // rather than to a blank select.
    setAssistantGrades(pick(d.assistantGrades, {}) as Record<string, TeamGrade>);
    setScheduledDate(pick(d.scheduledDate, ''));
    setScheduledTime(pick(d.scheduledTime, ''));
    setEstimatedDuration(pick(d.estimatedDuration, ''));
    setPayerCategory(pick(d.payerCategory, ''));
    setPayerSchemeId(pick(d.payerSchemeId, ''));
    setPayerIsNyscCorps(pick(d.payerIsNyscCorps, false));
    setMagnitude(pick(d.magnitude, ''));
    setAnesthesiaType(pick(d.anesthesiaType, ''));
    setLocalAnaestheticId(pick(d.localAnaestheticId, ''));
    setNeedBloodTransfusion(pick(d.needBloodTransfusion, false));
    setBloodUnits(pick(d.bloodUnits, ''));
    setOtherSpecialNeeds(pick(d.otherSpecialNeeds, ''));
    setPostOpDestination(pick(d.postOpDestination, ''));
    // Not pick(): a draft saved before this field existed carries
    // isDayCase:false from the old unchecked box, which is the absence of
    // an answer rather than an answer of "inpatient". It restores as
    // unanswered and the booker is asked once.
    setAdmissionType(admissionTypeFromDraft(d));
    if (d.teamMembers !== undefined) setTeamMembers(d.teamMembers as never);
    if (d.isMultidisciplinary !== undefined) setIsMultidisciplinary(!!d.isMultidisciplinary);
    if (d.participatingUnits !== undefined) setParticipatingUnits(d.participatingUnits as never);
    setNoUnitRegistrar(pick(d.noUnitRegistrar, false));
    setNoUnitSeniorRegistrar(pick(d.noUnitSeniorRegistrar, false));
    setNoUnitHouseOfficer(pick(d.noUnitHouseOfficer, false));
    if (d.specialNeeds !== undefined) setSpecialNeeds(d.specialNeeds as never);
    removedBundleIdsRef.current = pick(d.removedBundleIds, []);
    if (d.selectedConsumables !== undefined) setSelectedConsumables(d.selectedConsumables as never);
    if (d.selectedDrugs !== undefined) setSelectedDrugs(d.selectedDrugs as never);
    // The photograph comes from the device, not from the draft.
    try {
      const stored = localStorage.getItem(CONSENT_DRAFT_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed?.base64) setConsentFile(parsed);
      }
    } catch {
      /* nothing kept, or unreadable */
    }
    if (d.consentForm !== undefined) setConsentForm(d.consentForm as never);
    // NOT pick(). A draft saved before this field existed carries nothing,
    // and restoring it as false is correct: an undertaking about a patient
    // is made by the person booking, never inherited from a blank.
    setConsentOnPaper(d.consentOnPaper === true);
    setPreopOverrideReason(pick(d.preopOverrideReason, ''));

    setStep(atStep);

    // Native inputs with no React state behind them. Applied after a tick
    // so the step has rendered and the elements exist. A file input cannot
    // be assigned to and is skipped.
    setTimeout(() => {
      const el = document.querySelector('form');
      if (!el || !d.fields) return;
      Object.keys(d.fields).forEach((name) => {
        const input = el.querySelector(`[name="${name}"]`) as HTMLInputElement | null;
        if (input && input.type !== 'file' && !input.value) {
          input.value = (d.fields as Record<string, string>)[name];
        }
      });
    }, 80);
  }, []);

  // ── Re-opening a booking that was queued on this device but never saved ─────
  //
  // The list hands one over through sessionStorage (see lib/booking/resumeQueued)
  // when the booker taps its "Saved on this device" / "Not saved" badge. We put
  // everything they typed back into the form — the booking slot included — and
  // remember which stand-in it was, so that once a real case is submitted the
  // original can be discarded instead of lingering as a duplicate.
  const resumeClientIdRef = useRef<string | null>(null);
  const [resumeNotice, setResumeNotice] = useState<{ patientName: string | null; procedureName: string | null } | null>(null);
  useEffect(() => {
    const resume = takeQueuedResume();
    if (!resume) return;
    applyDraft(resume.draft, 0);
    resumeClientIdRef.current = resume.clientId;
    setResumeNotice(resume.label);
  }, [applyDraft]);

  /** Write the draft. Shared by the autosave, by navigation and by page exit. */
  const saveDraft = useCallback(
    async (draft: BookingDraft, atStep: number) => {
      try {
        const res = await fetch('/api/surgeries/draft', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            step: bookingStepIdAt(atStep),
            patientId: draft.selectedPatientId || null,
            patientName: patients.find((pt) => pt.id === draft.selectedPatientId)?.name ?? null,
            data: draft,
          }),
        });
        if (res.ok) setDraftSavedAt(new Date());
      } catch {
        /* offline — the banner says when it last saved */
      }
    },
    [patients],
  );

  /**
   * Autosave, two seconds after the typing stops.
   *
   * Step changes alone were never enough: somebody who fills in half a step
   * and then loses the connection, closes the tab or has the phone kill the
   * app has crossed no step boundary and so had saved nothing at all.
   *
   * The consent photograph is dropped from a BACKGROUND save once the
   * payload is heavy — a megabyte every few seconds on theatre wifi is the
   * same mistake as the uncompressed upload was. It still goes with every
   * step change and with the exit save below, so it is never at risk for
   * long.
   */
  useEffect(() => {
    // Nothing to save yet, and no draft to overwrite with emptiness.
    const draft = collectDraft();
    if (!isWorthResuming(draft)) return;

    const t = setTimeout(() => {
      void saveDraft(forServer(draft), step);
    }, 2000);
    return () => clearTimeout(t);
  });

  /**
   * One last save on the way out.
   *
   * visibilitychange rather than beforeunload: a phone backgrounding the
   * browser frequently never fires beforeunload at all, and that is exactly
   * the case where the typing is about to be lost.
   */
  useEffect(() => {
    const flush = () => {
      if (document.visibilityState !== 'hidden') return;
      const draft = collectDraft();
      if (!isWorthResuming(draft)) return;
      // keepalive so the request survives the page going away.
      try {
        navigator.sendBeacon?.(
          '/api/surgeries/draft',
          new Blob(
            [
              JSON.stringify({
                step: bookingStepIdAt(step),
                patientId: draft.selectedPatientId || null,
                data: forServer(draft),
              }),
            ],
            { type: 'application/json' },
          ),
        );
      } catch {
        /* sendBeacon unavailable; the two-second autosave is the fallback */
      }
    };
    document.addEventListener('visibilitychange', flush);
    return () => document.removeEventListener('visibilitychange', flush);
  }, [collectDraft, step]);

  const goToStep = async (next: number) => {
    // SAVES IN BOTH DIRECTIONS. It used to save only when moving forward,
    // so pressing Back discarded everything typed on the step being left —
    // the one thing somebody pressing Back is certain not to want.
    setDraftSaving(true);
    try {
      await saveDraft(forServer(collectDraft()), next);
    } finally {
      setDraftSaving(false);
    }
    setStep(next);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // ── Search the server as they type ──────────────────────────────────────
  // The local list holds recent patients only, so a patient registered months
  // ago would otherwise be invisible — and a surgeon who cannot find a patient
  // registers them again, which is how a folder number ends up on two records.
  //
  // Debounced, because this fires on a keystroke and the link is often poor.
  // Two characters minimum: one letter matches most of the hospital and costs a
  // round trip to say so.
  useEffect(() => {
    const term = searchPatient.trim();
    if (term.length < 2) {
      setRemoteMatches([]);
      setSearchState('idle');
      return;
    }

    const controller = new AbortController();
    setSearchState('searching');
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/patients?q=${encodeURIComponent(term)}`, {
          signal: controller.signal,
        });
        if (!res.ok) { setSearchState('unavailable'); return; }
        const data = await res.json();
        setRemoteMatches(Array.isArray(data) ? data : []);
        setSearchState('done');
      } catch (e) {
        // An aborted request is this effect superseding itself, not a failure.
        if ((e as Error)?.name === 'AbortError') return;
        // Offline, or the server did not answer. The local list still works,
        // and saying so is better than an empty dropdown with no explanation.
        setSearchState('unavailable');
      }
    }, 300);

    return () => { clearTimeout(timer); controller.abort(); };
  }, [searchPatient]);

  /**
   * Who appears in the two pickers.
   *
   * Two filters, applied in this order: the chosen subspecialty (unless the
   * booker has ticked out of it), then whatever they have typed.
   *
   * Neither filter can hide a surgeon whose department we cannot place — see
   * surgeonMatchesSubspecialty. The failure that matters here is an empty
   * dropdown, not a long one: a booker who cannot find their surgeon stops and
   * rings the theatre, and we are back to paper.
   */
  const matchesTyped = (s: Surgeon, typed: string) => {
    const q = typed.trim().toLowerCase();
    if (!q) return true;
    return (
      (s.fullName || '').toLowerCase().includes(q) ||
      (s.staffCode || '').toLowerCase().includes(q)
    );
  };

  const surgeonsInSubspecialty = useMemo(
    () =>
      showAllSurgeons
        ? surgeons
        : surgeons.filter((s) => surgeonMatchesSubspecialty(s.department, subspecialty)),
    [surgeons, subspecialty, showAllSurgeons],
  );

  const visibleSurgeons = useMemo(
    () => surgeonsInSubspecialty.filter((s) => matchesTyped(s, surgeonSearch)),
    [surgeonsInSubspecialty, surgeonSearch],
  );

  const visibleConsultants = useMemo(
    () =>
      surgeonsInSubspecialty
        .filter((s) => !supervisingConsultantIds.includes(s.id))
        .filter((s) => matchesTyped(s, consultantSearch)),
    [surgeonsInSubspecialty, supervisingConsultantIds, consultantSearch],
  );

  /**
   * Who is still available to add as an assistant.
   *
   * Deliberately NOT narrowed by subspecialty, unlike the surgeon list: a
   * house officer assists whoever is operating that day, and filtering them
   * out by firm would empty the list for most cases.
   */
  const visibleAssistants = useMemo(
    () =>
      assistantPool
        .filter((s) => !assistantIds.includes(s.id))
        .filter((s) => s.id !== selectedSurgeonId)
        .filter((s) =>
          assistantSearch.trim()
            ? (s.fullName || '').toLowerCase().includes(assistantSearch.trim().toLowerCase())
            : true,
        ),
    [assistantPool, assistantIds, assistantSearch, selectedSurgeonId],
  );

  /**
   * The assistants as people, in the order they were added.
   *
   * Built from the pool so the NAME travels with the booking: a team row
   * holding only an id reads as a blank line on any list printed by a node
   * that has not yet synced that account, and the list is printed the night
   * before. Anyone no longer in the pool is dropped rather than stored
   * nameless.
   */
  const chosenAssistants = useMemo(
    () => assistantIds
      .map((id) => {
        const a = assistantPool.find((x) => x.id === id);
        return a
          ? { userId: a.id, name: a.fullName, grade: assistantGrades[id] ?? gradeForAccountRole(a.role) }
          : null;
      })
      .filter((a): a is { userId: string; name: string; grade: TeamGrade } => a !== null),
    [assistantIds, assistantGrades, assistantPool],
  );

  const fetchSurgeons = async () => {
    try {
      // Only roles that exist in the UserRole enum can act as the operating surgeon.
      // (Trainee grades aren't separate enum values in this system; consultants and trainees
      //  all sit under SURGEON. House officers are added via the team-member picker, not here.)
      const response = await fetch('/api/users?roles=SURGEON,CONSULTANT_SURGEON&status=APPROVED&slim=1');
      if (response.ok) {
        const data = await response.json();
        const list = Array.isArray(data) ? data : (data?.users ?? []);
        list.sort((a: Surgeon, b: Surgeon) => (a.fullName || '').localeCompare(b.fullName || ''));
        setSurgeons(list);
      } else {
        console.error('fetchSurgeons HTTP', response.status);
      }
    } catch (error) {
      console.error('Failed to fetch surgeons:', error);
    }
  };

  /**
   * The pool an assistant can be chosen from.
   *
   * Surgeons and consultant surgeons, plus HOUSE OFFICERS — who assist on
   * most lists and whose name belongs on the case for the same reasons the
   * surgeon's does: the unit card, the review watch and the audit summons
   * all read the team.
   */
  /**
   * The catalogue, loaded once so the bundle can be resolved to real ids.
   *
   * The picker loads its own copy for the dropdown; this one exists because
   * bundleFor() returns category/name/size and the case needs itemIds.
   */
  const fetchCatalogue = async () => {
    try {
      const res = await fetch('/api/special-needs/catalogue', { credentials: 'include' });
      if (!res.ok) return;
      const data = await res.json();
      setCatalogueIndex(data.items ?? []);
    } catch {
      /* offline: the bundle simply cannot be applied, and the surgeon adds
         what they need by hand. Better than blocking the booking. */
    }
  };

  const fetchAssistantPool = async () => {
    try {
      const response = await fetch(
        '/api/users?roles=SURGEON,CONSULTANT_SURGEON,HOUSE_OFFICER&status=APPROVED&slim=1',
      );
      if (!response.ok) {
        console.error('fetchAssistantPool HTTP', response.status);
        return;
      }
      const data = await response.json();
      const list: Surgeon[] = Array.isArray(data) ? data : (data?.users ?? []);
      list.sort((a, b) => (a.fullName || '').localeCompare(b.fullName || ''));
      setAssistantPool(list);
    } catch (error) {
      console.error('Failed to fetch the assistant pool:', error);
    }
  };

  const fetchTheatres = async () => {
    try {
      const response = await fetch('/api/theatres');
      if (response.ok) {
        const data = await response.json();
        if (Array.isArray(data)) setTheatres(data);
      }
    } catch (error) {
      console.error('Failed to fetch theatres:', error);
    }
  };

  const fetchLocations = async () => {
    try {
      const response = await fetch('/api/locations');
      if (response.ok) {
        const data = await response.json();
        if (Array.isArray(data)) setLocations(data);
      }
    } catch (error) {
      console.error('Failed to fetch locations:', error);
    }
  };

  const fetchSurgicalUnits = async () => {
    try {
      const response = await fetch('/api/surgical-units?activeOnly=true');
      if (response.ok) {
        const data = await response.json();
        if (Array.isArray(data)) setSurgicalUnits(data);
      }
    } catch (error) {
      console.error('Failed to fetch surgical units:', error);
    }
  };

  // When location changes: clear unit/theatre/subspecialty if they no longer match.
  // A&E is the 24/7 emergency theatre and handles cases from every surgical unit
  // (across its North Wing and South Wing suites), so any unit stays valid there.
  useEffect(() => {
    if (!selectedLocation) return;
    const current = surgicalUnits.find((u) => u.name === unit);
    if (current && current.location !== selectedLocation && !isAneLocation(selectedLocation)) {
      setUnit('');
      setSubspecialty('');
    }
    const currentTheatre = theatres.find((t) => t.id === selectedTheatreId);
    if (currentTheatre && currentTheatre.location !== selectedLocation) {
      setSelectedTheatreId('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLocation]);

  // Auto-suggest theatre + auto-fill subspecialty when unit (and optionally date) changes.
  useEffect(() => {
    if (!unit) {
      setAutoSuggestNote('');
      return;
    }
    const u = surgicalUnits.find((su) => su.name === unit);
    if (!u) return;
    if (!subspecialty) setSubspecialty(u.subspecialty);
    if (!selectedLocation) setSelectedLocation(u.location);

    if (!scheduledDate) {
      setAutoSuggestNote(`This unit normally runs in: ${u.schedules.map((s) => `${dayName(s.dayOfWeek)} \u2192 ${s.theatreName}`).join(', ') || '\u2014 no schedule on file'}.`);
      return;
    }
    const dow = new Date(scheduledDate + 'T00:00:00').getDay();
    const match = u.schedules.find((s) => s.dayOfWeek === dow);
    if (match) {
      setAutoSuggestNote(`Schedule: ${u.name} runs in ${match.theatreName} on ${dayName(dow)}. Auto-selected.`);
      // Only auto-select if user hasn't already chosen a theatre or chose the wrong one.
      if (!selectedTheatreId || selectedTheatreId !== match.theatreId) {
        setSelectedTheatreId(match.theatreId);
      }
    } else {
      const others = u.schedules.map((s) => `${dayName(s.dayOfWeek)} (${s.theatreName})`).join(', ');
      setAutoSuggestNote(`No scheduled allocation for ${u.name} on ${dayName(dow)}. Normal days: ${others || 'none on file'}. Pick a theatre manually.`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unit, scheduledDate, surgicalUnits]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    // The patient's WhatsApp number is OPTIONAL and does not stop a booking.
    // It used to be checked here and refused — it no longer is. The contact box
    // in Patient Information above still nudges for a number (green when there is
    // one, amber when there is not), because being able to reach the patient is
    // worth having; but a case with no number still books. The server records
    // the gap so it can be chased before the day.

    // INPATIENT OR DAY CASE. Checked here, in JavaScript, and NOT with the
    // browser's `required` attribute.
    //
    // A required field on a collapsed step is a form that cannot be
    // submitted at all: stepClass() hides a step with `hidden`, the
    // browser refuses to validate a display:none control, and the failure
    // appears as "an invalid form control is not focusable" in the console
    // where no surgeon will ever see it. That is already written up a few
    // dozen lines below as the reason the early button carries
    // formNoValidate. So the one field that must not be skipped is checked
    // the only way that works on every path: before the early-booking
    // shortcut, so neither button can get past it.
    if (!admissionTypeChosen(admissionType)) {
      setLoading(false);
      setError(
        'Say ' + ADMISSION_MISSING_MESSAGE + '. It is on the Schedule step, beside the date. '
        + 'An anaesthetist reads it to decide whether the patient is on a ward tonight - '
        + 'a day case left unmarked sends somebody walking to a bed that was never booked.',
      );
      setStep(1);
      setTimeout(() => {
        const el = document.getElementById('admissionType');
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el?.focus();
      }, 50);
      return;
    }

    // Read and CLEAR immediately: if this submission fails and the surgeon
    // presses the full "Schedule Surgery" button next, that press must not
    // inherit an early booking it never asked for.
    const bookingEarly = bookEarlyRef.current;
    bookEarlyRef.current = false;

    // The early button carries formNoValidate, because the later sections hold
    // required fields that are still empty and the browser would otherwise
    // refuse the submit with "an invalid form control is not focusable" — in
    // the console, where no surgeon will ever see it. So the essentials are
    // checked here instead. These five are what theatre needs to know a
    // patient is coming; everything after them is preparation.
    if (bookingEarly) {
      const fd = new FormData(e.currentTarget);
      // ONLY what makes this a case at all: who, what, when. A booking without
      // a patient or a procedure is not a record of anything.
      //
      // THE THEATRE IS NOT DEMANDED HERE. IT IS NOT KNOWABLE AT BOOKING: the
      // room is allocated later and changes from the list at any time, and
      // the API has always accepted a booking without one. Requiring it meant
      // a surgeon with a patient, a procedure and a date could not put the
      // case on the list at all, which is worse than a case whose room is
      // still to be decided.
      //
      // THE UNIT WAS DROPPED WITH IT, AND SHOULD NOT HAVE BEEN. On 21 October
      // a plastic surgery case — Local flap reconstruction, a named surgeon,
      // a subspecialty — was booked with the unit left empty and appeared on
      // the list under "Unassigned unit" with NO TEAM CARD AT ALL: no
      // surgeon's number, no anaesthetist, no scrub nurse, no porter.
      //
      // A case with no room still belongs to somebody and is still chased. A
      // case with no unit belongs to nobody: the card is built per unit, the
      // blocker digest is addressed per unit, and the theatre allocation
      // names a unit. It is on the list and invisible to everything the list
      // is for, which is worse than being absent, because absence gets
      // noticed.
      //
      // Unlike the theatre, it IS knowable: whoever books a case knows whose
      // firm it is, and the field takes free text when the registry has no
      // matching entry.
      const essentials: string[] = [];
      if (!selectedPatientId) essentials.push('the patient');
      if (!String(fd.get('procedureName') ?? '').trim()) essentials.push('the procedure');
      if (!String(fd.get('scheduledDate') ?? '').trim()) essentials.push('the date');
      if (!String(fd.get('unit') ?? '').trim()) essentials.push('the unit');
      // THE SURGEON BELONGS HERE, and its absence is why two O&G Firm 3 cases
      // booked on 18 October read "Not assigned" in the surgeon column.
      //
      // The select is marked required, but this button carries formNoValidate
      // and goToStep does not validate either, so nothing stopped a booking
      // with no surgeon at all. Theatre and unit were deliberately dropped
      // from this list because neither is knowable when a case is booked. The
      // surgeon is: a case belongs to somebody, and a clerk booking for a firm
      // knows whose it is.
      //
      // It also cannot be left out the way a theatre can. The surgeon is who
      // the unit card is for, who the blocker digest is addressed to, who the
      // review watch names and who the audit summons calls. A case with no
      // surgeon is invisible to every one of those.
      if (!selectedSurgeonId && !String(fd.get('surgeonName') ?? '').trim()) {
        essentials.push('the surgeon');
      }
      // CONSENT, and it belongs in this list for the same reason the surgeon
      // does: the browser's `required` never fires on this button, so a
      // field nobody checks here is a field nobody checks at all.
      //
      // It is also the one item that cannot be fixed later by whoever finds
      // it missing. A pack can be made up in the morning and a prescription
      // written at the bedside, but consent needs the patient, conscious,
      // before premedication — and the holding area already refuses a
      // patient without it. Booking a case that the holding area will turn
      // away is not booking a case.
      //
      // This form books ELECTIVE cases only — emergencies have their own
      // route, where an unconscious patient at two in the morning is dealt
      // with by the deferred-requirements mechanism. So there is no
      // exemption to make here: an elective case means a patient who is
      // awake, expected, and able to sign.
      //
      // ANY OF THE THREE ROUTES SATISFIES IT. A photograph of the signed
      // paper and a consent signed on screen are the same undertaking by the
      // same patient, and the app already treats the electronic one as
      // consent everywhere else — the holding area, the pre-op assessment.
      //
      // The third is the declaration: the form is signed, on paper, in the
      // folder on the ward, which is how most consent in this hospital
      // actually exists. Refusing the booking until somebody fetches the
      // folder and photographs it does not produce a photograph; it produces
      // a case that goes on no list. It is not evidence and it is not
      // treated as evidence — it lets the case onto the list, the holding
      // area still wants the form, and the nurse opens the folder the day
      // before. See lib/consent/paperDeclaration.ts.
      const consentGap = consentSignatureGap(consentForm);
      if (!consentSatisfiesBooking({
        hasUploadedFile: !!consentFile,
        signedElectronically: isConsentSigned(consentForm),
        declaredOnPaper: consentOnPaper,
      })) {
        // "Even when consent is signed it still demands consent" — reported
        // from the ward, and it was a true account of a form that needs TWO
        // signatures and named neither. Half a consent is still not a
        // consent, so the rule does not move; the sentence does.
        essentials.push(consentGap
          ? `${consentGap} on the consent`
          : 'the signed consent');
      }
      if (essentials.length) {
        setLoading(false);
        const listed = essentials.length === 1
          ? essentials[0]
          : `${essentials.slice(0, -1).join(', ')} and ${essentials[essentials.length - 1]}`;
        setError(`Before this case can go on the theatre list it still needs ${listed}.`);
        // The banner is at the top of a form several screens long, so on a
        // phone it is frequently off screen by the time the button is pressed.
        // The dialog says the same thing where it cannot be missed, and its
        // buttons go to the fields rather than describing them.
        raiseBlock({
          code: 'EARLY_BOOKING_INCOMPLETE',
          title: 'Three things put a case on the list',
          why: `A case can go on the theatre list before the rest is filled in, but not without ${listed}.`,
          fields: [
            ...(selectedPatientId ? [] : [{ name: 'patientSearch', label: 'Patient', message: 'Search for the patient and select them.' }]),
            ...(String(fd.get('procedureName') ?? '').trim() ? [] : [{ name: 'procedureName', label: 'Procedure', message: 'Pick it from the list, or choose “Other” and name it.' }]),
            ...(String(fd.get('scheduledDate') ?? '').trim() ? [] : [{ name: 'scheduledDate', label: 'Date', message: 'The day theatre should expect the patient.' }]),
            ...(consentSatisfiesBooking({
              hasUploadedFile: !!consentFile,
              signedElectronically: isConsentSigned(consentForm),
              declaredOnPaper: consentOnPaper,
            })
              ? []
              : [{
                name: 'consentOnPaper',
                label: 'Signed consent',
                message: consentGap
                  // Half-signed: name the empty box rather than the whole item.
                  ? `The consent form is started but still needs ${consentGap}. Scroll to the signature and take it, or tick that the signed paper is in the folder.`
                  : 'Photograph the signed paper form, sign it on screen, or tick that the signed paper is already in the patient’s folder.',
              }]),
          ],
          fixes: [
            { kind: 'field', label: 'Take me to the first one', field: !selectedPatientId ? 'patientSearch' : (!String(fd.get('procedureName') ?? '').trim() ? 'procedureName' : 'scheduledDate') },
            { kind: 'close', label: 'Close and finish the form', detail: 'Everything already entered is kept.' },
          ],
        });
        return;
      }
    }

    // ── Compulsory pre-operative safety validation ──
    const selPatient = patients.find((p) => p.id === selectedPatientId);
    const patientAgeYears =
      selPatient && (selPatient.ageUnit ?? 'YEARS') === 'YEARS' ? Number(selPatient.age) : 0;
    // Only consent can refuse a booking. Everything else this form collects —
    // the labs, the risk assessments, the pharmacy prescription and the
    // consumables pack — is recorded and shown as outstanding, but does not
    // stand between a patient and a theatre list.
    //
    // Directed on 21 August. The surgical residents set out what the form had
    // quietly transferred to them: booking that departmental staff used to do,
    // specifying savlon and caps and suction tubing, the anaesthetic
    // assessment, ward height and weight, and typing in laboratory results.
    // They were right, and the figures agreed — against 563 cases in two
    // months the anaesthetists recorded 3 reviews, while ASA was entered 448
    // times by whoever registered the patient.
    //
    // This mirrors BLOCKS_BOOKING in preopRequirements.ts. If the two ever
    // disagree the person filling the form is the one who suffers for it, so
    // they are deliberately the same short rule stated twice.
    void patientAgeYears;
    // NOTHING here blocks a booking any more, consent included. The consent
    // requirement did not disappear — it moved to the morning of surgery,
    // where the patient is actually present and where a nurse at the holding
    // area door now refuses to receive them without it. See the consent gate
    // in src/app/api/holding-area/route.ts.
    const missing: string[] = [];
    // ── Elective blocks. Emergency and urgent defer, with a reason. ─────────
    //
    // The server has always worked this way — checkPreopRequirements() gives
    // ELECTIVE a hard block and lets a named clinician defer on URGENT and
    // EMERGENCY, because a hard block on an emergency means theatre never hears
    // about the case at all. This form did not. It refused every urgency alike,
    // before sending anything, and never collected the reason the server asks
    // for, so the emergency path existed in the API and was unreachable from
    // the only screen that books a case.
    //
    // What that cost, in a surgeon's own words: "I have been trying to book a
    // patient since 2pm and up until now i can't... i discovered i can't book
    // the patient unless the patient signs the online forms. Funny thing
    // patient is not in the ward currently and folder still being processed."
    // Booking from section 3: nothing is waived, but nothing blocks either.
    // The server records every missing item against the case and the
    // confirmation names them with their deadline.
    // NOTHING HERE REFUSES A BOOKING ANY MORE — for any urgency.
    //
    // Elective used to be a hard block and urgent/emergency demanded a typed
    // reason before the form would send. Both stopped cases being recorded at
    // all, which does not make the missing consent or the missing FBC appear;
    // it only means theatre never learns the patient exists. The surgeon quoted
    // further up spent an afternoon unable to book a patient whose folder was
    // still being processed.
    //
    // What is missing is not waived. It is carried on the case as an
    // outstanding debt, shown on every board the case appears on, and the
    // holding area still stops the patient at the door until it is cleared.
    // The list gains a case that somebody can act on; nothing is hidden.
    if (missing.length) {
      // The reason box stays available for a clinician who wants to explain,
      // and is no longer a condition of booking. Offered on every case now:
      // gating it on "not elective" would mean never, on a screen that books
      // nothing else.
      setNeedsOverride(true);
    }
    // ── Is that date what they meant? ────────────────────────────────────
    // A case was booked for 8 October when the unit meant tomorrow, and two
    // more sit on dates a fortnight in the PAST. None of them is missing and
    // none is a sync fault — they are simply on a date nobody looks at, which
    // is indistinguishable from lost until somebody asks.
    //
    // Across 280 bookings the lead time is 1 day for 182 of them and 0 for 55.
    // A date far out or already gone is therefore rare enough to be worth one
    // question, and never worth a refusal: a genuine October list exists and a
    // form that argued with it would be wrong.
    {
      const chosen = (e.currentTarget.elements.namedItem('scheduledDate') as HTMLInputElement)?.value;
      if (chosen) {
        const when = new Date(`${chosen}T00:00:00`);
        const today = new Date(); today.setHours(0, 0, 0, 0);
        const days = Math.round((when.getTime() - today.getTime()) / 86_400_000);
        const pretty = when.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

        if (days < 0) {
          if (!window.confirm(
            `That date has already passed.

${pretty} — ${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} ago.

`
            + 'A case booked in the past will not appear on any upcoming list. Book it anyway?'
          )) { setLoading(false); return; }
        } else if (days > 30) {
          if (!window.confirm(
            `That is a long way ahead.

${pretty} — ${days} days from today.

`
            + 'Most cases are booked for the next day. Is that the date you meant?'
          )) { setLoading(false); return; }
        }
      }
    }

    // Haemoglobin must be sampled within 48 h of the scheduled surgery.
    if (preop.hbSampleAt) {
      const dateStr = (e.currentTarget.elements.namedItem('scheduledDate') as HTMLInputElement)?.value;
      const timeStr = (e.currentTarget.elements.namedItem('scheduledTime') as HTMLInputElement)?.value;
      const surgeryWhen = new Date(`${dateStr}T${timeStr || '00:00'}`).getTime();
      const sampleWhen = new Date(preop.hbSampleAt).getTime();
      // A stale FBC is worth saying out loud and is not worth refusing the
      // booking over: the sample can be repeated between now and the morning,
      // and a case nobody could book is not a case anybody repeats an FBC for.
      // Asked once, then recorded — the holding area still checks it.
      if (!Number.isNaN(surgeryWhen) && !Number.isNaN(sampleWhen) && (surgeryWhen - sampleWhen) / 3_600_000 > 48) {
        if (!window.confirm(
          'The haemoglobin sample is more than 48 hours before this surgery.\n\n'
          + 'The FBC should be repeated before the patient goes to theatre. '
          + 'Book the case now and repeat it before the morning?'
        )) { setLoading(false); return; }
      }
    }

    // WHO PAYS, checked here as well as on the server.
    //
    // The select carries `required`, so the browser normally catches it --
    // but this form submits from more than one place and a draft restored
    // without the field would otherwise reach the server and come back as a
    // validation error against a form the surgeon had already finished.
    // Said in the same words the API uses, so the two cannot drift.
    if (!payerCategory) {
      setLoading(false);
      setError(PAYER_REQUIRED_MESSAGE);
      raiseBlock({
        code: 'NO_PAYER_CATEGORY',
        title: 'Who pays for this case is not set',
        why: 'It decides which pharmacy receives the drugs and consumables for this case. '
          + 'An insured patient\u2019s covered items go to the NHIA Pharmacy; everything else goes '
          + 'where it has always gone. Unanswered, the list reaches the wrong counter on the morning.',
        fields: [{
          name: 'payerCategory',
          label: 'Payer category',
          message: 'NHIA, NHIS, CEmONC or Private.',
        }],
        fixes: [
          { kind: 'field', label: 'Take me to it', field: 'payerCategory' },
          { kind: 'close', label: 'Close' },
        ],
      });
      return;
    }

    // The procedure now comes from the picker, whose hidden input the browser
    // cannot mark required. Checked here so an empty one fails on the form
    // rather than as a server error after everything else was filled in.
    if (!procedureName.trim()) {
      setLoading(false);
      setError('Select the procedure, or choose "Other" and name it.');
      raiseBlock({
        code: 'NO_PROCEDURE',
        title: 'The procedure is not set',
        why: 'The procedure picker is still empty. It is what the case is called on every list, board and note, so the booking cannot be made without it.',
        fields: [{ name: 'procedureName', label: 'Procedure name', message: 'Pick it from the list for this subspecialty, or choose “Other” and type it.' }],
        fixes: [
          { kind: 'field', label: 'Take me to the procedure', field: 'procedureName' },
          { kind: 'field', label: 'Choose the subspecialty first', field: 'subspecialty', detail: 'The list of procedures follows the subspecialty; without one it cannot be shown.' },
          { kind: 'close', label: 'Close' },
        ],
      });
      return;
    }

    // ── The unit's own team ────────────────────────────────────────────────
    //
    // Checked here rather than with `required` on the inputs, because these
    // are built from a picker whose hidden fields the browser cannot mark
    // required — the same reason the procedure is checked above.
    //
    // Counted on a non-blank NAME, not on the number of rows: pressing "Add
    // Registrar" and leaving the picker empty creates a row, and a check on
    // row count would accept it and store a nameless team member.
    const named = (role: string) =>
      teamMembers.filter((tm) => tm.role === role && tm.name.trim() !== '').length;

    const teamGaps: Array<{ field: string; label: string; message: string }> = [];
    if (named('SENIOR_REGISTRAR') === 0 && !noUnitSeniorRegistrar) {
      teamGaps.push({
        field: 'noUnitSeniorRegistrar',
        label: 'Senior registrar',
        message: 'Name at least one, or tick \u201cThis unit has no senior registrar\u201d.',
      });
    }
    if (named('REGISTRAR') === 0 && !noUnitRegistrar) {
      teamGaps.push({
        field: 'noUnitRegistrar',
        label: 'Registrar',
        message: 'Name at least one, or tick \u201cThis unit has no registrar\u201d.',
      });
    }
    if (named('HOUSE_OFFICER') === 0 && !noUnitHouseOfficer) {
      teamGaps.push({
        // Named to match the block below, so the dialog can reach it. It was
        // 'houseOfficers', which is on no element in this form, so the one
        // gap with no vacancy declaration was also the one the dialog could
        // not take anybody to.
        field: 'noUnitHouseOfficer',
        label: 'House officer',
        message: 'Name at least one, or tick \u201cThis unit has no house officer\u201d.',
      });
    }

    if (teamGaps.length > 0) {
      setLoading(false);
      setError(
        `The unit's team is incomplete: ${teamGaps.map((g) => g.label.toLowerCase()).join(', ')}.`,
      );
      raiseBlock({
        code: 'NO_UNIT_TEAM',
        title: 'The unit\u2019s team is not complete',
        why:
          'The senior registrar, registrar and house officer are who the theatre rings '
          + 'when a list is late and who the ward asks about a patient. They appear on '
          + 'the unit card, which is the only place anybody can find a number at seven '
          + 'in the morning. Where a post is genuinely vacant, say so instead \u2014 a blank '
          + 'and \u201cthere is nobody\u201d are different answers and the card shows them '
          + 'differently.',
        fields: teamGaps.map((g) => ({ name: g.field, label: g.label, message: g.message })),
        fixes: [
          // THE FIRST ACTUAL GAP, not always the senior registrar.
          //
          // This was hard-wired to noUnitSeniorRegistrar whatever was missing,
          // which produced exactly the complaint that came back from the
          // units: tick "this unit has no senior registrar", press Book, be
          // refused, and be sent back to the senior registrar box. The refusal
          // was about the registrar or the house officer and the button
          // disagreed with it.
          {
            kind: 'field',
            label: `Take me to the ${teamGaps[0].label.toLowerCase()}`,
            field: teamGaps[0].field,
          },
          { kind: 'close', label: 'Close' },
        ],
      });
      return;
    }

    const formData = new FormData(e.currentTarget);

    const chosenSurgeon = surgeons.find((s) => s.id === selectedSurgeonId);
    const chosenConsultants = surgeons.filter((s) => supervisingConsultantIds.includes(s.id));

    const data = {
      patientId: formData.get('patientId'),
      // DISPLAY-ONLY, for the offline-first path. When a booking is made on a
      // phone with no network it is queued and rendered from this body until it
      // syncs. Without the patient carried here the queued row showed "Patient
      // details not loaded" (see lib/patientDisplay) — and if it NEVER synced
      // (the patient it references was refused, or the queue was dead-lettered)
      // it sat on the list for ever as a nameless ghost that no other device
      // could see. With the patient here, a queued or failed booking shows who
      // it is, so it can be recognised and re-entered. The server strips unknown
      // keys (surgerySchema is a plain z.object, which drops extras), so this
      // reaches the optimistic copy on this device and nothing else.
      patient: selectedPatient
        ? {
            id: selectedPatient.id,
            name: selectedPatient.name,
            folderNumber: selectedPatient.folderNumber ?? selectedPatient.ptNumber ?? '',
            ptNumber: selectedPatient.ptNumber ?? null,
            age: selectedPatient.age,
            gender: selectedPatient.gender,
            ward: selectedPatient.ward,
          }
        : undefined,
      surgeonId: selectedSurgeonId || null,
      surgeonName: chosenSurgeon?.fullName || formData.get('surgeonName'),
      supervisingConsultantId: supervisingConsultantIds.length ? supervisingConsultantIds.join(',') : null,
      supervisingConsultantName: chosenConsultants.length ? chosenConsultants.map((c) => c.fullName).join(', ') : null,
      consentForm: isConsentSigned(consentForm) || consentForm.procedureText.trim()
        ? consentForm
        : undefined,
      unit: formData.get('unit'),
      subspecialty: formData.get('subspecialty'),
      location: selectedLocation || null,
      theatreId: selectedTheatreId || null,
      // Set only by the dialog, and only after the surgeon has been shown
      // the patient's other open case and said this is a separate operation.
      allowDuplicate: allowDuplicateCase || undefined,
      indication: formData.get('indication'),
      procedureName: procedureName.trim(),
      additionalProcedures: extraProcedures.map((p) => p.trim()).filter(Boolean),
      scheduledDate: formData.get('scheduledDate'),
      scheduledTime: formData.get('scheduledTime'),
      // No `|| 60` fallback: a silent default is what produced lists that
      // could not happen. An empty field must fail validation, not guess.
      estimatedDuration: parseInt(formData.get('estimatedDuration') as string),
      surgeryType: surgeryType,
      // Put it on the theatre list now; the rest is owed before the morning.
      deferOutstanding: bookingEarly,
      // Sent whenever one was written. This used to be withheld on elective
      // cases because the server refused to honour it there — no longer true:
      // checkPreopRequirements is now always called with deferOutstanding, and
      // that branch returns before the elective refusal, so the reason is stored
      // against the case with its outstanding items. Withholding it now would
      // silently discard something a clinician had typed.
      preopOverrideReason: preopOverrideReason.trim() || null,
      // The first assistant with an account, for the column every other
      // screen reads. The rest of them are in teamMembers below.
      assistantSurgeonId: primaryAssistantId(chosenAssistants),
      // Who pays. Sent as typed: the server refuses an empty one, and the
      // form refuses before it gets that far.
      payerCategory,
      payerSchemeId: payerSchemeId.trim() || null,
      payerIsNyscCorps,
      magnitude: magnitude || null,
      anesthesiaType: anesthesiaType || null,
      needBloodTransfusion,
      // Only sent when transfusion is actually ticked. Units left behind by a
      // change of mind must not raise a pack on their own.
      bloodUnits: needBloodTransfusion && bloodUnits !== '' ? Number(bloodUnits) : null,
      // What the case asked for by name, plus whatever the magnitude bundle
      // added. Sent as ids and quantities; the server resolves the rest.
      specialNeeds: specialNeeds.map((n) => ({
        itemId: n.itemId,
        quantity: n.quantity,
        fromBundle: !!n.fromBundle,
      })),
      needDiathermy: formData.get('needDiathermy') === 'on',
      needStereo: formData.get('needStereo') === 'on',
      needMontrellMattress: formData.get('needMontrellMattress') === 'on',
      otherSpecialNeeds: otherSpecialNeeds,
      postOpDestination: postOpDestination || null,
      isDayCase: isDayCase,
      // Compulsory pre-operative safety labs & risk assessments.
      recentHb: preop.recentHb === '' ? null : Number(preop.recentHb),
      hbSampleAt: preop.hbSampleAt || null,
      potassium: preop.potassium === '' ? null : Number(preop.potassium),
      sodium: preop.sodium === '' ? null : Number(preop.sodium),
      creatinine: preop.creatinine === '' ? null : Number(preop.creatinine),
      hbsAgStatus: preop.hbsAgStatus || null,
      hcvStatus: preop.hcvStatus || null,
      hivStatus: preop.hivStatus || null,
      bloodPressureSystolic: preop.bpSystolic === '' ? null : Number(preop.bpSystolic),
      bloodPressureDiastolic: preop.bpDiastolic === '' ? null : Number(preop.bpDiastolic),
      bleedingRiskLevel: preop.bleedingRiskLevel || null,
      nutritionalStatusAtBooking: preop.nutritionalStatusAtBooking || null,
      pressureSoreRiskAtBooking: preop.pressureSoreRiskAtBooking || null,
      // Clinical summary persisted on the Patient record so the Pharmacist sees it on every prescription.
      comorbiditiesList: comorbidities,
      otherComorbidities: otherComorbidities.trim() || null,
      currentMedicationsList: currentMedications,
      otherCurrentMedications: otherMedications.trim() || null,
      noUnitRegistrar,
      noUnitSeniorRegistrar,
      noUnitHouseOfficer,
      // A joint case, and the other units on it. Only rows carrying BOTH a
      // unit and a surgeon are sent: a half-filled row is a booking somebody
      // has not finished, not an invitation, and the form says so on screen
      // rather than the server guessing.
      isMultidisciplinary,
      participatingUnits: isMultidisciplinary
        ? completeParticipatingUnits.map((u) => ({
          unit: u.unit.trim(),
          surgeonName: u.surgeonName.trim(),
          surgeonId: u.surgeonId || null,
          role: u.role.trim() || null,
        }))
        : [],
      // THE UNIT TEAM AND THE ASSISTANTS, AS ONE LIST.
      //
      // surgical_team_members is what buildCaseTeam() reads and what the
      // "is this case mine?" clause searches, so every surgeon named here
      // sees the case on their own dashboard and can answer for it. Merged
      // rather than concatenated: a registrar who is in the unit team and
      // also assisting is one person, and asking them twice produces a board
      // that can contradict itself.
      teamMembers: mergeTeamMembers(
        teamMembers
          .filter(tm => tm.name.trim() !== '')
          .map(tm => ({
            name: tm.name.trim(),
            role: tm.role,
            userId: tm.userId || null,
            staffCode: tm.staffCode || null,
          })),
        assistantsAsTeamMembers(chosenAssistants),
      ),
      // Auto-fetched on-duty team (advisory — backend may persist / notify)
      onDutyTeam: onDuty
        ? {
            date: onDuty.date,
            shift: onDuty.shift,
            anaesthetistId: onDuty.team.anaesthetist?.userId ?? null,
            anaesthetistName: onDuty.team.anaesthetist?.name ?? null,
            anaestheticTechnicianId: onDuty.team.anaestheticTechnician?.userId ?? null,
            anaestheticTechnicianName: onDuty.team.anaestheticTechnician?.name ?? null,
            scrubNurseId: onDuty.team.scrubNurse?.userId ?? null,
            scrubNurseName: onDuty.team.scrubNurse?.name ?? null,
            cleanerId: onDuty.team.cleaner?.userId ?? null,
            cleanerName: onDuty.team.cleaner?.name ?? null,
            porterId: onDuty.team.porter?.userId ?? null,
            porterName: onDuty.team.porter?.name ?? null,
          }
        : undefined,
      // Pre-pack plan: surgical consumables (Consumable Pack Provider) — hand-picked
      // catalog items plus any applied packs. The base pack is added server-side.
      consumableRequests: [
        ...Object.entries(selectedConsumables).map(([templateId, sel]) => {
          const t = consumableTemplates.find((x: any) => x.id === templateId);
          return {
            templateId,
            name: t?.name ?? 'Unknown',
            category: t?.category ?? 'OTHER',
            size: t?.size ?? null,
            unit: t?.unit ?? 'piece',
            quantity: sel.quantity,
            notes: sel.notes ?? null,
          };
        }),
        ...packPick.consumableRequests,
      ],
      // Pre-pack plan: drugs / IV fluids / wound-dressing agents (Pharmacy)
      drugDressingRequests: [
        ...Object.entries(selectedDrugs).map(([templateId, sel]) => {
          const t = drugDressingTemplates.find((x: any) => x.id === templateId);
          return {
            templateId,
            name: t?.name ?? 'Unknown',
            type: t?.type ?? 'OTHER',
            dosage: sel.dosage ?? t?.defaultDosage ?? null,
            route: sel.route ?? t?.defaultRoute ?? null,
            quantity: sel.quantity,
            unit: t?.unit ?? 'vial',
            notes: sel.notes ?? null,
          };
        }),
        ...packPick.drugDressingRequests,
      ],
      // Informed consent file (base64) — visible to holding-area nurse for clearance
      consentFile: consentFile
        ? { name: consentFile.name, mimeType: consentFile.mimeType, base64: consentFile.base64 }
        : undefined,
      // The declaration, where one was made. WHO made it is taken from the
      // session on the server and never from here: a client-supplied name is
      // not an attribution, and this is an undertaking somebody answers for.
      consentOnPaperDeclared: consentOnPaper,
    };

    try {
      // Kept so "book another anyway" can re-send exactly what was submitted,
      // rather than asking the surgeon to fill a long form in twice.
      lastPayloadRef.current = data;

      const response = await fetch('/api/surgeries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });

      if (response.ok) {
        // Offline: the write was queued (no server-generated codes/id yet).
        // Confirm and return to the list instead of showing an empty codes modal.
        // The case is made — the draft has served its purpose and must go, or
        // reopening this page offers to resume a booking that already exists.
        // Never awaited and never able to fail the booking: tidying up is not
        // allowed to turn a successful case into an error, which is the exact
        // fault fixed in the audit log two days ago.
        void fetch('/api/surgeries/draft', { method: 'DELETE' }).catch(() => {});

        // If this submission RE-ENTERED a booking that had been stuck on this
        // device, the real case now exists (or has been re-queued with the
        // correct patient), so the original stand-in must go. Left alone it
        // would sit as a duplicate — its old offline patient id gives it a
        // different natural key, so landing the real case never supersedes it.
        // Never allowed to fail the booking: tidying up is not an error path.
        if (resumeClientIdRef.current) {
          void discardQueuedCreate(resumeClientIdRef.current).catch(() => {});
          resumeClientIdRef.current = null;
        }

        if (isOfflineQueued(response)) {
          // Two different situations wearing one status code. A timed-out write
          // has usually ALREADY reached the server, so the message has to say
          // "do not enter it again" — that sentence is the difference between
          // one case on the list and two.
          notify.success(queuedMessage(response));
          setLoading(false);
          router.push('/dashboard/surgeries');
          return;
        }
        // Show the patient-facing codes so the surgeon can copy them and give
        // them to the patient before leaving this screen.
        try {
          const created = await response.json();
          setBookedCodes({
            consumablePackCode: created?.consumablePackCode ?? null,
            pharmacyDrugCode: created?.pharmacyDrugCode ?? null,
            patientName: created?.patient?.name ?? null,
            folderNumber: created?.patient?.folderNumber ?? null,
            surgeryId: created?.id ?? null,
            // Booked, but something alongside it did not save. Shown on the
            // confirmation rather than swallowed, because the person who can
            // do something about a missing pharmacy list is standing here now.
            warnings: Array.isArray(created?.warnings) ? created.warnings : [],
            outstanding: Array.isArray(created?.outstandingMessages)
              ? created.outstandingMessages
              : [],
          });
          setLoading(false);
          return;
        } catch {
          // The booking SUCCEEDED — a 2xx came back — and only the body could
          // not be read. Sending the surgeon to the list with nothing said is
          // exactly how a successful booking gets made twice. Confirm it.
          notify.success('Surgery booked. The codes are on the case record.');
          setLoading(false);
          router.push('/dashboard/surgeries');
          return;
        }
      }

      // ── Already booked ───────────────────────────────────────────────────
      // Not an error to be reported in red. The case the surgeon wanted exists,
      // which is what they were trying to achieve — so say that plainly, show
      // them the one that is already there, and make booking a second a
      // deliberate act rather than the accidental result of pressing again.
      // ── A scheduling blocker opens the dialog ───────────────────────────
      // OVERLAP and PAST_CUTOFF used to be printed as a red sentence and left
      // there, which is where the five minutes went: the surgeon had to leave
      // the form to find out what was actually in the theatre. The dialog shows
      // the day, what is in the way and what can be done about it, and can
      // carry the fix out.
      if (response.status === 400 || response.status === 409) {
        const peek = await response.clone().json().catch(() => null);
        if (peek?.code === 'OVERLAP' || peek?.code === 'PAST_CUTOFF') {
          setConflictOpen(true);
          setLoading(false);
          return;
        }
      }

      if (response.status === 409) {
        const parsed = await response.json().catch(() => null);
        if (parsed?.code === 'ALREADY_BOOKED' && parsed?.existing) {
          // Absent on an older server: treat it as the same-procedure clash,
          // which is the wording that was always shown.
          setAlreadyBookedSameProcedure(parsed.sameProcedure !== false);
          setAlreadyBooked(parsed.existing);
          setLoading(false);
          return;
        }
      }
      const raw = await response.text();
      let message = '';
      try {
        const parsed = raw ? JSON.parse(raw) : null;
        if (parsed) {
          message = parsed.error || '';
          // The server sends `detail` (and a Prisma `code`) alongside the
          // generic word for exactly this moment. Dropping them left the
          // surgeon — and whoever they telephone — with "Internal server
          // error" and nothing to act on.
          if (parsed.detail) {
            message = `${message ? message + ' — ' : ''}${parsed.detail}`;
          }
          if (parsed.code) message = `${message} [${parsed.code}]`;
          if (parsed.where) message = `${message} (${parsed.where})`;
          if (Array.isArray(parsed.details) && parsed.details.length) {
            const fields = parsed.details
              .map((d: any) => (Array.isArray(d.path) ? d.path.join('.') : d.path) + (d.message ? `: ${d.message}` : ''))
              .filter(Boolean)
              .join('; ');
            if (fields) message = `${message ? message + ' — ' : ''}${fields}`;
          }
        }
      } catch {
        // Body was not JSON — surface a trimmed snippet so the cause is visible.
        message = raw ? raw.slice(0, 300) : '';
      }

      if (response.status === 413) {
        message = 'The uploaded consent file is too large for the server. Please upload a file under 4 MB and try again.';
      }

      setError(message || `Failed to schedule surgery (HTTP ${response.status}).`);
    } catch (error) {
      setError(
        error instanceof Error
          ? `Network error while scheduling the surgery: ${error.message}`
          : 'An error occurred while scheduling the surgery'
      );
    } finally {
      setLoading(false);
    }
  };

  // ── The other units on a joint case ───────────────────────────────────
  const addParticipatingUnit = () => {
    setParticipatingUnits((prev) => [
      ...prev,
      { unit: '', surgeonName: '', surgeonId: null, staffCode: null, role: '' },
    ]);
  };

  const removeParticipatingUnit = (index: number) => {
    setParticipatingUnits((prev) => prev.filter((_, i) => i !== index));
  };

  const updateParticipatingUnit = (index: number, patch: Partial<ParticipatingUnit>) => {
    setParticipatingUnits((prev) => prev.map((u, i) => (i === index ? { ...u, ...patch } : u)));
  };

  /**
   * Rows that are actually an invitation: a unit AND a named surgeon.
   *
   * A half-filled row is not refused and does not block the booking — the
   * surgeon may be waiting to hear who is coming. It simply is not sent, and
   * the form says so rather than silently dropping it.
   */
  const completeParticipatingUnits = participatingUnits.filter(
    (u) => u.unit.trim() !== '' && u.surgeonName.trim() !== '',
  );

  /**
   * The same unit named twice.
   *
   * The database holds one row per unit per case, so a duplicate would either
   * be silently collapsed or reject the whole booking. It is shown here as a
   * warning instead, where somebody can fix it in the right place.
   */
  const duplicateUnits = (() => {
    const seen: Record<string, number> = {};
    completeParticipatingUnits.forEach((u) => {
      const k = u.unit.trim();
      seen[k] = (seen[k] ?? 0) + 1;
    });
    return Object.keys(seen).filter((k) => seen[k] > 1);
  })();

  const addTeamMember = (role: 'CONSULTANT' | 'SENIOR_REGISTRAR' | 'REGISTRAR' | 'HOUSE_OFFICER') => {
    setTeamMembers([...teamMembers, { name: '', role, userId: null, staffCode: null }]);
  };

  const removeTeamMember = (index: number) => {
    setTeamMembers(teamMembers.filter((_, i) => i !== index));
  };

  const updateTeamMember = (
    index: number,
    next: { name: string; userId?: string | null; staffCode?: string | null }
  ) => {
    const updated = [...teamMembers];
    updated[index] = {
      ...updated[index],
      name: next.name,
      userId: next.userId ?? null,
      staffCode: next.staffCode ?? null,
    };
    setTeamMembers(updated);
  };

  // ── What the picker offers ──────────────────────────────────────────────
  // Three sources, merged, in this order of trust:
  //
  //   the locally held recent patients, filtered as you type — instant, and
  //   the only source that works with no network at all;
  //   whatever the server matched for the same text — this is what finds a
  //   patient registered last year, who is not in the local list at all;
  //   the patient already SELECTED, pinned regardless of either.
  //
  // That last one is not a nicety. The <select> shows the option matching its
  // value; if the chosen patient drops out of the list because the search text
  // moved on, the control silently displays nothing while still holding a
  // patientId — and the surgeon, seeing an empty box, picks again or gives up.
  const filteredPatients = (() => {
    const term = searchPatient.trim().toLowerCase();
    const local = patients.filter(
      (p) =>
        !term ||
        p.name.toLowerCase().includes(term) ||
        (p.folderNumber?.toLowerCase().includes(term) ?? false) ||
        (p.ptNumber?.toLowerCase().includes(term) ?? false)
    );

    const byId = new Map<string, Patient>();
    for (const p of local) byId.set(p.id, p);
    for (const p of remoteMatches) if (!byId.has(p.id)) byId.set(p.id, p);

    const chosen =
      patients.find((p) => p.id === selectedPatientId) ??
      remoteMatches.find((p) => p.id === selectedPatientId);
    if (chosen) byId.set(chosen.id, chosen);

    return Array.from(byId.values());
  })();

  /**
   * What the dialog decided, folded back into the form.
   *
   * It has already carried out any moves it promised, so all that is left here
   * is to take the time, theatre and estimate it settled on. The form is then
   * submitted again by the surgeon rather than automatically — the last press
   * of "Book" should always be theirs.
   */
  const applyResolution = (r: {
    scheduledTime: string;
    estimatedDuration?: number;
    theatreId?: string | null;
    theatreName?: string | null;
    allowDuplicate?: boolean;
  }) => {
    setScheduledTime(r.scheduledTime);
    if (r.estimatedDuration) setEstimatedDuration(String(r.estimatedDuration));
    if (r.theatreId) setSelectedTheatreId(r.theatreId);
    if (r.allowDuplicate) setAllowDuplicateCase(true);
    setConflictOpen(false);
    setError('');
    notify.success(
      r.theatreName
        ? `Moved to ${r.theatreName} at ${r.scheduledTime}. Press Book to confirm.`
        : `Set to ${r.scheduledTime}. Press Book to confirm.`,
    );
  };

  return (
    <div className="space-y-6">
      {/* Opened by a scheduling refusal, and by the button beside the time.
          It is handed the REQUEST rather than a copy of the list, so it reads
          the theatre for itself and cannot show a stale day. */}
      <ScheduleConflictDialog
        open={conflictOpen}
        request={{
          scheduledDate,
          scheduledTime,
          // The form holds this as text; the dialog does arithmetic with it.
          estimatedDuration: Number(estimatedDuration) || 60,
          theatreId: selectedTheatreId || null,
          unit: unit || null,
          patientId: selectedPatientId || null,
        }}
        onResolved={applyResolution}
        onClose={() => setConflictOpen(false)}
      />

      {bookedCodes && (
        <BookingCodesModal
          codes={bookedCodes}
          onClose={() => router.push('/dashboard/surgeries')}
          onNextPatient={() => {
            // WHAT BELONGS TO THE LIST STAYS. Unit, subspecialty, theatre,
            // date, surgeon, assistant, supervising consultants and the
            // unit team are properties of the LIST, not of the patient —
            // a Wednesday plastics list is the same firm all morning.
            //
            // WHAT BELONGS TO THE PATIENT GOES, and all of it. A leftover
            // consent photograph or a leftover procedure attached to the
            // next patient is a clinical error, not an inconvenience, so
            // this clears generously rather than cleverly: anything
            // case-specific is reset even where re-entering it is a
            // nuisance.
            setBookedCodes(null);
            setSelectedPatientId('');
            setProcedureName('');
            setEstimatedDuration('');
            setOtherSpecialNeeds('');
            setPostOpDestination('');
            // Back to unanswered, not to "inpatient". Admission type belongs
            // to the PATIENT, not to the list: a morning list runs a day case
            // and an inpatient one after the other, so carrying the last
            // answer over would mislabel the next patient silently.
            setAdmissionType('');
            setMagnitude('');
            setAnesthesiaType('');
            setLocalAnaestheticId('');
            setConsentFile(null);
            setConsentError('');
            // Also clear the copy held on the device, or the next patient
            // inherits the last one's signed consent.
            try { localStorage.removeItem(CONSENT_DRAFT_KEY); } catch { /* nothing kept */ }
            setNeedBloodTransfusion(false);
            // The bundle is rebuilt from the next patient's magnitude, and
            // the previous patient's removals must not carry over.
            setSpecialNeeds([]);
            removedBundleIdsRef.current = [];
            // Back to the first step, and to the top — on a phone the form
            // is several screens long and leaving it scrolled to the
            // consent section looks like nothing happened.
            setStep(0);
            setError('');
            try {
              window.scrollTo({ top: 0, behavior: 'smooth' });
            } catch {
              /* older webview */
            }
          }}
        />
      )}
      {/* ── Resume what was interrupted ─────────────────────────────────── */}
      {resumable && (
        <div className="rounded-xl border-2 border-indigo-200 bg-indigo-50 p-4 flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="flex-1 min-w-0">
            <p className="font-semibold text-indigo-900">
              You have a booking in progress
              {resumable.patientName ? <> for <span className="underline">{resumable.patientName}</span></> : ''}.
            </p>
            <p className="text-sm text-indigo-800 mt-0.5">
              Last saved {new Date(resumable.updatedAt).toLocaleString()}. Nothing has been booked yet.
            </p>
          </div>
          <div className="flex gap-2 flex-shrink-0">
            <button
              type="button"
              onClick={() => {
                // IT USED TO DO ONLY THE LINE BELOW: jump to the step and
                // restore nothing, so "continue where I stopped" landed on
                // step 3 with every field empty. The saved data was being
                // written and never read.
                // Resolved through the shared list, which also sends the one
                // historical id the form cannot render ('review') to the LAST
                // step rather than silently back to the first.
                const atStep = bookingStepIndexOf(resumable.step);
                if (resumable.data) {
                  applyDraft(resumable.data, atStep);
                } else {
                  setStep(atStep);
                }
                setResumable(null);
              }}
              className="rounded-lg bg-indigo-600 text-white font-medium px-4 py-2 hover:bg-indigo-700"
            >
              Continue where I stopped
            </button>
            <button
              type="button"
              onClick={async () => {
                await fetch('/api/surgeries/draft', { method: 'DELETE' }).catch(() => {});
                // The photograph lives on the device, so discarding the
                // draft has to clear it too — otherwise "Start fresh"
                // leaves the previous patient's consent attached.
                try { localStorage.removeItem(CONSENT_DRAFT_KEY); } catch { /* nothing kept */ }
                setResumable(null);
              }}
              className="rounded-lg border border-indigo-300 text-indigo-800 px-4 py-2 hover:bg-indigo-100"
            >
              Start fresh
            </button>
          </div>
        </div>
      )}

      {/* ── Where they are, and what is left ─────────────────────────────── */}
      <div className="rounded-xl border border-gray-200 bg-white p-4">
        <div className="flex items-center justify-between gap-3 mb-3">
          <p className="text-sm font-semibold text-gray-900">
            Step {step + 1} of {STEP_NAMES.length} — {STEP_NAMES[step]}
          </p>
          <p className="text-xs text-gray-500">
            {draftSaving
              ? 'Saving…'
              : draftSavedAt
                ? `Saved ${draftSavedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                : 'Nothing typed yet'}
          </p>
        </div>
        <div className="flex gap-1.5">
          {STEP_NAMES.map((name, i) => (
            <div
              key={name}
              title={name}
              className={`h-1.5 flex-1 rounded-full ${
                i < step ? 'bg-emerald-500' : i === step ? 'bg-primary-600' : 'bg-gray-200'
              }`}
            />
          ))}
        </div>
      </div>

      {alreadyBooked && (
        <AlreadyBookedModal
          existing={alreadyBooked}
          sameProcedure={alreadyBookedSameProcedure}
          onOpenExisting={() => router.push(`/dashboard/surgeries/${alreadyBooked.id}`)}
          onCancel={() => setAlreadyBooked(null)}
          onBookAnyway={async () => {
            const payload = lastPayloadRef.current;
            if (!payload) { setAlreadyBooked(null); return; }
            setAlreadyBooked(null);
            setLoading(true);
            try {
              const res = await fetch('/api/surgeries', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...payload, allowDuplicate: true }),
              });
              if (res.ok) {
                const created = await res.json().catch(() => null);
                setBookedCodes({
                  consumablePackCode: created?.consumablePackCode ?? null,
                  pharmacyDrugCode: created?.pharmacyDrugCode ?? null,
                  patientName: created?.patient?.name ?? null,
                  folderNumber: created?.patient?.folderNumber ?? null,
                  surgeryId: created?.id ?? null,
                  warnings: Array.isArray(created?.warnings) ? created.warnings : [],
                });
              } else {
                setError('That second booking could not be created. The first one is still on the list.');
              }
            } catch {
              setError('That second booking could not be created. The first one is still on the list.');
            } finally {
              setLoading(false);
            }
          }}
        />
      )}
      <div className="flex items-center gap-4">
        <Link
          href="/dashboard/surgeries"
          className="p-2 hover:bg-gray-100 rounded-lg transition-colors"
        >
          <ArrowLeft className="w-6 h-6" />
        </Link>
        <div>
          <h1 className="text-3xl font-bold text-gray-900">Schedule Surgery</h1>
          <p className="text-gray-600 mt-1">Book a new surgical procedure</p>
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border-l-4 border-red-400 p-4">
          <div className="flex items-center">
            <AlertCircle className="w-5 h-5 text-red-600 mr-3" />
            <p className="text-sm text-red-800">{error}</p>
          </div>
        </div>
      )}

      {/*
        The deferral box for an urgent or emergency case. Deliberately appears
        only after the form has found something missing, and never for an
        elective case: an override that is always on screen is an override that
        gets used by default, and the requirement stops meaning anything.
      */}
      {/* Shown whenever documentation is outstanding. It used to be gated on the
          case NOT being elective, which on a screen that now books only elective
          cases would have meant never — losing the one place a booker could say
          why. It records, it does not permit: booking is not conditional on it. */}
      {needsOverride && (
        <div className="bg-amber-50 border-l-4 border-amber-400 p-4">
          <label htmlFor="preopOverrideReason" className="block text-sm font-semibold text-amber-900">
            Clinical reason for booking this case before its documentation is complete (optional)
          </label>
          <p className="mt-1 text-xs text-amber-800">
            The case will be booked and the missing items recorded against it as outstanding, in your
            name. They still have to be completed before the patient enters theatre.
          </p>
          <textarea
            id="preopOverrideReason"
            name="preopOverrideReason"
            value={preopOverrideReason}
            onChange={(e) => setPreopOverrideReason(e.target.value)}
            rows={3}
            className="mt-2 w-full rounded-lg border border-amber-300 p-2 text-sm focus:border-amber-500 focus:outline-none"
            placeholder="e.g. Ruptured ectopic, patient being resuscitated in A&amp;E; consent and folder to follow."
          />
          <p className="mt-1 text-xs text-amber-700">
            {preopOverrideReason.trim().length}/{MIN_OVERRIDE_REASON} characters minimum. Press
            &ldquo;Book&rdquo; again once written.
          </p>
        </div>
      )}

      {/* Read before anybody starts filling the form in, not after. */}
      <DepositNotice />

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Re-entering a booking that was stuck on a device. Say so plainly, and
            say what to check, because the usual reason it stranded is a patient
            whose offline record never synced — so the patient box is blank and
            needs re-picking before this will save. */}
        {resumeNotice && (
          <div className="rounded-lg border-2 border-amber-400 bg-amber-50 p-4">
            <p className="text-sm font-bold text-amber-900">
              Finishing a booking that had not saved
              {resumeNotice.procedureName ? ` — ${resumeNotice.procedureName}` : ''}
              {resumeNotice.patientName ? ` for ${resumeNotice.patientName}` : ''}.
            </p>
            <p className="mt-1 text-xs text-amber-800">
              Everything already entered has been filled in below, and the booking
              date and time are unchanged. Check the patient is selected (re-pick
              them if the box is empty — that is usually what stopped it saving),
              add anything missing, then submit. The old copy clears itself once
              this is saved.
            </p>
          </div>
        )}
        {/* Patient Selection */}
        <div className={`${stepClass(0)} card`}>
          <div className="flex items-center gap-3 mb-4">
            <User className="w-6 h-6 text-primary-600" />
            <h2 className="text-xl font-semibold">Patient Information</h2>
          </div>

          <div className="mb-4 rounded-lg border-2 border-amber-400 bg-amber-50 p-4">
            <p className="text-base font-extrabold uppercase tracking-wide text-amber-900">
              To book / schedule a patient for surgery, you MUST FIRST REGISTER THE PATIENT.
            </p>
            <p className="mt-1 text-sm text-amber-800">
              If the patient is not in the list below, register them first — you&apos;ll be brought
              right back here with their details ready to continue scheduling.
            </p>
            <Link
              href="/dashboard/patients/new?returnTo=/dashboard/surgeries/new"
              className="btn-primary mt-3 inline-flex items-center gap-2"
            >
              <UserPlus className="w-4 h-4" />
              Register New Patient
            </Link>
          </div>

          <div className="space-y-4">
            <div>
              <label className="label">Search Patient</label>
              <input
                type="text"
                /* Named so the block dialog can put the cursor here. */
                id="patientSearch"
                placeholder="Search by name or folder number..."
                value={searchPatient}
                onChange={(e) => setSearchPatient(e.target.value)}
                className="input-field mb-1"
              />
              {/*
                Says which patients are on offer and why. Without it, a picker
                that holds only recent patients looks like a picker that has
                lost half the hospital — and somebody re-registers a patient
                who is already on file.
              */}
              <p className="text-xs text-gray-500 mb-2 min-h-[1rem]">
                {searchState === 'searching' && 'Searching all patients…'}
                {searchState === 'done' && (
                  remoteMatches.length > 0
                    ? `${filteredPatients.length} match${filteredPatients.length === 1 ? '' : 'es'}, including older records.`
                    : 'No older record matched. Showing recent patients only.'
                )}
                {searchState === 'unavailable' &&
                  'Could not search older records — showing the recent patients held on this device.'}
                {searchState === 'idle' &&
                  'Showing recent patients. Type two letters to search every patient on file.'}
              </p>
              <select
                name="patientId"
                required
                value={selectedPatientId}
                onChange={(e) => setSelectedPatientId(e.target.value)}
                className="input-field"
                title="Select Patient"
              >
                <option value="">Select Patient</option>
                {filteredPatients.map((patient) => (
                  <option key={patient.id} value={patient.id}>
                    {patient.name} - {patient.folderNumber} ({formatAge(patient.age, patient.ageUnit)}, {patient.gender})
                    {/*
                      A patient registered on this device that the server has
                      not acknowledged yet still carries its local `offline-`
                      id, and until now looked exactly like any other row in
                      this list. Booking against one is where the "saved,
                      usually within a minute" cases went: the booking had
                      nothing on the server to attach to and waited behind a
                      registration that, if it had been refused, was never
                      coming. Say so here, where the choice is made.
                    */}
                    {patient.id.startsWith('offline-') ? ' — NOT YET SYNCED' : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Details that go stale between admissions.
              Deliberately OUTSIDE the disabled fieldset below: an unfinished
              earlier case must stop somebody booking a second operation, but it
              must not stop them correcting the ward a patient is lying on. */}
          {selectedPatientId && (
            <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-4">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div>
                  <p className="text-sm font-semibold text-amber-900">
                    {previous && previous.count > 0
                      ? `Booked here before — ${previous.count} previous operation${previous.count === 1 ? '' : 's'}`
                      : 'Patient details'}
                  </p>
                  <p className="text-xs text-amber-800 mt-0.5 max-w-prose">
                    {previous && previous.count > 0 ? (
                      <>
                        Last was {previous.lastProcedure ?? 'an operation'}
                        {previous.lastDate
                          ? ` on ${new Date(previous.lastDate).toLocaleDateString('en-GB')}`
                          : ''}
                        . These details were taken at that admission — check the ward and age
                        are still right before booking, because they print on the list, the
                        wristband and the consent form.
                      </>
                    ) : (
                      'Correct anything that has changed since this patient was registered.'
                    )}
                  </p>
                </div>
                {!editDetails && (
                  <button
                    type="button"
                    onClick={() => { setEditDetails(true); setDetailsMsg(null); }}
                    className="px-3 py-1.5 text-sm font-medium rounded-md border border-amber-400 bg-white text-amber-900 hover:bg-amber-100"
                  >
                    Edit name, age or ward
                  </button>
                )}
              </div>

              {!editDetails ? (
                <dl className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
                  <div>
                    <dt className="text-xs uppercase tracking-wide text-amber-700">Name</dt>
                    <dd className="text-gray-900">{details.name || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs uppercase tracking-wide text-amber-700">Age</dt>
                    <dd className="text-gray-900">
                      {details.age === '' ? '—' : formatAge(Number(details.age), details.ageUnit)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs uppercase tracking-wide text-amber-700">Ward</dt>
                    <dd className="text-gray-900">{details.ward || '—'}</dd>
                  </div>
                </dl>
              ) : (
                <div className="mt-3 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="lg:col-span-2">
                      <label htmlFor="pt-name" className="block text-xs font-medium text-amber-900 mb-1">Name</label>
                      <input
                        id="pt-name"
                        type="text"
                        value={details.name}
                        onChange={(e) => setDetails((d) => ({ ...d, name: e.target.value }))}
                        className="input-field"
                      />
                    </div>
                    <div>
                      <label htmlFor="pt-age" className="block text-xs font-medium text-amber-900 mb-1">Age</label>
                      <div className="flex gap-2">
                        <input
                          id="pt-age"
                          type="number"
                          min={0}
                          value={details.age}
                          onChange={(e) => setDetails((d) => ({ ...d, age: e.target.value }))}
                          className="input-field"
                        />
                        <select
                          aria-label="Age unit"
                          value={details.ageUnit}
                          onChange={(e) => setDetails((d) => ({ ...d, ageUnit: e.target.value }))}
                          className="input-field"
                        >
                          <option value="years">years</option>
                          <option value="months">months</option>
                          <option value="weeks">weeks</option>
                          <option value="days">days</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label htmlFor="pt-ward" className="block text-xs font-medium text-amber-900 mb-1">Ward</label>
                      <input
                        id="pt-ward"
                        type="text"
                        value={details.ward}
                        onChange={(e) => setDetails((d) => ({ ...d, ward: e.target.value }))}
                        className="input-field"
                        placeholder="e.g. Neurosurgical ward"
                      />
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void saveDetails()}
                      disabled={savingDetails}
                      className="px-4 py-2 text-sm font-medium rounded-md bg-amber-700 text-white hover:bg-amber-800 disabled:opacity-50"
                    >
                      {savingDetails ? 'Saving…' : 'Save details'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        // Discard edits by reloading from the record.
                        const p = patients.find((x) => x.id === selectedPatientId);
                        setDetails({
                          name: p?.name ?? '', age: p?.age == null ? '' : String(p.age),
                          ageUnit: p?.ageUnit ?? 'years', ward: p?.ward ?? '',
                        });
                        setEditDetails(false);
                        setDetailsMsg(null);
                      }}
                      className="px-3 py-2 text-sm text-amber-900 hover:underline"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {detailsMsg && (
                <p className={detailsMsg.tone === 'ok' ? 'mt-2 text-sm text-green-700' : 'mt-2 text-sm text-red-700'}>
                  {detailsMsg.text}
                </p>
              )}
            </div>
          )}

          {/* How this patient will be reached.
              Inside the Patient Information card because it is a fact about
              the person, not about the operation, and it is saved onto the
              patient record so the next case booked for them does not ask
              again. The booking cannot be submitted until there is a number —
              see handleSubmit, and the matching refusal in POST /api/surgeries,
              because a check that exists only in a browser is not a check. */}
          {selectedPatientId && (
            <div className="mt-4">
              <PatientContactRequired
                patientId={selectedPatientId}
                patientName={selectedPatient?.name}
                phoneNumber={selectedPatient?.phoneNumber ?? null}
                caregiverName={selectedPatient?.caregiverName ?? null}
                caregiverPhone={selectedPatient?.caregiverPhone ?? null}
                onSaved={(patch) =>
                  setPatients((prev) =>
                    prev.map((x) => (x.id === selectedPatientId ? { ...x, ...patch } : x)))
                }
              />
            </div>
          )}
        </div>

        {/* ---------------------------------------------------------------
            NOTHING BELOW THE PATIENT WORKS UNTIL THE GATE OPENS.

            A fieldset because it is the browser's own mechanism: every control
            inside is disabled, including any added later, which a hand-written
            disabled={...} on each input would quietly miss.

            display:contents so the layout is untouched — the fieldset draws
            nothing and takes no part in the grid.
            --------------------------------------------------------------- */}
        <fieldset disabled={!formUsable} className="contents" aria-busy={gate.state === 'CHECKING'}>

        {/* Surgery Details */}
        <div className={`${stepClass(1)} card`}>
          <div className="flex items-center gap-3 mb-4">
            <Stethoscope className="w-6 h-6 text-primary-600" />
            <h2 className="text-xl font-semibold">Surgery Details</h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <label className="label">Location *</label>
              <select
                value={selectedLocation}
                onChange={(e) => setSelectedLocation(e.target.value)}
                required
                className="input-field"
                title="Operating location"
              >
                <option value="">— Select Location —</option>
                {locations.map((loc) => (
                  <option key={loc} value={loc}>{loc}</option>
                ))}
              </select>
              {/* The emergency note that stood here is gone with the selector.
                  It described the fast-track behaviour, which belongs to — and
                  is shown by — the emergency booking module. */}
            </div>

            <div>
              <label className="label">Surgical Unit *</label>
              <select
                name="unit"
                required
                value={unit}
                onChange={(e) => {
                  const newUnit = e.target.value;
                  setUnit(newUnit);
                  const u = surgicalUnits.find((x) => x.name === newUnit);
                  if (u) {
                    setSubspecialty(u.subspecialty);
                    if (!selectedLocation) setSelectedLocation(u.location);
                  }
                }}
                disabled={!selectedLocation}
                className="input-field disabled:bg-gray-100 disabled:cursor-not-allowed"
                title="Surgical unit"
              >
                <option value="">
                  {selectedLocation ? '— Select Unit —' : '(pick a location first)'}
                </option>
                {surgicalUnits
                  .filter((u) => !selectedLocation || isAneLocation(selectedLocation) || u.location === selectedLocation)
                  .map((u) => (
                    <option key={u.id} value={u.name}>
                      {u.name} · {u.subspecialty}
                    </option>
                  ))}
              </select>
            </div>

            {/* Theatre is NO LONGER chosen by the person booking.
                A unit gets a room for the session and works its own list in it —
                it does not get a different theatre per patient. When each booker
                picked one, a single unit's cases ended up scattered across three
                rooms by three different people, and nobody saw it until the
                morning.
                The theatre manager or nurses now assign one theatre per unit per
                day, from the scheduled list. The state below is kept because the
                roster lookup still uses it once a theatre HAS been assigned. */}
            <div>
              <label className="label">Theatre</label>
              <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-sm text-indigo-900">
                <p className="font-semibold">Assigned by theatre, not at booking.</p>
                <p className="mt-1">
                  Book the case against your unit. The theatre manager or nurses assign
                  a theatre to each unit&apos;s list for the day, and it will appear on
                  the scheduled list once assigned.
                </p>
              </div>
              {autoSuggestNote && (
                <p className="text-xs text-indigo-700 mt-1">{autoSuggestNote}</p>
              )}
              {selectedTheatreId && !scheduledDate && (
                <p className="text-xs text-amber-600 mt-1">
                  Pick a date & time below to load the staff rostered to this theatre.
                </p>
              )}
            </div>

            <div>
              <label className="label">Subspecialty *</label>
              <select
                name="subspecialty"
                required
                value={subspecialty}
                onChange={(e) => {
                  setSubspecialty(e.target.value);
                  // The procedure list is filtered by subspecialty, so a
                  // change invalidates a procedure already chosen.
                  setProcedureName('');
                }}
                className="input-field"
              >
                <option value="">Select subspecialty</option>
                {SUBSPECIALTIES.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
                {/* A unit whose subspecialty predates this list must still be
                    selectable, or its bookings could not be edited. */}
                {subspecialty && !SUBSPECIALTIES.includes(subspecialty as never) && (
                  <option value={subspecialty}>{subspecialty}</option>
                )}
              </select>
            </div>

            {/* Surgeon comes AFTER location, unit and subspecialty on purpose.
                Choosing the subspecialty first is what lets this list show the
                eleven urologists rather than all 194 surgeons in the hospital.
                The two vocabularies do not match on the nose — staff records
                say "Surgery (Urology)", bookings say "Urology" — so the
                matching lives in lib/subspecialtyMatch, with the real
                department strings under test. */}
            <div>
              <label className="label">Surgeon *</label>

              <input
                type="text"
                value={surgeonSearch}
                onChange={(e) => setSurgeonSearch(e.target.value)}
                placeholder="Search by name…"
                className="input-field mb-2"
                autoComplete="off"
                title="Type part of a surgeon's name to narrow the list"
              />

              <select
                name="surgeonId"
                required
                value={selectedSurgeonId}
                onChange={(e) => setSelectedSurgeonId(e.target.value)}
                className="input-field"
                title="Select operating surgeon"
                size={visibleSurgeons.length > 8 ? 8 : undefined}
              >
                <option value="">— Select Surgeon —</option>
                {visibleSurgeons.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.fullName}{s.role ? ` (${s.role.replace(/_/g, ' ')})` : ''}
                  </option>
                ))}
                {/* A surgeon already chosen must never disappear because the
                    subspecialty changed underneath them — the form would then
                    submit an id with no visible selection. */}
                {selectedSurgeonId && !visibleSurgeons.some((s) => s.id === selectedSurgeonId) && (
                  <option value={selectedSurgeonId}>
                    {surgeons.find((s) => s.id === selectedSurgeonId)?.fullName || 'Selected surgeon'}
                  </option>
                )}
              </select>

              {surgeons.length === 0 ? (
                <p className="text-xs text-amber-600 mt-1">
                  No surgeons found in the staff database. Ask an administrator to add users with role SURGEON / CONSULTANT_SURGEON.
                </p>
              ) : (
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-gray-500">
                    {subspecialty && !showAllSurgeons
                      ? `Showing ${visibleSurgeons.length} of ${surgeons.length} — ${subspecialty}`
                      : `Showing ${visibleSurgeons.length} of ${surgeons.length}`}
                  </p>
                  {subspecialty && (
                    <label className="flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={showAllSurgeons}
                        onChange={(e) => setShowAllSurgeons(e.target.checked)}
                        className="rounded border-gray-300"
                      />
                      Show all subspecialties
                    </label>
                  )}
                </div>
              )}

              {/* Nobody left. Say why, and say how to get out of it — an empty
                  dropdown with no explanation is where a booking stops. */}
              {surgeons.length > 0 && visibleSurgeons.length === 0 && (
                <p className="text-xs text-amber-700 mt-1">
                  {surgeonSearch
                    ? 'No surgeon matches that name. Clear the search, or tick "Show all subspecialties".'
                    : 'No surgeon is recorded under this subspecialty. Tick "Show all subspecialties" to choose anyway.'}
                </p>
              )}

              {/* Hidden field keeps the surgeon name in the form payload for legacy validation */}
              <input type="hidden" name="surgeonName" value={surgeons.find((s) => s.id === selectedSurgeonId)?.fullName || ''} />
            </div>

            {/* ASSISTANT(S). Same interaction as the consultants below —
                search, add, remove as chips — because two pickers that do
                the same job should not behave differently. The pool is
                wider: registrars and house officers assist, and the whole
                point of recording them is that the unit card and the review
                watch name the people who were actually there. */}
            <div>
              <label className="label">Assistant(s)</label>

              <input
                type="text"
                value={assistantSearch}
                onChange={(e) => setAssistantSearch(e.target.value)}
                placeholder="Search by name…"
                className="input-field mb-2"
                autoComplete="off"
                title="Type part of an assistant's name to narrow the list"
              />

              <select
                value=""
                onChange={(e) => {
                  const id = e.target.value;
                  if (!id) return;
                  // Appends. Picking a second surgeon means a second surgeon
                  // is operating, which on most lists here is what happened.
                  setAssistantIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
                  setAssistantGrades((prev) => (
                    prev[id]
                      ? prev
                      : {
                        ...prev,
                        [id]: gradeForAccountRole(assistantPool.find((x) => x.id === id)?.role),
                      }
                  ));
                  setAssistantSearch('');
                }}
                className="input-field"
                title="Choose the assisting surgeon, registrar or house officer"
              >
                <option value="">— Add Assistant —</option>
                {visibleAssistants.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.fullName}{s.role ? ` (${s.role.replace(/_/g, ' ')})` : ''}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-gray-500">
                Surgeons, consultants and house officers; add as many as are operating. The
                operating surgeon is not listed here. Each one goes on the case team, so the
                case appears on their dashboard and they can answer whether they are coming.
              </p>

              {assistantIds.length > 0 && (
                <div className="mt-2 space-y-2">
                  {assistantIds.map((id) => {
                    const a = assistantPool.find((s) => s.id === id);
                    return (
                      <div
                        key={id}
                        className="flex flex-wrap items-center gap-2 rounded-lg border border-primary-200 bg-primary-50 px-3 py-2 text-xs font-medium text-primary-800"
                      >
                        <span className="flex-1 min-w-[8rem]">{a?.fullName || 'Unknown'}</span>
                        {/*
                          The grade, shown rather than assumed. There is no
                          REGISTRAR account role to read it from, so this is a
                          default the booker can correct — and it is printed on
                          the operation note, so it should not be invented
                          silently.
                        */}
                        <select
                          value={assistantGrades[id] ?? gradeForAccountRole(a?.role)}
                          onChange={(e) => setAssistantGrades((prev) => (
                            { ...prev, [id]: e.target.value as TeamGrade }
                          ))}
                          aria-label={`Grade for ${a?.fullName || 'this assistant'}`}
                          className="rounded-md border border-primary-200 bg-white px-2 py-1 text-xs"
                        >
                          {TEAM_GRADES.map((g) => (
                            <option key={g} value={g}>
                              {g.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase())}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => setAssistantIds((prev) => prev.filter((x) => x !== id))}
                          className="text-primary-500 hover:text-red-600"
                          title="Remove"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
              {/*
                The first assistant with an account. Thirty-odd screens read
                this column as "the assistant"; the rest of the list lives in
                the case team, which is what the dashboards and the
                availability board actually read.
              */}
              <input
                type="hidden"
                name="assistantSurgeonId"
                value={primaryAssistantId(chosenAssistants) ?? ''}
              />
            </div>

            <div>
              <label className="label">Unit Supervising Consultant(s)</label>

              <input
                type="text"
                value={consultantSearch}
                onChange={(e) => setConsultantSearch(e.target.value)}
                placeholder="Search by name…"
                className="input-field mb-2"
                autoComplete="off"
                title="Type part of a consultant's name to narrow the list"
              />

              <select
                value=""
                onChange={(e) => {
                  const id = e.target.value;
                  if (id && !supervisingConsultantIds.includes(id)) {
                    setSupervisingConsultantIds((prev) => [...prev, id]);
                  }
                  // Clearing the search after a pick is what makes adding a
                  // second consultant feel like adding the first.
                  setConsultantSearch('');
                }}
                className="input-field"
                title="Add a unit supervising consultant (you can add more than one)"
              >
                <option value="">— Add Consultant —</option>
                {visibleConsultants.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.fullName}{s.role ? ` (${s.role.replace(/_/g, ' ')})` : ''}
                  </option>
                ))}
              </select>

              {supervisingConsultantIds.length > 0 && (
                <div className="flex flex-wrap gap-2 mt-2">
                  {supervisingConsultantIds.map((id) => {
                    const c = surgeons.find((s) => s.id === id);
                    return (
                      <span
                        key={id}
                        className="inline-flex items-center gap-1 bg-primary-50 border border-primary-200 text-primary-800 text-xs font-medium rounded-full px-3 py-1"
                      >
                        {c?.fullName || 'Unknown'}
                        <button
                          type="button"
                          onClick={() =>
                            setSupervisingConsultantIds((prev) => prev.filter((x) => x !== id))
                          }
                          className="text-primary-500 hover:text-red-600"
                          title="Remove"
                        >
                          ×
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}
              <p className="text-xs text-gray-500 mt-1">
                Chosen from the surgeon database. You can add more than one. Displayed beside the theatre and unit on the schedule.
              </p>
            </div>


            <div>
              <label className="label">Indication *</label>
              <input
                type="text"
                name="indication"
                required
                className="input-field"
                placeholder="e.g., Acute Appendicitis"
              />
            </div>

            <div className="md:col-span-2">
              <label className="label">Procedure Name *</label>
              {/* emergencyFirst stays false: an elective list never wants
                  emergency procedures surfaced ahead of the rest. */}
              <ProcedurePicker
                subspecialty={subspecialty}
                value={procedureName}
                onChange={setProcedureName}
                emergencyFirst={false}
              />

              {/* Further procedures in the SAME operation — a tumour resection
                  with a skin graft is one case, one patient, one trip to theatre.
                  Kept as a secondary control rather than a list of equals: the
                  principal procedure is what the case is called on every board
                  and document, and making them equal would leave nothing to put
                  in a table row. */}
              {extraProcedures.map((proc, i) => (
                <div key={i} className="mt-2 flex items-center gap-2">
                  <span className="text-xs font-semibold text-gray-500">+</span>
                  <input
                    type="text"
                    value={proc}
                    onChange={(e) => setExtraProcedures((prev) =>
                      prev.map((p, idx) => (idx === i ? e.target.value : p)))}
                    placeholder="Additional procedure in the same operation"
                    aria-label={`Additional procedure ${i + 1}`}
                    className="input-field flex-1"
                  />
                  <button
                    type="button"
                    onClick={() => setExtraProcedures((prev) => prev.filter((_, idx) => idx !== i))}
                    aria-label="Remove this procedure"
                    className="rounded px-2 py-1 text-sm font-bold text-red-600 hover:bg-red-50"
                  >
                    ✕
                  </button>
                </div>
              ))}

              <button
                type="button"
                onClick={() => setExtraProcedures((prev) => [...prev, ''])}
                className="mt-2 text-sm font-semibold text-indigo-700 hover:underline"
              >
                + Add another procedure to this operation
              </button>

              {extraProcedures.some((p) => p.trim()) && (
                <p className="mt-1 text-xs text-gray-600">
                  Packs for each procedure are combined, taking the higher quantity
                  where both need the same item — not the sum.
                </p>
              )}
            </div>


            {/* Anaesthesia Type Selection */}
            <div className="md:col-span-2">
              <label className="label">Proposed Anaesthesia Type *</label>
              <select
                required
                value={anesthesiaType}
                onChange={(e) => setAnesthesiaType(e.target.value)}
                className="input-field"
                title="Proposed anaesthesia type"
              >
                <option value="">— Select anaesthesia type —</option>
                <option value="GENERAL">General Anaesthesia (GA)</option>
                <option value="SPINAL">Spinal</option>
                <option value="EPIDURAL">Epidural</option>
                <option value="COMBINED_SPINAL_EPIDURAL">Combined Spinal-Epidural (CSE)</option>
                <option value="REGIONAL">Regional / Block</option>
                <option value="SEDATION">Sedation / MAC</option>
                <option value="LOCAL">Local Anaesthesia (no anaesthetist review needed)</option>
              </select>
              {anesthesiaType === 'LOCAL' && (
                <p className="mt-2 text-sm text-green-700 bg-green-50 border border-green-200 rounded p-2">
                  Local cases do not require pre-anaesthetic review by an anaesthetist.
                </p>
              )}

              {/* WHICH LOCAL ANAESTHETIC, and it has no default.
                  Adrenaline must not go near a digit, the nose, an ear or
                  the penis, so the two are not interchangeable and the form
                  must not choose for anybody. Nothing is added to the
                  pharmacy pack until this is answered. */}
              {needsLocalAnaestheticChoice(anesthesiaType) && (
                <div className="mt-3 rounded-lg border-2 border-sky-200 bg-sky-50 p-3">
                  <label className="label" htmlFor="localAnaesthetic">
                    Which local anaesthetic? *
                  </label>
                  <select
                    id="localAnaesthetic"
                    value={localAnaestheticId}
                    onChange={(e) => setLocalAnaestheticId(e.target.value)}
                    className="input-field"
                  >
                    <option value="">Select the agent…</option>
                    {catalogueIndex
                      .filter((c) => c.category === 'LOCAL_ANAESTHETIC')
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                          {c.size ? ` — ${c.size}` : ''}
                        </option>
                      ))}
                  </select>
                  <p className="mt-1 text-xs text-sky-800">
                    Added to the pharmacy pack for this case. Plain and with-adrenaline are
                    dispensed exactly as chosen — never substituted.
                  </p>
                  {!localAnaestheticId && (
                    <p className="mt-1 text-xs font-medium text-amber-700">
                      Nothing is sent to pharmacy until an agent is chosen.
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Scheduling */}
        <div className={`${stepClass(1)} card`}>
          <div className="flex items-center gap-3 mb-4">
            <Calendar className="w-6 h-6 text-primary-600" />
            <h2 className="text-xl font-semibold">Schedule</h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <label className="label">Date *</label>
              <input
                type="date"
                name="scheduledDate"
                required
                className="input-field"
                title="Surgery date"
                min={new Date().toISOString().split('T')[0]}
                value={scheduledDate}
                onChange={(e) => setScheduledDate(e.target.value)}
              />
            </div>

            {/* INPATIENT OR DAY CASE - here, beside the date, and required.

                Reported twice: "I still cannot find where you indicated day
                cases on the booked surgeries." Nothing was indicated because
                nothing was ever marked. The answer used to be an unchecked
                checkbox inside "Post-operative disposition" on the next step
                - a block about where the patient goes AFTER surgery - so a
                booker who did not notice it booked an inpatient by default,
                and the flag on every board had nothing to render.

                It belongs on the Schedule step because it IS a scheduling
                fact: it says whether the patient sleeps in this hospital
                tonight. And it has to be on a step everyone reaches - a case
                is bookable from the "Book now" button on the next step, and
                almost nobody walks to the end of a six-step wizard. */}
            <div className="md:col-span-2">
              <label htmlFor="admissionType" className="label">
                Inpatient or day case *
              </label>
              <select
                id="admissionType"
                name="admissionType"
                aria-required="true"
                value={admissionType}
                onChange={(e) => {
                  const next = e.target.value as AdmissionType | '';
                  setAdmissionType(next);
                  // A day case implies a same-day discharge. Offered, not
                  // forced: only fills a destination left empty.
                  setPostOpDestination((cur) => postOpDestinationFor(next, cur));
                }}
                className={`input-field ${admissionType === '' ? 'border-amber-400 bg-amber-50' : ''}`}
                title="Whether the patient is admitted to a ward or comes in on the day"
              >
                <option value="">Select - this one is required...</option>
                {ADMISSION_TYPE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
              {admissionType === 'DAY_CASE' ? (
                <p className="mt-1 text-xs font-medium text-amber-700">
                  Flagged DAY CASE on the theatre list, the anaesthetist's board
                  and the pre-op review list, so nobody walks to a ward for this
                  patient.
                </p>
              ) : (
                <p className="mt-1 text-xs text-gray-500">
                  An anaesthetist reads this to decide whether the patient is on
                  a ward tonight. There is no default - it has to be answered.
                </p>
              )}
            </div>

            <div>
              <div className="flex items-baseline justify-between gap-2">
                <label className="label">Time *</label>
                {/* Openable before anything has been refused. Being told what
                    is in the theatre only AFTER pressing Book is what made this
                    a five-minute errand; the list is worth a look first. */}
                <button
                  type="button"
                  onClick={() => setConflictOpen(true)}
                  disabled={!scheduledDate}
                  className="text-xs font-medium text-blue-600 hover:text-blue-800 disabled:text-gray-400"
                >
                  See the theatre list
                </button>
              </div>
              <input
                type="time"
                name="scheduledTime"
                required
                className="input-field"
                title="Surgery time"
                value={scheduledTime}
                onChange={(e) => setScheduledTime(e.target.value)}
              />
              {/* The time picker is 12-hour on most phones and opens on AM, so
                  choosing 2:15 for an afternoon case saves 02:15. Asked, never
                  corrected: an early start is unusual, not impossible. */}
              {(() => {
                const q = queryElectiveTime(scheduledTime, surgeryType);
                if (!q) return null;
                return (
                  <p className="text-xs mt-1 rounded border border-amber-300 bg-amber-50 p-2 text-amber-900">
                    <span className="font-medium">Check the time.</span> {q.message}
                    {q.didYouMean && (
                      <>
                        {' '}Did you mean{' '}
                        <button
                          type="button"
                          onClick={() => setScheduledTime(q.didYouMean as string)}
                          className="font-semibold text-amber-900 underline"
                        >
                          {q.didYouMean}
                        </button>
                        ?
                      </>
                    )}
                  </p>
                );
              })()}
              {autoMovedTime && (
                <p className="mt-1 rounded-md bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800">
                  Start time moved from {autoMovedTime.from} to {autoMovedTime.to} — another case
                  took that slot while you were filling this in. Change it if you need to.
                </p>
              )}
              {listPlan && (
                <p className="text-xs text-gray-600 mt-1">
                  {listPlan.cases.length === 0
                    ? 'First case of the day for this theatre — suggested start 09:00.'
                    : `${listPlan.cases.length} case${listPlan.cases.length === 1 ? '' : 's'} already booked, last finishing ${listPlan.cases[listPlan.cases.length - 1].end}. With 20 minutes to clean the theatre and move the patient, the next free start is ${listPlan.suggestedStart}.`}
                  {scheduledTime && scheduledTime !== listPlan.suggestedStart && (
                    <button
                      type="button"
                      onClick={() => setScheduledTime(listPlan.suggestedStart)}
                      className="ml-1 font-medium text-blue-600 underline"
                    >
                      Use {listPlan.suggestedStart}
                    </button>
                  )}
                </p>
              )}
            </div>

            <div>
              <label className="label">Estimated Duration (minutes) *</label>
              <input
                type="number"
                name="estimatedDuration"
                required
                min="5"
                max="720"
                step="5"
                className="input-field"
                placeholder="e.g. 90"
                value={estimatedDuration}
                onChange={(e) => setEstimatedDuration(e.target.value)}
              />
              <p className="text-xs text-gray-500 mt-1">
                How long the case is expected to take. This is what the next case on the
                list is scheduled after, so a guess here becomes somebody else&apos;s delay.
                No default is filled in on purpose.
              </p>
            </div>

            <div>
              <label className="label">Operative Magnitude *</label>
              <select
                name="magnitude"
                required
                value={magnitude}
                onChange={(e) => setMagnitude(e.target.value)}
                className="input-field"
              >
                <option value="" disabled>Select magnitude…</option>
                <option value="MINOR">Minor</option>
                <option value="INTERMEDIATE">Intermediate</option>
                <option value="MAJOR">Major</option>
                <option value="SUPER_MAJOR">Super major</option>
              </select>
              <p className="text-xs text-gray-500 mt-1">
                Determines the mandatory base pack sent to the consumable providers — gauze bundle,
                glove and gown counts scale with this.
              </p>
            </div>
          </div>

          {/*
            WHO PAYS.
            Placed beside the magnitude because the two together decide what
            is packed and where it is packed FROM. It is not a billing
            question: an insured patient's covered items go to the NHIA
            Pharmacy and the rest go where they have always gone, so a wrong
            answer here is a trolley at the wrong counter on the morning.
            No default, for the same reason the magnitude has none.
          */}
          <div className="mt-4 rounded-lg border border-sky-200 bg-sky-50 p-3">
            <label className="label" htmlFor="payerCategory">Payer category *</label>
            <select
              id="payerCategory"
              name="payerCategory"
              required
              value={payerCategory}
              onChange={(e) => setPayerCategory(e.target.value)}
              className="input-field"
            >
              <option value="" disabled>Select who pays…</option>
              {BOOKABLE_PAYER_CATEGORIES.map((c) => (
                <option key={c} value={c}>{PAYER_LABEL[c]}</option>
              ))}
            </select>
            <p className="mt-1 text-xs text-gray-600">
              {payerCategory
                ? PAYER_DESCRIPTION[payerCategory as keyof typeof PAYER_DESCRIPTION]
                : 'Decides which pharmacy receives this case\u2019s drugs and consumables.'}
            </p>

            {/* Only for the schemes. A private patient has no enrolee number
                and asking for one is a box somebody will type a dash into. */}
            {isInsuredPayer(payerCategory as never) && (
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="label" htmlFor="payerSchemeId">
                    Enrolee / scheme ID <span className="font-normal text-gray-500">(optional)</span>
                  </label>
                  <input
                    id="payerSchemeId"
                    name="payerSchemeId"
                    className="input-field"
                    maxLength={60}
                    placeholder="As printed on the card"
                    value={payerSchemeId}
                    onChange={(e) => setPayerSchemeId(e.target.value)}
                  />
                  <p className="mt-1 text-xs text-gray-500">
                    The card is often at home. Leave it blank rather than send the case back.
                  </p>
                </div>
                <div className="flex items-start gap-2 pt-7">
                  <input
                    id="payerIsNyscCorps"
                    name="payerIsNyscCorps"
                    type="checkbox"
                    className="mt-0.5"
                    checked={payerIsNyscCorps}
                    onChange={(e) => setPayerIsNyscCorps(e.target.checked)}
                  />
                  <label htmlFor="payerIsNyscCorps" className="text-sm text-gray-800">
                    NYSC corps member
                    <span className="block text-xs text-gray-500">
                      Corps members are covered under the NHIA, and the number they carry is
                      not the one a pharmacist expects to see.
                    </span>
                  </label>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Specialty anaesthetist team — who covers THIS unit's list today.
            Separate from the on-duty panel below: that one answers "who holds
            the shift", this one answers "who is anaesthetising this list". */}
        {scheduledDate && (unit || subspecialty) && (
          <div className={`${stepClass(2)} card`}>
            <div className="flex items-center gap-3 mb-1">
              <Users className="w-6 h-6 text-teal-600" />
              <h2 className="text-xl font-semibold">Anaesthetist Team — {subspecialty || unit}</h2>
            </div>
            <p className="text-xs text-gray-500 mb-4">
              From the published anaesthetists&apos; roster for {scheduledDate}.
            </p>

            {anaesTeamLoading && (
              <div className="text-sm text-gray-600 flex items-center gap-2">
                <div className="animate-spin h-4 w-4 border-2 border-teal-500 border-t-transparent rounded-full" />
                Looking up the specialty roster…
              </div>
            )}

            {anaesTeam && !anaesTeamLoading && anaesTeam.source === 'none' && (
              <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded p-3">
                No anaesthetist is rostered to {subspecialty || unit} on {scheduledDate}, and nobody is on call.
                Assign one manually below.
              </div>
            )}

            {anaesTeam && !anaesTeamLoading && anaesTeam.source === 'on-call' && (
              <div className="mb-3 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded p-3">
                Nobody is rostered to {subspecialty || unit} on this date — showing the day&apos;s
                <strong> on-call</strong> cover instead. Worth checking the roster before the list runs.
              </div>
            )}

            {anaesTeam && !anaesTeamLoading && anaesTeam.source !== 'none' && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {[
                  { label: 'Consultant', m: anaesTeam.consultant },
                  { label: 'Senior Registrar', m: anaesTeam.seniorRegistrar },
                  { label: 'Registrar', m: anaesTeam.registrar },
                ].map(({ label, m }) => (
                  <div
                    key={label}
                    className={`p-3 rounded border ${m ? 'bg-teal-50 border-teal-200' : 'bg-gray-50 border-gray-200'}`}
                  >
                    <p className="text-xs uppercase tracking-wide text-gray-500">{label}</p>
                    {m ? (
                      <>
                        <p className="font-semibold text-gray-900">{m.name}</p>
                        <p className="text-xs text-gray-600">
                          {(m.role || '').replace(/_/g, ' ')}
                          {m.phone && <span className="ml-2">· <PhoneLink phone={m.phone} /></span>}
                        </p>
                      </>
                    ) : (
                      <p className="text-sm text-gray-500 italic">Not rostered</p>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Anyone rostered to the specialty beyond the three named grades. */}
            {anaesTeam && !anaesTeamLoading && anaesTeam.members.length > 0 && (() => {
              const named = [anaesTeam.consultant, anaesTeam.seniorRegistrar, anaesTeam.registrar]
                .filter(Boolean).map((m) => m!.userId);
              const extra = anaesTeam.members.filter((m) => !named.includes(m.userId));
              if (extra.length === 0) return null;
              return (
                <p className="mt-3 text-xs text-gray-600">
                  Also rostered: {extra.map((m) => `${m.name}${m.seniority ? ` (${m.seniority.replace(/_/g, ' ')})` : ''}`).join(', ')}
                </p>
              );
            })()}
          </div>
        )}

        {/* On-Duty Team — auto-fetched from roster when date + time are picked */}
        {scheduledDate && scheduledTime && (
          <div className={`${stepClass(2)} card`}>
            <div className="flex items-center gap-3 mb-1">
              <Users className="w-6 h-6 text-primary-600" />
              <h2 className="text-xl font-semibold">On-Duty Team</h2>
            </div>
            <p className="text-xs text-gray-500 mb-4">
              Auto-fetched from the duty roster for the selected date / time.
              {onDuty && <span className="ml-1">Shift: <strong>{onDuty.shift}</strong></span>}
            </p>

            {onDutyLoading && (
              <div className="text-sm text-gray-600 flex items-center gap-2">
                <div className="animate-spin h-4 w-4 border-2 border-primary-500 border-t-transparent rounded-full" />
                Looking up roster…
              </div>
            )}

            {onDutyError && !onDutyLoading && (
              <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded p-2">
                {onDutyError}
              </div>
            )}

            {/* Full theatre staff list (everyone rostered to the selected
                theatre for this shift) — porters, cleaners, anaesthetic
                technicians, nurses, anaesthetists. */}
            {selectedTheatreId && onDuty?.candidates && !onDutyLoading && onDuty.rostersFound > 0 && (
              <div className="mb-4 p-3 bg-indigo-50 border border-indigo-200 rounded-lg">
                <p className="text-sm font-semibold text-indigo-900 mb-2">
                  Staff in {theatres.find(t => t.id === selectedTheatreId)?.name || 'this theatre'} ({onDuty.shift} shift)
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
                  {[
                    { label: 'Anaesthetists', list: onDuty.candidates.anaesthetists },
                    { label: 'Anaesthetic Technicians', list: onDuty.candidates.anaestheticTechnicians },
                    { label: 'Perioperative Nurses', list: onDuty.candidates.nurses },
                    { label: 'Cleaners', list: onDuty.candidates.cleaners },
                    { label: 'Porters', list: onDuty.candidates.porters },
                  ].map(({ label, list }) => (
                    <div key={label} className="bg-white rounded p-2 border border-indigo-100">
                      <p className="font-semibold text-gray-700">{label} ({list.length})</p>
                      {list.length === 0 ? (
                        <p className="italic text-gray-400">— none rostered —</p>
                      ) : (
                        <ul className="mt-1 space-y-0.5 text-gray-800">
                          {list.map((m) => (
                            <li key={m.userId}>
                              • {m.name}
                              {m.staffCode && <span className="text-gray-500"> ({m.staffCode})</span>}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {onDuty && !onDutyLoading && (
              onDuty.rostersFound === 0 ? (
                <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded p-3">
                  No roster entries found for {onDuty.date} ({onDuty.shift} shift)
                  {selectedTheatreId ? ' in the selected theatre' : ''}. Please assign manually below.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {[
                    { label: 'Anaesthetist', m: onDuty.team.anaesthetist },
                    { label: 'Anaesthetic Technician', m: onDuty.team.anaestheticTechnician },
                    { label: 'Perioperative Nurse', m: onDuty.team.scrubNurse },
                    { label: 'Cleaner', m: onDuty.team.cleaner },
                    { label: 'Porter', m: onDuty.team.porter },
                  ].map(({ label, m }) => (
                    <div
                      key={label}
                      className={`p-3 rounded border ${m ? 'bg-green-50 border-green-200' : 'bg-gray-50 border-gray-200'}`}
                    >
                      <p className="text-xs uppercase tracking-wide text-gray-500">{label}</p>
                      {m ? (
                        <>
                          <p className="font-semibold text-gray-900">
                            {m.name}
                            {m.seniorityLevel && (
                              <span className="ml-2 text-xs text-gray-500">({m.seniorityLevel.replace(/_/g, ' ')})</span>
                            )}
                          </p>
                          <p className="text-xs text-gray-600">
                            {m.staffCode || m.role.replace(/_/g, ' ')}
                            {m.phoneNumber && (
                              <span className="ml-2">· <PhoneLink phone={m.phoneNumber} /></span>
                            )}
                          </p>
                        </>
                      ) : (
                        <p className="text-sm text-gray-500 italic">No one on duty for this role</p>
                      )}
                    </div>
                  ))}
                </div>
              )
            )}
          </div>
        )}

        {/* Special Needs */}
        <div className="card">
          <h2 className="text-xl font-semibold mb-4">Special Needs</h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="flex items-center space-x-3 cursor-pointer">
                <input
                  type="checkbox"
                  name="needBloodTransfusion"
                  checked={needBloodTransfusion}
                  onChange={(e) => setNeedBloodTransfusion(e.target.checked)}
                  className="w-5 h-5 text-primary-600 rounded"
                />
                <span className="text-gray-700">Blood Transfusion Required</span>
              </label>
              {/* HOW MANY, not merely whether. A tick alone cannot decide the
                  pack: one unit needs a giving set, and two or more need the
                  cover for what two or more units do to a patient. */}
              {needBloodTransfusion && (
                <div className="mt-2 ml-8">
                  <label className="block text-sm text-gray-600" htmlFor="bloodUnits">
                    How many units?
                  </label>
                  <input
                    id="bloodUnits"
                    type="number"
                    min="1"
                    max="20"
                    value={bloodUnits}
                    onChange={(e) => setBloodUnits(e.target.value)}
                    placeholder="e.g. 2"
                    className="w-24 px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-primary-500"
                  />
                  <p className="mt-1 text-xs text-gray-500">
                    {Number(bloodUnits) >= 2
                      ? 'Calcium gluconate, tranexamic acid \u00d7 3 and a 20 ml syringe will be added to the pack.'
                      : 'A blood giving set and hydrocortisone will be added to the pack. From 2 units, calcium gluconate and tranexamic acid are added too.'}
                  </p>
                </div>
              )}
            </div>

            <label className="flex items-center space-x-3 cursor-pointer">
              <input
                type="checkbox"
                name="needDiathermy"
                className="w-5 h-5 text-primary-600 rounded"
              />
              <span className="text-gray-700">Diathermy Required</span>
            </label>

            <label className="flex items-center space-x-3 cursor-pointer">
              <input
                type="checkbox"
                name="needStereo"
                className="w-5 h-5 text-primary-600 rounded"
              />
              <span className="text-gray-700">Stirrups Required</span>
            </label>

            <label className="flex items-center space-x-3 cursor-pointer">
              <input
                type="checkbox"
                name="needMontrellMattress"
                className="w-5 h-5 text-primary-600 rounded"
              />
              <span className="text-gray-700">Montrell Mattress Required</span>
            </label>
          </div>

          <div className="mt-4">
            <SmartTextInput
              label="Other Special Needs"
              value={otherSpecialNeeds}
              onChange={setOtherSpecialNeeds}
              rows={3}
              placeholder="Specify any other special requirements... 🎤 Dictate"
              enableSpeech={true}
              enableOCR={true}
              medicalMode={true}
            />
          </div>

          {/* SPECIAL REQUIREMENTS — here, beside Special Needs.

              This has now been in two wrong places. First on the Packs
              step, because the wizard has a step called "Packs & sign-off"
              and that reads like where consumables belong. It is not: the
              case is BOOKED from this step, by the "Book now" button a few
              inches below, and almost nobody walks to the end of a six-step
              wizard first. A section on a step the surgeon never reaches is
              a section that does not exist, which is exactly what was
              reported — twice.

              Beside Special Needs is where it belongs. "Blood transfusion,
              diathermy, stirrups" and "2/0 vicryl, a 16Fr Foley, a redivac"
              are the same question asked at two levels of detail. */}
          <div className="mt-4">
            <SpecialNeedsPicker
              value={specialNeeds}
              onChange={(next) => {
                // Remember which bundled lines were taken out, so the
                // effect does not put them straight back on the next
                // keystroke.
                const goneBundled = specialNeeds
                  .filter((pv) => pv.fromBundle && !next.some((n) => n.itemId === pv.itemId))
                  .map((pv) => pv.itemId);
                if (goneBundled.length) {
                  removedBundleIdsRef.current = [
                    ...removedBundleIdsRef.current,
                    ...goneBundled,
                  ];
                }
                setSpecialNeeds(next);
              }}
            />

            {/* The deposit is NOT shown here.
                It used to be, on the argument that booking is the only
                moment a cheaper equivalent can be picked. In practice it
                put a money figure in front of a surgeon mid-clinical
                decision, and it moved on every keystroke while the case
                was still being built — so it was a number that was wrong
                more often than right. It is shown once on the
                confirmation, computed by the server from the case as it
                was actually saved. */}
          </div>

          {/* Post-operative disposition */}
          <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                Post-op destination
              </label>
              <select
                value={postOpDestination}
                onChange={(e) => setPostOpDestination(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-primary-500"
                aria-label="Post-operative destination"
              >
                <option value="">Select where the patient goes after surgery…</option>
                <option value="GENERAL_WARD">General Ward</option>
                <option value="ICU">Intensive Care Unit (ICU)</option>
                <option value="HDU">High Dependency Unit (HDU)</option>
                <option value="RECOVERY_THEN_WARD">Recovery, then Ward</option>
                <option value="DAY_CASE_DISCHARGE">Day-case discharge (home same day)</option>
                <option value="OTHER">Other</option>
              </select>
              <p className="mt-1 text-xs text-gray-500">Planned disposition; the recovery team confirms this at discharge.</p>
            </div>
            {/* THE CHECKBOX THAT USED TO BE HERE IS GONE.

                "Day case (admitted & discharged same day)", unchecked by
                default, in a block about post-operative disposition. It was
                the only place the question was asked and it was missed often
                enough that no case in the database was ever marked - which is
                why the flag built for every board appeared on nothing at all.
                The question is now a required dropdown on the Schedule step;
                this is a read-only echo of the answer, because it changes what
                the destination beside it should say. */}
            <div className="flex items-end">
              <div className="w-full rounded-lg border border-gray-200 bg-gray-50 px-3 py-2">
                <p className="text-xs text-gray-500">Admission (set on the Schedule step)</p>
                {admissionType === '' ? (
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    className="text-sm font-semibold text-amber-700 underline"
                  >
                    Not answered yet - set it
                  </button>
                ) : (
                  <p className={`text-sm font-semibold ${isDayCase ? 'text-amber-700' : 'text-gray-800'}`}>
                    {isDayCase ? 'Day case - not on a ward' : 'Inpatient - admitted to a ward'}
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Surgical Team Members */}
        {/* MOVED HERE FROM THE LAST STEP, which is why these were always
            empty. A case becomes bookable at the end of this step, so anything
            asked for after it is asked of the minority of bookings that carry
            on to the end — and the unit team card showed the operating surgeon
            and nothing else because of it. */}
        <div className={`${stepClass(2)} card`}>
          <div className="flex items-center gap-3 mb-4">
            <Users className="w-6 h-6 text-primary-600" />
            <h2 className="text-xl font-semibold">Surgical Team</h2>
          </div>
          <p className="text-sm text-gray-600 mb-4">
            The unit's team for this case. The senior registrar, registrar and
            house officer are required: they are the people the theatre rings
            at seven in the morning, and their names appear on the unit card.
          </p>

          <div className="space-y-4">
            {/* Consultants */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="label mb-0">Consultants</label>
                <button
                  type="button"
                  onClick={() => addTeamMember('CONSULTANT')}
                  className="text-sm text-primary-600 hover:text-primary-700 font-medium flex items-center gap-1"
                >
                  <Plus className="w-4 h-4" />
                  Add Consultant
                </button>
              </div>
              {teamMembers.filter(tm => tm.role === 'CONSULTANT').length === 0 ? (
                <p className="text-sm text-gray-500 italic">No consultants added</p>
              ) : (
                <div className="space-y-2">
                  {teamMembers.map((member, index) => 
                    member.role === 'CONSULTANT' ? (
                      <SurgicalTeamMemberPicker
                        key={index}
                        // Consultant surgeons first, but resident surgeons stay
                        // searchable: everyone starts as SURGEON until an admin
                        // promotes them, so restricting this to the consultant
                        // role alone would empty the picker on day one.
                        roles="CONSULTANT_SURGEON,SURGEON"
                        value={{ userId: member.userId, name: member.name, staffCode: member.staffCode }}
                        onChange={(next) => updateTeamMember(index, next)}
                        onRemove={() => removeTeamMember(index)}
                        placeholder="Search consultants by name or staff code…"
                      />
                    ) : null
                  )}
                </div>
              )}
            </div>

            {/* Senior Registrars */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="label mb-0">
                  Senior Registrars <span className="text-red-600">*</span>
                </label>
                <button
                  type="button"
                  onClick={() => addTeamMember('SENIOR_REGISTRAR')}
                  className="text-sm text-primary-600 hover:text-primary-700 font-medium flex items-center gap-1"
                >
                  <Plus className="w-4 h-4" />
                  Add Senior Registrar
                </button>
              </div>
              {teamMembers.filter(tm => tm.role === 'SENIOR_REGISTRAR').length === 0 ? (
                <p className="text-sm text-gray-500 italic">No senior registrars added</p>
              ) : (
                <div className="space-y-2">
                  {teamMembers.map((member, index) => 
                    member.role === 'SENIOR_REGISTRAR' ? (
                      <SurgicalTeamMemberPicker
                        key={index}
                        roles="SURGEON"
                        value={{ userId: member.userId, name: member.name, staffCode: member.staffCode }}
                        onChange={(next) => updateTeamMember(index, next)}
                        onRemove={() => removeTeamMember(index)}
                        placeholder="Search senior registrars by name or staff code…"
                      />
                    ) : null
                  )}
                </div>
              )}
              <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-lg bg-gray-50 px-3 py-2 text-sm ring-1 ring-gray-200">
                <input
                  type="checkbox"
                  name="noUnitSeniorRegistrar"
                  checked={noUnitSeniorRegistrar}
                  onChange={(e) => setNoUnitSeniorRegistrar(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0"
                />
                <span>
                  <span className="block font-medium text-gray-800">This unit has no senior registrar</span>
                  <span className="block text-xs text-gray-500">Tick only if the post is genuinely vacant. It is shown on the unit card, so nobody goes looking for one.</span>
                </span>
              </label>
            </div>

            {/* Registrars */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="label mb-0">
                  Registrars <span className="text-red-600">*</span>
                </label>
                <button
                  type="button"
                  onClick={() => addTeamMember('REGISTRAR')}
                  className="text-sm text-primary-600 hover:text-primary-700 font-medium flex items-center gap-1"
                >
                  <Plus className="w-4 h-4" />
                  Add Registrar
                </button>
              </div>
              {teamMembers.filter(tm => tm.role === 'REGISTRAR').length === 0 ? (
                <p className="text-sm text-gray-500 italic">No registrars added</p>
              ) : (
                <div className="space-y-2">
                  {teamMembers.map((member, index) => 
                    member.role === 'REGISTRAR' ? (
                      <SurgicalTeamMemberPicker
                        key={index}
                        roles="SURGEON"
                        value={{ userId: member.userId, name: member.name, staffCode: member.staffCode }}
                        onChange={(next) => updateTeamMember(index, next)}
                        onRemove={() => removeTeamMember(index)}
                        placeholder="Search registrars by name or staff code…"
                      />
                    ) : null
                  )}
                </div>
              )}
              <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-lg bg-gray-50 px-3 py-2 text-sm ring-1 ring-gray-200">
                <input
                  type="checkbox"
                  name="noUnitRegistrar"
                  checked={noUnitRegistrar}
                  onChange={(e) => setNoUnitRegistrar(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0"
                />
                <span>
                  <span className="block font-medium text-gray-800">This unit has no registrar</span>
                  <span className="block text-xs text-gray-500">Tick only if the post is genuinely vacant. It is shown on the unit card, so nobody goes looking for one.</span>
                </span>
              </label>
            </div>

            {/* House Officers */}
            {/* Identified, so the refusal dialog can take somebody here.
                The house-officer gap named a field that is on no element
                in this form, so the one requirement with no vacancy
                declaration was also the one nobody could be sent to. */}
            <div id="houseOfficerList">
              <div className="flex items-center justify-between mb-2">
                <label className="label mb-0">
                  House Officers <span className="text-red-600">*</span>
                </label>
                <button
                  type="button"
                  onClick={() => addTeamMember('HOUSE_OFFICER')}
                  className="text-sm text-primary-600 hover:text-primary-700 font-medium flex items-center gap-1"
                >
                  <Plus className="w-4 h-4" />
                  Add House Officer
                </button>
              </div>
              {teamMembers.filter(tm => tm.role === 'HOUSE_OFFICER').length === 0 ? (
                <p className="text-sm text-gray-500 italic">No house officers added</p>
              ) : (
                <div className="space-y-2">
                  {teamMembers.map((member, index) => 
                    member.role === 'HOUSE_OFFICER' ? (
                      <SurgicalTeamMemberPicker
                        key={index}
                        roles="HOUSE_OFFICER,SURGEON"
                        value={{ userId: member.userId, name: member.name, staffCode: member.staffCode }}
                        onChange={(next) => updateTeamMember(index, next)}
                        onRemove={() => removeTeamMember(index)}
                        placeholder="Search house officers by name or staff code…"
                      />
                    ) : null
                  )}
                </div>
              )}
              {/* THE THIRD VACANT POST, in the same words as the other two.

                  House officers were required on every case with no way to
                  say the post was empty, so a unit without one could not book
                  at all — and the refusal's button went to the senior
                  registrar's box whichever post was actually missing, which
                  is what came back from the units as "even when I clicked SR
                  not in the unit, it still rejects it". */}
              <label className="mt-2 flex cursor-pointer items-start gap-2 rounded-lg bg-gray-50 px-3 py-2 text-sm ring-1 ring-gray-200">
                <input
                  type="checkbox"
                  name="noUnitHouseOfficer"
                  id="noUnitHouseOfficer"
                  checked={noUnitHouseOfficer}
                  onChange={(e) => setNoUnitHouseOfficer(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0"
                />
                <span>
                  <span className="block font-medium text-gray-800">This unit has no house officer</span>
                  <span className="block text-xs text-gray-500">Tick only if the post is genuinely vacant. It is shown on the unit card, so nobody goes looking for one.</span>
                </span>
              </label>
            </div>
          </div>
        </div>

        {/*
          A case two or more units operate on together.

          It sits in the Team section and not with the procedure, because that
          is what it is: more team. And it is in the section that makes a case
          bookable, so the invited units are named while the booking surgeon
          is still here — not in a later section most bookings never reach,
          which is exactly how the surgical team list came to be empty on
          every case until it was moved.

          WHAT IT REPLACES is a line of free text in the booking notes. The
          second unit's surgeon found out they were operating when somebody
          telephoned them on the morning, and the honest version is that
          sometimes nobody did. A named colleague here is a notification now
          and a card on their own dashboard from today until the case runs.
        */}
        <div className={`${stepClass(2)} card`}>
          <div className="flex items-center gap-3 mb-3">
            <Users className="w-6 h-6 text-primary-600" />
            <h2 className="text-xl font-semibold">Multidisciplinary case</h2>
          </div>

          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              name="isMultidisciplinary"
              checked={isMultidisciplinary}
              onChange={(e) => {
                const on = e.target.checked;
                setIsMultidisciplinary(on);
                // Opening the section with one empty row saves a press, and
                // the press that is saved is the one people forget.
                if (on && participatingUnits.length === 0) addParticipatingUnit();
              }}
              className="mt-1 h-4 w-4"
            />
            <span>
              <span className="font-medium text-gray-900">
                More than one surgical unit is operating on this patient
              </span>
              <span className="block text-sm text-gray-600">
                Tick this if another unit is joining the case — a second team
                scrubbing, not a colleague you are consulting. You will name
                each unit and the surgeon coming from it.
              </span>
            </span>
          </label>

          {isMultidisciplinary && (
            <div className="mt-4 space-y-4">
              <div className="rounded-lg bg-blue-50 border border-blue-200 p-3 text-sm text-blue-900">
                Each surgeon you name here is told now, and the case appears on
                their own dashboard from today until the day it runs — so they
                know before the morning rather than when somebody rings them.
              </div>

              {participatingUnits.length === 0 ? (
                <p className="text-sm text-gray-500 italic">
                  No other units named yet.
                </p>
              ) : (
                <div className="space-y-3">
                  {participatingUnits.map((pu, index) => (
                    <div
                      key={index}
                      className="rounded-lg border border-gray-200 p-3 space-y-3 bg-gray-50"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium text-gray-700">
                          Unit {index + 1}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeParticipatingUnit(index)}
                          className="text-sm text-red-600 hover:text-red-700 font-medium"
                        >
                          Remove
                        </button>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <label className="label">
                            Unit <span className="text-red-600">*</span>
                          </label>
                          <select
                            value={pu.unit}
                            onChange={(e) => updateParticipatingUnit(index, { unit: e.target.value })}
                            className="input"
                          >
                            <option value="">Select the unit joining…</option>
                            {surgicalUnits.map((u) => (
                              <option key={u.id} value={u.name}>
                                {u.name}
                                {u.subspecialty && u.subspecialty !== u.name
                                  ? ` — ${u.subspecialty}`
                                  : ''}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="label">
                            What they are coming for
                          </label>
                          <input
                            type="text"
                            value={pu.role}
                            onChange={(e) => updateParticipatingUnit(index, { role: e.target.value })}
                            className="input"
                            placeholder="e.g. vascular control, flap cover"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="label">
                          Surgeon from that unit <span className="text-red-600">*</span>
                        </label>
                        {/* Resident surgeons stay searchable alongside
                            consultants: everybody starts as SURGEON until an
                            admin promotes them, so a consultant-only picker
                            would be empty for most of the hospital. */}
                        <SurgicalTeamMemberPicker
                          roles="CONSULTANT_SURGEON,SURGEON"
                          value={{
                            userId: pu.surgeonId,
                            name: pu.surgeonName,
                            staffCode: pu.staffCode ?? null,
                          }}
                          onChange={(next) => updateParticipatingUnit(index, {
                            surgeonName: next.name,
                            surgeonId: next.userId ?? null,
                            staffCode: next.staffCode ?? null,
                          })}
                          onRemove={() => updateParticipatingUnit(index, {
                            surgeonName: '', surgeonId: null, staffCode: null,
                          })}
                          placeholder="Search by name or staff code…"
                        />
                        {/* Said plainly rather than enforced. A visiting
                            surgeon from another hospital has no account here
                            and this is exactly the case joint booking exists
                            for, so the booking must stand — but whoever
                            booked it needs to know the dashboard entry will
                            not happen and the telephone call still has to. */}
                        {pu.surgeonName.trim() !== '' && !pu.surgeonId && (
                          <p className="mt-1 text-xs text-amber-700">
                            This name is not matched to a staff account, so the
                            case will not appear on their dashboard and no
                            notice will reach them. The name still goes on the
                            list — please tell them yourself.
                          </p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {duplicateUnits.length > 0 && (
                <p className="text-sm text-red-700">
                  {duplicateUnits.join(', ')}{' '}
                  {duplicateUnits.length === 1 ? 'is' : 'are'} named more than
                  once. A unit joins a case once — please remove the extra row,
                  or only the last one will be saved.
                </p>
              )}

              <button
                type="button"
                onClick={addParticipatingUnit}
                className="text-sm text-primary-600 hover:text-primary-700 font-medium flex items-center gap-1"
              >
                <Plus className="w-4 h-4" />
                Add another unit
              </button>

              {participatingUnits.length > completeParticipatingUnits.length && (
                <p className="text-sm text-gray-600">
                  {participatingUnits.length - completeParticipatingUnits.length}{' '}
                  {participatingUnits.length - completeParticipatingUnits.length === 1
                    ? 'row needs'
                    : 'rows need'}{' '}
                  both a unit and a surgeon before it can be saved. The booking
                  is not held up by it — add the name when you know it.
                </p>
              )}
            </div>
          )}
        </div>



        {/*
          Signed consent, attachable HERE — in the third section, before the
          case is sent to theatre.

          The booking is three sections plus a consent, and consent is the one
          item that still blocks: it is genuinely the surgeon's, the patient
          must be present for it, and it cannot be reconstructed afterwards. A
          photograph of the signed paper form satisfies it in full — nobody has
          to sign on a screen, and the paper form remains the paper form.

          The complete electronic consent form is still available in the next
          section for anyone who wants it. This is the fifteen-second route.
        */}
        <div className={`${stepClass(2)} card border-2 border-emerald-200`}>
          <div className="mb-2 flex items-center gap-3">
            <FileSignature className="h-6 w-6 text-emerald-600" />
            <div>
              <h2 className="text-lg font-semibold text-gray-900">Signed consent</h2>
              <p className="text-sm text-gray-500">
                Photograph the signed paper form and attach it — PDF or image, up to 10 MB.
              </p>
            </div>
          </div>
          {/* TWO WAYS IN, because the phone and the desktop are different
              jobs. `capture="environment"` opens the camera directly on a
              handset, which is what somebody standing at the bedside with
              the signed paper actually wants; the plain picker is for a
              computer, and for a scan that already exists. Both land in the
              same place. */}
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 sm:hidden">
              <Camera className="h-4 w-4" />
              Photograph the form
              <input
                aria-label="Photograph the signed informed consent form"
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleConsentFileChange}
                className="hidden"
              />
            </label>

            <input
              // Named so the blocking dialog's "Go to it" can actually find
              // it. Without a name it reported "that field is not on this
              // part of the form" and left the person with nowhere to go.
              name="consentUpload"
              aria-label="Upload signed informed consent file"
              title="Upload signed informed consent file"
              type="file"
              accept="application/pdf,image/png,image/jpeg,image/webp,image/heic"
              onChange={handleConsentFileChange}
              className="block text-sm"
            />
          </div>

          {/* A 12 MP photograph takes a second or two to re-encode on an
              older phone, and a control that does nothing for two seconds
              gets pressed again — which on a file input means picking the
              photograph twice. */}
          {consentCompressing && (
            <p className="mt-2 flex items-center gap-2 rounded-md bg-sky-50 px-3 py-2 text-sm font-medium text-sky-800">
              <span className="h-3 w-3 animate-spin rounded-full border-2 border-sky-600 border-t-transparent" />
              Shrinking the photograph so it will upload…
            </p>
          )}

          {/* THE SECOND ROUTE, beside the first rather than buried three
              sections below it. Signing on screen has been possible all
              along, but the only sign of it was a Consent Form card further
              down the page that nobody scrolled to with a camera already in
              their hand. Two ways of doing the same thing should be offered
              in the same place. */}
          {!consentFile && !consentCompressing && !isConsentSigned(consentForm) && (
            <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3">
              <p className="text-sm font-medium text-emerald-900">
                No paper form? Sign it on screen instead.
              </p>
              <p className="mt-1 text-xs text-emerald-800">
                The patient signs on the device. It counts as consent everywhere the photograph
                does — the holding area, the pre-operative assessment and the case record.
              </p>
              <button
                type="button"
                onClick={() => {
                  goToStep(3);
                  // The consent card is several sections down; land on it
                  // rather than at the top of a step.
                  setTimeout(() => {
                    document
                      .getElementById('consent-form-section')
                      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }, 60);
                }}
                className="mt-2 inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
              >
                <PenLine className="h-4 w-4" />
                Sign the consent on screen
              </button>
            </div>
          )}

          {isConsentSigned(consentForm) && !consentFile && (
            <p className="mt-3 flex items-center gap-2 rounded-md bg-green-50 px-3 py-2 text-sm font-medium text-green-800">
              <CheckCircle className="h-4 w-4" />
              Consent signed on screen. No photograph is needed.
            </p>
          )}

          {/* THE THIRD ROUTE. The form is signed, on paper, in the folder on
              the ward — which is how most consent in this hospital actually
              exists. The two routes above both require the folder and a
              camera to be in the same room as the person booking, and when
              they are not, refusing the booking does not produce a
              photograph. It produces a case theatre never hears about.

              A DECLARATION, NOT A DOCUMENT, and it says so in those words.
              It buys one thing: the case goes on the list. The holding area
              still wants the form, and the nurse opens the folder at the
              pre-operative visit — which is what makes this safe to offer
              and what is said here before it is ticked, not afterwards. */}
          {!consentFile && !consentCompressing && !isConsentSigned(consentForm) && (
            <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3">
              <label className="flex cursor-pointer items-start gap-2.5">
                <input
                  type="checkbox"
                  name="consentOnPaper"
                  id="consentOnPaper"
                  checked={consentOnPaper}
                  onChange={(e) => setConsentOnPaper(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0"
                />
                <span>
                  <span className="block text-sm font-semibold text-amber-900">
                    {PAPER_DECLARATION_LABEL}
                  </span>
                  <span className="mt-1 block text-xs text-amber-800">
                    {PAPER_DECLARATION_DETAIL}
                  </span>
                </span>
              </label>
            </div>
          )}

          {consentOnPaper && !consentFile && !isConsentSigned(consentForm) && (
            <p className="mt-2 rounded-md bg-amber-100 px-3 py-2 text-sm font-medium text-amber-900">
              Declared. The case can go on the list. Photograph the form when you next have the
              folder — until then this is outstanding against your name.
            </p>
          )}

          {!consentFile && !consentCompressing && !isConsentSigned(consentForm) && !consentOnPaper && (
            <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800">
              Required. Photograph the signed form, sign it on screen, or tick the declaration
              above if the signed paper is already in the patient&rsquo;s folder.
            </p>
          )}

          {consentNote && (
            <p className="mt-2 text-sm text-green-700">{consentNote}</p>
          )}

          {consentError && <div className="mt-2 text-sm text-red-600">{consentError}</div>}
          {consentFile && (
            <div className="mt-3 flex items-center gap-3 text-sm">
              <CheckCircle className="h-4 w-4 text-green-600" />
              <span className="font-medium">{consentFile.name}</span>
              <span className="text-gray-500">
                {(consentFile.size / 1024).toFixed(0)} KB
              </span>
              <button
                type="button"
                className="text-xs text-red-600 underline"
                onClick={() => setConsentFile(null)}
              >
                Remove
              </button>
            </div>
          )}
        </div>

        {/* Informed / Electronic Consent — UNTH consent form captured at booking */}
        <div id="consent-form-section" className={`${stepClass(3)} card`}>
          <div className="flex items-center gap-3 mb-2">
            <FileSignature className="w-6 h-6 text-primary-600" />
            <h2 className="text-xl font-semibold">Consent Form</h2>
            {isConsentSigned(consentForm) && (
              <span className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-green-700 bg-green-100 px-2 py-0.5 rounded-full">
                <CheckCircle className="w-3.5 h-3.5" /> Signed
              </span>
            )}
          </div>
          <p className="text-sm text-gray-600 mb-4">
            Complete and sign the UNTH consent form here. Once signed, the consent is stored with the case and
            recognised across the app (holding area, pre-op assessment, etc.).
          </p>
          <ConsentFormFields value={consentForm} onChange={setConsentForm} />
        </div>

        {/* CLINICAL SUMMARY REMOVED FROM BOOKING.

            Comorbidities and current medications belong to the PATIENT,
            not to one operation, and three places already collect them:
            patient registration, the pre-operative visit, and the
            anaesthetist's review. Asking a fourth time, at booking, on a
            form that is already six steps long, is how a surgeon with a
            list to run skips it — and a half-filled clinical summary is
            worse than a blank one, because it reads as complete.

            The pharmacist is unaffected: the Pharmacy page reads
            prescription.surgery.patient.comorbidities — the patient
            record — so nothing it displays came from here. */}

        {/* Compulsory pre-operative safety labs & risk assessments */}
        {(() => {
          const selP = patients.find((p) => p.id === selectedPatientId);
          const over45 = !!selP && (selP.ageUnit ?? 'YEARS') === 'YEARS' && Number(selP.age) > 45;
          const SEROLOGY = ['NEGATIVE', 'POSITIVE', 'PENDING', 'NOT_DONE'];
          const sel = (k: keyof typeof preop, opts: string[], placeholder = 'Select…') => (
            <select className="input-field" value={preop[k]} onChange={(e) => setPreopField(k, e.target.value)}>
              <option value="">{placeholder}</option>
              {opts.map((o) => <option key={o} value={o}>{o.replace(/_/g, ' ')}</option>)}
            </select>
          );
          return (
            <div className={`${stepClass(4)} card border-2 border-amber-200`}>
              <div className="flex items-center gap-3 mb-1">
                <FileText className="w-6 h-6 text-amber-600" />
                <h2 className="text-xl font-semibold">Pre-operative Safety Labs &amp; Assessments</h2>
                <span className="ml-auto text-xs font-semibold text-amber-700">All fields compulsory</span>
              </div>
              <p className="text-sm text-gray-600 mb-4">
                Current results are required before theatre. Haemoglobin must be sampled within 48&nbsp;hours of surgery.
              </p>
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <div>
                  <label className="label">Recent Hb (g/dL) *</label>
                  <input type="number" step="0.1" min="0" className="input-field" placeholder="e.g. 11.5"
                    value={preop.recentHb} onChange={(e) => setPreopField('recentHb', e.target.value)} />
                </div>
                <div>
                  <label className="label">Hb sample taken (within 48 h) *</label>
                  <input type="datetime-local" className="input-field"
                    value={preop.hbSampleAt} onChange={(e) => setPreopField('hbSampleAt', e.target.value)} />
                </div>
                <div>
                  <label className="label">Blood pressure (mmHg) *</label>
                  <div className="flex items-center gap-2">
                    <input type="number" min="0" className="input-field" placeholder="Systolic"
                      value={preop.bpSystolic} onChange={(e) => setPreopField('bpSystolic', e.target.value)} />
                    <span className="text-gray-400">/</span>
                    <input type="number" min="0" className="input-field" placeholder="Diastolic"
                      value={preop.bpDiastolic} onChange={(e) => setPreopField('bpDiastolic', e.target.value)} />
                  </div>
                </div>
                <div>
                  <label className="label">Potassium (mmol/L) *</label>
                  <input type="number" step="0.1" className="input-field" placeholder="3.5–5.1"
                    value={preop.potassium} onChange={(e) => setPreopField('potassium', e.target.value)} />
                </div>
                <div>
                  <label className="label">Sodium (mmol/L) *</label>
                  <input type="number" step="0.1" className="input-field" placeholder="135–145"
                    value={preop.sodium} onChange={(e) => setPreopField('sodium', e.target.value)} />
                </div>
                <div>
                  <label className="label">Creatinine (µmol/L) *</label>
                  <input type="number" step="1" className="input-field" placeholder="e.g. 80"
                    value={preop.creatinine} onChange={(e) => setPreopField('creatinine', e.target.value)} />
                </div>
                <div><label className="label">HBsAg *</label>{sel('hbsAgStatus', SEROLOGY)}</div>
                <div><label className="label">HCV *</label>{sel('hcvStatus', SEROLOGY)}</div>
                <div><label className="label">HIV *</label>{sel('hivStatus', SEROLOGY)}</div>
                <div><label className="label">Bleeding-risk assessment *</label>{sel('bleedingRiskLevel', ['LOW', 'MODERATE', 'HIGH'])}</div>
                <div><label className="label">Nutritional assessment *</label>{sel('nutritionalStatusAtBooking', ['GOOD', 'FAIR', 'POOR'])}</div>
                <div>
                  <label className="label">
                    Pressure-sore risk {over45 ? '*' : <span className="text-gray-400 font-normal">(required if age &gt; 45)</span>}
                  </label>
                  {sel('pressureSoreRiskAtBooking', ['LOW', 'MEDIUM', 'HIGH'])}
                </div>
              </div>
            </div>
          );
        })()}

        {/* Named packs — apply a whole consumable/pharmacy pack in one tap */}
        <div className={`${stepClass(5)} card`}>
          <div className="flex items-center gap-3 mb-3">
            <Package className="w-6 h-6 text-primary-600" />
            <h2 className="text-xl font-semibold">Apply a pack</h2>
          </div>
          <SurgicalPackPicker subspecialty={subspecialty || undefined} onChange={setPackPick} />
        </div>

        {/* Surgical Consumables manual tick-list removed — the "Apply a pack"
            picker above now supplies consumable requests (each pack expands to
            the same SurgeryConsumableRequest rows for the Consumable Pack
            Provider), and the mandatory base pack still auto-attaches on the
            server. Surgeons fine-tune per case via "View pack content". */}

        {/* Drugs / IV fluids / wound-dressing manual list removed — pharmacy
            packs in the "Apply a pack" picker above now supply these (antibiotics,
            IV fluids, adjuncts) to Pharmacy. Surgeons add any extra drug/fluid
            for this case from the catalog dropdown inside "View pack content". */}

        {/* Informed Consent Upload — visible to Holding Area for clearance */}
        <div className={`${stepClass(5)} card`}>
          <div className="flex items-center gap-3 mb-2">
            <FileText className="w-6 h-6 text-primary-600" />
            <h2 className="text-xl font-semibold">Surgical Consent Form</h2>
            <span className="ml-auto text-xs text-gray-500">Required for holding-area clearance.</span>
          </div>

          {/* Consumable Pack Provider Careline — patients/relatives can reach the
              provider on WhatsApp to arrange the consumable pack before surgery. */}
          <div className="mb-4 rounded-lg border border-green-200 bg-green-50 p-3">
            <p className="text-sm font-semibold text-green-800 mb-2">
              Consumable Pack Provider Careline
            </p>
            <div className="flex flex-wrap gap-2">
              {[
                { label: '0808 689 4420', wa: '2348086894420' },
                { label: '0818 784 6315', wa: '2348187846315' },
                { label: '0817 125 4557', wa: '2348171254557' },
                { label: '0818 989 3738', wa: '2348189893738' },
              ].map((c) => (
                <a
                  key={c.wa}
                  href={`https://wa.me/${c.wa}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-full bg-white border border-green-300 px-3 py-1.5 text-sm font-medium text-green-700 hover:bg-green-100 transition"
                >
                  <Phone className="w-3.5 h-3.5" />
                  {c.label}
                </a>
              ))}
            </div>
          </div>

          <p className="text-sm text-gray-600 mb-3">
            Upload the signed informed consent (PDF or image, ≤ 10 MB). The Holding Area Nurse will review it
            before transferring the patient to theatre. Once a signed consent is attached here, the patient's
            pre-operative assessment consent status is automatically set to <span className="font-medium">Obtained</span>.
          </p>
          <input
            aria-label="Upload signed informed consent file"
            title="Upload signed informed consent file"
            type="file"
            accept="application/pdf,image/png,image/jpeg,image/webp,image/heic"
            onChange={handleConsentFileChange}
            className="block text-sm"
          />
          {consentError && <div className="text-sm text-red-600 mt-2">{consentError}</div>}
          {consentFile && (
            <div className="mt-3 flex items-center gap-3 text-sm">
              <span className="font-medium">{consentFile.name}</span>
              <span className="text-gray-500">{(consentFile.size / 1024).toFixed(0)} KB · {consentFile.mimeType}</span>
              <button type="button" className="text-red-600 underline text-xs" onClick={() => setConsentFile(null)}>
                Remove
              </button>
            </div>
          )}
        </div>

        {/* ── Move between sections ─────────────────────────────────────────
            The submit button exists ONLY on the last step. Every one of these
            is type="button": a stray submit inside a multi-step form is how a
            half-filled booking gets sent, and the browser will treat Enter in
            any text field as a click on the first submit button it can find. */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <Link href="/dashboard/surgeries" className="btn-secondary">
            Cancel
          </Link>

          <div className="flex items-center gap-3">
            {step > 0 && (
              <button
                type="button"
                onClick={() => void goToStep(step - 1)}
                className="btn-secondary"
              >
                ← Back
              </button>
            )}

            {/* Put it on the list now. formNoValidate is essential: the later
                sections hold required fields that are still empty, and without
                it the browser refuses the submit and says so only in the
                console. */}
            {step >= EARLY_SUBMIT_STEP && step < LAST_STEP && (
              <button
                type="submit"
                formNoValidate
                onClick={() => { bookEarlyRef.current = true; }}
                disabled={loading}
                className="rounded-lg border-2 border-green-600 bg-green-600 px-4 py-2 font-semibold text-white hover:bg-green-700 disabled:opacity-60"
              >
                {loading ? 'Booking…' : 'Book now — put it on the theatre list'}
              </button>
            )}

            {step === EARLY_SUBMIT_STEP ? (
              /* Completing section 3 IS the booking. Everything theatre needs
                 in order to prepare is now answered, so this is the moment the
                 case goes on the list — not a step later, and not only if the
                 surgeon happens to notice a second button. */
              <button
                type="submit"
                formNoValidate
                onClick={() => { bookEarlyRef.current = true; }}
                disabled={loading}
                className="rounded-lg bg-green-600 px-4 py-2 font-semibold text-white hover:bg-green-700 disabled:opacity-60"
              >
                {loading ? 'Sending to theatre…' : 'Save & send to theatre'}
              </button>
            ) : step < LAST_STEP ? (
              <button
                type="button"
                onClick={() => void goToStep(step + 1)}
                disabled={draftSaving}
                className="btn-primary disabled:opacity-60"
              >
                {draftSaving ? 'Saving…' : `Save & continue to ${STEP_NAMES[step + 1]}`}
              </button>
            ) : (
              <button type="submit" disabled={loading} className="btn-primary">
                {loading ? 'Scheduling...' : 'Schedule Surgery'}
              </button>
            )}
          </div>
        </div>

        {step >= EARLY_SUBMIT_STEP && step < LAST_STEP && (
          <div className="rounded-lg border-l-4 border-green-500 bg-green-50 p-3">
            <p className="text-sm font-semibold text-green-900">
              {step === EARLY_SUBMIT_STEP
                ? 'Saving this section sends the case to theatre.'
                : 'You can send this case to theatre now.'}
            </p>
            <p className="mt-1 text-xs text-green-800">
              Theatre will have the patient on the list straight away and can begin
              preparing. Nothing below stops you booking. The{' '}
              <span className="font-semibold">signed consent must be on the case by the
              morning of surgery</span> — a photograph of the paper form is enough — and
              the holding area will not receive the patient without it. The safety
              results, prescription and pack are recorded as outstanding and can be
              completed by whoever holds them.
            </p>
          </div>
        )}

        {step < EARLY_SUBMIT_STEP && (
          <p className="text-xs text-gray-500 text-right">
            Nothing is booked yet. Your answers are saved as you go — if you are
            interrupted, reopen this page and continue where you stopped.
          </p>
        )}

        </fieldset>
      </form>

      <BookingGateNotice
        gate={gate}
        onComplete={completePriorCase}
        completing={completingCase}
        error={gateError}
        onRetry={() => void retryPriorCases()}
        onProceedAnyway={() => setGateOverride(true)}
        retrying={gateRetrying}
      />
    </div>
  );
}

// Shown after a successful booking. Displays the patient-facing codes the
// surgeon copies and hands to the patient.
/**
 * Shown when the case the surgeon is booking is already on the list.
 *
 * Deliberately NOT an error. What they were trying to achieve has already
 * happened, and telling somebody "409 conflict" about a case that exists is how
 * you get a third attempt. It states the fact, shows the booking that is
 * already there so they can recognise it, and puts the two sensible actions in
 * front of them. Booking a second is possible and takes a deliberate press —
 * a bilateral list or a return to theatre on the same day is a real thing.
 */
function AlreadyBookedModal({
  existing,
  sameProcedure = true,
  onOpenExisting,
  onBookAnyway,
  onCancel,
}: {
  existing: {
    id: string;
    scheduledTime?: string | null;
    createdAt?: string | null;
    procedureName?: string | null;
    bookedByName?: string | null;
    consumablePackCode?: string | null;
    pharmacyDrugCode?: string | null;
    patient?: { name?: string | null; folderNumber?: string | null } | null;
  };
  /** False when the patient already has a DIFFERENT procedure booked that day. */
  sameProcedure?: boolean;
  onOpenExisting: () => void;
  onBookAnyway: () => void;
  onCancel: () => void;
}) {
  const when = existing.createdAt ? new Date(existing.createdAt) : null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-md rounded-xl bg-white shadow-xl">
        <div className="flex items-center gap-2 border-b px-5 py-4">
          <CheckCircle className={`w-6 h-6 ${sameProcedure ? 'text-green-600' : 'text-amber-600'}`} />
          <h2 className="text-lg font-bold text-gray-900">
            {sameProcedure
              ? 'This case is already booked'
              : 'This patient is already on the list today'}
          </h2>
        </div>
        <div className="px-5 py-4 space-y-3">
          {sameProcedure ? (
            <p className="text-sm text-gray-700">
              <span className="font-semibold">{existing.patient?.name ?? 'This patient'}</span>
              {existing.patient?.folderNumber ? ` (${existing.patient.folderNumber})` : ''} is already
              on the list for this procedure on this date. Nothing further is needed.
            </p>
          ) : (
            /* The reason a patient shows up twice on the theatre list. A second
               procedure through the same incision is one operation, and booking
               it separately takes a second slot and prepares a second pack. */
            <p className="text-sm text-gray-700">
              <span className="font-semibold">{existing.patient?.name ?? 'This patient'}</span>
              {existing.patient?.folderNumber ? ` (${existing.patient.folderNumber})` : ''} already has
              a case on this date. If what you are booking is part of that same operation, add it to
              that case as an additional procedure rather than booking a second theatre slot.
            </p>
          )}
          <div className="rounded-lg bg-gray-50 border border-gray-200 p-3 text-sm space-y-1">
            {existing.procedureName && (
              <div><span className="text-gray-500">Already booked:</span> <span className="font-medium">{existing.procedureName}</span></div>
            )}
            {existing.scheduledTime && (
              <div><span className="text-gray-500">Scheduled:</span> <span className="font-medium">{existing.scheduledTime}</span></div>
            )}
            {existing.bookedByName && (
              <div><span className="text-gray-500">Booked by:</span> <span className="font-medium">{existing.bookedByName}</span></div>
            )}
            {when && (
              <div><span className="text-gray-500">Booked at:</span> <span className="font-medium">{when.toLocaleString()}</span></div>
            )}
            {existing.consumablePackCode && (
              <div><span className="text-gray-500">Consumable code:</span> <span className="font-mono font-medium">{existing.consumablePackCode}</span></div>
            )}
            {existing.pharmacyDrugCode && (
              <div><span className="text-gray-500">Pharmacy code:</span> <span className="font-mono font-medium">{existing.pharmacyDrugCode}</span></div>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2 border-t px-5 py-4">
          <button onClick={onOpenExisting} className="flex-1 rounded-lg bg-blue-600 text-white font-medium py-2.5 hover:bg-blue-700">
            Open the booked case
          </button>
          <button onClick={onCancel} className="rounded-lg border border-gray-300 px-4 py-2.5 text-sm hover:bg-gray-50">
            Back to form
          </button>
          <button
            onClick={onBookAnyway}
            className="w-full rounded-lg border border-amber-300 bg-amber-50 text-amber-900 text-sm py-2 hover:bg-amber-100"
          >
            This is a genuinely separate operation — book it as well
          </button>
        </div>
      </div>
    </div>
  );
}

function BookingCodesModal({
  codes,
  onClose,
  onNextPatient,
}: {
  codes: { consumablePackCode?: string | null; pharmacyDrugCode?: string | null; patientName?: string | null; folderNumber?: string | null; surgeryId?: string | null; warnings?: string[]; outstanding?: string[] };
  onClose: () => void;
  /** Keep the list's team and start the next patient. Omitted on pages where that makes no sense. */
  onNextPatient?: () => void;
}) {
  const [copied, setCopied] = useState<string | null>(null);

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(value);
      setTimeout(() => setCopied((c) => (c === value ? null : c)), 1500);
    } catch {
      /* clipboard unavailable */
    }
  }

  const rows: { label: string; value: string | null | undefined; hint: string }[] = [
    {
      label: 'Consumable Pack Code',
      value: codes.consumablePackCode,
      hint: 'Patient presents this to the consumable pack provider.',
    },
    {
      label: 'Pharmacy Drug Code',
      value: codes.pharmacyDrugCode,
      hint: 'Patient presents this to the pharmacy for packing.',
    },
  ];

  // Deliberately loud, and deliberately at the TOP of the confirmation rather
  // than below the codes. The whole point of booking from section 3 is that the
  // remaining work is still owed; a quiet note under a green tick is how it
  // gets forgotten until the patient is at the theatre door.
  const outstanding = codes.outstanding ?? [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-md rounded-xl bg-white shadow-xl">
        {outstanding.length > 0 && (
          <div className="rounded-t-xl border-b-4 border-amber-500 bg-amber-50 px-5 py-4">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
              <div>
                <p className="text-sm font-bold text-amber-900">
                  The theatre has received this booking and will begin preparing for
                  the surgery.
                </p>
                <p className="mt-1 text-xs font-semibold text-amber-900">
                  You must still complete the remaining steps to validate the booking.
                </p>
                <p className="mt-1 text-xs text-amber-800">
                  These are outstanding. The{' '}
                  <span className="font-bold underline">
                    signed consent must be uploaded on the morning of surgery
                  </span>
                  {' '}— the holding area will not receive this patient without it.
                </p>
                <ul className="mt-2 space-y-1">
                  {outstanding.map((m) => (
                    <li key={m} className="flex items-start gap-1.5 text-xs text-amber-900">
                      <span aria-hidden className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-600" />
                      <span>{m}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-xs text-amber-800">
                  They are recorded against this case in your name and shown on the
                  theatre list until they are cleared.
                </p>
              </div>
            </div>
          </div>
        )}
        <div className="flex items-center gap-2 border-b px-5 py-4">
          <CheckCircle className="w-6 h-6 text-green-600" />
          <h2 className="text-lg font-bold text-gray-900">Surgery booked</h2>
          <button onClick={onClose} aria-label="Close" className="ml-auto p-1 hover:bg-gray-100 rounded">
            <X className="w-5 h-5 text-gray-500" />
          </button>
        </div>
        <div className="px-5 py-4 space-y-4">
          {/* The case is booked whatever appears here. These are the things
              that did not save alongside it, named while the person who can
              fix them is still on this screen. */}
          {codes.warnings && codes.warnings.length > 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3">
              <p className="text-sm font-semibold text-amber-900">
                The case is booked, but this did not save:
              </p>
              <ul className="mt-1 list-disc list-inside text-sm text-amber-900">
                {codes.warnings.map((w) => <li key={w}>{w}</li>)}
              </ul>
              <p className="text-xs text-amber-800 mt-1.5">
                Open the case and add it, or tell the theatre manager. Do not book the case again.
              </p>
            </div>
          )}
          <p className="text-sm text-gray-600">
            Give these codes to{codes.patientName ? <> <span className="font-semibold">{codes.patientName}</span></> : ' the patient'}.
            Keying a code in reveals exactly what was requested so the patient can be costed and pay.
          </p>

          {/* Mandatory: no paper prescriptions. */}
          <NoPaperPrescriptionWarning variant="banner" />

          {/* Payment instruction for the patient */}
          <div className="rounded-lg border-2 border-amber-300 bg-amber-50 p-3">
            <p className="text-sm font-bold text-amber-900 mb-1">Tell the patient / relative:</p>
            <p className="text-sm text-amber-800">
              Please go to the <span className="font-semibold">Theatre Pharmacy</span> and the{' '}
              <span className="font-semibold">Consumable Shop</span> with your{' '}
              <span className="font-semibold">PT number{codes.folderNumber ? ` (${codes.folderNumber})` : ''}</span>{' '}
              to pay for your items before the surgery.
            </p>
          </div>

          {/* The amount, directly under the instruction to go and pay it.
              Read back from the server, so this is the figure the cashier
              will ask for rather than one the browser worked out. */}
          {codes.surgeryId && <SavedCaseDeposit surgeryId={codes.surgeryId} />}

          {rows.map((r) => (
            <div key={r.label} className="rounded-lg border border-gray-200 p-3">
              <div className="text-xs font-semibold text-gray-500">{r.label}</div>
              <div className="mt-1 flex items-center gap-2">
                <span className="font-mono text-lg font-bold tracking-wider text-gray-900">
                  {r.value || '—'}
                </span>
                {r.value && (
                  <button
                    onClick={() => copy(r.value!)}
                    className="ml-auto inline-flex items-center gap-1 rounded border border-gray-300 px-2 py-1 text-xs hover:bg-gray-50"
                  >
                    {copied === r.value ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-green-600" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" /> Copy
                      </>
                    )}
                  </button>
                )}
              </div>
              <div className="mt-1 text-xs text-gray-500">{r.hint}</div>
            </div>
          ))}
          <div className="rounded-lg bg-blue-50 p-3 text-xs text-blue-800">
            The <span className="font-semibold">Anaesthesia Drug Code</span> is generated later, after the
            anaesthetist reviews and prescribes. The surgeon or anaesthetist gives that code to the patient then.
          </div>
          {codes.surgeryId && (
            <Link
              href={`/dashboard/surgeries/${codes.surgeryId}/consent`}
              className="flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-sm font-semibold text-indigo-800 hover:bg-indigo-100"
            >
              <FileSignature className="w-4 h-4" />
              Complete the surgical consent form now
            </Link>
          )}
          {codes.surgeryId && (
            <Link
              href={`/dashboard/surgeries/${codes.surgeryId}/scribe`}
              className="flex items-center gap-2 rounded-lg border border-teal-200 bg-teal-50 p-3 text-sm font-semibold text-teal-800 hover:bg-teal-100"
            >
              <Stethoscope className="w-4 h-4" />
              Run Medical Scribe safety check
            </Link>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-3 border-t px-5 py-4">
          {/* The outstanding items are the point of this screen when there are
              any, so the way to clear them is the primary action and "Done" is
              demoted. A confirmation whose only button is Done is a
              confirmation that ends the job in the surgeon's mind. */}
          {outstanding.length > 0 && codes.surgeryId && (
            <Link
              href={`/dashboard/surgeries/${codes.surgeryId}`}
              className="inline-flex items-center gap-2 rounded-lg bg-amber-600 px-4 py-2 font-semibold text-white hover:bg-amber-700"
            >
              <AlertTriangle className="h-4 w-4" />
              Complete the outstanding items
            </Link>
          )}
          {/* THE SAME TEAM BOOKS THE WHOLE LIST. Re-entering the unit, the
              consultants, the registrars and the house officer for every
              patient on a Wednesday list is the same twelve fields typed
              six times, and it is where wrong team members come from —
              somebody tires of it on the fourth patient. This keeps
              everything that belongs to the LIST and clears everything that
              belongs to the PATIENT. */}
          {onNextPatient && (
            <button onClick={onNextPatient} className="btn-primary">
              Book the next patient on this list
            </button>
          )}
          <button
            onClick={onClose}
            className={
              outstanding.length > 0 || onNextPatient ? 'btn-secondary' : 'btn-primary'
            }
          >
            {outstanding.length > 0 ? 'Later' : 'Done'}
          </button>
        </div>
      </div>
    </div>
  );
}

