---
'@platforma-open/milaboratories.import-vdj.workflow': minor
'@platforma-open/milaboratories.import-vdj.model': minor
'@platforma-open/milaboratories.import-vdj': minor
'@platforma-open/milaboratories.import-vdj.region-annotation': minor
'@platforma-open/milaboratories.import-vdj.column-profile': minor
---

Import rework across input types.

AIRR:
- `Discarded: Not Covering` names the assembling feature the way the settings panel does (`FR1 - CDR3`), not as `{FR1Begin:CDR3End}`.
- Non-productive rearrangements are discarded, as in every other format; AIRR alone imported them. The `productive` column decides; where it is empty or absent, a missing `junction_aa` or one with a stop codon or frameshift does.

Cell Ranger VDJ:
- Files from Cell Ranger before 6.0 import. They write `productive` as `True`/`False`, which was read as not productive, so every row was dropped.
- `None`, which Cell Ranger before 6.0 writes for a missing value, is read as empty, matched case-insensitively. D and C genes named "None" are gone, and a missing C gene no longer enters the clonotype key as "None".
- Only contigs with `is_cell` and `high_confidence` true are imported. `all_contig_annotations.csv` also lists background barcodes, which previously came in as extra cells and clonotypes.
- New stat column `Discarded: Not a Cell` counts the contigs dropped for either flag.
- The chain is taken from the `chain` column when it names a locus, and from the V gene otherwise (`Multi`, `None` or no `chain` column).
- `productive` and `umis` are required columns. A file without them passed validation and then failed during the run.

MiXCR:
- A region MiXCR did not reach (`region_not_covered`) is no longer read as sequence. Clones missing CDR3 were imported as productive clonotypes with the CDR3 `region_not_covered`; they are now discarded and counted under `Discarded: No CDR3`.
- A region of zero length (MiXCR writes it empty) no longer blanks the whole VDJRegion. Every clone with one used to share one empty key per V and J gene, so distinct clones were merged.
- `Assemble clonotypes by` is offered for MiXCR. Left empty, clones are keyed on the widest of VDJRegion and FR1 - CDR3, discarding the clones that miss it as MiXCR does, unless they are over 1% of the clones with a CDR3; then CDR3, and the field shows which. Exports extended into contigs (presets such as `rna-seq`) write `region_not_covered` where a clone stops short and are keyed on CDR3. The clones a region misses are discarded under `Discarded: Not Covering`; before the run a warning says how many clones it drops, and a sample it empties is named with that cause.
- For MiXCR and AIRR, `Assemble clonotypes by` offers only the regions the file exports, and a saved choice the file lacks is named with the region used instead.
- CDR2 nt is imported; it was left out of the column list.
- MiXCR 3 (`cloneCount`, `nSeqImputedCDR3`) and MiXCR 1/2 (`Clone count`, `N. Seq. CDR3`) exports import, keyed on CDR3. Files with UMI counts and no read counts pass validation.
- Single-cell MiXCR imports report `Number of UMIs` in the statistics table, as bulk ones do.

Every format:
- The primary count type (reads or UMIs) is used only by the custom format. A value left from it no longer changes which count MiXCR or AIRR treat as primary; they use UMIs when the file has them.
- New stat column `Discarded: Not Productive`, so the discards and the imported rows add up to `Rows Read`.
- Single-cell imports get a `Clonotypes` stat column: the paired clonotypes, distinct combinations of a cell's chains.
- Single-cell imports also report `Cells Imported`, the cells with both chains, hidden by default.
- Single-cell stats show 0, not a blank, for a sample with no chains of a selected receptor.
- Single-cell imports count `Discarded: Unpaired Cells`: cells left out of the paired clonotypes because they carry only one of the receptor's two chains. It counts cells, not rows.
- The statistics table shows, in order, `Rows Read`, the clonotype counts and every `Discarded:` column. Bulk imports count clonotypes per chain (`IG Heavy Clonotypes`, ...); single-cell imports show the paired `Clonotypes` and hide the per-chain counts. Read and UMI counts and `Cells Imported` are hidden and can be turned on under Columns. A saved table layout is kept per set of stat columns, so a run with different columns opens with these defaults; existing blocks reset theirs once.
- Single-cell imports (MiXCR single cell, Cell Ranger, AIRR single cell) always take both chains of a selected receptor. A chain left over from a bulk selection (for example IG Light alone) used to be imported without its partner, so no cell was paired and the paired output was empty.
- A bare set loaded from a dataset no longer asks for chains it does not use, and the block title of a single-cell import names both chains it imports.
- Per-chain statistics name their chain (`TCR-β Clonotypes`, `IG Heavy Reads`) and sit in chain order. With several chains selected, the columns all read `Number of Clonotypes` and could not be told apart.

