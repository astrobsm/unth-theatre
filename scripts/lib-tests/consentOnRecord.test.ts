import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from 'vitest';

import {
  consentOnRecord,
  consentRefused,
  consentSeenByNurse,
  consentDocumentOnCase,
  consentHoldReason,
  withoutOutstanding,
  CONSENT_CODE,
} from '../../src/lib/consent/onRecord';
import { caseGaps, hasConsent } from '../../src/lib/caseChase/gaps';

/**
 * The nurse ticked "consent obtained", and the patient was still held.
 *
 * Reported from the units. The holding-area door had already been taught to
 * accept her answer; nothing else had. There were FIVE opinions in the
 * codebase about whether a case has consent, and they did not agree — so the
 * same case could be through the door, chased for a missing consent, and shown
 * as blocked on three boards, all at once.
 *
 * Most consent in this hospital is a signed paper form in a folder on a ward.
 * The nurse who opens that folder is not a weaker source than a photograph of
 * the same page; she is a named clinician asserting it against a named case.
 */

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const codeOf = (rel: string) =>
  read(rel)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[\t ]*\/\/.*$/gm, '');

describe('what counts as consent', () => {
  it('a photographed form does', () => {
    expect(consentOnRecord({ consentFileName: 'consent.jpg' })).toBe(true);
    expect(consentOnRecord({ consentFileOnFile: true })).toBe(true);
  });

  it('a form signed in the app does', () => {
    expect(consentOnRecord({ consentSignedElectronically: true })).toBe(true);
    expect(consentOnRecord({ consentCompletedAt: '2026-12-01T08:00:00Z' })).toBe(true);
  });

  it('a nurse who saw it in the folder does — the whole change', () => {
    expect(consentOnRecord({ latestVisitConsentStatus: 'OBTAINED' })).toBe(true);
    expect(consentSeenByNurse({ latestVisitConsentStatus: 'OBTAINED' })).toBe(true);
  });

  it('nothing at all does not', () => {
    expect(consentOnRecord({})).toBe(false);
    expect(consentOnRecord(null)).toBe(false);
  });

  it('an empty string is not a filename', () => {
    // A failed upload leaves '' behind, and reading that as a consent document
    // is the worst possible direction to be wrong in.
    expect(consentDocumentOnCase({ consentFileName: '' })).toBe(false);
  });
});

describe('a refusal is the patient’s decision and outranks everything', () => {
  it('is not overridden by a document on the case', () => {
    // A consent uploaded last week does not answer a refusal recorded this
    // morning. This is the one direction that must never be merged with
    // "no consent on file".
    expect(consentOnRecord({
      consentSignedElectronically: true,
      latestVisitConsentStatus: 'REFUSED',
    })).toBe(false);
    expect(consentRefused({ latestVisitConsentStatus: 'REFUSED' })).toBe(true);
  });

  it('says something different from an absence', () => {
    const refused = consentHoldReason({ latestVisitConsentStatus: 'REFUSED' });
    const missing = consentHoldReason({});
    expect(refused).toContain('refused');
    expect(refused).not.toEqual(missing);
    expect(missing).toContain('photograph');
  });

  it('says nothing at all when the case is clear', () => {
    expect(consentHoldReason({ latestVisitConsentStatus: 'OBTAINED' })).toBeNull();
  });
});

describe('NOT_OBTAINED is a finding, not a verdict', () => {
  it('does not block a case that has the document', () => {
    // "There was no consent in the folder when I looked" is answered exactly
    // by a consent taken since.
    expect(consentOnRecord({
      consentFileOnFile: true,
      latestVisitConsentStatus: 'NOT_OBTAINED',
    })).toBe(true);
  });

  it('blocks a case that has nothing else', () => {
    expect(consentOnRecord({ latestVisitConsentStatus: 'NOT_OBTAINED' })).toBe(false);
  });
});

