import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from 'vitest';

import {
  consentSatisfiesBooking,
  consentIsEvidenced,
  declarationOutstanding,
  declarationIsBreached,
  judgeDeclaration,
  breachQueryBody,
  breachQuerySubject,
  PAPER_DECLARATION_LABEL,
  PAPER_DECLARATION_DETAIL,
} from '../../src/lib/consent/paperDeclaration';
import {
  consentSignatureGap,
  isConsentSigned,
  emptyConsentForm,
} from '../../src/lib/consent/form';

/**
 * Consent that is on paper, in a folder, on a ward.
 *
 * Reported from the units: the booking form demanded a photograph or an
 * on-screen signature, and a surgeon who had properly consented a patient an
 * hour earlier could supply neither without walking back for the folder and a
 * camera. The form refused the booking — which does not produce a photograph,
 * it produces a case that goes on no list.
 *
 * The declaration is the third route. What must be true of it is that it is
 * never mistaken for evidence, and that it is CHECKED: a declaration nobody
 * verifies is a tick-box, and this file is most of what stops it becoming one.
 */

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const codeOf = (rel: string) =>
  read(rel)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[\t ]*\/\/.*$/gm, '');

describe('what lets a case onto a list', () => {
  it('takes a photograph', () => {
    expect(consentSatisfiesBooking({ hasUploadedFile: true })).toBe(true);
  });

  it('takes an on-screen signature', () => {
    expect(consentSatisfiesBooking({ signedElectronically: true })).toBe(true);
  });

  it('takes the declaration, which is the whole change', () => {
    expect(consentSatisfiesBooking({ declaredOnPaper: true })).toBe(true);
  });

  it('refuses a case with none of the three', () => {
    expect(consentSatisfiesBooking({})).toBe(false);
    expect(consentSatisfiesBooking(null)).toBe(false);
  });
});

describe('a declaration is not evidence, and is never counted as any', () => {
  it('does not put consent on the record', () => {
    // The holding area and the case record are entitled to a document. A
    // sentence typed by the person who benefits from it is not a consent form.
    expect(consentIsEvidenced({ declaredOnPaper: true })).toBe(false);
  });

  it('a document does', () => {
    expect(consentIsEvidenced({ hasUploadedFile: true })).toBe(true);
    expect(consentIsEvidenced({ signedElectronically: true })).toBe(true);
  });

  it('stays outstanding while it is the only thing there', () => {
    expect(declarationOutstanding({ declaredOnPaper: true })).toBe(true);
  });

  it('is discharged the moment a document arrives', () => {
    // The usual ending: the surgeon photographs the form next time they have
    // the folder. Nobody is queried for a promise they kept.
    expect(declarationOutstanding({ declaredOnPaper: true, hasUploadedFile: true })).toBe(false);
    expect(declarationOutstanding({ declaredOnPaper: true, signedElectronically: true })).toBe(false);
  });
});

describe('what the nurse finds when she opens the folder', () => {
  const declared = { declaredOnPaper: true };

  it('nothing in the folder is the contradiction, and the only one', () => {
    expect(judgeDeclaration(declared, 'NOT_OBTAINED')).toEqual({
      kind: 'BREACHED', foundStatus: 'NOT_OBTAINED',
    });
    expect(declarationIsBreached(declared, 'NOT_OBTAINED')).toBe(true);
  });

  it('the form is there, so nothing happens and nothing is said', () => {
    expect(judgeDeclaration(declared, 'OBTAINED').kind).toBe('CONFIRMED');
    expect(declarationIsBreached(declared, 'OBTAINED')).toBe(false);
  });

  it('a patient who changes their mind is nobody’s offence', () => {
    // REFUSED means consent existed and was withdrawn, which is the patient's
    // right. Treating it as a false declaration would teach nurses not to
    // record a refusal, which is the last thing anybody should learn here.
    expect(judgeDeclaration(declared, 'REFUSED').kind).toBe('WITHDRAWN');
    expect(declarationIsBreached(declared, 'REFUSED')).toBe(false);
  });

  it('an unanswered visit is not a finding', () => {
    expect(judgeDeclaration(declared, 'PENDING').kind).toBe('UNANSWERED');
    expect(judgeDeclaration(declared, null).kind).toBe('UNANSWERED');
    expect(judgeDeclaration(declared, '').kind).toBe('UNANSWERED');
    expect(declarationIsBreached(declared, 'PENDING')).toBe(false);
  });

  it('says nothing at all about a case nobody declared on', () => {
    // The overwhelming majority. A check that fires on these is noise, and
    // noise is how a real warning gets dismissed.
    expect(judgeDeclaration({}, 'NOT_OBTAINED').kind).toBe('NOT_DECLARED');
    expect(declarationIsBreached({}, 'NOT_OBTAINED')).toBe(false);
  });

  it('a form photographed since answers the empty folder', () => {
    // Checked BEFORE the nurse's finding on purpose: a visit that has not
    // caught up with a consent taken since must not query anybody.
    expect(judgeDeclaration(
      { declaredOnPaper: true, hasUploadedFile: true }, 'NOT_OBTAINED',
    ).kind).toBe('MADE_GOOD');
    expect(declarationIsBreached(
      { declaredOnPaper: true, signedElectronically: true }, 'NOT_OBTAINED',
    )).toBe(false);
  });

  it('reads the status whatever case it arrives in', () => {
    expect(declarationIsBreached(declared, 'not_obtained')).toBe(true);
    expect(declarationIsBreached(declared, ' NOT_OBTAINED ')).toBe(true);
  });
});

