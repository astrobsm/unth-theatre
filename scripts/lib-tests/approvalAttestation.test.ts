import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from 'vitest';

import {
  needsConsultantAttestation,
  checkAttestation,
  attestationNote,
  approvalByline,
  ATTESTATION_LABEL,
  ATTESTATION_DETAIL,
  ATTESTATION_REQUIRED_ROLES,
} from '../../src/lib/anaesthesia/approvalAttestation';
import { decideCaseAccess } from '../../src/lib/anaesthesia/caseAccess';
import { MODULES } from '../../src/lib/modules';

/**
 * The senior registrar on the case may sign, having spoken to the consultant.
 *
 * On 1 December the approvals screen showed 52 prescriptions pending, every
 * one of them waiting on one consultant — while the registrar who had
 * assessed each patient, written each review and written each prescription
 * could do nothing with it. Pharmacy cannot pack an unapproved prescription,
 * so a theatre list was waiting on a signature rather than on a decision.
 *
 * The delegation rests on the conversation, not on the grade. So the
 * conversation is the thing recorded.
 */

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const codeOf = (rel: string) =>
  read(rel)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[\t ]*\/\/.*$/gm, '');

describe('who has to attest', () => {
  it('the registrar grade does', () => {
    expect(needsConsultantAttestation('ANAESTHETIST')).toBe(true);
  });

  it('a consultant does not — they are the consultant', () => {
    expect(needsConsultantAttestation('CONSULTANT_ANAESTHETIST')).toBe(false);
  });

  it('oversight roles do not, and must not be made to claim a conversation', () => {
    // A box some people have to tick untruthfully to get their work done is
    // worse than no box.
    for (const r of ['ADMIN', 'THEATRE_MANAGER', 'SYSTEM_ADMINISTRATOR']) {
      expect(needsConsultantAttestation(r), r).toBe(false);
    }
  });

  it('names exactly one grade', () => {
    expect(ATTESTATION_REQUIRED_ROLES).toEqual(['ANAESTHETIST']);
  });
});

describe('the check itself', () => {
  it('refuses a registrar who has not confirmed', () => {
    const v = checkAttestation({ role: 'ANAESTHETIST' });
    expect(v.ok).toBe(false);
    expect(v.ok === false && v.problem).toContain('unit consultant');
  });

  it('refuses an unticked box rather than treating absence as yes', () => {
    expect(checkAttestation({ role: 'ANAESTHETIST', consultantDiscussed: false }).ok).toBe(false);
    expect(checkAttestation({ role: 'ANAESTHETIST', consultantDiscussed: null }).ok).toBe(false);
  });

  it('lets a registrar through once confirmed, and records it', () => {
    const v = checkAttestation({ role: 'ANAESTHETIST', consultantDiscussed: true });
    expect(v).toEqual({ ok: true, attested: true });
  });

  it('lets a consultant through without one, and records no attestation', () => {
    const v = checkAttestation({ role: 'CONSULTANT_ANAESTHETIST' });
    expect(v).toEqual({ ok: true, attested: false });
  });
});

describe('what it says on the record', () => {
  it('names the consultant where one was given', () => {
    expect(attestationNote('Dr Ezugwu Hilary')).toContain('Dr Ezugwu Hilary');
    expect(attestationNote('Dr Ezugwu Hilary')).toContain('senior registrar');
  });

  it('still reads as an attestation where no name was given', () => {
    const note = attestationNote(null);
    expect(note).toContain('unit consultant');
    expect(note).not.toContain('null');
  });

  it('is an undertaking in the first person', () => {
    expect(ATTESTATION_LABEL).toContain('I have discussed');
  });

  it('says it is recorded against their name, before it is ticked', () => {
    expect(ATTESTATION_DETAIL).toContain('your name');
  });

  it('shows the grade on a list, so nobody mistakes who signed', () => {
    expect(approvalByline('Dr Ike Chiazoka', 'ANAESTHETIST', 'Dr Ezugwu Hilary'))
      .toBe('Dr Ike Chiazoka (senior registrar, discussed with Dr Ezugwu Hilary)');
    expect(approvalByline('Dr Ezugwu Hilary', 'CONSULTANT_ANAESTHETIST'))
      .toBe('Dr Ezugwu Hilary (consultant)');
  });
});

describe('a rejection never needs an attestation', () => {
  it('is not gated by it in the worker', () => {
    // Putting a declaration in front of sending a prescription back would
    // discourage the safest thing anybody does on that screen.
    const lib = codeOf('src/lib/anaesthesia/approvePrescription.ts');
    expect(lib).toContain('if (approved && !attestation.ok)');
  });
});

describe('whose case it is, which the attestation does not change', () => {
  const parties = (over = {}) => ({ anesthetistId: 'sr-1', ...over });

  it('a registrar named on the case may approve it', () => {
    const a = decideCaseAccess({ userId: 'sr-1', role: 'ANAESTHETIST', parties: parties() });
    expect(a.mayApprove).toBe(true);
    expect(a.reason).toBe('NAMED_ON_CASE');
  });

  it('a registrar who wrote the prescription may approve it', () => {
    const a = decideCaseAccess({
      userId: 'sr-2',
      role: 'ANAESTHETIST',
      parties: { anesthetistId: 'other', prescriptions: [{ prescribedById: 'sr-2' }] },
    });
    expect(a.mayApprove).toBe(true);
  });

  it('a registrar on somebody else’s case still may not', () => {
    const a = decideCaseAccess({ userId: 'sr-9', role: 'ANAESTHETIST', parties: parties() });
    expect(a.mayApprove).toBe(false);
  });

  it('a registrar still may not approve a case nobody is named on', () => {
    // The unclaimed case is exactly the one that needs a consultant to look.
    const a = decideCaseAccess({
      userId: 'sr-1', role: 'ANAESTHETIST', parties: { anesthetistId: null },
    });
    expect(a.reason).toBe('UNCLAIMED');
    expect(a.mayApprove).toBe(false);
  });
});

