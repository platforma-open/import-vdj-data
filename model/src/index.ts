import type {
  ArgsIssue,
  InferOutputsType,
  PColumnKey,
  PColumnSpec,
  PColumnValue,
  PlRef,
} from "@platforma-sdk/model";
import {
  BlockModelV3,
  DataColumn,
  createPlDataTableV3,
  isPColumnSpec,
  plRefsEqual,
  TreeNodeAccessor,
} from "@platforma-sdk/model";
import { kind } from "@platforma-open/milaboratories.import-vdj.kind";
import { blockDataModel } from "./data-model";
import type {
  AssemblingFeature,
  BareSetMapping,
  BlockArgs,
  RowReport,
  BlockData,
  ColumnDescription,
  ColumnProfile,
  ImportFormat,
  PeptideCheck,
  DatasetProfile,
  DatasetProfileFailure,
} from "./types";
import { parseTsvRows } from "./tsv";
import {
  bareSetValid,
  collisionCheckKey,
  datasetCheckKey,
  importedChains,
  liveCheck,
  sampleColumnOf,
  modalityOf,
  rowReportKey,
  SCHEME_LABELS,
} from "./types";
import {
  PEPTIDE_FIELD_LABELS,
  peptideCheckKey,
  peptidePrimarySlot,
  peptideProblems,
} from "./peptide";

export * from "./types";
export * from "./peptide";
export { parseTsvRows } from "./tsv";
export { upgradeLegacyData } from "./data-model";

/** A column's spec, flattened to what a caller can assert on without reaching into the driver. */
function describeColumns(cols: { spec: PColumnSpec }[] | undefined) {
  if (cols === undefined) return undefined;
  return cols.map((c) => ({
    name: c.spec.name,
    valueType: c.spec.valueType,
    domain: c.spec.domain ?? {},
    annotations: c.spec.annotations ?? {},
    axes: (c.spec.axesSpec ?? []).map((a) => ({ name: a.name, domain: a.domain ?? {} })),
  }));
}

/** Unpartitioned inline-JSON p-column storage; payload is `{ keyLength, data }`. */
const RT_JSON = "PColumnData/Json";

type JsonColumnData = {
  keyLength: number;
  /** Keys are stringified axis tuples, e.g. `'["S1"]'`. */
  data: Record<string, PColumnValue>;
};