describe('the words somebody has to read before they tick it', () => {
  it('is an undertaking in the first person, not a status', () => {
    expect(PAPER_DECLARATION_LABEL).toContain('I have taken');
  });

  it('says it is recorded against their name, before it is ticked', () => {
    expect(PAPER_DECLARATION_DETAIL).toContain('your name');
  });

  it('says the folder will be opened, and what follows if it is empty', () => {
    expect(PAPER_DECLARATION_DETAIL).toContain('pre-operative visit');
    expect(PAPER_DECLARATION_DETAIL).toContain('account for it');
  });

  it('says the holding area still wants the form', () => {
    // The one misunderstanding that would make this dangerous.
    expect(PAPER_DECLARATION_DETAIL).toContain('holding area');
  });
});

describe('the query, where it comes to one', () => {
  const body = () => breachQueryBody({
    declaredByName: 'Dr A Nwankwo',
    declaredAt: '2026-11-30T09:15:00.000Z',
    patientLabel: 'A Patient · 123456',
    procedureName: 'Right hemicolectomy',
    unit: 'GS Unit I',
    scheduledLabel: '2026-12-02',
    foundByName: 'Nurse B Eze',
    foundLabel: '2026-12-01',
    foundNotes: 'Folder present, no consent form in it.',
  });

  it('names the case, so it can be answered', () => {
    const b = body();
    expect(b).toContain('A Patient');
    expect(b).toContain('Right hemicolectomy');
    expect(b).toContain('GS Unit I');
  });

  it('names who declared and who looked, with both times', () => {
    const b = body();
    expect(b).toContain('Dr A Nwankwo');
    expect(b).toContain('Nurse B Eze');
    expect(b).toContain('2026-11-30');
    expect(b).toContain('2026-12-01');
  });

  it('carries the nurse’s own words where she wrote any', () => {
    expect(body()).toContain('no consent form in it');
  });

  it('offers the way out, which is usually the true answer', () => {
    // "The form exists and was not in the folder when she looked." A query
    // that does not say how to close it gets answered by nobody.
    expect(body()).toContain('attach');
  });

  it('puts the patient in the subject line', () => {
    expect(breachQuerySubject('A Patient · 123456')).toContain('A Patient');
  });
});

/**
 * "Even when consent is signed, it still demands consent."
 *
 * Reported from the ward, and it was a true account: a consent here needs TWO
 * signatures and the form named neither. Half a signed consent is still not a
 * consent, so the rule does not move — the sentence does.
 */
describe('naming the signature that is missing', () => {
  const signed = (over: Partial<ReturnType<typeof emptyConsentForm>> = {}) => ({
    ...emptyConsentForm(),
    ...over,
  });

  it('says the doctor when the patient has signed and the doctor has not', () => {
    const f = signed({ patientSignature: 'data:image/png;base64,AAA' });
    expect(isConsentSigned(f)).toBe(false);
    expect(consentSignatureGap(f)).toBe('the doctor’s signature');
  });

  it('says the patient the other way round', () => {
    const f = signed({ doctorSignature: 'data:image/png;base64,AAA' });
    expect(consentSignatureGap(f)).toBe('the patient’s signature');
  });

  it('follows the representative when the patient cannot sign', () => {
    const f = signed({
      useRepresentative: true,
      representativeSignature: 'data:image/png;base64,AAA',
    });
    expect(consentSignatureGap(f)).toBe('the doctor’s signature');
  });

  it('says nothing about a form nobody has touched', () => {
    // There is no "still missing" to report, and the ordinary
    // "photograph it or sign it" wording is better advice there.
    expect(consentSignatureGap(emptyConsentForm())).toBeNull();
  });

  it('says nothing once it is properly signed', () => {
    const f = signed({
      patientSignature: 'data:image/png;base64,AAA',
      doctorSignature: 'data:image/png;base64,BBB',
    });
    expect(isConsentSigned(f)).toBe(true);
    expect(consentSignatureGap(f)).toBeNull();
  });
});

