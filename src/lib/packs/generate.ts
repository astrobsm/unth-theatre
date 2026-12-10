// ============================================================
// Building a case's draft packs
// ------------------------------------------------------------
// Base theatre pack + approach + family + sutures + magnitude, composed into
// two lists the surgeon edits and submits. Deterministic: the same case
// produces the same draft every time, and every line can be traced to the
// block that put it there.
//
// WHAT THIS IS AND IS NOT. It is a stores list and a starting point. It is not
// a prescription, not a protocol, and not a substitute for the surgeon deciding
// what this patient needs. Three things follow from that, and they are enforced
// here rather than left to the screen:
//
//   The antibiotic is offered as the guideline's options with the choice left
//   open. Nothing picks an agent silently.
//
//   No dose is ever put on a child's pack. Paediatric prophylaxis is weight-
//   based, and an adult dose printed on a pack for a four-year-old is exactly
//   the kind of error a system should make impossible rather than convenient.
//
//   A pack is a DRAFT until a person submits it. Nothing here reaches a
//   pharmacy or a pack provider on its own.
// ============================================================

import { resolveBasePack, toPackMagnitude, type SurgeryMagnitude } from '@/lib/baseConsumablePack';
import {
  APPROACH_ITEMS, FAMILY_ITEMS, FAMILY_LABEL, THEATRE_PHARMACY,
  approachOf, familyOf, prophylaxisFor, suturesFor,
  type Approach, type ProcedureFamily, type StandardItem,
} from '@/lib/packs/standards';

export interface DraftItem {
  name: string;
  quantity: number;
  unit: string;
  category?: string | null;
  size?: string | null;
  /** For pharmacy lines. */
  dosage?: string | null;
  route?: string | null;
  drugType?: string | null;
  /** Which block put it here, so a reviewer can see why. */
  source: string;
  note?: string | null;
  /**
   * True where the line is a choice the surgeon must make, not a quantity to
   * pick. The screen shows these differently and the pack cannot be submitted
   * with one unresolved.
   */
  needsChoice?: boolean;
  /** The options, where it is a choice. */
  options?: string[];
}

export interface GeneratedPacks {
  consumables: DraftItem[];
  pharmacy: DraftItem[];
  family: ProcedureFamily;
  familyLabel: string;
  approach: Approach;
  magnitude: SurgeryMagnitude;
  /** What it was built from, for the reviewer and the audit trail. */
  basis: string[];
  /** Things the person submitting must look at. Never silently resolved. */
  warnings: string[];
}

const qtyFor = (item: StandardItem, m: SurgeryMagnitude): number =>
  item.qty[m === 'MINOR' ? 0 : m === 'INTERMEDIATE' ? 1 : 2];

const toDraft = (item: StandardItem, m: SurgeryMagnitude, source: string): DraftItem | null => {
  const quantity = qtyFor(item, m);
  // A zero at this magnitude means the item does not belong on this pack. It is
  // dropped rather than listed as "0 ×", which reads as an omission somebody
  // should correct.
  if (quantity <= 0) return null;
  return {
    name: item.name,
    quantity,
    unit: item.unit,
    category: item.category,
    size: item.size ?? null,
    source,
    note: item.note ?? null,
  };
};

/** Is this a child, for dosing purposes? */
function isPaediatric(age?: number | null, ageUnit?: string | null): boolean {
  if (age === null || age === undefined) return false;
  const unit = (ageUnit ?? 'YEARS').toUpperCase();
  if (unit.startsWith('YEAR')) return age < 16;
  // Months, weeks, days — all children.
  return true;
}

/**
 * A young child (0–5 years), for the paediatric maintenance-fluid rule.
 *
 * Narrower than isPaediatric: a five-year-old is included (0–5 inclusive), a
 * six-year-old is not. Any age given in months, weeks or days is a young child.
 */
function isYoungChild(age?: number | null, ageUnit?: string | null): boolean {
  if (age === null || age === undefined) return false;
  const unit = (ageUnit ?? 'YEARS').toUpperCase();
  if (unit.startsWith('YEAR')) return age < 6;
  return true;
}

export interface GenerateInput {
  procedureName: string;
  subspecialty?: string | null;
  magnitude?: string | null;
  surgeryType?: string | null;
  /** Additional procedures in the same operation, newline-separated. */
  additionalProcedures?: string | null;
  patientAge?: number | null;
  patientAgeUnit?: string | null;
  /** A documented beta-lactam allergy changes which options are offered. */
  betaLactamAllergy?: boolean;
}