// Named `platforma` because the structurer-generated block facade
// (block/src/index.ts) imports that name. Every V3 block uses it too.
export const platforma = BlockModelV3.create({ dataModel: blockDataModel, kind })

  .args<BlockArgs>(projectArgs)

  .argsIssues(({ data }) => blockArgsIssues(data))

  /**
   * Prerun reads the file's header, infers the mapping and checks the identity column for
   * collisions — discovery, all of it, and all of it expected to be current without the
   * scientist pressing Run. So the projection is deliberately permissive where the run is
   * strict: it must survive a half-finished mapping, because a half-finished mapping is
   * exactly when the panel needs the headers back.
   *
   * `chains` is absent because prerun never reads it (`workflow/src/prerun.tpl.tengo`).
   */
  .prerunArgs((data) => ({
    datasetRef: data.datasetRef,
    fileSource: data.fileSource,
    format: data.format,
    customMapping: data.customMapping,
    primaryCountType: data.primaryCountType,
    // Prerun infers the columns too, so it needs the same feature or its column list disagrees with the run's
    assemblingFeature: data.assemblingFeature,
    bareSet: data.bareSet,
  }))

  /**
   * The import as it was set up, for a project exported as a template.
   *
   * Not the exact inverse of the contract: `fileSource` is accepted there but is not sent
   * here. The setup travels, the data does not -- a handle names a file on the installation
   * that picked it (`upload://` is signed with that installation's own secret) and even an
   * `index://` reference resolves only where its storage is mounted, so a template carrying
   * one would mean a different import for the next project than for this one. What does travel
   * is how the columns are read: the block a template seeds is this import waiting for its
   * file, and the mapping is already the one that was set up.
   *
   * `subtitleLabel` is not sent either -- the UI keeps it in sync with the picked dataset.
   */
  .templateParams((data) => ({
    datasetRef: data.datasetRef,
    format: data.format,
    chains: data.chains,
    customMapping: data.customMapping,
    primaryCountType: data.primaryCountType,
    secondaryCountType: data.secondaryCountType,
    assemblingFeature: data.assemblingFeature,
    bareSet: data.bareSet,
    peptide: data.peptide,
    customBlockLabel: data.customBlockLabel,
  }))

  /**
   * Drives the upload for a directly-loaded file.
   *
   * `getImportProgress()` is what *starts* the transfer — retrieving the progress is the side
   * effect. `isActive` forces the lambda to run even when nobody is looking at the block, and
   * without it the upload never begins, prerun never resolves, and nothing errors anywhere.
   */
  .output(
    "fileImports",
    (ctx) =>
      ctx.outputs
        ?.resolve({ field: "fileImports", allowPermanentAbsence: true })
        ?.getImportProgress(),
    { isActive: true },
  )

  .output(
    "prerunFileImports",
    (ctx) =>
      ctx.prerun
        ?.resolve({ field: "fileImports", allowPermanentAbsence: true })
        ?.getImportProgress(),
    { isActive: true },
  )

  /**
   * Identity values repeated on rows that are not identical, with the mapping they were found
   * under. One value, so the two can never be read from different runs.
   *
   * Retentive: a verdict kept across a mapping change carries the old key and is ignored.
   */
  .retentiveOutput("identityCollisions", (ctx) => {
    const mapping = ctx.prerun
      ?.resolve({ field: "collisionsFor", allowPermanentAbsence: true })
      ?.getDataAsJsonOrUndefined<Pick<BareSetMapping, "identity" | "sequences">>();
    const key = collisionCheckKey(mapping);
    if (key === undefined) return undefined;

    const raw = ctx.prerun
      ?.resolve({ field: "identityCollisions", allowPermanentAbsence: true })
      ?.getDataAsString();
    if (raw === undefined) return undefined;

    // A one-column TSV of colliding ids.
    return { key, values: parseTsvRows(raw).map(([id]) => id ?? "") };
  })

  /** Rows that will not become records of their own, keyed on the mapping it was computed for. */
  .output("rowReport", (ctx): RowReport | undefined => {
    const mapping = ctx.prerun
      ?.resolve({ field: "rowReportFor", allowPermanentAbsence: true })
      ?.getDataAsJsonOrUndefined<Pick<BareSetMapping, "identity" | "sequences">>();
    const key = rowReportKey(mapping);
    if (key === undefined) return undefined;

    const summary = ctx.prerun
      ?.resolve({ field: "rowReportSummary", allowPermanentAbsence: true })
      ?.getDataAsString();
    const missing = ctx.prerun
      ?.resolve({ field: "rowReportMissing", allowPermanentAbsence: true })
      ?.getDataAsString();
    const collapsed = ctx.prerun
      ?.resolve({ field: "rowReportCollapsed", allowPermanentAbsence: true })
      ?.getDataAsString();
    if (summary === undefined || missing === undefined || collapsed === undefined) return undefined;

    // Headed TSVs: summary = rowCount, missingSequence, missingId; missing = id;
    // collapsed = id, rowCount.
    // A header-only file groups to no summary row: zero rows, not "not computed".
    const [counts] = parseTsvRows(summary);

    return {
      key,
      rowCount: Number(counts?.[0] ?? 0),
      missingSequence: Number(counts?.[1] ?? 0),
      missingId: Number(counts?.[2] ?? 0),
      missingIds: parseTsvRows(missing).map(([id]) => id ?? ""),
      collapsed: parseTsvRows(collapsed).map(([id, n]) => ({ id: id ?? "", rows: Number(n) })),
    };
  })

  /**
   * CSV/TSV datasets with one file per sample, or long tables (several samples per file, split by
   * the workflow). A Bulk Count Matrix has the long table's file axis without its sample column,
   * so it is left out.
   */
  .retentiveOutput("datasetOptions", (ctx) => {
    return ctx.resultPool.getOptions((v) => {
      const domain = v.domain;
      const axis = isPColumnSpec(v) ? v.axesSpec[0] : undefined;
      return (
        v.name === "pl7.app/sequencing/data" &&
        domain !== undefined &&
        (domain["pl7.app/fileExtension"] === "csv" ||
          domain["pl7.app/fileExtension"] === "csv.gz" ||
          domain["pl7.app/fileExtension"] === "tsv" ||
          domain["pl7.app/fileExtension"] === "tsv.gz") &&
        (axis?.name === "pl7.app/sampleId" || sampleColumnOf(v) !== undefined)
      );
    });
  })

  /** The picked long table's sample column, which the mapping panels don't offer. */
  .output("sampleColumn", (ctx) => {
    const ref = ctx.data.datasetRef;
    const spec = ref === undefined ? undefined : ctx.resultPool.getPColumnSpecByRef(ref);
    return spec === undefined ? undefined : sampleColumnOf(spec);
  })

  /**
   * The column profile of the dataset's first sample file, with every file's header row and the
   * dataset it came from. It keeps its last value while a new one is computed, so editing the
   * mapping doesn't empty the panel; the dataset tells the panel when that value belongs to a
   * dataset no longer picked. Made in prerun for peptide tables only, so far. When the files can't
   * be read, the reason instead, for the panel to show.
   */
  .retentiveOutput("datasetProfile", (ctx): DatasetProfile | DatasetProfileFailure | undefined => {
    const read = readDatasetProfile(ctx.prerun);
    if (read === undefined) return undefined;
    if ("failure" in read) return read;
    return { ...read.profile, datasetRef: read.datasetRef };
  })

  /**
   * The check of the peptide mapping now selected, from the dataset's profile: every file's header
   * row and the first file's columns.
   */
  .output("peptideCheck", (ctx): PeptideCheck | undefined => {
    const { datasetRef, peptide } = ctx.data;
    const key = peptideCheckKey(datasetRef, peptide);
    if (key === undefined) return undefined;

    // The profile in prerun may still be the previous dataset's.
    const read = readDatasetProfile(ctx.prerun);
    if (read === undefined || !plRefsEqual(read.datasetRef, datasetRef!)) return undefined;
    if ("failure" in read) return { key, problems: [read.failure] };

    const spec = ctx.resultPool.getPColumnSpecByRef(datasetRef!);
    const labels =
      spec === undefined ? {} : (ctx.resultPool.findLabelsForColumnAxis(spec, 0) ?? {});
    return { key, problems: peptideProblems(read.profile, peptide!, labels) };
  })

  .retentiveOutput("columnDescriptions", (ctx) => {
    return ctx.prerun
      ?.resolve({
        field: "columnDescriptions",
        allowPermanentAbsence: true,
      })
      ?.getDataAsJson<ColumnDescription[]>();
  })

  /** Every column of a directly-loaded file, profiled over the WHOLE file: its value type, and
   *  whether it holds amino-acid variable domains. Absent on the dataset door, where the pool
   *  supplies the headers instead. */
  .retentiveOutput("columnProfile", (ctx) => {
    const raw = ctx.prerun
      ?.resolve({ field: "columnProfile", allowPermanentAbsence: true })
      ?.getDataAsString();
    if (raw === undefined) return undefined;
    try {
      return JSON.parse(raw) as ColumnProfile;
    } catch {
      return undefined;
    }
  })

  /** Headers whose values actually read as amino-acid variable domains. The chain dropdowns
   *  offer only these, so an identifier column cannot be mapped into a sequence slot. Empty
   *  means "not determined" — the UI falls back to every header rather than an empty dropdown. */
  .retentiveOutput("aminoAcidColumns", (ctx) => {
    const raw = ctx.prerun
      ?.resolve({ field: "columnProfile", allowPermanentAbsence: true })
      ?.getDataAsString();
    if (raw === undefined) return undefined;
    try {
      return (JSON.parse(raw) as ColumnProfile).aminoAcid ?? [];
    } catch {
      return undefined;
    }
  })

  /**
   * Headers of the file this block loaded itself. Absent on the dataset door.
   *
   * Separate from {@link datasetColumns} rather than one output answering for both doors. The
   * two are discovered differently — a full profile of a file we hold, versus the pool's own
   * inference over a dataset somebody else produced — and a single output made each door's
   * mapping dropdowns read a value the other door could have written.
   */
  .retentiveOutput("fileColumns", (ctx) => {
    const raw = ctx.prerun
      ?.resolve({ field: "columnProfile", allowPermanentAbsence: true })
      ?.getDataAsString();
    if (raw === undefined) return undefined;
    try {
      return ((JSON.parse(raw) as ColumnProfile).headers ?? []).filter((h) => h.trim().length > 0);
    } catch {
      return undefined;
    }
  })

  /**
   * What the prerun results on screen were computed for. A mismatch with what is selected now
   * means the panel is still showing the previous one's columns.
   *
   * Tagged by door because the two answers are not interchangeable: the file door names a dataset
   * that IS the file, by a minted id; the dataset door names one already in the result pool, by a
   * ref. Exactly one door is ever live — `projectArgs` refuses both at once.
   *
   * Keyed to the input rather than to "prerun is busy": prerun also re-runs on every mapping edit,
   * to re-check the identity column.
   */
  .retentiveOutput("prerunDatasetValidationInfo", (ctx) => {
    // Gate on the result the stamp describes, whichever door produced it. The read is marked
    // unstable, so `retentive` keeps reporting the previous input until the new result lands and
    // the two can never disagree.
    const backing =
      ctx.prerun?.resolve({ field: "columnProfile", allowPermanentAbsence: true }) ??
      ctx.prerun?.resolve({ field: "headerColumns", allowPermanentAbsence: true });
    if (backing === undefined) return undefined;
    if (!backing.getIsReadyOrError()) return undefined;
    return ctx.prerun
      ?.resolve({ field: "prerunDatasetValidationInfo", allowPermanentAbsence: true })
      ?.getDataAsJsonOrUndefined<
        | { door: "file"; datasetId: string }
        | { door: "dataset"; datasetRef?: PlRef; format?: ImportFormat }
      >();
  })

  /**
   * Drives the block's loader (`ui/src/app.ts`). Excludes prerun: the loader covers the whole
   * block, and prerun re-runs while the settings panel is being edited.
   */
  .output("isRunning", (ctx) => ctx.outputs?.getIsReadyOrError() === false)

  /** Headers of the dataset selected from the pool. Absent on the file door. */
  .retentiveOutput("datasetColumns", (ctx) => {
    const headers = ctx.prerun
      ?.resolve({
        field: "headerColumns",
        allowPermanentAbsence: true,
      })
      ?.getDataAsJson<string[]>();
    if (headers === undefined) return undefined;
    // A workbook with a trailing empty column yields an empty header, which would show up as a
    // blank option in every mapping dropdown and cannot be mapped to anything.
    return headers.filter((h) => h.trim().length > 0);
  })

  /** The features a MiXCR or AIRR file can be keyed on, and the one the run keys on. */
  .retentiveOutput("assemblingFeatures", (ctx) => {
    const info = ctx.prerun
      ?.resolve({ field: "columnsInfo", allowPermanentAbsence: true })
      ?.getDataAsJson<{
        exportedFeatures?: AssemblingFeature[];
        assemblingFeature?: AssemblingFeature;
        requestedFeature?: AssemblingFeature | null;
        featureCoverage?: { rows: number; dropped: number };
      }>();
    if (info?.exportedFeatures === undefined) return undefined;
    return {
      exported: info.exportedFeatures,
      used: info.assemblingFeature,
      // What prerun was given, to tell its result for the current choice from an earlier one
      requested: info.requestedFeature ?? undefined,
      coverage: info.featureCoverage,
    };
  })

  .retentiveOutput("validationResult", (ctx) => {
    const headerColumns = ctx.prerun
      ?.resolve({
        field: "headerColumns",
        allowPermanentAbsence: true,
      })
      ?.getDataAsJson<string[]>();

    // The format comes from prerun's own stamp, not from `ctx.data`. Both halves of the question
    // then come from the same staging context, so a verdict cannot pair one dataset's headers with
    // another's format while a switch is in flight — which it could when the format was read live.
    const stamp = ctx.prerun
      ?.resolve({ field: "prerunDatasetValidationInfo", allowPermanentAbsence: true })
      ?.getDataAsJsonOrUndefined<{ door?: string; datasetRef?: PlRef; format?: ImportFormat }>();

    if (!headerColumns || stamp?.door !== "dataset" || !stamp.format || !stamp.datasetRef) {
      return undefined;
    }

    const format = stamp.format;
    const headers = headerColumns;
    // The verdict carries what it is about, so the UI mirrors it in without matching anything.
    const dataset = datasetCheckKey({ datasetRef: stamp.datasetRef, format });

    const hasAny = (aliases: string[]) => aliases.some((alias) => headers.includes(alias));
    const verdict = ((): { isValid: boolean; missingColumns: string[]; format: string } => {
      if (format === "qiagen") {
        // Aliases as in infer-columns-qiagen.lib.tengo: QIAseq's clonotypes table, then CLC's
        const required: string[][] = [
          ["chain", "Chain"],
          ["V-region", "V"],
          ["J-region", "J"],
          ["CDR3 nucleotide seq", "CDR3 nucleotide sequence"],
          ["CDR3 amino acid seq", "CDR3 amino acid sequence"],
        ];
        const missingColumns = required.filter((a) => !hasAny(a)).map((a) => a[0]);
        const hasCount = headers.some(
          (h) =>
            h === "UMIs with analytical threshold" ||
            h === "Count" ||
            /^UMIs with >= \d+ reads$/.test(h),
        );
        if (!hasCount) missingColumns.push("UMIs with analytical threshold");
        return { isValid: missingColumns.length === 0, missingColumns, format };
      }

      if (format === "immunoSeq") {
        const missingColumns: string[] = [];
        if (!hasAny(["rearrangement", "nucleotide"])) missingColumns.push("rearrangement");
        if (!hasAny(["amino_acid_sequence", "amino_acid", "aminoAcid"]))
          missingColumns.push("amino_acid");
        // Aliases as in infer-columns-immunoSeq.lib.tengo; a D gene is optional, as light chains have none
        const gene = (g: string) => [
          `${g}_gene`,
          `${g}-gene`,
          `${g}Gene`,
          `${g}GeneName`,
          `${g}_resolved`,
          `${g}Resolved`,
          `${g}MaxResolved`,
        ];
        if (!hasAny(gene("v"))) missingColumns.push("v_gene");
        if (!hasAny(gene("j"))) missingColumns.push("j_gene");
        if (!hasAny(["v-index", "v_index", "vIndex"])) missingColumns.push("v_index");
        const counts = [
          "count (templates/reads)",
          "count (templates)",
          "count (reads)",
          "seq_reads",
          "count",
          "templates",
          "reads",
        ];
        if (!hasAny(counts)) missingColumns.push("templates");

        return {
          isValid: missingColumns.length === 0,
          missingColumns,
          format: "immunoSeq",
        };
      }

      if (format === "mixcr" || format === "mixcr-sc") {
        // Aliases as in infer-columns-mixcr.lib.tengo, MiXCR 4 name first
        const required: string[][] = [
          ["readCount", "uniqueMoleculeCount", "umiCount", "cloneCount", "Clone count"],
          ["nSeqCDR3", "nSeqImputedCDR3", "N. Seq. CDR3"],
          ["aaSeqCDR3", "aaSeqImputedCDR3", "AA. Seq. CDR3", "AA. seq. CDR3"],
        ];
        const missingColumns = required.filter((a) => !hasAny(a)).map((a) => a[0]);
        if (format === "mixcr-sc" && !headers.some((h) => /^tagValueCell/i.test(h))) {
          missingColumns.push("tagValueCELL");
        }
        return { isValid: missingColumns.length === 0, missingColumns, format };
      }

      if (format === "cellranger") {
        // Cell Ranger VDJ clones per-chain table minimal required headers
        const cellrangerRequired = [
          "cdr3_nt",
          "cdr3",
          "v_gene",
          "j_gene",
          "barcode",
          "productive",
          "umis",
        ];
        const missingColumns = cellrangerRequired.filter((col) => !headers.includes(col));
        return {
          isValid: missingColumns.length === 0,
          missingColumns,
          format: "cellranger",
        };
      }

      if (format === "airr" || format === "airr-sc") {
        // AIRR format uses case-insensitive column names
        // Required: junction (or cdr3) for CDR3 nt, v_call, j_call; counts are optional
        // For single-cell: also requires cell_id
        // Handle case where headerColumns might be a single comma-separated string or array of strings
        const flattenedHeaders: string[] = [];
        for (const h of headers) {
          const str = String(h).trim();
          // If the string contains commas, split it
          if (str.includes(",")) {
            flattenedHeaders.push(
              ...str
                .split(",")
                .map((s) => s.trim())
                .filter((s) => s.length > 0),
            );
          } else {
            flattenedHeaders.push(str);
          }
        }
        const headersLower = flattenedHeaders.map((h) => h.toLowerCase());
        const missingColumns = ["v_call", "j_call"].filter((req) => !headersLower.includes(req));
        if (!headersLower.includes("junction") && !headersLower.includes("cdr3")) {
          missingColumns.unshift("junction");
        }

        // For single-cell AIRR, also require cell_id
        if (format === "airr-sc") {
          const hasCellId = headersLower.includes("cell_id");
          if (!hasCellId) {
            missingColumns.push("cell_id");
          }
        }

        return {
          isValid: missingColumns.length === 0,
          missingColumns,
          format: format,
        };
      }

      // For other formats, validation is handled elsewhere or not needed
      return {
        isValid: true,
        missingColumns: [],
        format: format,
      };
    })();

    return { ...verdict, dataset };
  })

  /**
   * What the import actually emitted: one entry per exported p-column, with the axes and
   * domain that give it its identity.
   *
   * Read from the workflow's own output rather than derived from the mapping, so it reports
   * what was produced rather than what was intended — which is what makes it useful when a
   * downstream block cannot see the dataset and the question is whether the column is missing
   * or merely differently keyed.
   */
  .output("importedColumns", (ctx) =>
    describeColumns(ctx.outputs?.resolve("result")?.getPColumns()),
  )

  /**
   * The stat columns' specs, in the same shape as `importedColumns`.
   *
   * Separate because the two frames are: `result` carries what was imported, `stats` carries
   * what the import counted. Nothing else exposes the second -- the stats table is a handle,
   * not specs -- so a test asserting the discard counters exist has no other way to see them.
   */
  .output("statColumns", (ctx) => describeColumns(ctx.outputs?.resolve("stats")?.getPColumns()))

  .outputWithStatus("stats", (ctx) => {
    const pCols = ctx.outputs?.resolve("stats")?.getPColumns();
    if (pCols === undefined) {
      return undefined;
    }

    // Anchor on the count its own path always emits — the two paths share this output but no columns.
    const primary =
      pCols.find((c) => c.spec.name.endsWith("/chainDisagreedCount")) ??
      pCols.find((c) => c.spec.name === "pl7.app/vdj/stat/clonotypeCount") ??
      pCols.find((c) => c.spec.name === "pl7.app/peptide/stat/peptideCount");
    if (primary === undefined) {
      return undefined;
    }

    // V3 rather than V2 because it filters a saved sort or filter that names a column the
    // current run does not emit, where V2 threw and failed the whole output. Changing the
    // receptor set changes the emitted columns, so that state is reachable by ordinary use.
    return createPlDataTableV3(ctx, {
      primaryColumns: [DataColumn.fromColumn(primary)],
      columns: pCols.filter((c) => c.id !== primary.id).map((c) => DataColumn.fromColumn(c)),
      tableState: ctx.data.tableState,
    });
  })

  // Samples summing to zero clonotypes across every imported chain — normally chain filtering matching nothing.
  .output("emptyChainSamples", (ctx) => {
    const pCols = ctx.outputs?.resolve("stats")?.getPColumns();
    if (pCols === undefined) {
      return undefined;
    }

    const sumBySample = (name: string) => {
      const totals = new Map<string | number, number>();
      for (const col of pCols.filter((c) => c.spec.name === `pl7.app/vdj/stat/${name}`)) {
        const data = col.data;
        if (!(data instanceof TreeNodeAccessor) || data.resourceType.name !== RT_JSON) {
          return undefined;
        }
        const json = data.getDataAsJsonOrUndefined<JsonColumnData>();
        if (json === undefined) {
          return undefined;
        }
        for (const [keyStr, value] of Object.entries(json.data)) {
          const [sampleId] = JSON.parse(keyStr) as PColumnKey;
          if (sampleId === undefined) {
            continue;
          }
          const count = typeof value === "number" ? value : 0;
          totals.set(sampleId, (totals.get(sampleId) ?? 0) + count);
        }
      }
      return totals;
    };

    const firstCol = pCols.find((c) => c.spec.name === "pl7.app/vdj/stat/clonotypeCount");
    const totals = sumBySample("clonotypeCount");
    const notCovering = sumBySample("recordsNotCoveringAssemblingFeature");
    // The filters before the region filter, which leave it the rest of Rows Read
    const before = [
      "recordCount",
      "recordsNotCell",
      "recordsWithoutVGene",
      "recordsWithoutJGene",
      "recordsWithoutCdr3",
    ].map(sumBySample);
    if (
      firstCol === undefined ||
      totals === undefined ||
      notCovering === undefined ||
      before.includes(undefined)
    ) {
      return undefined;
    }
    const [read, ...discarded] = before as Map<string | number, number>[];
    const reached = (id: string | number) =>
      discarded.reduce((n, d) => n - (d.get(id) ?? 0), read.get(id) ?? 0);

    const labels = ctx.resultPool.findLabelsForColumnAxis(firstCol.spec, 0);
    const empty = [...totals.entries()].filter(([, total]) => total === 0);
    const named = (ids: (string | number)[]) =>
      ids.map((id) => labels?.[id] ?? String(id)).sort((a, b) => a.localeCompare(b));
    // Emptied by the region filter: it discarded every row that reached it
    const uncovered = empty
      .filter(([id]) => (notCovering.get(id) ?? 0) > 0 && notCovering.get(id) === reached(id))
      .map(([id]) => id);

    return {
      emptySamples: named(empty.filter(([id]) => !uncovered.includes(id)).map(([id]) => id)),
      uncoveredSamples: named(uncovered),
      // The region the run keyed on, which the settings may have changed since
      uncoveredFeature: pCols.find(
        (c) => c.spec.name === "pl7.app/vdj/stat/recordsNotCoveringAssemblingFeature",
      )?.spec.annotations?.["pl7.app/vdj/assemblingFeature"],
      sampleCount: totals.size,
    };
  })

  .sections((_ctx) => [{ type: "link", href: "/", label: "Main" }])

  .title(() => "Import V(D)J & Peptide Data")

  .subtitle(
    (ctx) =>
      ctx.data.customBlockLabel ||
      [ctx.data.subtitleLabel, labelFromParams(ctx.data)].filter(Boolean).join(" - "),
  )

  .done();