describe('the booking form offers the third route and says what it costs', () => {
  const page = () => codeOf('src/app/dashboard/surgeries/new/page.tsx');

  it('gates on the shared rule rather than its own copy of it', () => {
    // Two opinions about what counts as consent is how the form came to be
    // stricter than the policy the codebase had already settled on.
    expect(page()).toContain('consentSatisfiesBooking({');
  });

  it('has a named checkbox, so a refusal can take somebody to it', () => {
    expect(page()).toContain('name="consentOnPaper"');
  });

  it('names the missing signature in the refusal', () => {
    expect(page()).toContain('consentSignatureGap(consentForm)');
  });

  it('does not inherit an undertaking from an old draft', () => {
    // pick() keeps a field at its current value when a draft is silent. That
    // is right for a date and wrong for a declaration about a patient.
    expect(page()).toContain('setConsentOnPaper(d.consentOnPaper === true)');
  });

  it('sends only the boolean, never the attribution', () => {
    const p = page();
    expect(p).toContain('consentOnPaperDeclared: consentOnPaper');
    expect(p).not.toContain('consentPaperDeclaredByName');
  });
});

describe('the server writes the name, and the nurse’s visit does the checking', () => {
  it('takes who declared from the session, never from the body', () => {
    const route = codeOf('src/app/api/surgeries/route.ts');
    expect(route).toContain('consentPaperDeclaredById: (session.user as { id?: string }).id');
    // The three attribution columns must not be accepted from a client.
    const schema = route.slice(
      route.indexOf('const surgerySchema'),
      route.indexOf('export async function GET'),
    );
    expect(schema).toContain('consentOnPaperDeclared: z.boolean().optional()');
    expect(schema).not.toContain('consentPaperDeclaredByName');
  });

  it('does not let the declaration discharge the pre-operative requirement', () => {
    // The safety of the whole arrangement. Consent stays outstanding on the
    // case until a document or a nurse clears it.
    const route = codeOf('src/app/api/surgeries/route.ts');
    const consentInput = route.slice(route.indexOf('      consent: {'), route.indexOf('      consent: {') + 200);
    expect(consentInput).not.toContain('declaredOnPaper');
    expect(codeOf('src/lib/preopRequirements.ts')).not.toContain('declaredOnPaper');
  });

  it('runs the check when a visit is recorded, and when one is corrected', () => {
    const route = codeOf('src/app/api/pre-operative-visit/route.ts');
    const calls = route.split('recordConsentDeclarationBreach(').length - 1;
    // POST and PUT. A nurse who ticks the wrong row and fixes it must count.
    expect(calls).toBe(2);
  });

  it('never fails the nurse’s visit', () => {
    // Her assessment is the clinical record. Everything the declaration check
    // does is secondary to that and must not be able to refuse it.
    const lib = read('src/lib/consent/recordBreach.server.ts');
    expect(lib).toContain('catch (e)');
    expect(lib).toContain('console.error');
    // Written after the visit is saved, so a throw cannot undo it.
    const route = read('src/app/api/pre-operative-visit/route.ts');
    const created = route.indexOf('prisma.preOperativeVisit.create');
    // The CALL, not the import at the top of the file.
    const checked = route.indexOf('await recordConsentDeclarationBreach({');
    expect(created).toBeGreaterThan(-1);
    expect(checked).toBeGreaterThan(created);
  });

  it('does not drag the consent blob across the wire to ask one question', () => {
    // 58 MB of surgeries is almost entirely these base64 scans.
    const lib = codeOf('src/lib/consent/recordBreach.server.ts');
    expect(lib).toContain('hasConsentFile');
    expect(lib).not.toContain('consentFileData: true');
  });

  it('records one row per case, so nobody answers twice', () => {
    const lib = codeOf('src/lib/consent/recordBreach.server.ts');
    expect(lib).toContain('ALREADY_RECORDED');
    const sql = read('prisma/migrations/20261201090000_consent_paper_declaration/migration.sql');
    expect(sql).toContain('CREATE UNIQUE INDEX');
    expect(sql).toContain('consent_declaration_breaches_surgeryId_key');
  });

  it('still records a breach where the declarer has no account', () => {
    // DisciplinaryQuery.recipientId is a hard FK to users, so no query can be
    // raised — but discarding the finding would be the wrong direction to be
    // wrong in.
    const lib = codeOf('src/lib/consent/recordBreach.server.ts');
    const createdAt = lib.indexOf('consentDeclarationBreach.create');
    const queryGate = lib.indexOf('if (surgery.consentPaperDeclaredById)');
    expect(createdAt).toBeGreaterThan(-1);
    expect(queryGate).toBeGreaterThan(createdAt);
  });
});