/**
 * The draft packs for a case.
 *
 * Additional procedures contribute their own family items and sutures, merged
 * by taking the HIGHER quantity rather than the sum — a tumour resection with a
 * skin graft is one trip to theatre and one set of drapes, not two.
 */
export function generatePacks(input: GenerateInput): GeneratedPacks {
  // Via toPackMagnitude, which maps SUPER_MAJOR up to MAJOR. The old
  // fallback to INTERMEDIATE quietly under-packed the biggest cases.
  const magnitude: SurgeryMagnitude = toPackMagnitude(input.magnitude);

  const family = familyOf(input.procedureName, input.subspecialty);
  const approach = approachOf(input.procedureName, family);
  const basis: string[] = [];
  const warnings: string[] = [];

  // ── Consumables ──
  const consumables: DraftItem[] = [];

  resolveBasePack(magnitude).forEach((b) => {
    consumables.push({
      name: b.name,
      quantity: b.quantity,
      unit: b.unit,
      category: b.category,
      size: b.size ?? null,
      source: 'Mandatory base theatre pack',
    });
  });
  basis.push('Mandatory base theatre pack (WHO essential surgical care supply lists), scaled to magnitude');

  (APPROACH_ITEMS[approach] ?? []).forEach((i) => {
    const d = toDraft(i, magnitude, `${approach.toLowerCase()} approach`);
    if (d) consumables.push(d);
  });
  basis.push(`${approach.charAt(0) + approach.slice(1).toLowerCase()} approach items`);

  // Every family in the case, principal first.
  const families = new Set<ProcedureFamily>([family]);
  (input.additionalProcedures ?? '')
    .split('\n').map((s) => s.trim()).filter(Boolean)
    .forEach((extra) => families.add(familyOf(extra, input.subspecialty)));

  families.forEach((f) => {
    (FAMILY_ITEMS[f] ?? []).forEach((i) => {
      const d = toDraft(i, magnitude, `${FAMILY_LABEL[f]} standard`);
      if (d) consumables.push(d);
    });
    suturesFor(f, magnitude).forEach(({ line, quantity }) => {
      consumables.push({
        name: `${line.brand} ${line.gauge}`,
        quantity,
        // Counted in pieces, not packets. A suture is opened and used one at a
        // time, and the quantity here is the number of sutures the case needs —
        // so "3" must mean three sutures, not three packets of them. 'piece' is
        // the word the rest of the pack uses (syringes, cannulas, and every
        // ophthalmology suture already), so all sutures now read the same way.
        unit: 'piece',
        category: 'SUTURES',
        size: line.gauge,
        source: `${FAMILY_LABEL[f]} suture set`,
        // Ethicon by hospital standard. Naming the product rather than "suture
        // 2/0" is what stops the theatre being sent something else.
        note: `${line.material}${line.needle ? `, ${line.needle} needle` : ''} — ${line.use}`,
      });
    });
  });
  basis.push(`Procedure family: ${Array.from(families).map((f) => FAMILY_LABEL[f]).join(', ')}`);
  basis.push('Sutures: Ethicon wound closure range (hospital standard)');

  if (families.size > 1) {
    warnings.push(
      `This case has ${families.size} procedure families. Quantities are merged by taking the higher, not by adding — check the totals are right for one trip to theatre.`,
    );
  }

  // ── Pharmacy ──
  const pharmacy: DraftItem[] = [];

  THEATRE_PHARMACY.forEach((i) => {
    const d = toDraft(i, magnitude, 'Theatre drugs');
    if (d) pharmacy.push({ ...d, drugType: i.category, dosage: i.size ?? null });
  });

  // The hospital default is Rocephin 1 g for every case — including the clean
  // families the guideline leaves without routine prophylaxis. prophylaxisFor
  // withholds it only for a recorded beta-lactam allergy, and keeps metronidazole
  // alongside it where bowel surgery needs anaerobic cover.
  const resolved = prophylaxisFor(family, { betaLactamAllergy: input.betaLactamAllergy });
  const paediatric = isPaediatric(input.patientAge, input.patientAgeUnit);

  if (resolved.betaLactamAlternative) {
    warnings.push('A beta-lactam allergy is recorded, so the Rocephin (ceftriaxone) default is withheld and the non-beta-lactam alternative is offered. Confirm the allergy and the choice.');
  }

  resolved.options.forEach((opt) => {
    pharmacy.push({
      name: opt.agent,
      quantity: 1,
      unit: 'dose',
      category: 'ANTIBIOTIC',
      drugType: 'ANTIBIOTIC',
      // The dose is omitted entirely for a child rather than guessed.
      dosage: paediatric ? null : opt.adultDose,
      route: opt.route,
      source: 'Surgical antimicrobial prophylaxis',
      note: paediatric
        ? 'Paediatric dose — the prescriber calculates it by weight. No adult dose has been filled in.'
        : (opt.note ?? 'Standard adult prophylactic dose. Confirm weight, renal function and allergy.'),
      needsChoice: true,
      options: [],
    });
  });

  basis.push(resolved.basis);

  if (resolved.routineNotIndicated && !resolved.betaLactamAlternative) {
    // Said, not omitted. The guideline would add nothing here; the hospital
    // default does. Say both, so the line is a decision the surgeon can undo
    // rather than something that crept on silently.
    warnings.push(
      `The guideline does not recommend routine antibiotic prophylaxis for ${FAMILY_LABEL[family].toLowerCase()} procedures. `
      + 'The hospital default (Rocephin 1 g) has still been added per theatre policy — remove it if this patient does not need one, and say why.',
    );
  }

  if (!resolved.betaLactamAlternative) {
    // Said every time an antibiotic is proposed. Allergy is recorded on the
    // pre-operative assessment rather than against the patient, so this
    // cannot check it — and silence would be read as "no allergy", which is
    // the dangerous direction to be wrong in.
    warnings.push('Confirm the patient has no penicillin or cephalosporin allergy before this is given. The pack cannot check it.');
  }

  if (paediatric) {
    warnings.push(
      'This is a child. No antibiotic dose has been filled in — paediatric prophylaxis is weight-based and the prescriber must calculate it.',
    );
  }

  // ── Paediatric maintenance fluids (0–5 years) ──
  // A small child on the list needs maintenance fluid drawn up with the pack and
  // a Soluset (volumetric burette) to deliver it safely. The product is the
  // standard paediatric maintenance fluid — 4.3% dextrose in 0.18% (1/5 normal)
  // saline. Volume and rate are weight-based and the anaesthetist sets them, so
  // the five 500 ml bags are provided as stock, not as a prescription.
  if (isYoungChild(input.patientAge, input.patientAgeUnit)) {
    pharmacy.push({
      name: 'Dextrose 4.3% in 0.18% saline (1/5 normal saline)',
      quantity: 5,
      unit: 'bag',
      category: 'IV_FLUID',
      drugType: 'IV_FLUID',
      dosage: '500 ml',
      route: 'IV',
      source: 'Paediatric maintenance fluids (0–5 years)',
      note: 'Standard paediatric maintenance fluid. The running rate is weight-based (Holliday–Segar) — the anaesthetist sets it.',
      needsChoice: false,
    });
    consumables.push({
      name: 'Soluset (volumetric burette giving set)',
      quantity: 1,
      unit: 'piece',
      category: 'CATHETERS_TUBING',
      source: 'Paediatric maintenance fluids (0–5 years)',
      note: 'Controlled-volume fluid delivery for a small child.',
    });
    warnings.push(
      'Child aged 0–5: five 500 ml bags of dextrose-saline and one Soluset have been added for maintenance fluids. '
      + 'The fluid is 4.3% dextrose in 0.18% (1/5) saline — confirm this is what is meant by "4.5 dextrose in one-fifth saline". '
      + 'Volume and rate are weight-based; the anaesthetist sets them.',
    );
    basis.push('Paediatric (0–5 years) maintenance fluids: 4.3% dextrose in 0.18% saline, 5 × 500 ml, with a Soluset burette.');
  }

  if ((input.surgeryType ?? '').toUpperCase() === 'EMERGENCY') {
    warnings.push('Emergency case: the pack is drafted from the standard for this procedure. Check it against what is actually available before the patient is sent for.');
  }

  warnings.push('This is a draft. Nothing reaches the pharmacy or the pack provider until you submit it.');

  return {
    consumables: mergeByName(consumables),
    pharmacy,
    family,
    familyLabel: FAMILY_LABEL[family],
    approach,
    magnitude,
    basis,
    warnings,
  };
}

/**
 * One line per item, taking the HIGHER quantity where blocks overlap.
 *
 * Not the sum. Two procedures in one operation share the drapes, the gowns and
 * the suction; adding them sends the theatre twice what it needs and the
 * surplus is never returned. The same rule the existing pack merge uses.
 */
function mergeByName(items: DraftItem[]): DraftItem[] {
  const out = new Map<string, DraftItem>();
  items.forEach((i) => {
    const key = `${i.name}|${i.size ?? ''}`.toUpperCase();
    const seen = out.get(key);
    if (!seen) {
      out.set(key, { ...i });
      return;
    }
    if (i.quantity > seen.quantity) {
      seen.quantity = i.quantity;
      seen.source = i.source;
    }
  });
  return Array.from(out.values());
}