export type BlockOutputs = InferOutputsType<typeof platforma>;

// Internals

/**
 * The settings part of the subtitle. On the file door the file is the dataset, so its name and a
 * non-default numbering scheme say what was imported; the chain list would be the same six
 * defaults on every such block. On the dataset door it is the chains, or "Peptides" for a
 * peptide table, which has none (`chains` may still hold an earlier V(D)J choice).
 */
function labelFromParams(data: BlockData): string {
  if (data.fileSource !== undefined) {
    const scheme = data.bareSet?.scheme;
    const schemeLabel = scheme && scheme !== "imgt" ? SCHEME_LABELS[scheme] : "";
    return [data.fileSource.label, schemeLabel].filter(Boolean).join(" - ");
  }
  if (modalityOf(data) === "peptide") return "Peptides";
  return importedChains(data.format, data.chains).join(", ");
}

/**
 * The mapping fields that belong to the dataset door and mean nothing on a bare set: the bare
 * path in the workflow reads `bareSet`, `fileSource` and `datasetRef` and nothing else.
 *
 * Stripping them is not tidiness. A scientist who configures a custom mapping, switches to a
 * bare set and runs would otherwise ship the abandoned mapping to the workflow, where it is
 * dead weight in the args and in every diff a reader of the run later looks at.
 */