describe('the registrar can actually open the screen', () => {
  it('the approvals module admits the registrar grade', () => {
    // The rule allowed it all along; only this door was shut, and 52
    // prescriptions sat behind it.
    const m = MODULES.find((x) => x.id === 'prescription-approvals');
    expect(m).toBeDefined();
    expect(m!.defaultRoles).toContain('ANAESTHETIST');
    expect(m!.defaultRoles).toContain('CONSULTANT_ANAESTHETIST');
    expect(m!.defaultRoles).toContain('PHARMACIST');
  });

  it('is no longer labelled as the consultant’s alone', () => {
    const m = MODULES.find((x) => x.id === 'prescription-approvals');
    expect(m!.label).not.toContain('Consultant');
  });
});

describe('both approval paths carry it', () => {
  it('the single-case route passes the session role, never a client one', () => {
    const route = codeOf('src/app/api/prescriptions/[id]/approve/route.ts');
    expect(route).toContain('role: session.user.role');
    const schema = route.slice(route.indexOf('approvePrescriptionSchema'), route.indexOf('export async function POST'));
    expect(schema).toContain('consultantDiscussed: z.boolean().optional()');
    // The role must not be acceptable from the body.
    expect(schema).not.toContain('role:');
  });

  it('the bulk route refuses the whole batch before signing anything', () => {
    // Not per prescription: a registrar who has not confirmed must not have
    // the first three of eight approved and the rest refused.
    const route = codeOf('src/app/api/anaesthesia/my-cases/approve/route.ts');
    const gateAt = route.indexOf('checkAttestation({ role: user.role');
    const loopAt = route.indexOf('approveAnaestheticPrescription({');
    expect(gateAt).toBeGreaterThan(-1);
    expect(loopAt).toBeGreaterThan(gateAt);
  });

  it('the worker writes the grade and the attestation to the row', () => {
    const lib = codeOf('src/lib/anaesthesia/approvePrescription.ts');
    expect(lib).toContain('approvedByRole:');
    expect(lib).toContain('consultantDiscussed: attested');
  });

  it('pharmacy is told which grade signed', () => {
    // They pack on the strength of that call. "Approved by the consultant"
    // when a registrar signed would be the announcement telling them
    // something untrue.
    const lib = read('src/lib/anaesthesia/approvePrescription.ts');
    expect(lib).toContain('senior registrar, having discussed it with the unit consultant');
  });

  it('has a migration for the columns', () => {
    const sql = read('prisma/migrations/20261201150000_registrar_prescription_approval/migration.sql');
    expect(sql).toContain('"approvedByRole"');
    expect(sql).toMatch(/"consultantDiscussed"\s+BOOLEAN NOT NULL DEFAULT false/);
    expect(sql).toContain('"consultantDiscussedName"');
    expect(sql).toContain('ALTER TABLE "anesthetic_prescriptions"');
  });
});

describe('the screens ask only the grade it applies to', () => {
  for (const f of [
    'src/app/dashboard/prescription-approvals/page.tsx',
    'src/components/anaesthesia/MyCasesCard.tsx',
  ]) {
    it(`${f} gates the control on the shared rule`, () => {
      const src = codeOf(f);
      expect(src).toContain('needsConsultantAttestation(');
      expect(src).toContain('mustAttest');
      // And will not let the button be pressed before it is ticked.
      expect(src).toContain('mustAttest && !consultantDiscussed');
    });
  }

  it('clears the tick after each approval rather than keeping it', () => {
    // The declaration is about one patient's drugs. Carrying it forward
    // would turn an attestation into a setting.
    expect(codeOf('src/app/dashboard/prescription-approvals/page.tsx'))
      .toContain('setConsultantDiscussed(false)');
    expect(codeOf('src/components/anaesthesia/MyCasesCard.tsx'))
      .toContain('setConsultantDiscussed(false)');
  });
});

/**
 * The screen is not the consultant's alone, and must not say it is.
 *
 * The name lived in FOUR places — modules.ts, the sidebar in layout.tsx, the
 * page's own heading, and the assistant's guidance — so renaming the module
 * changed the menu and left the page still headed "Consultant Anaesthetist
 * Prescription Approval". A registrar opening it was told, in the largest
 * type on the screen, that it was not for them.
 */
describe('the screen is named for everybody who may use it', () => {
  const FILES = [
    'src/lib/modules.ts',
    'src/app/dashboard/layout.tsx',
    'src/app/dashboard/prescription-approvals/page.tsx',
    'src/app/api/assistant/chat/route.ts',
  ];

  it('no copy of the old consultant-only name survives', () => {
    const stale = FILES.filter((f) => read(f).includes('Consultant Anaesthetist Prescription Approval'));
    expect(stale).toEqual([]);
  });

  it('the page heading and the menu agree', () => {
    for (const f of ['src/app/dashboard/layout.tsx',
      'src/app/dashboard/prescription-approvals/page.tsx',
      'src/lib/modules.ts']) {
      expect(read(f), f).toContain('Anaesthetic Prescription Approval');
    }
  });

  it('the page says who may approve', () => {
    // So a registrar knows the screen is theirs before they hunt for a
    // button, and a consultant knows the signature may not be their own.
    expect(read('src/app/dashboard/prescription-approvals/page.tsx'))
      .toContain('senior registrar on the case');
  });
});
