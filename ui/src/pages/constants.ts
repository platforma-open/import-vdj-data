import type {
  AssemblingFeature,
  ChainSelection,
  CountType,
  ImportFormat,
  Modality,
} from "@platforma-open/milaboratories.import-vdj.model";
import type { ListOptionBase } from "@platforma-sdk/ui-vue";

/** What the dataset holds. */
export const modalityOptions: ListOptionBase<Modality>[] = [
  { label: "Clonotypes", value: "vdj" },
  { label: "Peptides", value: "peptide" },
];

/** The formats the dataset door can read, by data type. `custom` is the mapping-by-hand path. */
export const formatOptionsByModality: Record<Modality, ListOptionBase<ImportFormat>[]> = {
  vdj: [
    { label: "ImmunoSeq", value: "immunoSeq" },
    { label: "QIAseq Immune Repertoire Analysis", value: "qiagen" },
    { label: "MiXCR bulk", value: "mixcr" },
    { label: "MiXCR single cell", value: "mixcr-sc" },
    { label: "Cell Ranger VDJ", value: "cellranger" },
    { label: "AIRR bulk", value: "airr" },
    { label: "AIRR single cell", value: "airr-sc" },
    { label: "Custom", value: "custom" },
  ],
  peptide: [{ label: "Custom", value: "peptide-custom" }],
};

/**
 * Header names peptide tables use for each mapping field, in order of preference. Matched ignoring
 * case, spaces, "_", "-" and ".", so "peptide_aa" matches "Peptide aa". Peptide Profiling's export
 * comes first. Ambiguous names are left out: "UMI count" holds unique UMIs in some tables and
 * reads carrying a UMI in others.
 */
export const peptideHeaderAliases = {
  aminoAcid: [
    "Peptide aa",
    "Peptide",
    "Amino acid sequence",
    "Amino acid",
    "aa",
    "aaSeq",
    "Peptide sequence",
    "Sequence",
    "seq",
  ],
  nucleotide: ["Peptide nt", "Nucleotide sequence", "Nucleotide", "nt", "nSeq"],
  counts: {
    uniqueMolecules: ["Number of UMIs", "Unique UMIs", "UMI unique", "uniqueMoleculeCount", "UMIs"],
    reads: ["Number of Reads", "Reads", "Read count", "readCount", "Count", "Counts"],
  },
} as const;

/** Every format, for messages that name one. */
export const formatOptions: ListOptionBase<ImportFormat>[] = [
  ...formatOptionsByModality.vdj,
  ...formatOptionsByModality.peptide,
];

/**
 * The gene feature clonotypes are assembled by. Labels and values are the mixcr-clonotyping
 * panel's, so the two read the same.
 *
 * The three sequencing regimes that account for most data lead: CDR3 alone, full length, and
 * the FR2 multiplex. The rest follow by start region 5' to 3', FR4-ending before CDR3-ending.
 */
export const assemblingFeatureOptions: ListOptionBase<AssemblingFeature>[] = [
  { label: "CDR3", value: "CDR3" },
  { label: "VDJRegion", value: "VDJRegion" },
  { label: "FR2 - FR4", value: "FR2_TO_FR4" },
  { label: "FR1 - CDR3", value: "{FR1Begin:CDR3End}" },
  { label: "CDR1 - FR4", value: "CDR1_TO_FR4" },
  { label: "CDR1 - CDR3", value: "{CDR1Begin:CDR3End}" },
  { label: "FR2 - CDR3", value: "{FR2Begin:CDR3End}" },
  { label: "CDR2 - FR4", value: "CDR2_TO_FR4" },
  { label: "CDR2 - CDR3", value: "{CDR2Begin:CDR3End}" },
  { label: "FR3 - FR4", value: "FR3_TO_FR4" },
  { label: "FR3 - CDR3", value: "{FR3Begin:CDR3End}" },
  { label: "CDR3 - FR4", value: "CDR3_TO_FR4" },
];

/** Chains to import from the selected dataset. Values are the `pl7.app/vdj/chain` vocabulary. */
export const chainsOptions: ListOptionBase<ChainSelection>[] = [
  { label: "IG Heavy", value: "IGHeavy" },
  { label: "IG Light", value: "IGLight" },
  { label: "TCR-α", value: "TCRAlpha" },
  { label: "TCR-β", value: "TCRBeta" },
  { label: "TCR-δ", value: "TCRDelta" },
  { label: "TCR-ɣ", value: "TCRGamma" },
];

/** Receptors offered on the direct-file door, where the scientist declares what they are importing. */
export const receptorOptions: ListOptionBase<ChainSelection>[] = [
  { value: "IG", label: "IG" },
  { value: "TCRAB", label: "TCR-αβ" },
  { value: "TCRGD", label: "TCR-ɣδ" },
];

export const countTypeOptions: ListOptionBase<CountType>[] = [
  { label: "Reads", value: "read" },
  { label: "UMIs", value: "umi" },
];

/**
 * Sentinel for the "load from file" entry in the dataset dropdown. `PlDropdownRef` cannot express
 * it — its values are `PlRef`s — so the source picker is a plain dropdown that maps back.
 */
export const LOAD_FROM_FILE = "__load_from_file__";

