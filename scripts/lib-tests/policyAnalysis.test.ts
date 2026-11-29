import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, it, expect } from 'vitest';

import {
  touchesClinicalSafety,
  validateCrossSection,
  validateSectionAnalysis,
  validateSynthesis,
  type SectionFacts,
} from '../../src/lib/policy/analysis/validate';
import { MINIMUM_FOR_ANALYSIS } from '../../src/lib/policy/analysis/schema';
import {
  buildFinalProposal,
  renderChangeLog,
  type AcceptedChange,
  type SectionForProposal,
} from '../../src/lib/policy/finalProposal';

// The analysis, and the checks that make it usable in an institutional record.
//
// `ConflictAnalysis` in this schema records a decision AGAINST model-written
// prose in a permanent record, "because a model's summary ... cannot be traced
// to source responses". The whole of validate.ts is the answer to that
// objection, and these are the tests that make the answer real rather than
// asserted. They are also the tests nobody would think to do by hand, because
// when the checks are working there is nothing to see.

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const codeOf = (rel: string) =>
  read(rel)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[\t ]*\/\/.*$/gm, '');

/** A section with four engaged reviewers and one open value. */
function facts(over: Partial<SectionFacts> = {}): SectionFacts {
  return {
    sectionId: 'sec-5',
    responseIds: new Set(['r1', 'r2', 'r3', 'r4', 'ir1', 'ir2']),
    decisionItemIds: new Set(['item-1']),
    responseIdsByDecisionItem: new Map([['item-1', new Set(['ir1', 'ir2'])]]),
    stanceCounts: { agree: 1, agree_with_changes: 2, disagree: 1, not_my_area: 0 },
    engagedCount: 4,
    safetyResponseIds: new Set<string>(),
    ...over,
  };
}

/** A clean analysis of that section. */
function analysis(over: Record<string, unknown> = {}) {
  return {
    section_id: 'sec-5',
    stance_counts: { agree: 1, agree_with_changes: 2, disagree: 1, not_my_area: 0 },
    verdict: 'contested' as const,
    themes: [{ summary: 'The upload time is too early.', response_ids: ['r1', 'r2'], units: ['Laboratory'] }],
    critical_concerns: [],
    unit_conflicts: [{
      between: ['Anaesthesia', 'Laboratory'],
      issue: 'Whether results can be uploaded before 11:00.',
      response_ids: ['r2', 'r3'],
    }],
    decision_items: [{
      decision_item_id: 'item-1',
      current_value: '11:00',
      proposals: [{ value: '14:00', support: 2, response_ids: ['ir1', 'ir2'] }],
      recommended_value: '14:00',
      rationale: 'Two of four asked for it and nobody opposed.',
      status: 'recommended' as const,
    }],
    proposed_changes: [{
      type: 'value' as const,
      current_text: '[11:00]',
      proposed_text: '14:00',
      rationale: 'Two reviewers asked for a later deadline.',
      support_strength: 'moderate' as const,
      response_ids: ['ir1', 'ir2'],
      clinical_review_required: false,
    }],
    ...over,
  };
}

describe('a clean analysis passes', () => {
  it('accepts findings that all trace back to real responses', () => {
    const result = validateSectionAnalysis(analysis() as never, facts());
    expect(result.ok).toBe(true);
  });
});