describe('the chase stops chasing what the nurse has seen', () => {
  const base = {
    scheduledDate: '2026-12-10T00:00:00Z',
    bookedAt: '2026-12-01T00:00:00Z',
    surgeryType: 'ELECTIVE',
    prescriptionCount: 1,
    consumableCount: 1,
  };

  it('reports CONSENT when nothing shows one', () => {
    expect(caseGaps({ ...base })).toContain('CONSENT');
  });

  it('does not, once a nurse has confirmed it', () => {
    // The surgeon was being chased for a consent that had been signed, seen,
    // and recorded by name. The second such message is the one after which
    // nobody reads any of them.
    expect(caseGaps({ ...base, latestVisitConsentStatus: 'OBTAINED' })).not.toContain('CONSENT');
  });

  it('asks the shared rule rather than keeping its own', () => {
    expect(hasConsent({ ...base, latestVisitConsentStatus: 'OBTAINED' })).toBe(true);
    expect(codeOf('src/lib/caseChase/gaps.ts')).toContain('return consentOnRecord(c)');
  });

  it('is actually given the visit by its collector', () => {
    // The predicate is only as good as what reaches it.
    const collect = codeOf('src/lib/caseChase/collect.ts');
    expect(collect).toContain('preOperativeVisits:');
    expect(collect).toContain("orderBy: { createdAt: 'desc' }");
    expect(collect).toContain('latestVisitConsentStatus:');
  });
});

describe('the stored outstanding list catches up', () => {
  it('removes the code when it is there', () => {
    expect(withoutOutstanding('CONSENT,HAEMOGLOBIN', CONSENT_CODE)).toBe('HAEMOGLOBIN');
    expect(withoutOutstanding('HAEMOGLOBIN,CONSENT', CONSENT_CODE)).toBe('HAEMOGLOBIN');
    expect(withoutOutstanding('CONSENT', CONSENT_CODE)).toBe('');
  });

  it('says null when there is nothing to do', () => {
    // So the caller skips the write. A pre-operative visit on a case already
    // in order must not churn updatedAt, which the sync journal reads.
    expect(withoutOutstanding('HAEMOGLOBIN', CONSENT_CODE)).toBeNull();
    expect(withoutOutstanding(null, CONSENT_CODE)).toBeNull();
    expect(withoutOutstanding('', CONSENT_CODE)).toBeNull();
  });

  it('tolerates the spacing a hand-written list arrives with', () => {
    expect(withoutOutstanding(' CONSENT , HAEMOGLOBIN ', CONSENT_CODE)).toBe('HAEMOGLOBIN');
  });
});

describe('the visit endpoint frees the patient', () => {
  const route = () => codeOf('src/app/api/pre-operative-visit/route.ts');
  const lib = () => codeOf('src/lib/consent/dischargeDebt.server.ts');

  it('discharges the debt when a visit is recorded, and when one is corrected', () => {
    // A visit corrected to OBTAINED is the same confirmation arriving late.
    expect(route().split('dischargeConsentDebt(').length - 1).toBe(2);
  });

  it('only OBTAINED discharges it', () => {
    // NOT_OBTAINED is the opposite of a discharge; REFUSED is the patient's
    // decision and must never be cleared by bookkeeping.
    expect(lib()).toContain('consentSeenByNurse(');
    expect(lib()).toContain('NOT_CONFIRMED');
  });

  it('clears only the consent code, never the rest of the list', () => {
    // The labs, the prescription and the pack are answered by their own
    // events. A half-informed recomputation here would quietly clear debts
    // nobody has paid.
    expect(lib()).toContain('CONSENT_CODE');
    expect(lib()).not.toContain('checkPreopRequirements');
  });

  it('never fails the nurse’s visit', () => {
    const src = read('src/lib/consent/dischargeDebt.server.ts');
    expect(src).toContain('catch (e)');
    expect(src).toContain('console.error');
    // Runs after the visit is saved, so a throw cannot undo it.
    const raw = read('src/app/api/pre-operative-visit/route.ts');
    const created = raw.indexOf('prisma.preOperativeVisit.create');
    const discharged = raw.indexOf('await dischargeConsentDebt(');
    expect(created).toBeGreaterThan(-1);
    expect(discharged).toBeGreaterThan(created);
  });
});

describe('every screen asks the same question', () => {
  it('the holding-area door counts the nurse', () => {
    expect(codeOf('src/app/api/holding-area/route.ts')).toContain("consentStatus === 'OBTAINED'");
  });

  it('so do the personal boards', () => {
    for (const r of ['src/app/api/dashboard/my-board/route.ts',
      'src/app/api/dashboard/my-patients/route.ts']) {
      expect(codeOf(r), r).toContain("consentStatus === 'OBTAINED'");
    }
  });

  it('and the chase, which was the one that did not', () => {
    expect(codeOf('src/lib/caseChase/gaps.ts')).toContain('consentOnRecord');
  });
});