ImmunoSeq:
- A V, D or J gene immunoSEQ could not pick among equally good matches (`unresolved`) keeps its family, e.g. `TCRBV06`. Such rearrangements, 19 to 25 percent of the productive ones in the test sets, matched no chain and were dropped.
- An allele given in the gene column (`TCRBV05-01*01`) is kept as the allele; the gene drops the suffix.
- v2 exports fill `templates` or `reads` and write `null` in the other. The count is taken from whichever is filled; files with templates imported every count as 0. The column is labelled `Number of Templates/Reads`.
- `null`, `NA`, `no data` and `unresolved` are matched case-insensitively. Gene names are matched case-insensitively and stored in upper case, so lowercase files import the same as uppercase ones.
- The chain comes from `locus` when the file has it, and from the genes otherwise.
- Reduced exports (`v_resolved`, `j_resolved`, `templates`) import. A D gene is no longer required, and a file without one imports with the D gene empty, and validation names the columns as the file would.
- The statistics table reports `Rows Read` and the rows discarded for no V gene, no J gene and not productive.

QIAseq:
- QIAseq clonotype tables without `UMIs with analytical threshold` import, counted at the least strict `UMIs with >= N reads` threshold. The length, rank and frequency columns are no longer required. Every such table on GEO was rejected.
- CLC Genomics Workbench `Clonotypes` exports (`Chain`, `V`, `J`, `C`, `Count`) import when comma-separated.
- A CSV whose header names are quoted (as CLC writes them) is matched by its names, in every format; the quotes were read as part of each name, so no column was found.
- A chain written as the locus (`TRA`) matches. Only the constant-region form (`TRAC`) did; the locus form was cut to `TR` and matched nothing.
- Genes named by segment alone (`V5-1`, `J27`, `V-14N-3*01`) get their locus (`TRAV5-1`, `TRAJ27`, `TRAV14N-3`), the allele is split into the allele column, and of several calls the first is kept, whether separated by commas or run together as QIAseq writes them (`V14-2V14N-2` becomes `TRAV14-2`).
- A V gene shared by the alpha and delta chains (`V13-4/DV7`) is named `TRAV13-4/DV7` on delta rows too, its one official name.
- Rows with no CDR3 nt are discarded and counted rather than keyed together.
- `Read Set` and `Rank` are no longer imported: once rows are merged into clonotypes they describe one arbitrary row.
- The statistics table reports `Rows Read` and the discards.

Custom:
- Mapping the framework regions with a CDR3 aa and no CDR3 nt no longer fails the run.
- `region_not_covered` marks a region not reached and an empty value one of zero length. With CDR3 nt mapped, rows not reaching the keyed region are discarded and counted under `Discarded: Not Covering`; they used to share one blank key per V and J gene. A marker outside the key no longer drops the row.
- The statistics table reports `Rows Read` and the discards.
- `Suggest columns` fills the empty fields from common header names written by MiXCR, AIRR, Cell Ranger, immunoSEQ and QIAseq. A UMI column it finds becomes the primary count, as in the peptide panel.
- CDR3 aa and CDR3 nt are no longer both marked required; either one is enough.

Bare set:
- New stat column `Records`, second after `Rows Read`: the records imported, one per id with every mapped chain annotated.