function withoutDatasetDoorMapping(args: BlockArgs): BlockArgs {
  return {
    datasetRef: args.datasetRef,
    fileSource: args.fileSource,
    chains: args.chains,
    bareSet: args.bareSet,
  };
}

/**
 * What keeps the import from running, as one error: the first refusal met.
 *
 * Kept apart from {@link projectArgs} so that args exist while the setup is unfinished: a dataset
 * already picked is then visible as a link to the block that produced it.
 */
function blockArgsIssues(data: BlockData): ArgsIssue[] {
  const refusal = runRefusal(data);
  return refusal === undefined ? [] : [{ severity: "error", message: refusal }];
}

export function projectArgs(data: BlockData): BlockArgs {
  const args: BlockArgs = {
    datasetRef: data.datasetRef,
    fileSource: data.fileSource,
    format: data.format,
    // Not sorted: canonicalising an order the user chose would change the args of every project
    // already on disk, to buy the rare re-pick of the same chains in a different order.
    chains: importedChains(data.format, data.chains),
    customMapping: data.customMapping,
    // Only Custom asks for it; a value left from Custom would pick another format's count
    primaryCountType: data.format === "custom" ? data.primaryCountType : undefined,
    assemblingFeature: data.assemblingFeature,
    bareSet: data.bareSet,
  };

  // The direct door serves the custom format and no other, so the door decides which mapping
  // applies. Making the interface set `format` instead was worse than redundant: the value
  // outlived the door, so switching back to a dataset left the whole per-format mapping unfurled
  // under a format nobody had chosen.
  if (data.fileSource !== undefined) return withoutDatasetDoorMapping(args);
  if (data.format === "custom" && data.bareSet !== undefined) {
    return withoutDatasetDoorMapping(args);
  }
  // The peptide path reads only the dataset and its own mapping. `chains` is sent empty so a chain
  // choice left over from a V(D)J setup doesn't mark the block as needing a re-run.
  if (data.format === "peptide-custom") {
    return {
      datasetRef: data.datasetRef,
      format: data.format,
      chains: [],
      peptide: data.peptide,
      primaryCountType: data.primaryCountType ?? "read",
    };
  }
  return args;
}

