/**
 * Who may request extra items mid-procedure (Ana-extra / Surg-extra).
 *
 * The point is the two rights are different and nested. canEditPack is the
 * surgical team's full right — add, withdraw, re-quantify. canRequestPackExtras
 * is wider in WHO (it adds the anaesthetist roles and the anaesthetic
 * technician) and the route restricts it to additions only. So every full
 * editor can also request extras, an anaesthetist can request but not withdraw,
 * and the pack PROVIDER — who spots the gap but does not decide what a case
 * needs — can do neither.
 */
import { describe, expect, it } from 'vitest';

import {
  canEditPack,
  canRequestPackExtras,
  PACK_EDITOR_ROLES,
  EXTRA_REQUEST_ROLES,
} from '../../src/lib/theatreOps/packAmendment';

describe('requesting extra pack items', () => {
  it('lets the surgical team request extras (they already have full edit)', () => {
    for (const role of ['SURGEON', 'CONSULTANT_SURGEON', 'HOUSE_OFFICER', 'REGISTRAR']) {
      expect(canEditPack(role)).toBe(true);
      expect(canRequestPackExtras(role)).toBe(true);
    }
  });

  it('lets anaesthetists and the technician request extras but NOT fully edit', () => {
    for (const role of ['ANAESTHETIST', 'CONSULTANT_ANAESTHETIST', 'ANAESTHETIC_TECHNICIAN']) {
      expect(canRequestPackExtras(role)).toBe(true);
      expect(canEditPack(role)).toBe(false);
    }
  });

  it('bars the consumable pack provider from both — spotting a gap is not deciding', () => {
    expect(canRequestPackExtras('CONSUMABLE_PACK_PROVIDER')).toBe(false);
    expect(canEditPack('CONSUMABLE_PACK_PROVIDER')).toBe(false);
  });

  it('bars an unrelated role and handles null/undefined', () => {
    expect(canRequestPackExtras('PORTER')).toBe(false);
    expect(canRequestPackExtras(null)).toBe(false);
    expect(canRequestPackExtras(undefined)).toBe(false);
  });

  it('is a strict superset of the full-editor roles', () => {
    for (const role of PACK_EDITOR_ROLES) {
      expect(EXTRA_REQUEST_ROLES).toContain(role);
    }
    expect(EXTRA_REQUEST_ROLES.length).toBeGreaterThan(PACK_EDITOR_ROLES.length);
  });
});
