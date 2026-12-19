import type {
  BareSetMapping,
  ImportedProperty,
  RowReport,
} from "@platforma-open/milaboratories.import-vdj.model";
import {
  collisionCheckKey,
  propertyCollisions,
  rowReportKey,
} from "@platforma-open/milaboratories.import-vdj.model";
import { formatOptions } from "./constants";

/**
 * How many sample names the empty-samples banner lists before summarising the rest, so a large
 * dataset cannot flood it.
 */
const EMPTY_SAMPLES_SHOWN = 5;

/**
 * How many repeated identity values the non-unique-id warning lists. Printed whole rather than
 * trimmed: the id column can hold sequences, and cutting those hides what tells them apart.
 */
const COLLISIONS_SHOWN = 3;

/** Ids named per row-report message before "and N more". */
const COLLAPSED_SHOWN = 3;
const MISSING_SHOWN = 3;

/**
 * `a, b, c and 4 more`. Long lists are truncated rather than scrolled: the values can be
 * sequences or sample names, and a banner that fills the panel hides the controls under it.
 */
function andMore(values: string[], shown: number): string {
  const head = values.slice(0, shown).join(", ");
  const rest = values.length - shown;
  return rest > 0 ? `${head} and ${rest} more` : head;
}

/** The display name for a format id, from the same list the dropdown is built from. */
export function formatLabel(format: string | undefined): string {
  if (!format) return "";
  const key = format.toLowerCase();
  return formatOptions.find((o) => o.value.toLowerCase() === key)?.label ?? format;
}

/**
 * Samples left with no clonotypes once the chosen chains were filtered for. `undefined` when
 * every sample kept something, which is the caller's signal not to raise a banner at all.
 */
export function emptySamplesMessage(
  found:
    | { emptySamples?: string[]; uncoveredSamples?: string[]; uncoveredFeature?: string }
    | undefined,
): string | undefined {
  const empty = found?.emptySamples ?? [];
  const uncovered = found?.uncoveredSamples ?? [];
  const lines = [
    empty.length > 0 &&
      `After receptor chain filtering, no clonotypes found in sample(s) ${andMore(empty, EMPTY_SAMPLES_SHOWN)}`,
    uncovered.length > 0 &&
      `No clonotypes in ${andMore(uncovered, EMPTY_SAMPLES_SHOWN)}: the clones do not cover ${found?.uncoveredFeature ?? "the chosen region"}. Assemble by a narrower region, such as CDR3.`,
  ];
  return lines.filter(Boolean).join("\n") || undefined;
}

/** Clones of the first file the chosen region discards before the run. Empty when none. */
export function featureDropMessage(
  coverage: { rows: number; dropped: number } | undefined,
  feature: string | undefined,
): string {
  if (!coverage?.dropped || !feature) return "";
  return `${coverage.dropped} of ${coverage.rows} clones in the first file do not cover ${feature} and will be discarded.`;
}

/** The dataset does not carry the columns its declared format needs. Empty when it does. */
export function missingColumnsMessage(
  result: { isValid: boolean; missingColumns: string[]; format: string } | undefined,
): string {
  if (!result || result.isValid) return "";
  return (
    `The selected dataset is missing required ${formatLabel(result.format)} columns: ` +
    `${result.missingColumns.join(", ")}. ` +
    `Please verify the format selection or choose a different dataset.`
  );
}

/**
 * A chain slot is mapped to a column whose values use only nucleotide letters. Warned rather than
 * refused: the alphabet test cannot tell a nucleotide column from a protein made of A, C, G and T
 * alone, though no variable domain is. Empty when the column is not one of those.
 */
export function nucleotideColumnMessage(
  column: string | undefined,
  nucleotideColumns: string[] | undefined,
): string {
  if (!column || !(nucleotideColumns ?? []).includes(column)) return "";
  return (
    `"${column}" holds only A, C, G, T, U or N, so it looks like a nucleotide sequence. ` +
    `Chains are numbered as amino-acid sequences: records from this column fail region ` +
    `annotation and are left out of the dataset. Pick an amino-acid column instead.`
  );
}

/**
 * The identity column repeats on rows that are not identical, so two rows would merge into one
 * record. Empty when it does not.
 */
export function identityCollisionMessage(
  found: { key: string; values: string[] } | undefined,
  mapping: BareSetMapping | undefined,
): string {
  // A verdict reached for a different mapping is not this mapping's answer, so it says nothing
  // rather than accusing the column now selected.
  if (found === undefined || found.key !== collisionCheckKey(mapping)) return "";
  const values = found.values;
  if (values.length === 0) return "";
  return (
    `Repeated on rows that are not identical: ${andMore(values, COLLISIONS_SHOWN)}. ` +
    `Two rows sharing an id become one record — pick a different column, or review the file.`
  );
}

/**
 * Two accepted property headers that sanitize to the same column name. Refused rather than
 * disambiguated: a generated suffix would name nothing in the scientist's file.
 */
export function propertyCollisionMessage(properties: ImportedProperty[] | undefined): string {
  const groups = Object.values(propertyCollisions(properties ?? []));
  if (groups.length === 0) return "";
  const pairs = groups.map((headers) => headers.join(" / ")).join("; ");
  return (
    `These headers would become the same column: ${pairs}. ` +
    `Rename one in the file — importing both is not possible, and dropping one silently would ` +
    `lose a column you asked for.`
  );
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The report if it is for the current mapping. */
function currentReport(
  report: RowReport | undefined,
  mapping: BareSetMapping | undefined,
): RowReport | undefined {
  return report !== undefined && report.key === rowReportKey(mapping) ? report : undefined;
}

/**
 * Rows missing a sequence on a mapped chain, or missing the id. Empty when none. Names chains
 * only when paired. Rows with no id are counted rather than named, and said to have no id only:
 * whether they have a sequence is not claimed either way.
 */
export function missingSequenceMessage(
  report: RowReport | undefined,
  mapping: BareSetMapping | undefined,
): string {
  const current = currentReport(report, mapping);
  if (current === undefined) return "";
  const n = current.missingSequence + current.missingId;
  if (n === 0) return "";
  const ignored = `${n === 1 ? "This row is" : `These ${n} rows are`} ignored.`;
  const named = andMore(current.missingIds, MISSING_SHOWN);
  const paired = Object.values(mapping?.sequences ?? {}).filter(Boolean).length > 1;
  const chains = paired ? " for at least one chain" : "";
  if (current.missingId === 0) {
    return `Empty sequence${chains}${named ? `: ${named}` : ""}. ${ignored}`;
  }
  const unnamed = plural(current.missingId, "row", "rows") + " without an id";
  return named
    ? `Empty sequence${chains}: ${named} and ${unnamed}. ${ignored}`
    : `${unnamed[0].toUpperCase()}${unnamed.slice(1)}. ${ignored}`;
}

/** Verbatim repeats, collapsed into one record per id. Empty when none. */
export function collapsedRowsMessage(
  report: RowReport | undefined,
  mapping: BareSetMapping | undefined,
): string {
  const current = currentReport(report, mapping);
  if (current === undefined) return "";
  const collapsedRows = current.collapsed.reduce((sum, c) => sum + c.rows - 1, 0);
  if (collapsedRows === 0) return "";
  const named = current.collapsed.map((c) => `${c.id} (${c.rows} rows)`);
  return (
    `Identical rows: ${andMore(named, COLLAPSED_SHOWN)}. ` +
    `Rows sharing an id become one record, so ${plural(collapsedRows, "row is", "rows are")} collapsed.`
  );
}