/**
 * Why the import cannot run yet, or `undefined` when it can. The message is what the scientist
 * reads, so each names the step left to do.
 */
export function runRefusal(data: BlockData): string | undefined {
  const { datasetRef, format, chains, customMapping, primaryCountType, fileSource } = data;

  // Exactly one door. Both set is a UI bug rather than a choice, and neither means nothing
  // has been picked yet.
  if ((datasetRef === undefined) === (fileSource === undefined)) {
    return "Select a dataset, or load a file";
  }

  if (fileSource !== undefined) {
    if (!bareSetValid(data.bareSet)) return "Finish mapping the file's columns";
    return checkedRefusal(data);
  }

  if (format === undefined) return "Choose a data format";

  // Peptides have no chains. Their files are checked at prerun: sequences in their alphabets and
  // integer counts.
  if (format === "peptide-custom") {
    const { aminoAcid, counts } = data.peptide ?? { aminoAcid: "", counts: {} };
    if (!aminoAcid) return `Choose a column for ${PEPTIDE_FIELD_LABELS.aminoAcid}`;
    const primary = peptidePrimarySlot(data.primaryCountType);
    if (!counts[primary]) {
      return `Choose a column for ${PEPTIDE_FIELD_LABELS.counts[primary]} (primary)`;
    }
    return checkedRefusal(data);
  }

  if (format === "custom" && data.bareSet !== undefined) {
    // A bare set drops the V gene, the J gene and the abundance — it supplies none of them,
    // and the rule that demanded all three could not tell a bare set from a malformed
    // repertoire export. What it requires instead is a sequence mapped to a chain and an
    // identity column, because the key is the identity's hash and the label is its value.
    if (!bareSetValid(data.bareSet)) return "Finish mapping the record's columns";
    return checkedRefusal(data);
  }

  // Not asked of a bare set: it imports the chains its columns are mapped to
  if (!Array.isArray(chains) || chains.length === 0) return "Choose at least one chain";

  if (format === "custom") {
    const m = customMapping ?? {};
    const hasSeq = !!m["cdr3-nt"] || !!m["cdr3-aa"];
    const hasV = !!m["v-gene"];
    const hasJ = !!m["j-gene"];
    const pct = primaryCountType ?? "read";
    const hasPrimaryAbundance = pct === "umi" ? !!m["umi-count"] : !!m["read-count"];
    if (!hasSeq || !hasV || !hasJ || !hasPrimaryAbundance) {
      return "Map a sequence, a V gene, a J gene and an abundance column";
    }
    return undefined;
  }

  // The check needs the dataset's headers, which live in prerun, while the run is judged on
  // `data` only. So the verdict is mirrored in — the same hairpin the collision check uses, under
  // the same contract, which is what keeps it from repeating the per-format flags' mistake.
  return checkedRefusal(data);
}

