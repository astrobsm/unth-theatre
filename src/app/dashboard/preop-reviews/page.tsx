'use client';

import { useState, useEffect, useMemo, Fragment } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { groupCasesBySubspecialty } from '@/lib/anaesthesia/caseGrouping';
import { useReturnHere } from '@/lib/navigation/useReturnHere';
import DayCaseFlag from '@/components/DayCaseFlag';
import PatientAbsentNotice, {
  type PatientAbsentRecord, absentClock,
  type AbsenceAnswerRecord,
} from '@/components/preop/PatientAbsentNotice';
import AbsenceAnswerForm from '@/components/preop/AbsenceAnswerForm';
import { 
  ClipboardList, 
  UserCheck, 
  Clock, 
  CheckCircle, 
  XCircle,
  AlertCircle,
  Plus,
  Eye,
  Edit,
  Filter,
  ThumbsUp,
  Syringe,
  Trash2,
  CalendarDays,
  Building2,
  FilePlus2,
  UserX,
  X
} from 'lucide-react';
import Link from 'next/link';

interface PreOpReview {
  id: string;
  surgeryId: string;
  patientName: string;
  folderNumber: string;
  scheduledSurgeryDate: string;
  status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'APPROVED';
  asaClass?: string;
  riskLevel?: string;
  proposedAnesthesiaType?: string;
  anesthetist: { fullName: string };
  consultantAnesthetist?: { fullName: string };
  createdAt: string;
  surgery: {
    procedureName: string;
    surgeonName?: string;
  };
}

interface BookedSurgery {
  id: string;
  unit: string;
  subspecialty?: string | null;
  procedureName: string;
  scheduledDate: string;
  scheduledTime?: string | null;
  status: string;
  listOrder?: number | null;
  patient: {
    name: string;
    folderNumber?: string | null;
  };
  /**
   * Same-day discharge. THE flag on this screen: this is the list an
   * anaesthetist picks from when deciding whose bed to walk to, and a day-case
   * patient is not in one until the morning of surgery.
   */
  isDayCase?: boolean;
  surgeon?: {
    fullName?: string | null;
  } | null;
  theatreName?: string | null;
}

// Local (not UTC) yyyy-mm-dd for the date input, so "today" matches the user's day.
function todayIso(): string {
  const d = new Date();
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
}