/** A column the custom mapping can name. */
type MappableColumn = { key: string; label: string; required?: boolean };

/** Always asked for on the custom format, whichever chains are picked. One CDR3 is enough. */
export const requiredCanonicalBase: MappableColumn[] = [
  { key: "cdr3-aa", label: "CDR3 aa (or nt)" },
  { key: "cdr3-nt", label: "CDR3 nt (or aa)" },
  { key: "v-gene", label: "V gene", required: true },
  { key: "j-gene", label: "J gene", required: true },
];

/**
 * Header names other tools write for each mappable column, matched without regard to case. Only
 * names that mean one thing everywhere: AIRR's `cdr3` is nucleotides and Cell Ranger's amino
 * acids, so neither is here. The C gene is left to the scientist: mapping it adds it to the
 * clonotype key, and the productive flag is not what the import filters on.
 */
export const headerAliases: Record<string, string[]> = {
  "cdr3-aa": [
    "aaSeqCDR3",
    "junction_aa",
    "cdr3_aa",
    "amino_acid",
    "aminoAcid",
    "CDR3 amino acid seq",
  ],
  "cdr3-nt": ["nSeqCDR3", "junction", "cdr3_nt", "CDR3 nucleotide seq"],
  "v-gene": ["bestVGene", "v_call", "v_gene", "vGeneName", "V-region"],
  "d-gene": ["bestDGene", "d_call", "d_gene", "dGeneName"],
  "j-gene": ["bestJGene", "j_call", "j_gene", "jGeneName", "J-region"],
  "read-count": ["readCount", "reads", "read_count", "consensus_count", "seq_reads"],
  "umi-count": ["uniqueMoleculeCount", "umis", "umi_count", "duplicate_count", "templates"],
  isotype: ["isotype"],
  "fr1-nt": ["nSeqFR1", "fwr1_nt"],
  "cdr1-nt": ["nSeqCDR1", "cdr1_nt"],
  "fr2-nt": ["nSeqFR2", "fwr2_nt"],
  "cdr2-nt": ["nSeqCDR2", "cdr2_nt"],
  "fr3-nt": ["nSeqFR3", "fwr3_nt"],
  "fr4-nt": ["nSeqFR4", "fwr4_nt"],
  "fr1-aa": ["aaSeqFR1", "fwr1_aa"],
  "cdr1-aa": ["aaSeqCDR1", "cdr1_aa"],
  "fr2-aa": ["aaSeqFR2", "fwr2_aa"],
  "cdr2-aa": ["aaSeqCDR2", "cdr2_aa"],
  "fr3-aa": ["aaSeqFR3", "fwr3_aa"],
  "fr4-aa": ["aaSeqFR4", "fwr4_aa"],
};

export const optionalSequence: MappableColumn[] = [
  { key: "fr1-aa", label: "FR1 aa" },
  { key: "fr2-aa", label: "FR2 aa" },
  { key: "fr3-aa", label: "FR3 aa" },
  { key: "fr4-aa", label: "FR4 aa" },
  { key: "cdr1-aa", label: "CDR1 aa" },
  { key: "cdr2-aa", label: "CDR2 aa" },
  { key: "vdj-aa", label: "Full VDJ region aa" },
  { key: "fr1-nt", label: "FR1 nt" },
  { key: "fr2-nt", label: "FR2 nt" },
  { key: "fr3-nt", label: "FR3 nt" },
  { key: "fr4-nt", label: "FR4 nt" },
  { key: "cdr1-nt", label: "CDR1 nt" },
  { key: "cdr2-nt", label: "CDR2 nt" },
  { key: "vdj-nt", label: "Full VDJ region nt" },
];

export const optionalCanonical: MappableColumn[] = [
  { key: "top-chains", label: "Top chains" },
  { key: "v-allele", label: "V allele" },
  { key: "j-allele", label: "J allele" },
  { key: "d-gene", label: "D gene" },
  { key: "d-allele", label: "D allele" },
  { key: "c-gene", label: "C gene" },
  { key: "c-allele", label: "C allele" },
  { key: "is-productive", label: "Productive" },
  // CDR3 lengths are calculated by the workflow, so they are not offered here.
  { key: "isotype", label: "Isotype" },
  { key: "n-length-vj-junction", label: "VJ junction length (nt)" },
  { key: "n-length-vd-junction", label: "VD junction length (nt)" },
  { key: "n-length-dj-junction", label: "DJ junction length (nt)" },
  { key: "n-length-total-added", label: "Total added nt" },
];

export const optionalMutations: MappableColumn[] = [
  { key: "aa-mutations-count-v", label: "AA mutations count (V)" },
  { key: "aa-mutations-rate-v", label: "AA mutations rate (V)" },
  { key: "nt-mutations-count-v", label: "NT mutations count (V)" },
  { key: "nt-mutations-rate-v", label: "NT mutations rate (V)" },
  { key: "aa-mutations-count-j", label: "AA mutations count (J)" },
  { key: "aa-mutations-rate-j", label: "AA mutations rate (J)" },
  { key: "nt-mutations-count-j", label: "NT mutations count (J)" },
  { key: "nt-mutations-rate-j", label: "NT mutations rate (J)" },
];