/**
 * Once the setup is complete, the refusal of the prerun verdict that gates this path: the one
 * {@link liveCheck} names, which is also the one the UI writes.
 */
function checkedRefusal(data: BlockData): string | undefined {
  switch (liveCheck(data)) {
    case "columns":
      return checkedColumnsRefusal(data);
    case "peptide":
      return checkedPeptideRefusal(data);
    case "dataset":
      return checkedDatasetRefusal(data);
  }
}

/**
 * Refuse a bare set whose mapped columns prerun has not cleared — including when there is no
 * verdict yet. The record key is the identity's hash, so running before the answer is in is how two
 * different records silently become one.
 */
function checkedColumnsRefusal(data: BlockData): string | undefined {
  const columns = collisionCheckKey(data.bareSet);
  if (columns === undefined) return undefined; // bareSetValid has already refused
  const check = data.prerunCheck;
  if (check?.check !== "columns" || check.subject !== columns) {
    return "Validating the selected columns";
  }
  if (check.identityCollides) {
    return `"${data.bareSet?.identity}" repeats on rows that are not identical`;
  }
  return undefined;
}

/**
 * Refuse the run until prerun has judged the dataset and format actually selected.
 *
 * The verdict carries the dataset it was reached for, so one left over from a previous selection
 * reads as "not judged yet" rather than being applied to this one. That is the whole of the rule
 * the old per-format flags broke: they were keyed on the format alone, so switching between two
 * datasets of the same format left the previous verdict standing and Run armed on it.
 */