export default function PreOpReviewsPage() {
  const returnHere = useReturnHere();
  const { data: session } = useSession();
  const router = useRouter();
  const [reviews, setReviews] = useState<PreOpReview[]>([]);
  const [bookedSurgeries, setBookedSurgeries] = useState<BookedSurgery[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  // Default to today's booked cases; the date picker lets the user view other days.
  const [dateFilter, setDateFilter] = useState<string>(todayIso());
  /** The unreviewed-cases export, for the day on screen. */
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState('');

  /**
   * Cases where an anaesthetist attended and the patient was not in the ward.
   *
   * WHY THIS IS FETCHED SEPARATELY. /api/surgeries answers "what is booked"
   * and is read by half the application; widening it to carry review-watch
   * evidence would push this one screen's needs into every other caller. The
   * review watch board already assembles exactly this for a given day, for
   * any signed-in user, so it is asked rather than rebuilt.
   *
   * A failure here is deliberately silent. The absence note is additional
   * information about why a case has no review; it is not the list itself,
   * and a watch board that is briefly unavailable must not blank the booked
   * surgeries the morning team came here to read.
   */
  const [absentBySurgeryId, setAbsentBySurgeryId] =
    useState<Map<string, PatientAbsentRecord & { answer: AbsenceAnswerRecord }>>(new Map());
  /** Whether this user is one of the people the question is put to. */
  const [canAnswerAbsence, setCanAnswerAbsence] = useState(false);
  /** The documentation the user asked to see, if any. */
  const [absentOpen, setAbsentOpen] = useState<
    {
      surgeryId: string;
      record: PatientAbsentRecord & { answer: AbsenceAnswerRecord };
      patientName: string;
      procedure: string;
    } | null
  >(null);

  useEffect(() => {
    fetchPageData();
    // Auto-refresh every 30 seconds for cross-device sync
    const interval = setInterval(fetchPageData, 30 * 60 * 1000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter, dateFilter]);

  const fetchPageData = async () => {
    await Promise.all([fetchReviews(), fetchBookedSurgeries(), fetchAbsentVisits()]);
  };

  /**
   * The ward visits that found no patient, for the day on screen.
   *
   * Keyed by surgeryId so the table can ask about one case without scanning.
   */
  const fetchAbsentVisits = async () => {
    try {
      if (!dateFilter) {
        setAbsentBySurgeryId(new Map());
        return;
      }
      const res = await fetch(`/api/preop-reviews/watch?day=${dateFilter}`);
      if (!res.ok) return; // Silent: see the note on absentBySurgeryId.
      const board = await res.json();
      setCanAnswerAbsence(Boolean(board?.canAnswerAbsence));
      const next = new Map<string, PatientAbsentRecord & { answer: AbsenceAnswerRecord }>();
      (Array.isArray(board?.cases) ? board.cases : []).forEach((c: any) => {
        // A case that was later reviewed is NOT flagged: the patient has since
        // been seen, and leaving the notice up would have the morning team
        // chasing a ward for somebody already assessed.
        if (!c?.patientAbsentAt || c?.reviewedAt) return;
        next.set(String(c.surgeryId), {
          patientAbsentAt: c.patientAbsentAt,
          patientAbsentByName: c.patientAbsentByName ?? null,
          patientAbsentReason: c.patientAbsentReason ?? null,
          patientAbsentWhere: c.patientAbsentWhere ?? null,
          answer: {
            absenceAnswer: c.absenceAnswer ?? null,
            absenceAnswerDetail: c.absenceAnswerDetail ?? null,
            absenceAnsweredAt: c.absenceAnsweredAt ?? null,
            absenceAnsweredByName: c.absenceAnsweredByName ?? null,
          },
        });
      });
      setAbsentBySurgeryId(next);
    } catch {
      // Deliberately swallowed. The booked list must still render.
    }
  };

  const fetchReviews = async () => {
    try {
      let url = '/api/preop-reviews';
      const params = new URLSearchParams();
      
      if (statusFilter !== 'ALL') {
        params.append('status', statusFilter);
      }
      if (dateFilter) {
        params.append('date', dateFilter);
      }
      
      if (params.toString()) {
        url += `?${params.toString()}`;
      }

      const response = await fetch(url);
      if (response.ok) {
        const data = await response.json();
        // Never trust the body to be an array: an error payload or an OOM HTML
        // page returned with a 2xx would otherwise make reviews.filter / .map
        // throw on the next render and crash the whole page.
        setReviews(Array.isArray(data) ? data : []);
      }
    } catch (error) {
      console.error('Error fetching reviews:', error);
    } finally {
      setLoading(false);
    }
  };

  const fetchBookedSurgeries = async () => {
    try {
      if (!dateFilter) {
        setBookedSurgeries([]);
        return;
      }

      const params = new URLSearchParams();
      params.append('date', dateFilter);
      const response = await fetch(`/api/surgeries?${params.toString()}`);
      if (!response.ok) return;

      const data = await response.json();
      const filtered = (Array.isArray(data) ? data : []).filter(
        (s: BookedSurgery) => s.status !== 'CANCELLED'
      );
      // Sort by theatre, then surgical unit, then the manual list order set by
      // surgeons/nurses (listOrder), falling back to scheduled time.
      const theatreKey = (s: BookedSurgery) => (s.theatreName || 'Unassigned theatre').toLowerCase();
      filtered.sort((a: BookedSurgery, b: BookedSurgery) => {
        const t = theatreKey(a).localeCompare(theatreKey(b));
        if (t !== 0) return t;
        const u = (a.unit || '').localeCompare(b.unit || '');
        if (u !== 0) return u;
        const lo = (a.listOrder ?? Number.MAX_SAFE_INTEGER) - (b.listOrder ?? Number.MAX_SAFE_INTEGER);
        if (lo !== 0) return lo;
        return (a.scheduledTime || '').localeCompare(b.scheduledTime || '');
      });
      setBookedSurgeries(filtered);
    } catch (error) {
      console.error('Error fetching booked surgeries:', error);
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'APPROVED':
        return 'bg-green-100 text-green-800';
      case 'COMPLETED':
        return 'bg-blue-100 text-blue-800';
      case 'IN_PROGRESS':
        return 'bg-yellow-100 text-yellow-800';
      case 'PENDING':
        return 'bg-gray-100 text-gray-800';
      default:
        return 'bg-gray-100 text-gray-800';
    }
  };

  const getRiskColor = (riskLevel?: string) => {
    switch (riskLevel) {
      case 'HIGH':
        return 'text-red-600 font-semibold';
      case 'MODERATE':
        return 'text-orange-600';
      case 'LOW':
        return 'text-green-600';
      default:
        return 'text-gray-600';
    }
  };

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'APPROVED':
        return <CheckCircle className="h-5 w-5 text-green-600" />;
      case 'COMPLETED':
        return <Clock className="h-5 w-5 text-blue-600" />;
      case 'IN_PROGRESS':
        return <Edit className="h-5 w-5 text-yellow-600" />;
      case 'PENDING':
        return <AlertCircle className="h-5 w-5 text-gray-600" />;
      default:
        return null;
    }
  };

  const canApprove = ['ADMIN', 'CONSULTANT_ANAESTHETIST', 'THEATRE_MANAGER', 'ANAESTHETIST', 'SYSTEM_ADMINISTRATOR'].includes(session?.user?.role || '');
  const reviewBySurgeryId = new Map(reviews.map((review) => [review.surgeryId, review]));

  // The day's list, arranged the way an anaesthetist reads it: by specialty,
  // not by date. The rule itself is in caseGrouping.ts, with the live unit
  // names from this hospital as its test cases.
  const surgeryGroups = useMemo(
    () => groupCasesBySubspecialty(bookedSurgeries, (s) => reviewBySurgeryId.has(s.id)),
    [bookedSurgeries, reviews], // eslint-disable-line react-hooks/exhaustive-deps
  );

  /**
   * The day's unreviewed cases, as a PDF.
   *
   * Fetched rather than built from what is on screen: this list names the
   * consultant, the senior registrar and the rostered anaesthetic team, and
   * none of those are on the booked-surgeries table. It reads the same
   * records as the Outstanding Duties report, so the two cannot disagree
   * about which cases were unreviewed on a given day.
   *
   * jsPDF is imported lazily so it stays out of this page's bundle.
   */
  const exportNotReviewed = async () => {
    setExporting(true);
    setExportNote('');
    try {
      const res = await fetch(`/api/preop-reviews/not-reviewed?date=${dateFilter}`, {
        cache: 'no-store',
      });
      const d = await res.json();
      if (!res.ok) {
        setExportNote(d.error || 'Could not build the list.');
        return;
      }
      if (!d.notReviewed) {
        setExportNote(`Every case booked for ${d.periodLabel} has been reviewed — nothing to export.`);
        return;
      }
      const { buildReviewChasePdf, reviewChaseFilename } =
        await import('@/lib/dutyEscalation/reviewPdf');
      const report = {
        from: d.date,
        to: d.date,
        rows: d.rows,
        casesInPeriod: d.casesInPeriod,
        casesOutstanding: d.rows.length,
        notReviewed: d.notReviewed,
        drugsNotPacked: 0,
        consumablesNotPacked: 0,
        byUnit: d.byUnit ?? [],
        byReviewer: d.byReviewer ?? [],
        caseDays: [d.date],
      };
      const blob = await buildReviewChasePdf(report as never, {
        anaesthetistTeams: d.anaesthetistTeams ?? [],
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = reviewChaseFilename(report as never);
      a.click();
      URL.revokeObjectURL(url);
      setExportNote(`${d.notReviewed} case${d.notReviewed === 1 ? '' : 's'} exported. The document carries no name.`);
    } catch {
      setExportNote('Could not reach the server.');
    } finally {
      setExporting(false);
    }
  };

  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [showApprovalModal, setShowApprovalModal] = useState(false);
  const [showRejectModal, setShowRejectModal] = useState(false);
  const [approvalNotes, setApprovalNotes] = useState('');
  const [rejectionReason, setRejectionReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Dynamic prescription form state for rejection
  const [medications, setMedications] = useState<Array<{
    drugName: string; dosage: string; route: string; frequency: string; timing: string; quantity: number;
  }>>([{ drugName: '', dosage: '', route: 'IV', frequency: '', timing: 'PRE_OP', quantity: 1 }]);
  const [fluids, setFluids] = useState('');
  const [emergencyDrugs, setEmergencyDrugs] = useState('');
  const [rxUrgency, setRxUrgency] = useState<'ROUTINE' | 'URGENT' | 'EMERGENCY'>('ROUTINE');
  const [specialInstructions, setSpecialInstructions] = useState('');
  const [prescriptionNotes, setPrescriptionNotes] = useState('');

  const addMedication = () => {
    setMedications([...medications, { drugName: '', dosage: '', route: 'IV', frequency: '', timing: 'PRE_OP', quantity: 1 }]);
  };

  const removeMedication = (index: number) => {
    if (medications.length > 1) {
      setMedications(medications.filter((_, i) => i !== index));
    }
  };

  const updateMedication = (index: number, field: string, value: string | number) => {
    const updated = [...medications];
    (updated[index] as any)[field] = value;
    setMedications(updated);
  };

  const handleApprove = async () => {
    if (!approvingId) return;
    setSubmitting(true);
    try {
      const response = await fetch(`/api/preop-reviews/${approvingId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          approved: true,
          approvalNotes: approvalNotes || undefined,
        }),
      });
      if (response.ok) {
        toast.success('Review approved! Prescriptions are now available for packing.');
        setShowApprovalModal(false);
        setApprovalNotes('');
        setApprovingId(null);
        fetchReviews();
      } else {
        const data = await response.json();
        toast.error(data.error || 'Failed to approve review');
      }
    } catch (error) {
      toast.error('Failed to approve review');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async () => {
    if (!approvingId) return;
    if (!rejectionReason.trim()) {
      toast.error('Please provide a reason for rejecting the review');
      return;
    }
    const validMeds = medications.filter(m => m.drugName.trim() && m.dosage.trim());
    if (validMeds.length === 0) {
      toast.error('Please add at least one medication with drug name and dosage');
      return;
    }
    setSubmitting(true);
    try {
      const response = await fetch(`/api/preop-reviews/${approvingId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          approved: false,
          rejectionReason: rejectionReason,
          correctedPrescription: {
            medications: validMeds,
            fluids: fluids || undefined,
            emergencyDrugs: emergencyDrugs || undefined,
            urgency: rxUrgency,
            specialInstructions: specialInstructions || undefined,
            prescriptionNotes: prescriptionNotes || undefined,
          },
        }),
      });
      if (response.ok) {
        toast.success('Corrected prescription submitted! It is now available for pharmacist packing.');
        setShowRejectModal(false);
        setRejectionReason('');
        setApprovingId(null);
        setMedications([{ drugName: '', dosage: '', route: 'IV', frequency: '', timing: 'PRE_OP', quantity: 1 }]);
        setFluids('');
        setEmergencyDrugs('');
        setSpecialInstructions('');
        setPrescriptionNotes('');
        fetchReviews();
      } else {
        const data = await response.json();
        toast.error(data.error || 'Failed to submit corrected prescription');
      }
    } catch (error) {
      toast.error('Failed to submit corrected prescription');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="container mx-auto px-4 py-8">
      {/* Header */}
      <div className="mb-8">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h1 className="text-3xl font-bold text-gray-900 flex items-center gap-2">
              <ClipboardList className="h-8 w-8" />
              Pre-Operative Anesthetic Reviews
            </h1>
            <p className="text-gray-600 mt-2">
              Manage pre-operative assessments and anesthetic plans
            </p>
          </div>
          <button
            onClick={() => router.push('/dashboard/preop-reviews/new')}
            className="bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700 flex items-center gap-2"
          >
            <Plus className="h-5 w-5" />
            New Review
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white p-4 rounded-lg shadow-sm mb-6">
        <div className="flex items-center gap-4">
          <Filter className="h-5 w-5 text-gray-500" />
          <div className="flex gap-4 flex-1">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                Status
              </label>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="border border-gray-300 rounded-md px-3 py-2"
                title="Filter by status"
              >
                <option value="ALL">All Status</option>
                <option value="PENDING">Pending</option>
                <option value="IN_PROGRESS">In Progress</option>
                <option value="COMPLETED">Completed</option>
                <option value="APPROVED">Approved</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                Surgery Date
              </label>
              <input
                type="date"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value || todayIso())}
                className="border border-gray-300 rounded-md px-3 py-2"
                title="Filter by surgery date"
              />
            </div>
          </div>
          {/* THE DAY'S UNREVIEWED CASES, AS A DOCUMENT.

              The badges above already say "3 still to review" per specialty.
              This is the same answer in a form that can be handed to somebody:
              one row per case with the consultant and senior registrar on it,
              and the anaesthetists the roster had on each list that day.

              No author line. The people it names are colleagues, and a name on
              a paper that reaches the CMD cannot be un-forwarded. */}
          <button
            onClick={() => void exportNotReviewed()}
            disabled={exporting}
            title="One row per unreviewed case, with the anaesthetic team on the list. No author line."
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            {exporting ? 'Building…' : 'Export cases not reviewed (PDF)'}
          </button>
          {(statusFilter !== 'ALL' || dateFilter !== todayIso()) && (
            <button
              onClick={() => {
                setStatusFilter('ALL');
                setDateFilter(todayIso());
              }}
              className="text-blue-600 hover:text-blue-700 text-sm font-medium"
            >
              Reset to today
            </button>
          )}
        </div>
        {exportNote && (
          <p className="mt-2 text-sm text-gray-700">{exportNote}</p>
        )}
      </div>

      {/* Stats */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        <div className="bg-white p-4 rounded-lg shadow-sm">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-600">Total Reviews</p>
              <p className="text-2xl font-bold">{reviews.length}</p>
            </div>
            <ClipboardList className="h-8 w-8 text-blue-600" />
          </div>
        </div>
        <div className="bg-white p-4 rounded-lg shadow-sm">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-600">In Progress</p>
              <p className="text-2xl font-bold">
                {reviews.filter(r => r.status === 'IN_PROGRESS').length}
              </p>
            </div>
            <Clock className="h-8 w-8 text-yellow-600" />
          </div>
        </div>
        <div className="bg-white p-4 rounded-lg shadow-sm">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-600">Awaiting Approval</p>
              <p className="text-2xl font-bold">
                {reviews.filter(r => r.status === 'COMPLETED').length}
              </p>
            </div>
            <UserCheck className="h-8 w-8 text-orange-600" />
          </div>
        </div>
        <div className="bg-white p-4 rounded-lg shadow-sm">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-600">Approved</p>
              <p className="text-2xl font-bold">
                {reviews.filter(r => r.status === 'APPROVED').length}
              </p>
            </div>
            <CheckCircle className="h-8 w-8 text-green-600" />
          </div>
        </div>
      </div>

      {/* Booked Surgeries For Selected Date */}
      <div className="bg-white rounded-lg shadow-sm overflow-hidden mb-6">
        <div className="px-6 py-4 border-b border-gray-200 bg-gray-50">
          <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
            <CalendarDays className="h-5 w-5 text-blue-600" />
            Booked Surgeries for Selected Date
          </h2>
          <p className="text-sm text-gray-600 mt-1">
            {dateFilter
              ? `Grouped by subspecialty for ${new Date(dateFilter).toLocaleDateString()}`
                + ` — ${bookedSurgeries.length} case${bookedSurgeries.length === 1 ? '' : 's'}`
                + ` in ${surgeryGroups.length} specialt${surgeryGroups.length === 1 ? 'y' : 'ies'}`
              : 'Select a surgery date above to display booked surgeries'}
          </p>
        </div>
        {!dateFilter ? (
          <div className="p-6 text-sm text-gray-600">No date selected.</div>
        ) : bookedSurgeries.length === 0 ? (
          <div className="p-6 text-sm text-gray-600">No booked surgeries found for this date.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Theatre</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Surgical Unit</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Time</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Patient</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Procedure</th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Surgeon</th>
                  <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">Action</th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {surgeryGroups.map((group) => (
                  <Fragment key={group.name}>
                    {/* The specialty banner. Sticky, because these lists run
                        past a phone screen and a heading you have scrolled
                        off is a heading you are no longer reading. */}
                    <tr className="sticky top-0 z-10 bg-indigo-50">
                      <th
                        colSpan={7}
                        scope="colgroup"
                        className="px-6 py-2 text-left text-sm font-semibold text-indigo-900"
                      >
                        {group.name}
                        <span className="ml-2 font-normal text-indigo-700">
                          {group.cases.length} case{group.cases.length === 1 ? '' : 's'}
                        </span>
                        {group.outstanding > 0 ? (
                          <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
                            {group.outstanding} still to review
                          </span>
                        ) : (
                          <span className="ml-2 rounded-full bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-900">
                            all reviewed
                          </span>
                        )}
                      </th>
                    </tr>
                    {group.cases.map((surgery) => (
                  <tr key={surgery.id} className="hover:bg-gray-50">
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                      <span className="inline-flex items-center gap-1">
                        <Building2 className="h-4 w-4 text-gray-400" />
                        {surgery.theatreName || 'Unassigned Theatre'}
                      </span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">{surgery.unit || '—'}</td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">{surgery.scheduledTime || '—'}</td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                      <div>{surgery.patient?.name || '—'}</div>
                      {surgery.isDayCase && <DayCaseFlag className="mt-1" />}
                      {/* The anaesthetist walked to the ward and the bed was
                          empty. Said on the row itself, because this is the
                          column somebody scans when they are working out why
                          a case has no review against it. */}
                      {absentBySurgeryId.has(surgery.id) && (
                        <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-purple-100 px-2 py-0.5 text-xs font-semibold text-purple-900">
                          <UserX className="h-3 w-3" aria-hidden="true" />
                          Patient not available for review
                          {/* Answered or not, on the row itself: the morning
                              team's next move is different depending, and
                              opening every case to find out is not a triage. */}
                          {absentBySurgeryId.get(surgery.id)?.answer?.absenceAnswer
                            ? <span className="font-normal"> · answered</span>
                            : <span className="font-normal"> · awaiting the team</span>}
                        </span>
                      )}
                      {surgery.patient?.folderNumber && (
                        <div className="text-xs text-gray-500">{surgery.patient.folderNumber}</div>
                      )}
                    </td>
                    <td className="px-6 py-4 text-sm text-gray-900">{surgery.procedureName}</td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">{surgery.surgeon?.fullName || 'Not assigned'}</td>
                    <td className="px-6 py-4 whitespace-nowrap text-right text-sm">
                      {(() => {
                        const existingReview = reviewBySurgeryId.get(surgery.id);
                        const href = existingReview
                          ? `/dashboard/preop-reviews/${existingReview.id}/edit`
                          : `/dashboard/preop-reviews/new?surgeryId=${surgery.id}`;
                        const label = existingReview ? 'Edit Review' : 'Open Review Form';
                        const buttonClass = existingReview
                          ? 'inline-flex items-center gap-2 rounded-md bg-amber-600 px-3 py-2 text-white hover:bg-amber-700'
                          : 'inline-flex items-center gap-2 rounded-md bg-indigo-600 px-3 py-2 text-white hover:bg-indigo-700';

                        const absent = absentBySurgeryId.get(surgery.id);

                        return (
                          <div className="flex flex-col items-end gap-2">
                            {/* The documentation, one tap away. It is shown
                                BESIDE the review button and never instead of
                                it: the patient still has to be seen, and a row
                                that offered only the explanation would read as
                                though the case were settled. */}
                            {absent && (
                              <button
                                type="button"
                                onClick={() => setAbsentOpen({
                                  surgeryId: surgery.id,
                                  record: absent,
                                  patientName: surgery.patient?.name || 'This patient',
                                  procedure: surgery.procedureName,
                                })}
                                className="inline-flex items-center gap-2 rounded-md border border-purple-300 bg-purple-50 px-3 py-2 text-purple-900 hover:bg-purple-100"
                                title={`Recorded at ${absentClock(absent.patientAbsentAt)}`}
                              >
                                <UserX className="h-4 w-4" />
                                See what the anaesthetist recorded
                              </button>
                            )}
                            <Link href={returnHere(href)} className={buttonClass}>
                              <FilePlus2 className="h-4 w-4" />
                              {label}
                            </Link>
                          </div>
                        );
                      })()}
                    </td>
                  </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Reviews List */}
      {loading ? (
        <div className="flex justify-center items-center h-64">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
        </div>
      ) : reviews.length === 0 ? (
        <div className="bg-white rounded-lg shadow-sm p-12 text-center">
          <ClipboardList className="h-16 w-16 text-gray-400 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-gray-900 mb-2">No reviews found</h3>
          <p className="text-gray-600 mb-4">
            {statusFilter !== 'ALL' || dateFilter
              ? 'Try adjusting your filters'
              : 'Start by creating a new pre-operative review'}
          </p>
          <button
            onClick={() => router.push('/dashboard/preop-reviews/new')}
            className="bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700 inline-flex items-center gap-2"
          >
            <Plus className="h-5 w-5" />
            Create First Review
          </button>
        </div>
      ) : (
        <div className="bg-white rounded-lg shadow-sm overflow-hidden">
          <table className="min-w-full divide-y divide-gray-200">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Patient
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Procedure
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Surgery Date
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  ASA / Risk
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Anesthetic Type
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Status
                </th>
                <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Reviewed By
                </th>
                <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-gray-200">
              {reviews.map((review) => (
                <tr key={review.id} className="hover:bg-gray-50">
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div>
                      <div className="text-sm font-medium text-gray-900">
                        {review.patientName}
                      </div>
                      <div className="text-sm text-gray-500">
                        {review.folderNumber}
                      </div>
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="text-sm text-gray-900">
                      {review.surgery?.procedureName ?? 'Procedure not recorded'}
                    </div>
                    {review.surgery?.surgeonName && (
                      <div className="text-sm text-gray-500">
                        Dr. {review.surgery.surgeonName}
                      </div>
                    )}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                    {new Date(review.scheduledSurgeryDate).toLocaleDateString()}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <div className="text-sm">
                      <span className="font-medium">
                        {review.asaClass || 'N/A'}
                      </span>
                      {review.riskLevel && (
                        <div className={`text-xs ${getRiskColor(review.riskLevel)}`}>
                          {review.riskLevel} Risk
                        </div>
                      )}
                    </div>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900">
                    {review.proposedAnesthesiaType || 'Not specified'}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap">
                    <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium ${getStatusColor(review.status)}`}>
                      {getStatusIcon(review.status)}
                      {(review.status ?? 'NONE').replace('_', ' ')}
                    </span>
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-sm">
                    <div className="text-gray-900">{review.anesthetist?.fullName || 'Not assigned'}</div>
                    {review.consultantAnesthetist && (
                      <div className="text-xs text-gray-500">
                        Approved by: {review.consultantAnesthetist?.fullName || 'Not assigned'}
                      </div>
                    )}
                  </td>
                  <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
                    <div className="flex justify-end gap-2">
                      <button
                        onClick={() => router.push(`/dashboard/preop-reviews/${review.id}`)}
                        className="text-blue-600 hover:text-blue-900"
                        title="View Details"
                      >
                        <Eye className="h-5 w-5" />
                      </button>
                      {review.status !== 'APPROVED' && (
                        <button
                          onClick={() => router.push(`/dashboard/preop-reviews/${review.id}/edit`)}
                          className="text-gray-600 hover:text-gray-900"
                          title="Edit Review"
                        >
                          <Edit className="h-5 w-5" />
                        </button>
                      )}
                      {canApprove && review.status !== 'APPROVED' && (
                        <>
                          <button
                            onClick={() => { setApprovingId(review.id); setShowApprovalModal(true); }}
                            className="text-green-600 hover:text-green-900 bg-green-50 hover:bg-green-100 px-2 py-1 rounded flex items-center gap-1"
                            title="Approve Review"
                          >
                            <ThumbsUp className="h-4 w-4" />
                            <span className="text-xs font-medium">Approve</span>
                          </button>
                          <button
                            onClick={() => { setApprovingId(review.id); setShowRejectModal(true); }}
                            className="text-red-600 hover:text-red-900 bg-red-50 hover:bg-red-100 px-2 py-1 rounded flex items-center gap-1"
                            title="Send Back for Revision"
                          >
                            <XCircle className="h-4 w-4" />
                            <span className="text-xs font-medium">Reject</span>
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Approve Modal */}
      {showApprovalModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50">
          <div className="bg-white rounded-lg shadow-xl p-6 w-full max-w-md mx-4">
            <h3 className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2">
              <ThumbsUp className="w-5 h-5 text-green-600" />
              Approve Pre-Operative Review
            </h3>
            <p className="text-sm text-gray-600 mb-4">
              Approving this review will mark the associated prescriptions as ready for packing.
            </p>
            <div className="mb-4">
              <label className="block text-sm font-medium text-gray-700 mb-1">
                Approval Notes (optional)
              </label>
              <textarea
                value={approvalNotes}
                onChange={(e) => setApprovalNotes(e.target.value)}
                className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm"
                rows={3}
                placeholder="Add any notes for the approval..."
              />
            </div>
            <div className="flex justify-end gap-3">
              <button
                onClick={() => { setShowApprovalModal(false); setApprovalNotes(''); setApprovingId(null); }}
                className="px-4 py-2 text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200"
                disabled={submitting}
              >
                Cancel
              </button>
              <button
                onClick={handleApprove}
                className="px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 font-medium flex items-center gap-2"
                disabled={submitting}
              >
                {submitting ? (
                  <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div>
                ) : (
                  <ThumbsUp className="w-4 h-4" />
                )}
                Confirm Approval
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reject Modal with Corrected Prescription Form */}
      {showRejectModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50 overflow-y-auto py-4">
          <div className="bg-white rounded-lg shadow-xl p-6 w-full max-w-3xl mx-4 my-4 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-semibold text-gray-900 mb-2 flex items-center gap-2">
              <XCircle className="w-5 h-5 text-red-600" />
              Reject &amp; Provide Corrected Prescription
            </h3>
            <p className="text-sm text-gray-600 mb-4">
              Reject the original review and write the correct prescription below. Once submitted, this prescription will be <strong>automatically approved</strong> and visible to pharmacists for packing.
            </p>

            {/* Rejection Reason */}
            <div className="mb-4">
              <label className="block text-sm font-medium text-gray-700 mb-1">
                Reason for Rejection <span className="text-red-500">*</span>
              </label>
              <textarea
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm"
                rows={2}
                placeholder="Why is the original prescription being rejected..."
                required
              />
            </div>

            {/* Corrected Medications */}
            <div className="mb-4">
              <div className="flex items-center justify-between mb-2">
                <label className="text-sm font-semibold text-gray-900 flex items-center gap-1">
                  <Syringe className="w-4 h-4 text-indigo-600" />
                  Corrected Medications <span className="text-red-500">*</span>
                </label>
                <button
                  type="button"
                  onClick={addMedication}
                  className="flex items-center gap-1 text-sm bg-indigo-600 text-white px-3 py-1 rounded hover:bg-indigo-700"
                >
                  <Plus className="w-3 h-3" />
                  Add Drug
                </button>
              </div>

              <div className="space-y-3">
                {medications.map((med, index) => (
                  <div key={index} className="border border-gray-200 rounded-lg p-3 bg-gray-50">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-semibold text-gray-500">Medication #{index + 1}</span>
                      {medications.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeMedication(index)}
                          className="text-red-500 hover:text-red-700 p-1"
                          title="Remove"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                      <div>
                        <label className="block text-xs text-gray-600 mb-1">Drug Name *</label>
                        <input
                          type="text"
                          value={med.drugName}
                          onChange={(e) => updateMedication(index, 'drugName', e.target.value)}
                          className="w-full border border-gray-300 rounded px-2 py-1.5 text-sm"
                          placeholder="e.g. Propofol"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-600 mb-1">Dosage *</label>
                        <input
                          type="text"
                          value={med.dosage}
                          onChange={(e) => updateMedication(index, 'dosage', e.target.value)}
                          className="w-full border border-gray-300 rounded px-2 py-1.5 text-sm"
                          placeholder="e.g. 200mg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-600 mb-1">Route *</label>
                        <select
                          value={med.route}
                          onChange={(e) => updateMedication(index, 'route', e.target.value)}
                          className="w-full border border-gray-300 rounded px-2 py-1.5 text-sm"
                          title="Medication route"
                        >
                          <option value="IV">IV (Intravenous)</option>
                          <option value="IM">IM (Intramuscular)</option>
                          <option value="PO">PO (Oral)</option>
                          <option value="SC">SC (Subcutaneous)</option>
                          <option value="PR">PR (Rectal)</option>
                          <option value="SL">SL (Sublingual)</option>
                          <option value="INH">INH (Inhalation)</option>
                          <option value="TOP">TOP (Topical)</option>
                          <option value="ETT">ETT (Endotracheal)</option>
                          <option value="EPIDURAL">Epidural</option>
                          <option value="SPINAL">Spinal</option>
                          <option value="NERVE_BLOCK">Nerve Block</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-gray-600 mb-1">Frequency</label>
                        <input
                          type="text"
                          value={med.frequency}
                          onChange={(e) => updateMedication(index, 'frequency', e.target.value)}
                          className="w-full border border-gray-300 rounded px-2 py-1.5 text-sm"
                          placeholder="e.g. Once, Q6H, PRN"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-gray-600 mb-1">Timing</label>
                        <select
                          value={med.timing}
                          onChange={(e) => updateMedication(index, 'timing', e.target.value)}
                          className="w-full border border-gray-300 rounded px-2 py-1.5 text-sm"
                          title="Medication timing"
                        >
                          <option value="PRE_OP">Pre-Operative</option>
                          <option value="INTRA_OP">Intra-Operative</option>
                          <option value="POST_OP">Post-Operative</option>
                          <option value="INDUCTION">At Induction</option>
                          <option value="MAINTENANCE">Maintenance</option>
                          <option value="EMERGENCE">Emergence</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-gray-600 mb-1">Quantity</label>
                        <input
                          type="number"
                          min={1}
                          value={med.quantity}
                          onChange={(e) => updateMedication(index, 'quantity', parseInt(e.target.value) || 1)}
                          className="w-full border border-gray-300 rounded px-2 py-1.5 text-sm"
                          title="Medication quantity"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Additional Fields */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">IV Fluids</label>
                <input
                  type="text"
                  value={fluids}
                  onChange={(e) => setFluids(e.target.value)}
                  className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm"
                  placeholder="e.g. Normal Saline 1L, Ringer's Lactate 500ml"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Emergency Drugs</label>
                <input
                  type="text"
                  value={emergencyDrugs}
                  onChange={(e) => setEmergencyDrugs(e.target.value)}
                  className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm"
                  placeholder="e.g. Atropine 0.5mg, Adrenaline 1mg"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Urgency</label>
                <select
                  value={rxUrgency}
                  onChange={(e) => setRxUrgency(e.target.value as any)}
                  className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm"
                  title="Prescription urgency"
                >
                  <option value="ROUTINE">Routine</option>
                  <option value="URGENT">Urgent</option>
                  <option value="EMERGENCY">Emergency</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Special Instructions</label>
                <input
                  type="text"
                  value={specialInstructions}
                  onChange={(e) => setSpecialInstructions(e.target.value)}
                  className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm"
                  placeholder="Any special instructions for the pharmacist..."
                />
              </div>
            </div>

            <div className="mb-4">
              <label className="block text-sm font-medium text-gray-700 mb-1">Prescription Notes</label>
              <textarea
                value={prescriptionNotes}
                onChange={(e) => setPrescriptionNotes(e.target.value)}
                className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm"
                rows={2}
                placeholder="Additional notes about this prescription..."
              />
            </div>

            <div className="flex justify-end gap-3 border-t pt-4">
              <button
                onClick={() => { setShowRejectModal(false); setRejectionReason(''); setApprovingId(null); }}
                className="px-4 py-2 text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200"
                disabled={submitting}
              >
                Cancel
              </button>
              <button
                onClick={handleReject}
                className="px-5 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 font-medium flex items-center gap-2"
                disabled={submitting}
              >
                {submitting ? (
                  <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div>
                ) : (
                  <Syringe className="w-4 h-4" />
                )}
                Reject &amp; Submit Corrected Prescription
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── What the anaesthetist recorded ────────────────────────────────
          A dialog rather than an expanding row: this is read while standing
          at a list, often on a phone, and an inline panel pushes every case
          below it down the screen just as somebody is reading them.

          It states plainly that the case is still unreviewed. The commonest
          way this screen could do harm is by letting an explanation be
          mistaken for an assessment. */}
      {absentOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="absent-dialog-title"
          onClick={() => setAbsentOpen(null)}
        >
          <div
            className="max-h-[85vh] w-full overflow-y-auto rounded-t-2xl bg-white shadow-xl sm:max-w-lg sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between border-b border-gray-200 px-5 py-4">
              <div>
                <h3 id="absent-dialog-title" className="text-base font-semibold text-gray-900">
                  Patient not available for review
                </h3>
                <p className="mt-0.5 text-sm text-gray-600">
                  {absentOpen.patientName} — {absentOpen.procedure}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAbsentOpen(null)}
                className="rounded-md p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="px-5 py-4">
              <PatientAbsentNotice
                record={absentOpen.record}
                answer={absentOpen.record.answer}
                withDate
              />

              {canAnswerAbsence && !absentOpen.record.answer?.absenceAnswer && (
                <AbsenceAnswerForm
                  className="mt-3"
                  surgeryId={absentOpen.surgeryId}
                  day={dateFilter}
                  onAnswered={(m) => {
                    toast.success(m);
                    setAbsentOpen(null);
                    fetchPageData();
                  }}
                />
              )}

              <p className="mt-3 text-xs text-gray-600">
                This is a record of attendance, not a review. Nobody can be declared fit for
                anaesthesia unheard and unexamined, so the case remains on the list with no
                review against it until the patient is seen.
              </p>
            </div>

            <div className="flex justify-end border-t border-gray-200 px-5 py-3">
              <button
                type="button"
                onClick={() => setAbsentOpen(null)}
                className="rounded-md bg-gray-100 px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-200"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
