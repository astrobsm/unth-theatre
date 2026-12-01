// ============================================================
// The UNTH consent form: its shape, and what counts as signed
// ------------------------------------------------------------
// Pure. No React, no JSX — so the rules about when a consent is complete can
// be tested on their own, and the booking form and the server cannot each
// have their own opinion about it.
//
// These lived inside ConsentFormFields.tsx, which meant the only way to check
// them was to render a component. That is why "even when consent is signed it
// still demands consent" went unnoticed: the rule was correct and untested,
// and the sentence it produced was the thing that was wrong.
// ============================================================

/**
 * Shared "Consent Form for Procedure / Surgery Treatment, Anaesthesia, High
 * Risk Consent", captured inline on the booking forms (elective and
 * emergency). The same shape is stored on Surgery.consentFormData so every
 * part of the app that needs the consent can read it.
 */
export interface ConsentForm {
  procedureText: string;
  patientName: string;
  surgeonName: string;
  highRiskReasons: string[];
  possibleComplications: string[];

  patientSignature: string | null;
  patientDate: string;
  witnessName: string;
  witnessSignature: string | null;
  witnessDate: string;
  doctorName: string;
  doctorSignature: string | null;
  doctorDate: string;

  useRepresentative: boolean;
  patientUnableReason: string;
  representativeName: string;
  representativeSignature: string | null;
  representativeDate: string;
  repWitnessName: string;
  repWitnessSignature: string | null;
  repWitnessDate: string;
  repDoctorName: string;
  repDoctorSignature: string | null;
  repDoctorDate: string;
}

const today = () => new Date().toISOString().slice(0, 10);

export function emptyConsentForm(): ConsentForm {
  return {
    procedureText: '',
    patientName: '',
    surgeonName: '',
    highRiskReasons: [''],
    possibleComplications: [''],
    patientSignature: null,
    patientDate: today(),
    witnessName: '',
    witnessSignature: null,
    witnessDate: today(),
    doctorName: '',
    doctorSignature: null,
    doctorDate: today(),
    useRepresentative: false,
    patientUnableReason: '',
    representativeName: '',
    representativeSignature: null,
    representativeDate: today(),
    repWitnessName: '',
    repWitnessSignature: null,
    repWitnessDate: today(),
    repDoctorName: '',
    repDoctorSignature: null,
    repDoctorDate: today(),
  };
}

/**
 * Signed once it has the primary signature — the patient's, or the
 * representative's where the patient is unable — AND a doctor's.
 *
 * Both. A patient's mark with no clinician attesting that it was explained to
 * them is not an informed consent, and that is the whole substance of the
 * form.
 */
export function isConsentSigned(f: ConsentForm | null | undefined): boolean {
  if (!f) return false;
  if (f.useRepresentative) {
    return !!f.representativeSignature && !!f.repDoctorSignature;
  }
  return !!f.patientSignature && !!f.doctorSignature;
}

/**
 * WHICH signature is still missing, in the words somebody would use.
 *
 * Reported from the ward: "even when consent is signed, it still demands
 * consent." It was a true account, and the form was not wrong either — a
 * consent here needs two signatures and the refusal named neither. To
 * somebody who has just watched a patient sign, "it still needs the signed
 * consent" reads as the application having lost their work.
 *
 * Half a signed consent is still not a consent, so the rule does not move.
 * What moves is the sentence: naming the box that is empty turns a dead end
 * into one more tap.
 *
 * Returns null where nothing has been signed at all — there is no "still
 * missing" to report about a form nobody has touched, and the ordinary
 * "photograph it or sign it" wording is better advice there.
 */
export function consentSignatureGap(f: ConsentForm | null | undefined): string | null {
  if (!f || isConsentSigned(f)) return null;

  if (f.useRepresentative) {
    const hasRep = !!f.representativeSignature;
    const hasDoc = !!f.repDoctorSignature;
    if (!hasRep && !hasDoc) return null;
    return hasRep ? 'the doctor’s signature' : 'the representative’s signature';
  }

  const hasPatient = !!f.patientSignature;
  const hasDoctor = !!f.doctorSignature;
  if (!hasPatient && !hasDoctor) return null;
  // The common one by a distance: the patient signs, the screen is handed
  // back, and the doctor's box further down the form is never reached.
  return hasPatient ? 'the doctor’s signature' : 'the patient’s signature';
}