function checkedDatasetRefusal(data: BlockData): string | undefined {
  const dataset = datasetCheckKey(data);
  if (dataset === undefined) return undefined; // the file door, or nothing picked yet
  const check = data.prerunCheck;
  if (check?.check !== "dataset" || check.subject !== dataset) {
    return "Validating the selected columns";
  }
  if (!check.columnsPresent) {
    return `The dataset does not carry the columns a ${data.format} dataset needs`;
  }
  return undefined;
}

/**
 * Reads the dataset profile made in prerun: a summary of the first sample's file (column names,
 * value types, sequence and whole-number columns) plus every file's header row, together with the
 * dataset it describes. `undefined` while prerun hasn't made it yet; a failure message instead of
 * the profile when it can't be read.
 */
function readDatasetProfile(
  prerun: TreeNodeAccessor | undefined,
):
  | { datasetRef: PlRef; profile: ColumnProfile }
  | { datasetRef: PlRef; failure: string }
  | undefined {
  const stamp = prerun
    ?.resolve({ field: "datasetProfileFor", allowPermanentAbsence: true })
    ?.getDataAsJsonOrUndefined<{ datasetRef?: PlRef }>();
  if (stamp?.datasetRef === undefined) return undefined;
  const datasetRef = stamp.datasetRef;
  try {
    const raw = prerun
      ?.resolve({ field: "datasetProfile", allowPermanentAbsence: true })
      ?.getDataAsString();
    if (raw === undefined) return undefined;
    return { datasetRef, profile: JSON.parse(raw) as ColumnProfile };
  } catch (e) {
    return { datasetRef, failure: fileReadFailure(e) };
  }
}