describe('the breach table is registered for replication', () => {
  it('is classified in the sync policy', () => {
    const policy = read('src/lib/sync/syncPolicy.ts');
    expect(policy).toContain("table: 'consent_declaration_breaches'");
  });

  it('switches capture on in the migration', () => {
    const sql = read('prisma/migrations/20261201090000_consent_paper_declaration/migration.sql');
    expect(sql).toContain("sync_enable_table('consent_declaration_breaches')");
  });

  it('adds the declaration columns to surgeries without a default answer', () => {
    const sql = read('prisma/migrations/20261201090000_consent_paper_declaration/migration.sql');
    expect(sql).toContain('"consentOnPaperDeclared"');
    expect(sql).toContain('"consentPaperDeclaredByName"');
    // The boolean defaults false, which is the absence of a declaration and
    // the correct reading of every case booked before this existed.
    expect(sql).toMatch(/"consentOnPaperDeclared"\s+BOOLEAN NOT NULL DEFAULT false/);
  });
});

/**
 * "Even when I clicked SR not in the unit, it still rejects it."
 *
 * Also reported, and also a true account of something the form was doing. The
 * refusal names whichever posts are actually empty — but its button was
 * hard-wired to the senior registrar's box whatever was missing, so ticking
 * "this unit has no senior registrar" and pressing Book sent the person back
 * to the box they had just ticked. The message and the button disagreed, and
 * the button is the thing people follow.
 */
describe('the team refusal sends somebody to the post that is actually empty', () => {
  const page = () => codeOf('src/app/dashboard/surgeries/new/page.tsx');

  it('takes its target from the first real gap', () => {
    const p = page();
    expect(p).toContain('field: teamGaps[0].field');
    expect(p).toContain('`Take me to the ${teamGaps[0].label.toLowerCase()}`');
  });

  it('no longer sends everybody to the senior registrar', () => {
    expect(page()).not.toContain("label: 'Take me to the surgical team', field: 'noUnitSeniorRegistrar'");
  });

  it('names a house-officer target that exists on the page', () => {
    // It was 'houseOfficers', which is on no element in this form — so the
    // one requirement with no vacancy declaration was also the one the dialog
    // could not take anybody to. It now points at the declaration itself,
    // which is both reachable and the thing somebody needs.
    const p = page();
    expect(p).toContain("field: 'noUnitHouseOfficer'");
    expect(p).toContain('name="noUnitHouseOfficer"');
    expect(p).not.toContain("field: 'houseOfficers'");
  });
});

describe('a unit with no house officer can book', () => {
  it('offers the same vacancy declaration as the other two posts', () => {
    const p = codeOf('src/app/dashboard/surgeries/new/page.tsx');
    expect(p).toContain('name="noUnitHouseOfficer"');
    expect(p).toContain("named('HOUSE_OFFICER') === 0 && !noUnitHouseOfficer");
  });

  it('keeps a blank and “there is nobody” as different answers', () => {
    // The whole point of declaring a post vacant: the unit card shows them
    // differently, so nobody rings at seven in the morning looking for
    // somebody who does not exist.
    const summary = codeOf('src/app/api/surgeries/summary/route.ts');
    expect(summary).toContain('declaredNoHouseOfficer');
    expect(summary).toContain('noHouseOfficer: declaredNoHouseOfficer.get(unit) ?? false');
    const card = codeOf('src/app/dashboard/surgeries/page.tsx');
    expect(card).toContain('Unit has no house officer');
  });

  it('holds only when every case on the unit’s list says so', () => {
    // One careless booking claiming no house officer while three name one is
    // not a unit without a house officer.
    const summary = codeOf('src/app/api/surgeries/summary/route.ts');
    expect(summary).toContain('cases.every((c) => c.noUnitHouseOfficer)');
  });

  it('is accepted by the booking route and kept in the draft', () => {
    expect(codeOf('src/app/api/surgeries/route.ts')).toContain('noUnitHouseOfficer: z.boolean().optional()');
    expect(codeOf('src/lib/booking/draftState.ts')).toContain('noUnitHouseOfficer?: boolean');
  });

  it('has a column that defaults to no declaration', () => {
    const sql = read('prisma/migrations/20261201090000_consent_paper_declaration/migration.sql');
    expect(sql).toMatch(/"noUnitHouseOfficer"\s+BOOLEAN NOT NULL DEFAULT false/);
  });
});
