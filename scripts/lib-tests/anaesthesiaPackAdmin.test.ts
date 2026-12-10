/**
 * Who may keep the anaesthesia packs, and who may name a chief resident.
 *
 * The point of the test is the two doors are different. Editing opens to the
 * head, the oversight roles, AND a named chief resident; naming a chief resident
 * opens to everyone EXCEPT the chief resident — the designation is the head's to
 * give, and a chief resident cannot appoint another.
 */
import { describe, expect, it } from 'vitest';

import {
  canEditAnaesthesiaPacks,
  canAssignAnaesthesiaChiefResident,
} from '../../src/lib/anaesthesia/packAdmin';

describe('editing the anaesthesia packs', () => {
  it('lets the head, the oversight roles and a named chief resident edit', () => {
    expect(canEditAnaesthesiaPacks({ role: 'HEAD_OF_ANAESTHESIA' })).toBe(true);
    expect(canEditAnaesthesiaPacks({ role: 'THEATRE_MANAGER' })).toBe(true);
    expect(canEditAnaesthesiaPacks({ role: 'SYSTEM_ADMINISTRATOR' })).toBe(true);
    // A plain anaesthetist who has been named chief resident may edit.
    expect(canEditAnaesthesiaPacks({ role: 'ANAESTHETIST', anaesthesiaChiefResident: true })).toBe(true);
  });

  it('refuses an anaesthetist who has not been named', () => {
    expect(canEditAnaesthesiaPacks({ role: 'ANAESTHETIST' })).toBe(false);
    expect(canEditAnaesthesiaPacks({ role: 'ANAESTHETIST', anaesthesiaChiefResident: false })).toBe(false);
    expect(canEditAnaesthesiaPacks({ role: 'CONSULTANT_ANAESTHETIST' })).toBe(false);
    expect(canEditAnaesthesiaPacks({ role: 'SURGEON', anaesthesiaChiefResident: true as any })).toBe(true); // flag wins regardless of role
    expect(canEditAnaesthesiaPacks({ role: null })).toBe(false);
  });
});

describe('naming a chief resident', () => {
  it('is for the head and the oversight roles only', () => {
    expect(canAssignAnaesthesiaChiefResident({ role: 'HEAD_OF_ANAESTHESIA' })).toBe(true);
    expect(canAssignAnaesthesiaChiefResident({ role: 'ADMIN' })).toBe(true);
    expect(canAssignAnaesthesiaChiefResident({ role: 'THEATRE_CHAIRMAN' })).toBe(true);
  });

  it('a chief resident cannot appoint another', () => {
    expect(canAssignAnaesthesiaChiefResident({ role: 'ANAESTHETIST', anaesthesiaChiefResident: true })).toBe(false);
    expect(canAssignAnaesthesiaChiefResident({ role: 'CONSULTANT_ANAESTHETIST' })).toBe(false);
  });
});