/**
 * A message for when a prerun step reading the dataset's files fails, such as the column profile:
 * the error's own line when the backend gives one, otherwise a generic message.
 */
function fileReadFailure(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  // The backend's own line when there is one, else the error's first line: never drop the cause.
  const reason =
    [...lines].reverse().find((l) => /^(Error during workflow execution|Error):/.test(l)) ??
    lines[0];
  const detail = reason?.replace(/^Error during workflow execution:\s*|^Error:\s*/, "");
  return detail
    ? `The files could not be read: ${detail.slice(0, 200)}`
    : "The files could not be read";
}

/**
 * Blocks a peptide import until the files have been checked against the dataset and mapping now
 * selected, and while that check reports a problem (the first one is shown). Counts are
 * imported as given, so a wrongly read file would import wrong numbers, not fail.
 */
function checkedPeptideRefusal(data: BlockData): string | undefined {
  const subject = peptideCheckKey(data.datasetRef, data.peptide);
  if (subject === undefined) return undefined; // runRefusal has already refused
  const check = data.prerunCheck;
  if (check?.check !== "peptide" || check.subject !== subject) {
    return "Validating the selected columns";
  }
  const [first, ...rest] = check.problems;
  if (first === undefined) return undefined;
  const more = rest.length;
  return more > 0 ? `${first}, and ${more} more problem${more === 1 ? "" : "s"}` : first;
}