describe('invented support is REFUSED', () => {
  it('rejects a theme citing a response that does not exist', () => {
    // The headline case. Support that does not exist reads exactly like
    // support that does, which is why this is a refusal and not a warning.
    const result = validateSectionAnalysis(
      analysis({
        themes: [{ summary: 'Everyone agrees.', response_ids: ['r1', 'r99'], units: [] }],
      }) as never,
      facts(),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.violations[0].kind).toBe('fabricated-response-id');
    expect(result.violations[0].detail).toContain('r99');
  });

  it('rejects a fabricated id wherever it appears', () => {
    for (const field of ['critical_concerns', 'unit_conflicts', 'proposed_changes'] as const) {
      const base = analysis() as Record<string, unknown>;
      const items = base[field] as Array<Record<string, unknown>>;
      const poisoned = items.length > 0
        ? [{ ...items[0], response_ids: ['ghost'] }]
        : [{
          type: 'patient_safety', summary: 'x', response_ids: ['ghost'],
        }];
      const result = validateSectionAnalysis(
        analysis({ [field]: poisoned }) as never,
        facts(),
      );
      expect(result.ok, field).toBe(false);
    }
  });

  it('still rejects an invented id inside a proposal for an open value', () => {
    // The proposals are where support turns into a number on the page, so a
    // citation to nothing at all has to die here as surely as anywhere else.
    const result = validateSectionAnalysis(
      analysis({
        decision_items: [{
          decision_item_id: 'item-1',
          current_value: '11:00',
          proposals: [{ value: '14:00', support: 1, response_ids: ['ghost'] }],
          recommended_value: '14:00',
          rationale: 'x',
          status: 'recommended',
        }],
      }) as never,
      facts(),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.violations.map((v) => v.kind)).toContain('fabricated-response-id');
  });

  it('CLAMPS support claimed beyond the citations, and says it did', () => {
    // Inflated support is the number the committee would read off the page,
    // so it cannot stand -- but the citations are the evidence and the server
    // can count them, so the figure is corrected rather than the run refused.
    const result = validateSectionAnalysis(
      analysis({
        decision_items: [{
          decision_item_id: 'item-1',
          current_value: '11:00',
          proposals: [{ value: '14:00', support: 9, response_ids: ['ir1'] }],
          recommended_value: '14:00',
          rationale: 'x',
          status: 'recommended',
        }],
      }) as never,
      facts(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.analysis.decision_items[0].proposals[0].support).toBe(1);
    expect(result.corrections.map((c) => c.kind)).toContain('clamped-support');
  });

  it('rejects an open value that is not in this section', () => {
    const result = validateSectionAnalysis(
      analysis({
        decision_items: [{
          decision_item_id: 'item-elsewhere',
          current_value: 'x',
          proposals: [],
          recommended_value: null,
          rationale: null,
          status: 'committee_decision_needed',
        }],
      }) as never,
      facts(),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.violations[0].kind).toBe('fabricated-decision-item-id');
  });

  it('rejects an analysis labelled with the wrong section', () => {
    const result = validateSectionAnalysis(
      analysis({ section_id: 'sec-9' }) as never,
      facts(),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.violations[0].kind).toBe('wrong-section');
  });
});

describe('the counts on the page come from the rows, not from the model', () => {
  it('replaces a stance count that disagrees with the rows', () => {
    // The server holds the answer. Refusing eighty sections because one
    // integer was mistyped protected nobody and cost the Chairman everything.
    const result = validateSectionAnalysis(
      analysis({
        stance_counts: { agree: 3, agree_with_changes: 2, disagree: 1, not_my_area: 0 },
      }) as never,
      facts(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.analysis.stance_counts).toEqual(facts().stanceCounts);
    const noted = result.corrections.find((c) => c.kind === 'corrected-stance-counts');
    expect(noted?.detail).toContain('agree reported as 3, actually 1');
  });

  it('names every field that disagreed, not just the first', () => {
    const result = validateSectionAnalysis(
      analysis({
        stance_counts: { agree: 9, agree_with_changes: 9, disagree: 1, not_my_area: 0 },
      }) as never,
      facts(),
    );
    if (!result.ok) throw new Error('expected this to pass');
    const noted = result.corrections.find((c) => c.kind === 'corrected-stance-counts');
    expect(noted?.detail).toContain('agree reported as 9');
    expect(noted?.detail).toContain('agree_with_changes reported as 9');
  });
});

describe('too few voices is not a committee view', () => {
  it(`WITHHOLDS a recommendation below ${MINIMUM_FOR_ANALYSIS} engaged reviewers`, () => {
    // The protection is that no advice is offered, not that the run dies. How
    // many engaged is a number the server counted; it simply applies it.
    const result = validateSectionAnalysis(
      analysis({
        stance_counts: { agree: 1, agree_with_changes: 1, disagree: 0, not_my_area: 0 },
        critical_concerns: [{
          type: 'patient_safety', summary: 'One nurse objected.', response_ids: ['r1'],
        }],
      }) as never,
      facts({
        engagedCount: 2,
        stanceCounts: { agree: 1, agree_with_changes: 1, disagree: 0, not_my_area: 0 },
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.analysis.verdict).toBe('insufficient_input');
    expect(result.analysis.proposed_changes).toHaveLength(0);
    expect(result.analysis.decision_items[0].recommended_value).toBeNull();
    expect(result.analysis.decision_items[0].status).toBe('committee_decision_needed');
    expect(result.corrections.map((c) => c.kind)).toContain('forced-insufficient');
    // A LONE SAFETY OBJECTION SURVIVES. It is the one thing this module exists
    // to stop being averaged away, and withholding advice must not bury it.
    expect(result.analysis.critical_concerns).toHaveLength(1);
  });

  it('accepts insufficient_input when that is genuinely the case', () => {
    const result = validateSectionAnalysis(
      {
        ...analysis({
          verdict: 'insufficient_input',
          stance_counts: { agree: 1, agree_with_changes: 0, disagree: 0, not_my_area: 0 },
          decision_items: [],
          proposed_changes: [],
          themes: [],
          unit_conflicts: [],
        }),
      } as never,
      facts({
        engagedCount: 1,
        stanceCounts: { agree: 1, agree_with_changes: 0, disagree: 0, not_my_area: 0 },
      }),
    );
    expect(result.ok).toBe(true);
  });

  it('flags over-caution, since nothing can be invented to replace it', () => {
    // It does silently drop what WAS said -- but refusing the run drops that
    // AND seventy-nine other sections, so it is reported, not punished.
    const result = validateSectionAnalysis(
      analysis({ verdict: 'insufficient_input' }) as never,
      facts(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.corrections.map((c) => c.kind)).toContain('kept-insufficient');
  });

  it('does not count "not my area" as engagement', () => {
    // Three people saying a section is not their business is not three views.
    const f = facts({
      stanceCounts: { agree: 0, agree_with_changes: 0, disagree: 0, not_my_area: 4 },
      engagedCount: 0,
    });
    const result = validateSectionAnalysis(
      analysis({
        verdict: 'insufficient_input',
        stance_counts: { agree: 0, agree_with_changes: 0, disagree: 0, not_my_area: 4 },
        themes: [], unit_conflicts: [], decision_items: [], proposed_changes: [],
      }) as never,
      f,
    );
    expect(result.ok).toBe(true);
  });
});

describe('only two things may refuse a whole run', () => {
  it('names them, so a third cannot be added without a decision', () => {
    // Every other check in this file corrects. Adding a refusal means
    // deciding that eighty analysed sections are worth discarding for it.
    const code = read('src/lib/policy/analysis/validate.ts');
    const union = code.slice(
      code.indexOf('export interface Violation {'),
      code.indexOf('export interface Correction {'),
    );
    expect(union).toContain("'wrong-section'");
    expect(union).toContain("'fabricated-response-id'");
    expect(union).toContain("'fabricated-decision-item-id'");
    expect(union).not.toContain("'stance-count-mismatch'");
    expect(union).not.toContain("'support-exceeds-citations'");
    expect(union).not.toContain("'should-be-insufficient'");
  });
});

describe('an id copied wrong is REPAIRED, not refused', () => {
  // The real one, from the run of 28 November 2026. The model dropped two of
  // the eight characters in the first group of a thirty-six character id and
  // the whole eighty-section analysis was discarded for it.
  const REAL = 'e6aa71c3-7441-4ac5-8bfa-c2ddb45843bb';
  const TYPO = 'e6aa71-7441-4ac5-8bfa-c2ddb45843bb';
  const OTHER = 'f1b2c3d4-9e8f-4a7b-9c6d-5e4f3a2b1c0d';

  const uuidFacts = (over: Partial<SectionFacts> = {}): SectionFacts => facts({
    responseIds: new Set([REAL, OTHER]),
    responseIdsByDecisionItem: new Map([['item-1', new Set([REAL])]]),
    ...over,
  });

  const themeCiting = (id: string) => analysis({
    themes: [{ summary: 'The upload time is too early.', response_ids: [id], units: [] }],
    unit_conflicts: [],
    decision_items: [],
    proposed_changes: [],
  });

  it('reads a two-character typo as the one real id it is near', () => {
    const result = validateSectionAnalysis(themeCiting(TYPO) as never, uuidFacts());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.corrections.map((c) => c.kind)).toContain('repaired-citation');
  });

  it('STORES the real id, not the model spelling of it', () => {
    // Otherwise the finding is kept but points at nothing, and "open the
    // response" fails for the one citation anybody would want to check.
    const result = validateSectionAnalysis(themeCiting(TYPO) as never, uuidFacts());
    if (!result.ok) throw new Error('expected this to pass');
    expect(result.analysis.themes[0].response_ids).toEqual([REAL]);
  });

  it('still refuses an id that is near NOTHING', () => {
    const result = validateSectionAnalysis(
      themeCiting('00000000-0000-4000-8000-000000000000') as never,
      uuidFacts(),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.violations[0].kind).toBe('fabricated-response-id');
  });

  it('refuses rather than guesses when two real ids are equally near', () => {
    // A guess between two reviewers is worse than a refusal: it would put one
    // colleague's name behind the other's opinion.
    const twinA = 'aaaaaaaa-1111-4111-8111-111111111111';
    const twinB = 'aaaaaaaa-1111-4111-8111-111111111122';
    const result = validateSectionAnalysis(
      themeCiting('aaaaaaaa-1111-4111-8111-1111111111') as never,
      uuidFacts({ responseIds: new Set([twinA, twinB]) }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.violations[0].kind).toBe('fabricated-response-id');
  });

  it('repairs a citation inside an open value too, and keeps it eligible', () => {
    const result = validateSectionAnalysis(
      analysis({
        themes: [],
        unit_conflicts: [],
        proposed_changes: [],
        decision_items: [{
          decision_item_id: 'item-1',
          current_value: '11:00',
          proposals: [{ value: '14:00', support: 1, response_ids: [TYPO] }],
          recommended_value: '14:00',
          rationale: 'x',
          status: 'recommended',
        }],
      }) as never,
      uuidFacts(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.analysis.decision_items[0].proposals[0].response_ids).toEqual([REAL]);
    // Repaired to an id that DID answer the box, so it is not also reported as
    // prose-derived support.
    expect(result.corrections.map((c) => c.kind))
      .not.toContain('citation-outside-decision-item');
  });
});

describe('support given in prose is RECORDED, not refused', () => {
  // This is what failed the real run of 28 November 2026. Eight citations of
  // this kind, out of eighty sections, discarded every finding in all eighty
  // after the whole analysis had been paid for.

  it('keeps a proposal whose support came from a section comment', () => {
    const result = validateSectionAnalysis(
      analysis({
        decision_items: [{
          decision_item_id: 'item-1',
          current_value: '11:00',
          // r1 is a comment on the section, not an answer typed into the box.
          proposals: [{ value: '14:00', support: 1, response_ids: ['r1'] }],
          recommended_value: '14:00',
          rationale: 'x',
          status: 'recommended',
        }],
      }) as never,
      facts(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.corrections.map((c) => c.kind))
      .toContain('citation-outside-decision-item');
  });

  it('names the response and the place, so the Chairman can go and read it', () => {
    const result = validateSectionAnalysis(
      analysis({
        decision_items: [{
          decision_item_id: 'item-1',
          current_value: '11:00',
          proposals: [{ value: '14:00', support: 2, response_ids: ['ir1', 'r2'] }],
          recommended_value: '14:00',
          rationale: 'x',
          status: 'recommended',
        }],
      }) as never,
      facts(),
    );
    if (!result.ok) throw new Error('expected this to pass');
    const noted = result.corrections.find((c) => c.kind === 'citation-outside-decision-item');
    expect(noted?.detail).toContain('r2');
    expect(noted?.detail).toContain('14:00');
    expect(noted?.where).toBe('decision item 1, proposal 1');
    // The one that DID answer the box is not reported as anything.
    expect(result.corrections.filter((c) => c.detail.includes('ir1'))).toHaveLength(0);
  });

  it('does not let the recorded citation inflate the number on the page', () => {
    // The guard that survives: the figure can never exceed the citations, so
    // a proposal cannot claim more backing than it names.
    const result = validateSectionAnalysis(
      analysis({
        decision_items: [{
          decision_item_id: 'item-1',
          current_value: '11:00',
          proposals: [{ value: '14:00', support: 5, response_ids: ['r1'] }],
          recommended_value: '14:00',
          rationale: 'x',
          status: 'recommended',
        }],
      }) as never,
      facts(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.analysis.decision_items[0].proposals[0].support).toBe(1);
  });

  it('tells the model which ids answered each open value', () => {
    // The prompt asks and the input shows. Without the second, the model had
    // to infer from two undifferentiated id lists which belonged where.
    const input = read('src/lib/policy/analysis/input.ts');
    expect(input).toContain('answered in its own box by');
    const prompt = read('src/lib/policy/analysis/prompt.ts');
    expect(prompt).toContain('answered it in its own box');
    expect(prompt).toContain('never to a larger number');
  });
});

describe('a missing safety flag is CORRECTED, not refused', () => {
  it('flags a change that rests on a patient-safety response', () => {
    // Rejecting the run would discard twenty good findings to punish a missing
    // boolean, and the likely next move would be re-running until it passed.
    const result = validateSectionAnalysis(
      analysis({
        proposed_changes: [{
          type: 'wording',
          current_text: 'The list is agreed on Thursday.',
          proposed_text: 'The list is agreed on Friday.',
          rationale: 'x',
          support_strength: 'weak',
          response_ids: ['r1'],
          clinical_review_required: false,
        }],
      }) as never,
      facts({ safetyResponseIds: new Set(['r1']) }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.analysis.proposed_changes[0].clinical_review_required).toBe(true);
    expect(result.corrections[0].kind).toBe('forced-clinical-review');
  });

  it('flags a change whose wording touches a clinical provision', () => {
    const result = validateSectionAnalysis(
      analysis({
        proposed_changes: [{
          type: 'wording',
          current_text: 'The anaesthetist may decline an unsafe case.',
          proposed_text: 'The anaesthetist should discuss concerns with the manager.',
          rationale: 'x',
          support_strength: 'weak',
          response_ids: ['r1'],
          clinical_review_required: false,
        }],
      }) as never,
      facts(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.analysis.proposed_changes[0].clinical_review_required).toBe(true);
  });

  it('leaves an already-flagged change alone', () => {
    const result = validateSectionAnalysis(
      analysis({
        proposed_changes: [{
          type: 'wording',
          current_text: 'Consent must be signed.',
          proposed_text: 'Consent must be signed and witnessed.',
          rationale: 'x',
          support_strength: 'strong',
          response_ids: ['r1'],
          clinical_review_required: true,
        }],
      }) as never,
      facts(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.corrections).toHaveLength(0);
  });

  it('recognises the clinical language it is meant to catch', () => {
    for (const phrase of [
      'the surgeon may decline the case',
      'haemoglobin below the threshold',
      'nil by mouth from midnight',
      'consent and patient identity',
      'the airway assessment',
      'contraindicated in this patient',
    ]) {
      expect(touchesClinicalSafety(phrase), phrase).toBe(true);
    }
  });

  it('does not flag ordinary administrative wording', () => {
    for (const phrase of [
      'the list is circulated on Thursday afternoon',
      'the booking officer enters the folder number',
      'rosters are published weekly',
    ]) {
      expect(touchesClinicalSafety(phrase), phrase).toBe(false);
    }
  });
});

describe('the later passes may only name what they were given', () => {
  it('rejects a cross-section finding about a section not in the policy', () => {
    const result = validateCrossSection(
      { inconsistencies: [{ summary: 'x', section_ids: ['sec-5', 'sec-ghost'], conflicting_values: [] }] },
      new Set(['sec-5']),
    );
    expect(result.ok).toBe(false);
  });

  it('accepts an empty finding list rather than demanding a concern', () => {
    expect(validateCrossSection({ inconsistencies: [] }, new Set(['sec-5'])).ok).toBe(true);
  });

  it('rejects a synthesis naming an unknown section or open value', () => {
    const base = {
      executive_summary: 'x',
      areas_of_agreement: [],
      contested_issues: [],
      critical_concerns: [],
      unit_barriers: [],
      recommended_decision_values: [],
      for_the_meeting: [],
    };
    const known = { sectionIds: new Set(['sec-5']), decisionItemIds: new Set(['item-1']) };

    expect(validateSynthesis(
      { ...base, contested_issues: [{ summary: 'x', section_ids: ['nope'] }] } as never,
      known,
    ).ok).toBe(false);

    expect(validateSynthesis(
      {
        ...base,
        recommended_decision_values: [{ decision_item_id: 'nope', recommended_value: '1', note: null }],
      } as never,
      known,
    ).ok).toBe(false);

    expect(validateSynthesis(base as never, known).ok).toBe(true);
  });

  it('allows a critical concern with no section attached', () => {
    const result = validateSynthesis(
      {
        executive_summary: 'x',
        areas_of_agreement: [],
        contested_issues: [],
        critical_concerns: [{ type: 'feasibility', summary: 'x', section_id: null }],
        unit_barriers: [],
        recommended_decision_values: [],
        for_the_meeting: [],
      } as never,
      { sectionIds: new Set(['sec-5']), decisionItemIds: new Set() },
    );
    expect(result.ok).toBe(true);
  });
});

describe('building the revised policy', () => {
  const sections: SectionForProposal[] = [
    { id: 's1', number: '1', title: 'Purpose', parentId: null, order: 0, body: 'This policy covers booking.', isAppendix: false },
    { id: 's3', number: '3', title: 'Roles', parentId: null, order: 1, body: 'Everyone has a part.', isAppendix: false },
    { id: 's3a', number: '3.1', title: 'The surgeon', parentId: 's3', order: 0, body: 'The surgeon books by [15:30].', isAppendix: false },
  ];

  const change = (over: Partial<AcceptedChange> = {}): AcceptedChange => ({
    id: 'c1',
    sectionId: 's1',
    type: 'WORDING',
    currentText: 'This policy covers booking.',
    finalText: 'This policy covers booking and cancellation.',
    rationale: 'Four reviewers asked for cancellation to be in scope.',
    supportingResponseIds: ['r1', 'r2'],
    clinicalReviewRequired: false,
    ...over,
  });

  it('applies an accepted wording change', () => {
    const out = buildFinalProposal({
      policyTitle: 'Theatre Policy', version: '0.3', sections, changes: [change()], settledValues: [],
    });
    expect(out.body).toContain('This policy covers booking and cancellation.');
    expect(out.applied).toBe(1);
    expect(out.unapplied).toBe(0);
  });

  it('REPORTS an accepted change it could not apply, instead of swallowing it', () => {
    // The failure this generator is built around. A silent no-op hands the
    // Chairman a document that does not contain the change he accepted, and he
    // takes it to Management believing it does.
    const out = buildFinalProposal({
      policyTitle: 'Theatre Policy',
      version: '0.3',
      sections,
      changes: [change({ currentText: 'Wording that is no longer there.' })],
      settledValues: [],
    });
    expect(out.applied).toBe(0);
    expect(out.unapplied).toBe(1);
    expect(out.changeLog[0].applied).toBe(false);
    expect(out.changeLog[0].reason).toMatch(/not in the section as it now stands/i);
    expect(out.body).not.toContain('cancellation');
  });

  it('tolerates a quote that differs only by whitespace', () => {
    const out = buildFinalProposal({
      policyTitle: 'T', version: '0.3', sections,
      changes: [change({ currentText: 'This policy   covers\nbooking.' })],
      settledValues: [],
    });
    expect(out.applied).toBe(1);
    expect(out.body).toContain('booking and cancellation');
  });

  it('substitutes a settled open value', () => {
    const out = buildFinalProposal({
      policyTitle: 'T', version: '0.3', sections, changes: [],
      settledValues: [{
        decisionItemId: 'd1', sectionId: 's3a', placeholder: '[15:30]',
        finalValue: '16:00', rationale: 'Five of nine asked for it.',
      }],
    });
    expect(out.body).toContain('The surgeon books by 16:00.');
    expect(out.body).not.toContain('[15:30]');
    expect(out.changeLog[0].applied).toBe(true);
  });

  it('reports a settled value whose placeholder has gone', () => {
    const out = buildFinalProposal({
      policyTitle: 'T', version: '0.3', sections, changes: [],
      settledValues: [{
        decisionItemId: 'd1', sectionId: 's3a', placeholder: '[09:00]',
        finalValue: '10:00', rationale: null,
      }],
    });
    expect(out.unapplied).toBe(1);
    expect(out.changeLog[0].reason).toMatch(/no longer in this section/i);
  });

  it('settles values BEFORE applying wording changes', () => {
    // A wording change may quote a sentence that still contains a placeholder;
    // substituting afterwards would miss the replacement the Chairman accepted.
    const out = buildFinalProposal({
      policyTitle: 'T', version: '0.3', sections,
      changes: [change({
        sectionId: 's3a',
        currentText: 'The surgeon books by 16:00.',
        finalText: 'The surgeon books the case by 16:00.',
      })],
      settledValues: [{
        decisionItemId: 'd1', sectionId: 's3a', placeholder: '[15:30]',
        finalValue: '16:00', rationale: null,
      }],
    });
    expect(out.unapplied).toBe(0);
    expect(out.body).toContain('The surgeon books the case by 16:00.');
  });

  it('removes text on a REMOVE and appends on an ADD', () => {
    const removed = buildFinalProposal({
      policyTitle: 'T', version: '0.3', sections,
      changes: [change({ type: 'REMOVE', finalText: '' })],
      settledValues: [],
    });
    expect(removed.body).not.toContain('This policy covers booking.');

    const added = buildFinalProposal({
      policyTitle: 'T', version: '0.3', sections,
      changes: [change({ type: 'ADD', currentText: null, finalText: 'Cancellations are audited monthly.' })],
      settledValues: [],
    });
    expect(added.body).toContain('Cancellations are audited monthly.');
    expect(added.applied).toBe(1);
  });

  it('keeps the section tree, so 3.1 follows 3', () => {
    const out = buildFinalProposal({
      policyTitle: 'T', version: '0.3', sections, changes: [], settledValues: [],
    });
    expect(out.body.indexOf('## 3 Roles')).toBeLessThan(out.body.indexOf('### 3.1 The surgeon'));
    expect(out.body.indexOf('## 1 Purpose')).toBeLessThan(out.body.indexOf('## 3 Roles'));
  });

  it('records every change in the log, applied or not', () => {
    const out = buildFinalProposal({
      policyTitle: 'T', version: '0.3', sections,
      changes: [change(), change({ id: 'c2', currentText: 'missing' })],
      settledValues: [],
    });
    expect(out.changeLog).toHaveLength(2);
    expect(out.changeLog.map((e) => e.changeId)).toEqual(['c1', 'c2']);
    expect(out.changeLog.map((e) => e.applied)).toEqual([true, false]);
  });

  it('carries the rationale and the supporting responses into the log', () => {
    const out = buildFinalProposal({
      policyTitle: 'T', version: '0.3', sections, changes: [change()], settledValues: [],
    });
    expect(out.changeLog[0].rationale).toContain('Four reviewers');
    expect(out.changeLog[0].supportingResponseIds).toEqual(['r1', 'r2']);
  });

  it('renders a change log that cannot break its own table', () => {
    const log = renderChangeLog([{
      changeId: 'c1', sectionId: 's1', sectionLabel: '1. Purpose | scope',
      type: 'WORDING', applied: true, reason: null,
      before: 'a', after: 'b | c', rationale: 'because | reasons',
      supportingResponseIds: ['r1'], clinicalReviewRequired: false,
    }]);
    expect(log).toContain('1. Purpose \\| scope');
    expect(log).toContain('b \\| c');
    expect(log.split('\n')[0]).toContain('| Section |');
  });

  it('says so plainly when nothing was accepted', () => {
    expect(renderChangeLog([])).toMatch(/no changes were accepted/i);
  });
});

describe('the decisions that must not quietly change', () => {
  it('sends no reviewer NAMES to the model, only role and unit', () => {
    // The spec permits names; this narrows it. A name adds nothing the
    // analysis can use, and the report should say "the Head of Anaesthesia".
    const input = codeOf('src/lib/policy/analysis/input.ts');
    expect(input).not.toContain('inviteeName');
    expect(input).toContain('inviteeRole');
    expect(input).toContain('inviteeUnit');
  });

  it('sets no temperature, because the parameter is rejected outright', () => {
    const run = codeOf('src/lib/policy/analysis/run.ts');
    expect(run).not.toContain('temperature');
    expect(run).toContain("effort: 'high'");
  });

  it('counts tokens with the API before it spends anything', () => {
    const run = codeOf('src/lib/policy/analysis/run.ts');
    expect(run).toContain('countTokens');
    expect(run).toContain('POLICY_ANALYSIS_MAX_CENTS');
  });

  it('stores a failed run rather than retrying it quietly', () => {
    const run = codeOf('src/lib/policy/analysis/run.ts');
    expect(run).toContain('FAILED_VALIDATION');
    expect(run).toContain('validationErrors');
  });

  it('applies ACCEPTED and EDITED changes only', () => {
    const route = codeOf('src/app/api/policy/rounds/[id]/final-proposal/route.ts');
    expect(route).toContain("ownerDecision: { in: ['ACCEPTED', 'EDITED'] }");
  });

  it('bumps the prompt version alongside the prompt', () => {
    const prompt = read('src/lib/policy/analysis/prompt.ts');
    expect(prompt).toMatch(/PROMPT_VERSION = 'policy-analysis-v\d+'/);
  });
});

describe('the run survives being cut off, without paying twice', () => {
  // An eighty-section policy at high effort does not finish inside one
  // function invocation however long it is allowed. A single-shot run would be
  // killed every time on the cloud node, after paying for whatever had
  // completed. These pin the things that make that safe.

  const run = codeOf('src/lib/policy/analysis/run.ts');
  const route = codeOf('src/app/api/policy/rounds/[id]/analysis/route.ts');
  const page = codeOf('src/app/dashboard/policy-review/[id]/analysis/page.tsx');

  it('declares the longest duration the PLAN allows, not the Hobby limit', () => {
    // This said 60 and was pinned at 60 by this very test, which is how a
    // wrong assumption survived review. 60 is the Hobby ceiling; the account
    // is on Pro, where 300 is allowed. On 27 Nov 2026 production logged
    // "Vercel Runtime Timeout Error: Task timed out after 60 seconds" against
    // this route twice, with nothing banked and the run stuck at RUNNING.
    expect(route).toContain('maxDuration = 300');
    expect(route).not.toContain('maxDuration = 60');
    // 800 is the Fluid-compute ceiling, not this one.
    expect(route).not.toContain('maxDuration = 800');
  });

  it('hands back BEFORE the function is killed, with time left to save', () => {
    // A soft deadline equal to the hard one banks nothing, which was exactly
    // the shipped failure. The gap pays for the calls still in flight and for
    // writing what came back.
    const soft = run.match(/const SOFT_DEADLINE_MS = ([\d_]+);/);
    expect(soft).not.toBeNull();
    const softMs = Number(soft![1].replace(/_/g, ''));
    const hardMs = Number(route.match(/maxDuration = (\d+)/)![1]) * 1000;
    expect(softMs).toBeLessThan(hardMs);
    // 45 seconds was the first guess and it was not enough: a slice was killed
    // at the full 300 on 28 Nov 2026. The margin has to cover the longest a
    // call started at the deadline may still run, plus the writing.
    const minCall = Number(run.match(/const MIN_CALL_MS = ([\d_]+);/)![1].replace(/_/g, ''));
    expect(hardMs - softMs).toBeGreaterThanOrEqual(minCall * 3);
  });

  it('starts the clock when the FUNCTION starts, not when the reading ends', () => {
    // Three queries over eighty sections and every response to them is not
    // free, and the platform was counting it while the slice was not.
    const deadlineAt = run.indexOf('const startedAtMs = Date.now();');
    const loadAt = run.indexOf('await loadSectionInputs(');
    expect(deadlineAt).toBeGreaterThan(0);
    expect(loadAt).toBeGreaterThan(0);
    expect(deadlineAt).toBeLessThan(loadAt);
  });

  it('does not let the SDK retry a call past the deadline', () => {
    // `timeout` is per attempt. At the default of two retries, a 20-second
    // call that times out runs for a minute -- which is how a pass written to
    // hand back at 240 seconds was still alive at 300.
    expect(run).toContain('maxRetries: 0');
  });

  it('leaves a rate-limited or overloaded section for the next slice', () => {
    // The pass is resumable, so abandoning one section costs a retry; failing
    // the run costs every section already analysed in this slice.
    expect(run).toContain('leaveForNextSlice');
    expect(run).toContain('err.status === 429');
    expect(run).toContain('err.status >= 500');
    expect(run).toContain('if (!leaveForNextSlice(err)) throw err;');
  });

  it('stops a pass that gained nothing, instead of repeating it twenty times', () => {
    // Told `done: false`, the page comes straight back. A slice that analysed
    // no new section would do the same nothing again, twenty times, each one a
    // function invocation and a fresh pre-flight token count.
    expect(run).toContain('sections.length === banked.length');
    expect(run).toContain('analysed no new section');
    // And it must say WHY, or a bad key looks identical to a slow network.
    expect(run).toContain('abandoned[0].message');
  });

  it('gives each CALL a deadline, not just the pass', () => {
    // The pass deadline only stops a call STARTING. One already in flight runs
    // until the platform kills the function and takes every finished section
    // with it. That is the bug; this is the fix.
    expect(run).toContain('timeout: Math.max(MIN_CALL_MS, deadline - Date.now())');
  });

  it('treats a call that ran out of time as skipped, not as a failed run', () => {
    // Otherwise one slow section throws, the pooled pass rejects, and the
    // sections that DID come back are thrown away unbanked.
    expect(run).toContain('ranOutOfTime');
    expect(run).toContain('APIConnectionTimeoutError');
    expect(run).toContain('APIUserAbortError');
    expect(run).toContain('if (ranOutOfTime(err)) return true;');
  });

  it('keeps saying it is alive, so the concurrency guard still means something', () => {
    // The guard reads updatedAt fresh within 20s. A slice that works for four
    // minutes and writes only at the end looks abandoned throughout, and the
    // production logs show overlapping slices really do happen.
    expect(run).toContain('HEARTBEAT_MS');
    expect(run).toContain('const heartbeat = setInterval(');
    expect(run).toContain('clearInterval(heartbeat);');
    const beat = Number(run.match(/const HEARTBEAT_MS = ([\d_]+);/)![1].replace(/_/g, ''));
    // Two missed beats inside the route's twenty-second window.
    expect(beat * 2).toBeLessThanOrEqual(20_000);
  });

  it('stops the heartbeat on EVERY exit, including a refusal', () => {
    // A finally, not a line at the happy end: a run that returns FAILED_API
    // must not keep the next press locked out for twenty seconds.
    expect(run).toMatch(/\}\s*finally\s*\{[\s\S]*clearInterval\(heartbeat\);[\s\S]*\}/);
  });

  it('says the slice is OVER, instead of only stopping the beat', () => {
    // This is the one that cost an evening. Stopping the interval stops the
    // beat but leaves updatedAt a second or two old -- the last beat, and the
    // write that banks the slice's sections as it ends -- and the page's next
    // slice arrives milliseconds later. The guard read the page's own loop as
    // a concurrent request and refused it, EVERY time, so one press bought
    // exactly one slice. The round sat at 67 of 80 all evening.
    //
    // Prisma overwrites an @updatedAt column on every write it makes, so the
    // row can only be stood down in raw SQL.
    expect(run).toContain('SET "updatedAt" = NOW() - INTERVAL');
    // And it must outlast the guard's own window, or it settles nothing.
    const backdated = Number(run.match(/NOW\(\) - INTERVAL \\?'(\d+) seconds/)![1]) * 1000;
    const window = Number(route.match(/Date\.now\(\) - ([\d_]+)/)![1].replace(/_/g, ''));
    expect(backdated).toBeGreaterThan(window);
  });

  it('waits for the last beat, so it cannot land after the stand-down', () => {
    // A beat fired a moment before clearInterval still has a write in flight.
    // Landing after the backdate, it makes the row look alive again and the
    // deadlock returns, intermittently -- which is worse than always.
    expect(run).toContain('let lastBeat');
    expect(run).toContain('await lastBeat;');
    expect(run.indexOf('await lastBeat;'))
      .toBeLessThan(run.indexOf('SET "updatedAt" = NOW()'));
  });

  it('WAITS when a slice really is in flight, rather than giving up', () => {
    // 409 is the one refusal that means "the work is happening" -- a second
    // tab, or a press while the previous slice is still working. Abandoning
    // the loop there leaves the run half-done and still looking alive, with
    // the progress bar frozen at a number that never moves again.
    expect(page).toContain('res.status === 409');
    expect(page).toContain('MAX_WAITS');
    expect(page).toContain('slice -= 1');
    // Bounded: an unbounded wait against a paid API is a bill nobody agreed to.
    const waits = Number(page.match(/const MAX_WAITS = (\d+);/)![1]);
    const waitMs = Number(page.match(/const WAIT_MS = ([\d_]+);/)![1].replace(/_/g, ''));
    expect(waits).toBeGreaterThan(0);
    // Long enough together to outlast a whole slice that the platform killed
    // without tidying up after itself.
    expect(waits * waitMs).toBeGreaterThanOrEqual(60_000);
  });

  it('banks the expensive pass BEFORE the cheap ones can fail', () => {
    // The per-section calls are the bill. If the cross-section or synthesis
    // call is cut off, those must already be stored.
    // The USE site, not the import at the top of the file — which is what an
    // earlier version of this test measured, and why it failed on correct code.
    const bankAt = run.indexOf('partial: true');
    const crossAt = run.indexOf('system: CROSS_SECTION_PROMPT');
    expect(bankAt).toBeGreaterThan(0);
    expect(crossAt).toBeGreaterThan(0);
    expect(bankAt).toBeLessThan(crossAt);
  });

  it('resumes the earlier run by its input snapshot, and skips what is done', () => {
    expect(run).toContain("status: 'RUNNING'");
    expect(run).toContain('inputSnapshotHash: snapshot');
    expect(run).toContain('alreadyDone');
    expect(run).toContain('!alreadyDone.has(i.sectionId)');
  });

  it('resumes a run the API stopped, because those sections were PAID FOR', () => {
    // A rate limit, an overloaded model, an account out of credit: none of
    // them says anything about the sections already banked on that run. On
    // 29 Nov 2026 the Committee's round reached 67 of 80 -- about $5.60 --
    // and an empty account marked the run FAILED_API, which made every one of
    // those sections unreachable and the next press a second full bill.
    expect(run).toContain("status: { in: ['RUNNING', 'FAILED_API'] }");
    // And it must be put back to work, or the page keeps showing last time's
    // complaint over a run that is now going again.
    expect(run).toMatch(/if \(resumable\) \{[\s\S]{0,400}status: 'RUNNING', finishedAt: null/);
  });

  it('does NOT resume a run that was refused on validation', () => {
    // Different case entirely: there the OUTPUT is what is in doubt, so
    // carrying on from it would build on the thing that was refused.
    expect(run).not.toContain("'FAILED_VALIDATION', 'RUNNING'");
    expect(run).not.toContain("'RUNNING', 'FAILED_VALIDATION'");
    expect(run).not.toContain("status: { in: ['RUNNING', 'FAILED_API', 'FAILED_VALIDATION'] }");
  });

  it('says an empty account in words, not as the API\'s raw JSON', () => {
    // The Chairman was shown `400 {"type":"error","error":{...}}` and could
    // not tell a fault in the analysis from a bill that needs paying.
    expect(run).toContain('credit balance is too low');
    expect(run).toContain('console.anthropic.com');
    expect(run).toContain('nothing further was charged');
  });

  it('shows what the WHOLE ROUND has cost, not only the last run', () => {
    // The ceiling bounds ONE run, and a refused run starts a new one with a
    // fresh ceiling. Four runs later the owner could not say what the evening
    // had cost without opening the Anthropic console, and said so.
    expect(route).toContain('const spendRuns = await prisma.policyAnalysisRun.findMany');
    expect(route).toContain('roundId: params.id');
    expect(route).toContain('{ run, changes, sections, spend }');
    expect(page).toContain('This round has cost');
    expect(page).toContain('spend.history.map');
  });

  it('leaves room to WRITE the answer after thinking about it', () => {
    // At high effort the reasoning is charged to the same budget as the JSON,
    // so too small a number does not produce a shorter answer -- it produces
    // a truncated one, reported by the SDK as "Unterminated string in JSON at
    // position 6026". Six kilobytes is not a limit; it is where the budget
    // ran out. 16000 ended a slice that had cost $5.95 on 29 Nov 2026.
    //
    // Unused tokens are never billed, so a budget set low saves nothing at
    // all and throws away whole slices.
    const maxTokens = Number(run.match(/const MAX_TOKENS = ([\d_]+);/)![1].replace(/_/g, ''));
    expect(maxTokens).toBeGreaterThanOrEqual(32000);
  });

  it('treats a truncated reply as one section to redo, not a failed run', () => {
    // The SDK raises this while PARSING, so it is not an APIError and fell
    // straight past the transient check into "fail the whole run" -- taking
    // every section the slice had already analysed and paid for with it.
    expect(run).toContain('parse structured output');
    expect(run).toMatch(/leaveForNextSlice[\s\S]{0,600}parse structured output/);
  });

  it('tells the SDK how long it may wait, on EVERY call', () => {
    // With no `timeout` the SDK works one out from max_tokens and, above
    // about 21,333, refuses to send at all: "Streaming is required for
    // operations that may take longer than 10 minutes". The section calls
    // always passed one; the two summary calls passed no options whatever, so
    // raising MAX_TOKENS to stop replies being truncated made them
    // unsendable. Every parse() call must carry its own deadline.
    const calls = run.match(/client\.beta\.messages\.parse\(/g) ?? [];
    expect(calls.length).toBe(3);
    expect(run).toContain('const summaryCallOptions = ()');
    expect((run.match(/summaryCallOptions\(\)\)/g) ?? []).length).toBe(2);
    // And the budget must stay above the line that made this bite, or the
    // truncation comes back.
    const maxTokens = Number(run.match(/const MAX_TOKENS = ([\d_]+);/)![1].replace(/_/g, ''));
    expect(maxTokens).toBeGreaterThan(21_333);
  });

  it('leaves the two summary passes for the next slice if time is short', () => {
    // They read every analysed section, cannot be split, and are the most
    // expensive calls in the run. Starting one with thirty seconds left
    // spends the money and loses the answer. By then every section is banked,
    // so handing back costs a round trip and nothing else.
    const summaryMin = Number(run.match(/const SUMMARY_MIN_MS = ([\d_]+);/)![1].replace(/_/g, ''));
    const minCall = Number(run.match(/const MIN_CALL_MS = ([\d_]+);/)![1].replace(/_/g, ''));
    expect(summaryMin).toBeGreaterThan(minCall);
    expect(run).toContain('summaryDeadline - Date.now() < SUMMARY_MIN_MS');
    // Handed back as still-running work, or the page stops instead of
    // finishing the job.
    expect(run).toMatch(/SUMMARY_MIN_MS\)[\s\S]{0,700}done: false/);
  });

  it('does not fail the whole run because a summary pass was slow', () => {
    // Every section is banked by then. Marking the run failed over one slow
    // call reported "Could not reach the Anthropic API" across eighty
    // sections that were sitting there, finished and paid for.
    expect(run).toContain('const handBackSummary');
    expect((run.match(/handBackSummary\(err/g) ?? []).length).toBe(2);
    expect(run).toContain("'cross-section check'");
    expect(run).toContain("'synthesis'");
  });

  it('stops retrying a summary pass that does not fit, instead of paying again', () => {
    // Unlike a section, these two cannot be divided: a pass that will not fit
    // in one slice will not fit in the next either, and every abandoned
    // attempt is billed for whatever it generated. Twenty tries would spend
    // the round's whole allowance proving the same thing.
    const tries = Number(run.match(/const MAX_SUMMARY_ATTEMPTS = (\d+);/)![1]);
    expect(tries).toBeGreaterThanOrEqual(2);
    expect(tries).toBeLessThanOrEqual(3);
    expect(run).toContain('attempt >= MAX_SUMMARY_ATTEMPTS');
    // The count has to survive the slice that made it, or it never reaches 2.
    expect(run).toContain('summaryAttempts: attempt');
    expect(run).toContain('bankedOutput?.summaryAttempts');
  });

  it('spends its thinking where the judgement is, not on arranging facts', () => {
    // Section calls read clinicians' prose and must stay at high effort. By
    // the time the two summary passes run, those readings are validated
    // facts. High effort there bought thinking the slice had no time for.
    expect((run.match(/effort: 'high'/g) ?? []).length).toBe(1);
    expect((run.match(/effort: 'medium'/g) ?? []).length).toBe(2);
  });

  it('sends the synthesis only what it reads', () => {
    // It was given the whole of every section analysis: the full current and
    // proposed policy text of every amendment, and a 36-character UUID for
    // every response behind every theme, concern and proposal. Over eighty
    // sections that is most of the input, and the synthesis writes prose --
    // it never quotes an amendment. The pass ran past its deadline twice on
    // 29 Nov 2026 and the round paid for both.
    expect(run).toContain('const forSynthesis');
    expect(run).toContain('JSON.stringify(sections.map(forSynthesis))');
    // Pretty-printing an input nobody reads is thousands of tokens of spaces.
    expect(run).not.toContain('JSON.stringify(sections, null, 1)');
    // The rationale stays: it is why a section is contested, and without it
    // the summary loses its substance rather than its weight.
    expect(run).toMatch(/forSynthesis[\s\S]{0,1400}rationale: c\.rationale/);
    // The wording of amendments belongs to the decision screen, which reads
    // it from the database.
    expect(run).not.toMatch(/forSynthesis[\s\S]{0,1400}proposed_text/);
  });

  it('gives the summary passes the rest of the FUNCTION, not of the slice', () => {
    // The soft deadline is sized to let per-section calls land. By the time
    // these two run there are none, and nothing follows them but small
    // writes, so stopping them at the soft deadline threw away a minute the
    // function still had.
    const summaryMs = Number(run.match(/const SUMMARY_DEADLINE_MS = ([\d_]+);/)![1].replace(/_/g, ''));
    const softMs = Number(run.match(/const SOFT_DEADLINE_MS = ([\d_]+);/)![1].replace(/_/g, ''));
    const hardMs = Number(route.match(/maxDuration = (\d+)/)![1]) * 1000;
    expect(summaryMs).toBeGreaterThan(softMs);
    // Still inside the function, with room to write the result down.
    expect(summaryMs).toBeLessThan(hardMs - 20_000);
    expect(run).toContain('summaryDeadline - Date.now()');
  });

  it('gives back the two tries when the approach itself changes', () => {
    // "It failed twice" is only a reason to stop while the thing being tried
    // is the same thing. Otherwise a fix ships and the run refuses it on the
    // strength of what the OLD approach did.
    expect(run).toContain('const SUMMARY_PLAN');
    expect(run).toContain('bankedOutput?.summaryPlan === SUMMARY_PLAN');
    expect(run).toContain('summaryPlan: SUMMARY_PLAN');
  });

  it('asks the model only for the parts that need judgement', () => {
    // Three of the synthesis's seven fields are not opinions. Every critical
    // concern is already recorded, validated and attributed on its section.
    // Every unit's barriers are the words that unit typed. Every recommended
    // value is already on its decision item. Asking for them again cost a
    // quarter of a million output tokens and did not fit in one request --
    // and offered the model a second chance to restate a safety concern.
    expect(run).toContain('zodOutputFormat(synthesisCoreSchema)');
    expect(run).not.toContain('zodOutputFormat(synthesisSchema)');
  });

  it('assembles the concerns, barriers and values from the RECORD', () => {
    // The module's rule is that the record wins over the model. For these
    // three it is no longer an instruction in a prompt; it is the shape of
    // the call, and the model cannot reach them.
    expect(run).toContain('const synthesis: Synthesis = {');
    expect(run).toContain('s.critical_concerns.map');
    expect(run).toContain('recommended_decision_values: sections.flatMap');
    expect(run).toContain('unit_barriers: general');
    // A lone safety objection must arrive in the words the validator checked.
    expect(run).toMatch(/critical_concerns:[\s\S]{0,200}summary: c\.summary/);
  });

  it('counts attempts against the approach that was actually tried', () => {
    // The synthesis gave up twice at plan 2. Plan 3 is a different pass, so
    // the run must be willing to try it rather than refuse on the old
    // verdict -- which is the whole reason the plan number exists.
    const plan = Number(run.match(/const SUMMARY_PLAN = (\d+);/)![1]);
    expect(plan).toBeGreaterThanOrEqual(3);
  });

  it('bounds the ROUND, not just each run of it', () => {
    // The per-run ceiling cannot see the round. A refused run is not
    // resumable, so each press after a refusal opens a new run with a fresh
    // ceiling -- four runs in an evening was four ceilings and about $10.65,
    // every one of them individually within its limit.
    const roundCap = Number(run.match(/const DEFAULT_ROUND_MAX_CENTS = (\d+);/)![1]);
    // Raised from 1500 to 1800 on 29 Nov 2026, by the Chairman, with the
    // round at $13.97 and only the summary passes left: a limit that stops a
    // call halfway spends the money without buying the answer.
    expect(roundCap).toBe(1800);
    const perRun = Number(run.match(/const DEFAULT_MAX_CENTS = (\d+);/)![1]);
    // A round that cannot afford one run of itself would refuse everything.
    expect(roundCap).toBeGreaterThan(perRun);
    expect(run).toContain('POLICY_ANALYSIS_ROUND_MAX_CENTS');
  });

  it('counts the OTHER runs of the round, and not this one twice', () => {
    // This run's own carried spend is already in spend(); adding its stored
    // costCents again would refuse a round at half its real limit.
    expect(run).toContain('id: { not: run.id }');
    expect(run).toContain('_sum: { costCents: true }');
    expect(run).toContain('const roundSpend = () => roundSpentBefore + spend();');
  });

  it('refuses a round over its limit BEFORE sending, and again while spending', () => {
    // Before, because a ceiling hit after the money has gone is not a
    // ceiling. And again as it charges, because the estimate is an estimate.
    expect(run).toContain('roundSpentBefore + estimate > roundCeiling');
    expect(run).toContain('roundSpend() > roundCeiling');
    // Refusing must not cost the sections already banked. FAILED_API is
    // resumable, so a raised limit carries straight on.
    expect(run).toContain('analysed so far is saved');
  });

  it('shows the round limit beside the round total', () => {
    // A total with no limit next to it tells the Chairman nothing about when
    // the next press will be refused.
    expect(route).toContain('ceilingCents: roundMaxCents()');
    expect(page).toContain('spend.ceilingCents');
    expect(page).toContain('of the');
  });

  it('stamps each run in WAT, never off the device clock', () => {
    // Two handsets in the same theatre must not date the same run differently.
    expect(page).toContain('watClock');
    expect(page).not.toContain('toLocaleDateString');
    expect(page).not.toContain('toLocaleTimeString');
  });

  it('carries the spend forward, so the ceiling bounds the whole analysis', () => {
    // Otherwise a run resumed five times could spend five times the cap with
    // no single slice noticing.
    expect(run).toContain('inputTokens: run.inputTokens ?? 0');
    expect(run).toContain('spend() + centsFor(');
  });

  it('stops starting calls past the deadline rather than after', () => {
    // A call started past the deadline gets killed mid-flight and billed anyway.
    expect(run).toContain('if (Date.now() > deadline) return undefined;');
  });

  it('lets the caller come back, but refuses two slices at once', () => {
    // Refusing a RUNNING run outright would block the very mechanism that
    // makes progress; allowing concurrency would double the bill.
    expect(route).toContain('updatedAt: { gt: new Date(Date.now() - 20_000) }');
    expect(route).toContain('status: 409');
  });

  it('bounds the client loop, because an endless one spends real money', () => {
    expect(page).toContain('MAX_SLICES');
    expect(page).toMatch(/slice < MAX_SLICES/);
  });
});
