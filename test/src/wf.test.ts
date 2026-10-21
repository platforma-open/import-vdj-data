/*
  End-to-end test of the bare-set import path.

  Builds a real project — Samples & Data -> this block — and asserts the things only an
  integration run can reach: that a wide row carrying two chains becomes ONE record, that the
  key comes from the identity column rather than the sequences, and that ANARCI actually runs
  inside the import and lands its regions on the emitted columns.

  The fixture is five hand-authored rows of published INN reference sequences. It carries the
  four cases that matter: a fully annotatable pair, a heavy-only row, a row whose "sequence"
  cannot be numbered, and — the important one — two rows with IDENTICAL sequences under
  different names, which must stay two records. That last case is the whole reason the key is
  the identity's hash: a sequence-derived key would merge antibodies that share a sequence.
*/

import {
  collisionCheckKey,
  datasetCheckKey,
  rowReportKey,
} from "@platforma-open/milaboratories.import-vdj.model";
import { SamplesAndDataBlockPointer } from "@platforma-open/milaboratories.samples-and-data";
import { blockSpec as sequencePropertiesSpec } from "@platforma-open/milaboratories.sequence-properties";
import type { PlRef, PTableHandle } from "@platforma-sdk/model";
import { createPlDataTableStateV2, uniquePlId } from "@platforma-sdk/model";
import { awaitStableState, blockTest } from "@platforma-sdk/test";
import { ImportVdjBlockPointer } from "this-block";

/**
 * A complete `BlockData` from the fields a test actually cares about.
 *
 * `update-block-data` replaces the whole data object rather than merging, so every view-state
 * field has to be present or the model reads undefined where it expects a default — most
 * visibly `tableState`, which the stats table is built from.
 */
type StatsProject = { getBlockState(blockId: string): Parameters<typeof awaitStableState>[0] };
type StatsDriver = {
  getSpec(handle: PTableHandle): Promise<{ type: string; spec: { name: string } }[]>;
  getData(handle: PTableHandle, columns: number[]): Promise<{ data: unknown }[]>;
};

/**
 * The per-sample row counts of a finished bare-set run: the other formats' `Rows Read` and the
 * bare set's discards. They have the sample axis only, so the stats table repeats them on each
 * chain's row; every row must agree.
 */
async function recordStats(
  project: StatsProject,
  blockId: string,
  ml: { driverKit: { pFrameDriver: StatsDriver } },
): Promise<Record<string, number>> {
  const state = (await awaitStableState(project.getBlockState(blockId), 100000)) as {
    outputs?: Record<string, unknown>;
  };
  const handle = (state.outputs?.stats as { value?: { fullTableHandle?: PTableHandle } })?.value
    ?.fullTableHandle;
  if (handle === undefined) throw new Error("no stats table");
  const driver = ml.driverKit.pFrameDriver;
  const specs = await driver.getSpec(handle);
  const names = [
    "recordCount",
    "recordsWithoutId",
    "recordsWithRepeatedId",
    "recordsWithoutSequence",
    "recordsFailedToAnnotate",
  ];
  const indices = names.map((n) =>
    specs.findIndex((s) => s.type === "column" && s.spec.name === `pl7.app/vdj/stat/${n}`),
  );
  if (indices.some((i) => i < 0)) throw new Error(`record stats missing: ${indices}`);
  const data = await driver.getData(handle, indices);
  const result: Record<string, number> = {};
  names.forEach((n, i) => {
    const values = Array.from(data[i].data as ArrayLike<number | bigint>, Number);
    if (new Set(values).size !== 1) throw new Error(`${n} differs between rows: ${values}`);
    result[n] = values[0];
  });
  return result;
}

/** Every stat of a one-sample, one-chain run by its short name, e.g. `clonotypeCount`. */
async function statCounts(
  project: StatsProject,
  blockId: string,
  ml: { driverKit: { pFrameDriver: StatsDriver } },
): Promise<Record<string, number>> {
  const state = (await awaitStableState(project.getBlockState(blockId), 100000)) as {
    outputs?: Record<string, unknown>;
  };
  const handle = (state.outputs?.stats as { value?: { fullTableHandle?: PTableHandle } })?.value
    ?.fullTableHandle;
  if (handle === undefined) throw new Error("no stats table");
  const driver = ml.driverKit.pFrameDriver;
  const found: Record<string, number> = {};
  for (const [i, s] of (await driver.getSpec(handle)).entries()) {
    if (s.type !== "column" || !s.spec.name.startsWith("pl7.app/vdj/stat/")) continue;
    const [vector] = await driver.getData(handle, [i]);
    found[s.spec.name.slice("pl7.app/vdj/stat/".length)] = Number(
      (vector.data as ArrayLike<unknown>)[0],
    );
  }
  return found;
}

function blockData(fields: Record<string, unknown>): Record<string, unknown> {
  const bareSet = fields.bareSet as { identity: string } | undefined;
  return {
    subtitleLabel: "",
    customBlockLabel: "",
    chains: [],
    tableState: createPlDataTableStateV2(),
    settingsOpen: true,
    // `args` refuses a bare set whose columns prerun has not cleared, and the verdict reaches data
    // through a UI watcher these tests never run. So stand in for it — clean unless the test passes
    // its own `prerunCheck`, which `...fields` below lets it do. Keyed with the block's own rule,
    // so a change to what a verdict covers fails here rather than silently passing.
    ...(collisionCheckKey(bareSet) !== undefined
      ? {
          prerunCheck: {
            check: "columns" as const,
            subject: collisionCheckKey(bareSet)!,
            identityCollides: false,
          },
        }
      : {}),
    ...fields,
  };
}

const SCHEME = "imgt";

blockTest(
  "imports a bare paired set as one record per row, annotated",
  { timeout: 600000 },
  async ({ rawPrj: project, helpers, expect }) => {
    // --- Samples & Data: one TSV, one sample --------------------------------------------
    const sndBlockId = await project.addBlock("Samples & Data", SamplesAndDataBlockPointer);
    const sampleId = uniquePlId();
    const datasetId = uniquePlId();
    const fileHandle = await helpers.getLocalFileHandle("./assets/bare-paired-set.tsv");

    // Samples & Data is V3 (modelAPIVersion 2), so it is driven through block data rather
    // than setBlockArgs, which hardcodes version 1 and throws.
    await project.mutateBlockStorage(sndBlockId, {
      operation: "update-block-data",
      value: {
        suggestedImport: false,
        h5adFilesToPreprocess: [],
        seuratFilesToPreprocess: [],
        xsvFilesToPreprocess: [],
        metadata: [],
        sampleIds: [sampleId],
        sampleLabelColumnLabel: "Sample Name",
        sampleLabels: { [sampleId]: "bare-paired-set" },
        datasets: [
          {
            id: datasetId,
            label: "Bare paired set",
            content: { type: "Xsv", xsvType: "tsv", data: { [sampleId]: fileHandle } },
          },
        ],
      },
    });

    await project.runBlock(sndBlockId);
    await helpers.awaitBlockDoneAndGetStableBlockState(sndBlockId, 200000);

    // --- this block -----------------------------------------------------------------------
    const blockId = await project.addBlock("Import V(D)J Data", ImportVdjBlockPointer);

    const beforePick = (await awaitStableState(project.getBlockState(blockId), 100000)) as {
      outputs?: Record<string, unknown>;
    };
    // Outputs arrive wrapped as { ok, value, stable }, not bare.
    const rawOptions = beforePick.outputs?.datasetOptions as
      | { value?: { ref: unknown }[] }
      | { ref: unknown }[]
      | undefined;
    const datasetOptions = (Array.isArray(rawOptions) ? rawOptions : (rawOptions?.value ?? [])) as {
      ref: unknown;
    }[];
    expect(datasetOptions.length).toBeGreaterThan(0);

    await project.mutateBlockStorage(blockId, {
      operation: "update-block-data",
      value: blockData({
        subtitleLabel: "bare-paired-set",
        customBlockLabel: "",
        datasetRef: datasetOptions[0].ref,
        format: "custom",
        chains: ["IGHeavy", "IGLight"],
        bareSet: {
          identity: "mAb ID",
          chainSelection: "IG",
          sequences: { IGHeavy: "VH", IGLight: "VL" },
          scheme: SCHEME,
          // A column the canonical vocabulary never anticipated — offered, not dropped.
          // The UI attaches the type the profile detected; this is what it would write.
          properties: [{ header: "Affinity (nM)", valueType: "Double" }],
        },
      }),
    });

    await project.runBlock(blockId);
    await helpers.awaitBlockDoneAndGetStableBlockState(blockId, 600000);

    const state = (await awaitStableState(project.getBlockState(blockId), 100000)) as {
      outputs?: Record<string, unknown>;
    };

    type Emitted = {
      name: string;
      valueType: string;
      domain: Record<string, string>;
      annotations: Record<string, string>;
      axes: { name: string; domain: Record<string, string> }[];
    };
    const wrapped = state.outputs?.importedColumns as { value?: Emitted[] } | Emitted[] | undefined;
    const columns = (Array.isArray(wrapped) ? wrapped : (wrapped?.value ?? [])) as Emitted[];
    expect(columns.length).toBeGreaterThan(0);

    const seq = (chain: string, feature: string) =>
      columns.find(
        (c) =>
          c.name === "pl7.app/vdj/sequence" &&
          c.domain["pl7.app/vdj/feature"] === feature &&
          c.domain["pl7.app/vdj/scClonotypeChain"] === chain,
      );

    // The shape, and the reason downstream blocks can read this set unchanged. Consumers match
    // axes positionally: a selector naming one axis is compared against the candidate column's
    // axis 0. A property column carrying the sample axis first is invisible to them, and the
    // failure surfaces there as "no sequence columns found" rather than here. So abundance is
    // the ONLY column keeping the sample axis — it is a presence marker, one per sample — and
    // everything else is a property of the record, on the record axis alone. Same split MiXCR
    // makes. One frame, not one per chain.
    for (const c of columns) {
      if (c.name === "pl7.app/vdj/uniqueMoleculeCount") {
        expect(c.axes.map((a) => a.name)).toEqual(["pl7.app/sampleId", "pl7.app/variantKey"]);
        continue;
      }
      expect(c.axes.map((a) => a.name)).toEqual(["pl7.app/variantKey"]);
    }

    // The label needs that shape for a second reason of its own: a pl7.app/label column only
    // acts as an axis's label when it sits on that axis ALONE. Carrying the sample axis it is
    // merely a per-record property, and the axis goes on showing the opaque hash.
    const label = columns.find((c) => c.name === "pl7.app/label");
    expect(label).toBeDefined();
    expect(label!.axes.map((a) => a.name)).toEqual(["pl7.app/variantKey"]);

    // Modality rides on the run-id key, never on the axis name. Stamping another modality's
    // key would not mislabel the dataset, it would make it that modality to every reader.
    const keyAxis = columns[0].axes[1];
    expect(keyAxis.domain["pl7.app/vdj/clonotypingRunId"]).toBeTruthy();
    expect(keyAxis.domain["pl7.app/vdj/receptor"]).toBe("IG");
    expect(keyAxis.domain["pl7.app/peptide/extractionRunId"]).toBeUndefined();
    expect(keyAxis.domain["pl7.app/repertoire/extractionRunId"]).toBeUndefined();
    expect(keyAxis.domain["pl7.app/vdj/scClonotypeKey/structure"]).toBeUndefined();

    // The amino-acid variable domain per chain, carrying the annotations Lead Selection needs.
    for (const chain of ["A", "B"]) {
      const main = seq(chain, "VDJRegionInFrame");
      expect(main, `main sequence for chain ${chain}`).toBeDefined();
      expect(main!.domain["pl7.app/vdj/scClonotypeChain/index"]).toBe("primary");
      expect(main!.annotations["pl7.app/vdj/isMainSequence"]).toBe("true");
      expect(main!.annotations["pl7.app/vdj/isAssemblingFeature"]).toBe("true");
      // A whole variable domain has no located boundary, so it carries no convention.
      expect(main!.domain["pl7.app/vdj/numberingSchema"]).toBeUndefined();
    }

    // Seven regions per chain, fourteen in all — FR4 included, which is the one every region
    // list in the workspace has historically been missing.
    for (const chain of ["A", "B"]) {
      for (const region of ["FR1", "CDR1", "CDR2", "FR2", "FR3", "FR4", "CDR3"]) {
        const col = seq(chain, region);
        expect(col, `${chain} ${region}`).toBeDefined();
        // Emitted twice: the domain copy buys distinct identity, the annotation copy is what
        // Sequence Liabilities reads to choose its coordinate map.
        expect(col!.domain["pl7.app/vdj/numberingSchema"]).toBe(SCHEME);
        expect(col!.annotations["pl7.app/vdj/numberingSchema"]).toBe(SCHEME);
      }
    }

    // The per-chain annotation status is in the stats only, not a dataset column.
    expect(columns.find((c) => c.name === "pl7.app/vdj/regionAnnotationStatus")).toBeUndefined();

    // The synthetic abundance: the triple Clustering's bundle queries, plus the anchor that makes
    // the dataset selectable. Label and unit say it counts variants.
    const presence = columns.find((c) => c.name === "pl7.app/vdj/uniqueMoleculeCount");
    expect(presence).toBeDefined();
    expect(presence!.valueType).toBe("Long");
    expect(presence!.annotations["pl7.app/isAbundance"]).toBe("true");
    expect(presence!.annotations["pl7.app/abundance/normalized"]).toBe("false");
    expect(presence!.annotations["pl7.app/abundance/isPrimary"]).toBe("true");
    expect(presence!.annotations["pl7.app/isAnchor"]).toBe("true");
    expect(presence!.annotations["pl7.app/abundance/unit"]).toBe("variants");
    expect(presence!.annotations["pl7.app/label"]).toBe("Number of Variants");

    // Exactly one column may claim the anchor and the primary abundance.
    expect(columns.filter((c) => c.annotations["pl7.app/isAnchor"] === "true")).toHaveLength(1);

    // A count of how often a record repeats is never presented as an abundance.
    expect(columns.find((c) => c.name === "pl7.app/vdj/sampleCount")).toBeUndefined();

    // A non-sequence column the scientist accepted: name sanitized, label the raw header,
    // no domain key.
    const affinity = columns.find((c) => c.name.startsWith("pl7.app/vdj/importedProperty/"));
    expect(affinity).toBeDefined();
    expect(affinity!.name).toBe("pl7.app/vdj/importedProperty/Affinity_nM_");
    expect(affinity!.annotations["pl7.app/label"]).toBe("Affinity (nM)");
    // The detected type reaches the emitted column. The panel asks no type question — prerun
    // profiles every row and the UI records the answer when the column is accepted.
    expect(affinity!.valueType).toBe("Double");
    expect(Object.keys(affinity!.domain)).toHaveLength(0);
  },
);

blockTest(
  "refuses to start when the identity column repeats on rows that differ",
  { timeout: 400000 },
  async ({ rawPrj: project, helpers, expect }) => {
    // Whole rows are compared, so all three cases are decided by the file rather than by the
    // mapping. AB-001 twice with different light chains: a conflict. AB-002 twice differing only
    // in `Assay`, a column no property accepts: a conflict too — the id fails to identify the
    // record, and the import would have dropped the second row's values silently. AB-003 twice
    // verbatim: one record stated twice, so it collapses.
    const sndBlockId = await project.addBlock("Samples & Data", SamplesAndDataBlockPointer);
    const sampleId = uniquePlId();
    const datasetId = uniquePlId();
    const fileHandle = await helpers.getLocalFileHandle(
      "./assets/bare-paired-set-duplicate-id.tsv",
    );

    await project.mutateBlockStorage(sndBlockId, {
      operation: "update-block-data",
      value: {
        suggestedImport: false,
        h5adFilesToPreprocess: [],
        seuratFilesToPreprocess: [],
        xsvFilesToPreprocess: [],
        metadata: [],
        sampleIds: [sampleId],
        sampleLabelColumnLabel: "Sample Name",
        sampleLabels: { [sampleId]: "duplicate-id" },
        datasets: [
          {
            id: datasetId,
            label: "Duplicate identity",
            content: { type: "Xsv", xsvType: "tsv", data: { [sampleId]: fileHandle } },
          },
        ],
      },
    });
    await project.runBlock(sndBlockId);
    await helpers.awaitBlockDoneAndGetStableBlockState(sndBlockId, 200000);

    const blockId = await project.addBlock("Import V(D)J Data", ImportVdjBlockPointer);
    const beforePick = (await awaitStableState(project.getBlockState(blockId), 100000)) as {
      outputs?: Record<string, unknown>;
    };
    const rawOptions = beforePick.outputs?.datasetOptions as
      | { value?: { ref: unknown }[] }
      | { ref: unknown }[]
      | undefined;
    const datasetOptions = (Array.isArray(rawOptions) ? rawOptions : (rawOptions?.value ?? [])) as {
      ref: unknown;
    }[];
    expect(datasetOptions.length).toBeGreaterThan(0);

    await project.mutateBlockStorage(blockId, {
      operation: "update-block-data",
      value: blockData({
        subtitleLabel: "duplicate-id",
        customBlockLabel: "",
        datasetRef: datasetOptions[0].ref,
        format: "custom",
        chains: ["IGHeavy", "IGLight"],
        bareSet: {
          identity: "mAb ID",
          chainSelection: "IG",
          sequences: { IGHeavy: "VH", IGLight: "VL" },
          scheme: SCHEME,
        },
        // What the UI mirrors in once prerun answers. Stated here because the mirror is a UI
        // watcher and these tests drive the block directly.
        prerunCheck: {
          check: "columns" as const,
          subject: collisionCheckKey({
            identity: "mAb ID",
            sequences: { IGHeavy: "VH", IGLight: "VL" },
          })!,
          identityCollides: true,
        },
      }),
    });

    const state = (await awaitStableState(project.getBlockState(blockId), 300000)) as {
      outputs?: Record<string, unknown>;
    };

    // The refusal the block's name promises: a colliding id column makes args invalid, so the
    // interface offers no Run. Read from the overview, not the block state — the block state
    // carries outputs, and runnability lives on the overview.
    const overview = (await project.overview.getValue())!;
    const blockOverview = overview.blocks.find((b) => b.id === blockId)!;
    expect(blockOverview.inputsValid).toBe(false);
    expect(blockOverview.canRun).toBe(false);

    type Verdict = { key: string; values: string[] };
    const wrapped = state.outputs?.identityCollisions as { value?: Verdict } | Verdict | undefined;
    const found = (wrapped && "key" in wrapped ? wrapped : wrapped?.value) as Verdict | undefined;

    // Keyed on the id and sequence columns.
    expect(found?.key).toBe(
      collisionCheckKey({ identity: "mAb ID", sequences: { IGHeavy: "VH", IGLight: "VL" } }),
    );
    // A different id column is a different question.
    expect(found?.key).not.toBe(collisionCheckKey({ identity: "VH" }));
    const collisions = found?.values ?? [];

    expect(collisions).toContain("AB-001");
    // Nothing downstream would have shown this one's difference, which is why the check must.
    expect(collisions).toContain("AB-002");
    // Not the verbatim repeat: stating one record twice discards nothing.
    expect(collisions).not.toContain("AB-003");

    // Enforced by the platform, not only by the interface: the platform refuses to render a
    // production from args with an error issue, so an API caller cannot drive a colliding set
    // through either. This was a documented gap while the collision verdict sat outside the gate —
    // args stayed valid, and `runBlock` imported a set that merged records without complaint.
    await expect(project.runBlock(blockId)).rejects.toThrow(
      /"mAb ID" repeats on rows that are not identical/,
    );

    // Drop every sequence and leave only the id: the check does not need them, so a column that
    // does not identify the records is reported at the point it is picked.
    const idOnly = {
      identity: "mAb ID",
      chainSelection: "IG" as const,
      sequences: {},
      scheme: SCHEME,
    };

    await project.mutateBlockStorage(blockId, {
      operation: "update-block-data",
      value: blockData({
        subtitleLabel: "duplicate-id",
        customBlockLabel: "",
        datasetRef: datasetOptions[0].ref,
        format: "custom",
        chains: ["IGHeavy", "IGLight"],
        bareSet: idOnly,
        prerunCheck: {
          check: "columns" as const,
          subject: collisionCheckKey(idOnly)!,
          identityCollides: true,
        },
      }),
    });

    const afterIdOnly = (await awaitStableState(project.getBlockState(blockId), 300000)) as {
      outputs?: Record<string, unknown>;
    };

    const wrappedAfter = afterIdOnly.outputs?.identityCollisions as
      | { value?: Verdict }
      | Verdict
      | undefined;
    const foundAfter = (
      wrappedAfter && "key" in wrappedAfter ? wrappedAfter : wrappedAfter?.value
    ) as Verdict | undefined;

    // Re-checked for the new mapping; no row here lacks a sequence, so the verdict is the same.
    expect(foundAfter?.key).toBe(collisionCheckKey(idOnly));
    const afterCollisions = foundAfter?.values ?? [];
    expect(afterCollisions).toContain("AB-001");
    expect(afterCollisions).toContain("AB-002");
    expect(afterCollisions).not.toContain("AB-003");
  },
);

blockTest(
  "imports a heavy-only set, where ANARCI produces just one bucket",
  { timeout: 600000 },
  async ({ rawPrj: project, helpers, expect }) => {
    // The case that used to fail: with no light chains, ANARCI writes no `_KL.csv`, and the
    // step cannot save a file the run never wrote. The FASTA now carries one reference domain
    // per bucket so both always exist.
    const sndBlockId = await project.addBlock("Samples & Data", SamplesAndDataBlockPointer);
    const sampleId = uniquePlId();
    const datasetId = uniquePlId();
    const fileHandle = await helpers.getLocalFileHandle("./assets/bare-heavy-only.tsv");

    await project.mutateBlockStorage(sndBlockId, {
      operation: "update-block-data",
      value: {
        suggestedImport: false,
        h5adFilesToPreprocess: [],
        seuratFilesToPreprocess: [],
        xsvFilesToPreprocess: [],
        metadata: [],
        sampleIds: [sampleId],
        sampleLabelColumnLabel: "Sample Name",
        sampleLabels: { [sampleId]: "heavy-only" },
        datasets: [
          {
            id: datasetId,
            label: "Heavy only",
            content: { type: "Xsv", xsvType: "tsv", data: { [sampleId]: fileHandle } },
          },
        ],
      },
    });
    await project.runBlock(sndBlockId);
    await helpers.awaitBlockDoneAndGetStableBlockState(sndBlockId, 200000);

    const blockId = await project.addBlock("Import V(D)J Data", ImportVdjBlockPointer);
    const beforePick = (await awaitStableState(project.getBlockState(blockId), 100000)) as {
      outputs?: Record<string, unknown>;
    };
    const rawOptions = beforePick.outputs?.datasetOptions as
      | { value?: { ref: unknown }[] }
      | { ref: unknown }[]
      | undefined;
    const datasetOptions = (Array.isArray(rawOptions) ? rawOptions : (rawOptions?.value ?? [])) as {
      ref: unknown;
    }[];

    await project.mutateBlockStorage(blockId, {
      operation: "update-block-data",
      value: blockData({
        subtitleLabel: "heavy-only",
        customBlockLabel: "",
        datasetRef: datasetOptions[0].ref,
        format: "custom",
        chains: ["IGHeavy"],
        bareSet: {
          identity: "mAb ID",
          chainSelection: "IGHeavy",
          sequences: { IGHeavy: "VH" },
          scheme: SCHEME,
        },
      }),
    });

    await project.runBlock(blockId);
    await helpers.awaitBlockDoneAndGetStableBlockState(blockId, 600000);

    const state = (await awaitStableState(project.getBlockState(blockId), 100000)) as {
      outputs?: Record<string, unknown>;
    };
    const wrapped = state.outputs?.importedColumns as
      | {
          value?: {
            name: string;
            domain: Record<string, string>;
            annotations: Record<string, string>;
          }[];
        }
      | undefined;
    const columns = wrapped?.value ?? [];
    expect(columns.length).toBeGreaterThan(0);

    // One mapped chain is a bulk shape, so no column carries pl7.app/vdj/scClonotypeChain at all.
    // That key is how clonotype-clustering and antibody-sequence-liabilities recognise a dataset
    // holding paired chains in one frame; stamping it here would make both treat this as paired.
    expect(
      columns.filter((c) => c.domain["pl7.app/vdj/scClonotypeChain"] !== undefined),
    ).toHaveLength(0);

    // Seven regions plus the variable domain itself, and nothing invented for the chain the file
    // never had.
    const sequences = columns.filter((c) => c.name === "pl7.app/vdj/sequence");
    expect(sequences).toHaveLength(8);

    // The chain is still named for the reader, on the labels.
    expect(
      sequences.filter((c) => (c.annotations["pl7.app/label"] ?? "").startsWith("Heavy ")),
    ).toHaveLength(8);

    // And the padding references never became records of their own.
    expect(columns.find((c) => c.name === "pl7.app/vdj/uniqueMoleculeCount")).toBeDefined();
  },
);

blockTest(
  "imports a file through the direct door, minting the sample itself",
  { timeout: 600000 },
  async ({ rawPrj: project, helpers, expect, ml }) => {
    // No Samples & Data at all. The block takes the file, mints pl7.app/sampleId for it and
    // labels it with the filename stem, so the emitted shape is the same as through the pool.
    const blockId = await project.addBlock("Import V(D)J Data", ImportVdjBlockPointer);
    const handle = await helpers.getLocalFileHandle("./assets/bare-paired-set.tsv");

    await project.mutateBlockStorage(blockId, {
      operation: "update-block-data",
      value: blockData({
        subtitleLabel: "direct",
        customBlockLabel: "",
        format: "custom",
        chains: ["IGHeavy", "IGLight"],
        fileSource: {
          handle,
          datasetId: "SDIRECT000000000000000001",
          label: "bare-paired-set",
          extension: "tsv",
        },
        bareSet: {
          identity: "mAb ID",
          chainSelection: "IG",
          sequences: { IGHeavy: "VH", IGLight: "VL" },
          scheme: SCHEME,
        },
      }),
    });

    await project.runBlock(blockId);
    await helpers.awaitBlockDoneAndGetStableBlockState(blockId, 600000);

    const state = (await awaitStableState(project.getBlockState(blockId), 100000)) as {
      outputs?: Record<string, unknown>;
    };
    const wrapped = state.outputs?.importedColumns as
      | { value?: { name: string; axes: { name: string }[] }[] }
      | undefined;
    const columns = wrapped?.value ?? [];
    expect(columns.length).toBeGreaterThan(0);

    // The chain dropdowns offer only columns whose sampled values read as variable domains.
    // The fixture's headers are "mAb ID", "VH", "VL", "Affinity (nM)" — a header alone cannot
    // tell which two are sequences, so the workflow samples rows and reads the alphabet. Get
    // this wrong and an antibody's name can be mapped into a sequence slot: it imports
    // cleanly and every record comes back Failed after ANARCI declines to number it.
    const aminoAcid = (state.outputs?.aminoAcidColumns as { value?: string[] } | undefined)?.value;
    expect(aminoAcid).toEqual(["VH", "VL"]);

    // The file door's own column list, separate from the dataset door's, so neither offers
    // columns discovered for the other.
    const fileColumns = (state.outputs?.fileColumns as { value?: string[] } | undefined)?.value;
    expect(fileColumns).toEqual(["mAb ID", "VH", "VL", "Affinity (nM)"]);
    expect(
      (state.outputs?.datasetColumns as { value?: string[] } | undefined)?.value,
    ).toBeUndefined();

    // The same pass types every column, over the whole file rather than a sample. "Affinity (nM)"
    // holds 0.8 / 1.4 / 12.0 / 3.1 / 0.9, so it is Double; the identity and the domains are text.
    const profile = (
      state.outputs?.columnProfile as
        | { value?: { types: Record<string, string>; nucleotide?: string[] } }
        | undefined
    )?.value;
    // VH and VL are protein, so nothing here reads as nucleotides.
    expect(profile?.nucleotide).toEqual([]);
    expect(profile?.types).toEqual({
      "mAb ID": "String",
      VH: "String",
      VL: "String",
      "Affinity (nM)": "Double",
    });

    // The profile names the dataset it came from. The panel reads this to tell this file's columns
    // from the previous file's, still retained while the new one is scanned.
    expect(
      (
        state.outputs?.prerunDatasetValidationInfo as
          | { value?: { door?: string; datasetId?: string } }
          | undefined
      )?.value,
    ).toEqual({ door: "file", datasetId: "SDIRECT000000000000000001" });

    // Indistinguishable from the pool door: same axes, same key, same columns — abundance
    // alone on [sampleId, variantKey], every property of the record on the record axis.
    for (const c of columns) {
      if (c.name === "pl7.app/vdj/uniqueMoleculeCount") {
        expect(c.axes.map((a) => a.name)).toEqual(["pl7.app/sampleId", "pl7.app/variantKey"]);
        continue;
      }
      expect(c.axes.map((a) => a.name)).toEqual(["pl7.app/variantKey"]);
    }
    expect(columns.find((c) => c.name === "pl7.app/vdj/uniqueMoleculeCount")).toBeDefined();
    expect(columns.find((c) => c.name === "pl7.app/vdj/regionAnnotationStatus")).toBeUndefined();

    // A sort saved against a column the current run does not emit must not take the stats
    // output down with it. createPlDataTableV2 throws on the stale reference — the block sees
    // a failed output where a display preference should simply be ignored, and the scientist
    // has no way to clear it from the UI. Reachable whenever the emitted column set changes
    // under a saved sort, which is how the per-chain stats columns broke when the chain became
    // an axis. The table state is view state, so writing it neither invalidates the run nor
    // discards what was already imported.
    await project.mutateBlockStorage(blockId, {
      operation: "update-block-data",
      value: blockData({
        subtitleLabel: "direct",
        customBlockLabel: "",
        format: "custom",
        chains: ["IGHeavy", "IGLight"],
        tableState: {
          ...createPlDataTableStateV2(),
          pTableParams: {
            ...createPlDataTableStateV2().pTableParams,
            sorting: [
              {
                // The real id a project carries after the stats columns stopped being named per
                // chain. It parses as a canonical column id and resolves to nothing, which is
                // the case that must be tolerated. A malformed id is a different matter: V3
                // throws on one, and no gesture in the interface can produce it.
                column: {
                  type: "column",
                  id: '{"name":"regionStatsIGHeavy-notApplicable","resolvePath":["main","stats"]}',
                },
                ascending: true,
                naAndAbsentAreLeastValues: true,
              },
            ],
          },
        },
        fileSource: {
          handle,
          datasetId: "SDIRECT000000000000000001",
          label: "bare-paired-set",
          extension: "tsv",
        },
        bareSet: {
          identity: "mAb ID",
          chainSelection: "IG",
          sequences: { IGHeavy: "VH", IGLight: "VL" },
          scheme: SCHEME,
        },
      }),
    });

    const withStaleSort = (await awaitStableState(project.getBlockState(blockId), 100000)) as {
      outputs?: Record<string, unknown>;
    };
    // One row per mapped chain, which is what the chain axis is for — before it existed the
    // counts were per-chain columns on a single row. Measured through the driver rather than
    // asserted on the model, because the model only carries handles and a table that renders
    // no rows produces exactly the same ones.
    const statsHandle = (state.outputs?.stats as { value?: { fullTableHandle?: PTableHandle } })
      ?.value?.fullTableHandle;
    expect(statsHandle, "statistics table handle").toBeDefined();
    const shape = await ml.driverKit.pFrameDriver.getShape(statsHandle!);
    expect(shape.rows, "a row per mapped chain").toBe(2);
    const stats = withStaleSort.outputs?.stats as { ok?: boolean; value?: unknown } | undefined;
    expect(stats?.ok).toBe(true);
    expect(stats?.value).toBeDefined();
  },
);

// Runs against the PUBLISHED sequence-properties, deliberately. The bare set carries MiXCR's
// axis split precisely so that consumers need no change to read it, and a test against a local
// checkout could not tell the difference between that being true and a fix sitting unmerged
// next door.
blockTest(
  "a bare set reaches and runs Sequence Properties",
  { timeout: 900000 },
  async ({ rawPrj: project, helpers, expect }) => {
    // The first real consumer. Sequence Properties has an `antibody_tcr_universal` branch that
    // reads a variantKey axis carrying pl7.app/vdj/clonotypingRunId — the shape this block now
    // emits — but no producer in the workspace has ever reached it and its own test suite is
    // entirely `it.todo`, so the branch has never executed. This is its first execution.
    const blockId = await project.addBlock("Import V(D)J Data", ImportVdjBlockPointer);
    const handle = await helpers.getLocalFileHandle("./assets/bare-paired-set.tsv");

    await project.mutateBlockStorage(blockId, {
      operation: "update-block-data",
      value: blockData({
        subtitleLabel: "chain",
        customBlockLabel: "",
        format: "custom",
        chains: ["IGHeavy", "IGLight"],
        fileSource: {
          handle,
          datasetId: "SCHAIN0000000000000000001",
          label: "bare-paired-set",
          extension: "tsv",
        },
        bareSet: {
          identity: "mAb ID",
          chainSelection: "IG",
          sequences: { IGHeavy: "VH", IGLight: "VL" },
          scheme: SCHEME,
        },
      }),
    });
    await project.runBlock(blockId);
    await helpers.awaitBlockDoneAndGetStableBlockState(blockId, 600000);

    const propsId = await project.addBlock("Sequence Properties", sequencePropertiesSpec);
    const propsState = (await awaitStableState(project.getBlockState(propsId), 200000)) as {
      outputs?: Record<string, any>;
    };
    const options =
      propsState.outputs?.inputOptions?.value ?? propsState.outputs?.inputOptions ?? [];

    // Reachability is its own condition: an analysis willing to run can simply never be
    // offered the data, and no availability rule catches that.
    expect(options.length).toBeGreaterThan(0);

    await project.mutateBlockStorage(propsId, {
      operation: "update-block-data",
      value: { inputAnchor: options[0].ref, customBlockLabel: "", title: "" },
    });
    await project.runBlock(propsId);
    await helpers.awaitBlockDoneAndGetStableBlockState(propsId, 900000);

    const done = (await awaitStableState(project.getBlockState(propsId), 200000)) as {
      outputs?: Record<string, any>;
    };
    const cols = done.outputs?.propertiesPfCols?.value ?? done.outputs?.propertiesPfCols ?? [];
    console.log("sequence-properties emitted", cols.length, "columns");
    expect(cols.length).toBeGreaterThan(0);
  },
);

// The only test that runs a non-antibody receptor end to end. Everything else about TCR support
// was established by reading — ANARCI's HMM library, its per-chain-type CSV naming, IMGT's
// chain-independence — and reading is not running: until this passed, "TCR works" rested on the
// claim that a _B.csv would appear and our range tables would fit it.
//
// The fixture is four published human αβ TCRs pulled from RCSB PDB — A6 (1AO7), 1G4 (2BNR),
// DMF5 (3QDG) and JM22 (1OGA) — as whole ectodomain chains, constant regions included, because
// that is the shape a real export has. ANARCI locates the variable domain within them.
blockTest(
  "imports a TCR-alpha/beta set, numbered under IMGT",
  { timeout: 600000 },
  async ({ rawPrj: project, helpers, expect, ml }) => {
    const blockId = await project.addBlock("Import V(D)J Data", ImportVdjBlockPointer);
    const handle = await helpers.getLocalFileHandle("./assets/bare-tcrab-set.tsv");

    await project.mutateBlockStorage(blockId, {
      operation: "update-block-data",
      value: blockData({
        format: "custom",
        fileSource: {
          handle,
          datasetId: "STCR00000000000000000001",
          label: "bare-tcrab-set",
          extension: "tsv",
        },
        bareSet: {
          identity: "TCR ID",
          chainSelection: "TCRAB",
          // Beta is slot A — the more diverse chain, per MiXCR's rule.
          sequences: { TCRBeta: "beta", TCRAlpha: "alpha" },
          scheme: "imgt",
        },
      }),
    });

    await project.runBlock(blockId);
    await helpers.awaitBlockDoneAndGetStableBlockState(blockId, 600000);

    const state = (await awaitStableState(project.getBlockState(blockId), 100000)) as {
      outputs?: Record<string, unknown>;
    };
    const columns =
      (
        state.outputs?.importedColumns as
          | {
              value?: {
                name: string;
                domain: Record<string, string>;
                annotations: Record<string, string>;
              }[];
            }
          | undefined
      )?.value ?? [];
    expect(columns.length).toBeGreaterThan(0);

    // Both chains emitted, beta in slot A and alpha in slot B.
    const sequences = columns.filter((c) => c.name === "pl7.app/vdj/sequence");
    const slotA = sequences.filter((c) => c.domain["pl7.app/vdj/scClonotypeChain"] === "A");
    const slotB = sequences.filter((c) => c.domain["pl7.app/vdj/scClonotypeChain"] === "B");
    expect(slotA).toHaveLength(8);
    expect(slotB).toHaveLength(8);
    expect(slotA.every((c) => (c.annotations["pl7.app/label"] ?? "").startsWith("Beta "))).toBe(
      true,
    );
    expect(slotB.every((c) => (c.annotations["pl7.app/label"] ?? "").startsWith("Alpha "))).toBe(
      true,
    );

    // The axis says which receptor, and every region column records IMGT.
    const abundance = columns.find((c) => c.name === "pl7.app/vdj/uniqueMoleculeCount");
    expect(abundance).toBeDefined();
    const regions = sequences.filter((c) => c.domain["pl7.app/vdj/numberingSchema"] !== undefined);
    expect(regions.length).toBe(14);
    expect(regions.every((c) => c.domain["pl7.app/vdj/numberingSchema"] === "imgt")).toBe(true);

    // The regions were located, not merely declared: all four rows imported, none left out,
    // none numbered as the other chain.
    expect(await recordStats(project, blockId, ml)).toEqual({
      recordCount: 4,
      recordsWithoutId: 0,
      recordsWithRepeatedId: 0,
      recordsWithoutSequence: 0,
      recordsFailedToAnnotate: 0,
    });
    const statsHandle = (state.outputs?.stats as { value?: { fullTableHandle?: PTableHandle } })
      ?.value?.fullTableHandle;
    expect(statsHandle).toBeDefined();
    const driver = ml.driverKit.pFrameDriver;
    const statSpecs = await driver.getSpec(statsHandle!);
    const disagreed = statSpecs.findIndex(
      (c) => c.type === "column" && c.spec.name.endsWith("/chainDisagreedCount"),
    );
    const counts = await driver.getData(statsHandle!, [disagreed]);
    expect(Array.from(counts[0].data as Int32Array)).toEqual([0, 0]);
  },
);

blockTest(
  "imports a workbook, converted before anything reads it",
  { timeout: 600000 },
  async ({ rawPrj: project, helpers, expect }) => {
    // The same panel as an .xlsx, with a title line above the header — which is what workbooks
    // actually look like, and what the converter's header-row heuristic is for. Nothing
    // downstream of the conversion knows the file was ever a workbook.
    const blockId = await project.addBlock("Import V(D)J Data", ImportVdjBlockPointer);
    const handle = await helpers.getLocalFileHandle("./assets/bare-paired-set.xlsx");

    await project.mutateBlockStorage(blockId, {
      operation: "update-block-data",
      value: blockData({
        subtitleLabel: "workbook",
        customBlockLabel: "",
        format: "custom",
        chains: ["IGHeavy", "IGLight"],
        fileSource: {
          handle,
          datasetId: "SXLSX00000000000000000001",
          label: "bare-paired-set",
          extension: "xlsx",
        },
        bareSet: {
          identity: "mAb ID",
          chainSelection: "IG",
          sequences: { IGHeavy: "VH", IGLight: "VL" },
          scheme: SCHEME,
        },
      }),
    });

    await project.runBlock(blockId);
    await helpers.awaitBlockDoneAndGetStableBlockState(blockId, 600000);

    const state = (await awaitStableState(project.getBlockState(blockId), 100000)) as {
      outputs?: Record<string, unknown>;
    };
    const wrapped = state.outputs?.importedColumns as
      | { value?: { name: string; domain: Record<string, string> }[] }
      | undefined;
    const columns = wrapped?.value ?? [];

    // Same emitted shape as the tsv of the same panel: the title row was skipped, the real
    // header was used, and the mapping resolved against it.
    expect(columns.length).toBeGreaterThan(0);
    expect(columns.find((c) => c.name === "pl7.app/vdj/uniqueMoleculeCount")).toBeDefined();
    expect(columns.find((c) => c.name === "pl7.app/vdj/regionAnnotationStatus")).toBeUndefined();
    expect(columns.find((c) => c.name.startsWith("pl7.app/vdj/importedProperty/"))).toBeUndefined();
  },
);

// Germline genes the file already carries, emitted under the spec gene-usage consumers query
// for. The fixture covers the three value shapes: an allele-qualified call, a species-prefixed
// call without allele, and a blank V — which must not drop the record, since the key is the id.
blockTest(
  "imports V and J genes a bare set supplies, per chain",
  { timeout: 600000 },
  async ({ rawPrj: project, helpers, expect }) => {
    const blockId = await project.addBlock("Import V(D)J Data", ImportVdjBlockPointer);
    const handle = await helpers.getLocalFileHandle("./assets/bare-paired-set-genes.tsv");

    await project.mutateBlockStorage(blockId, {
      operation: "update-block-data",
      value: blockData({
        subtitleLabel: "genes",
        customBlockLabel: "",
        format: "custom",
        chains: ["IGHeavy", "IGLight"],
        fileSource: {
          handle,
          datasetId: "SGENES000000000000000001",
          label: "bare-paired-set-genes",
          extension: "tsv",
        },
        bareSet: {
          identity: "mAb ID",
          chainSelection: "IG",
          sequences: { IGHeavy: "VH", IGLight: "VL" },
          genes: {
            IGHeavy: { v: "VH V call", j: "VH J call" },
            IGLight: { v: "VL V call", j: "VL J call" },
          },
          scheme: SCHEME,
        },
      }),
    });
    await project.runBlock(blockId);
    await helpers.awaitBlockDoneAndGetStableBlockState(blockId, 600000);

    const state = (await awaitStableState(project.getBlockState(blockId), 100000)) as {
      outputs?: Record<string, unknown>;
    };
    type Emitted = {
      name: string;
      domain: Record<string, string>;
      annotations: Record<string, string>;
      axes: { name: string }[];
    };
    const wrapped = state.outputs?.importedColumns as { value?: Emitted[] } | Emitted[] | undefined;
    const columns = (Array.isArray(wrapped) ? wrapped : (wrapped?.value ?? [])) as Emitted[];

    const gene = (name: string, reference: string, chain: string) =>
      columns.filter(
        (c) =>
          c.name === name &&
          c.domain["pl7.app/vdj/reference"] === reference &&
          c.domain["pl7.app/vdj/scClonotypeChain"] === chain,
      );

    for (const name of ["pl7.app/vdj/geneHit", "pl7.app/vdj/geneHitWithAllele"]) {
      for (const reference of ["VGene", "JGene"]) {
        for (const chain of ["A", "B"]) {
          const found = gene(name, reference, chain);
          // Exactly one: heavy and light must be distinct specs or they dedupe into one column.
          expect(found, `${name} ${reference} ${chain}`).toHaveLength(1);
          // A record property, on the record axis alone — the axis gene-usage anchors on.
          expect(found[0].axes.map((a) => a.name)).toEqual(["pl7.app/variantKey"]);
        }
      }
    }
    expect(gene("pl7.app/vdj/geneHit", "VGene", "B")[0].annotations["pl7.app/label"]).toBe(
      "Light V Gene",
    );
  },
);

// Prerun reports rows without a sequence or an id (empty or whitespace) and verbatim repeats.
// The run then counts records read and left out, once per sample rather than per chain.
blockTest(
  "reports rows without a sequence and identical rows before the run",
  { timeout: 600000 },
  async ({ rawPrj: project, helpers, expect, ml }) => {
    const blockId = await project.addBlock("Import V(D)J Data", ImportVdjBlockPointer);
    const handle = await helpers.getLocalFileHandle("./assets/bare-set-row-report.tsv");
    const bareSet = {
      identity: "mAb ID",
      chainSelection: "IG" as const,
      sequences: { IGHeavy: "VH", IGLight: "VL" },
      scheme: SCHEME,
    };

    await project.mutateBlockStorage(blockId, {
      operation: "update-block-data",
      value: blockData({
        subtitleLabel: "row-report",
        customBlockLabel: "",
        format: "custom",
        chains: ["IGHeavy", "IGLight"],
        fileSource: {
          handle,
          datasetId: "SROWREPORT00000000000001",
          label: "bare-set-row-report",
          extension: "tsv",
        },
        bareSet,
      }),
    });

    type Report = {
      key: string;
      rowCount: number;
      missingSequence: number;
      missingId: number;
      missingIds: string[];
      collapsed: { id: string; rows: number }[];
    };
    const state = (await awaitStableState(project.getBlockState(blockId), 200000)) as {
      outputs?: Record<string, unknown>;
    };
    const wrapped = state.outputs?.rowReport as { value?: Report } | Report | undefined;
    const report = (wrapped && "key" in wrapped ? wrapped : wrapped?.value) as Report | undefined;

    expect(report?.key).toBe(rowReportKey(bareSet));
    expect(report?.rowCount).toBe(10);
    expect(report?.missingSequence).toBe(2);
    // One empty id, one whitespace-only; both rows differ and still are no collision.
    expect(report?.missingId).toBe(2);
    expect(report?.missingIds).toEqual(["AB-010", "AB-011"]);
    // Most repeated first.
    expect(report?.collapsed).toEqual([
      { id: "AB-001", rows: 3 },
      { id: "AB-002", rows: 2 },
    ]);

    // Ten rows: two without an id, three repeats of AB-001 and AB-002, and AB-010 and AB-011
    // each miss a chain. Three are imported.
    await project.runBlock(blockId);
    await helpers.awaitBlockDoneAndGetStableBlockState(blockId, 600000);
    expect(await recordStats(project, blockId, ml)).toEqual({
      recordCount: 10,
      recordsWithoutId: 2,
      recordsWithRepeatedId: 3,
      recordsWithoutSequence: 2,
      recordsFailedToAnnotate: 0,
    });
  },
);

// An id with an incomplete row (no light sequence) and a complete one is not a collision: the
// incomplete row is ignored, and the collapse keeps the complete one even though it comes second.
// Two complete rows with an empty and a whitespace-only id are dropped, not merged into a record.
blockTest(
  "keeps the complete row of an id that also has a row without a sequence",
  { timeout: 600000 },
  async ({ rawPrj: project, helpers, expect, ml }) => {
    const blockId = await project.addBlock("Import V(D)J Data", ImportVdjBlockPointer);
    const handle = await helpers.getLocalFileHandle("./assets/bare-set-incomplete-duplicate.tsv");
    const bareSet = {
      identity: "mAb ID",
      chainSelection: "IG" as const,
      sequences: { IGHeavy: "VH", IGLight: "VL" },
      scheme: SCHEME,
    };
    await project.mutateBlockStorage(blockId, {
      operation: "update-block-data",
      value: blockData({
        subtitleLabel: "incomplete-duplicate",
        customBlockLabel: "",
        format: "custom",
        chains: ["IGHeavy", "IGLight"],
        fileSource: {
          handle,
          datasetId: "SINCOMPLETEDUP0000000001",
          label: "bare-set-incomplete-duplicate",
          extension: "tsv",
        },
        bareSet,
      }),
    });

    type Verdict = { key: string; values: string[] };
    const before = (await awaitStableState(project.getBlockState(blockId), 200000)) as {
      outputs?: Record<string, unknown>;
    };
    const wrapped = before.outputs?.identityCollisions as { value?: Verdict } | Verdict | undefined;
    const verdict = (wrapped && "key" in wrapped ? wrapped : wrapped?.value) as Verdict | undefined;
    expect(verdict?.key).toBe(collisionCheckKey(bareSet));
    expect(verdict?.values).toEqual([]);

    await project.runBlock(blockId);
    await helpers.awaitBlockDoneAndGetStableBlockState(blockId, 600000);

    // Both records imported: had the incomplete row won the collapse, AB-001 would be left out
    // for a missing sequence; had the id-less rows been kept, there would be a third record.
    expect(await recordStats(project, blockId, ml)).toEqual({
      recordCount: 5,
      recordsWithoutId: 2,
      recordsWithRepeatedId: 1,
      recordsWithoutSequence: 0,
      recordsFailedToAnnotate: 0,
    });
  },
);

// A header-only file still gets a row report, so the panel stops waiting on it.
blockTest(
  "reports a header-only file as zero rows",
  { timeout: 300000 },
  async ({ rawPrj: project, helpers, expect }) => {
    const blockId = await project.addBlock("Import V(D)J Data", ImportVdjBlockPointer);
    const handle = await helpers.getLocalFileHandle("./assets/bare-set-header-only.tsv");
    const bareSet = {
      identity: "mAb ID",
      chainSelection: "IG" as const,
      sequences: { IGHeavy: "VH", IGLight: "VL" },
      scheme: SCHEME,
    };
    await project.mutateBlockStorage(blockId, {
      operation: "update-block-data",
      value: blockData({
        subtitleLabel: "header-only",
        customBlockLabel: "",
        format: "custom",
        chains: ["IGHeavy", "IGLight"],
        fileSource: {
          handle,
          datasetId: "SHEADERONLY0000000000001",
          label: "bare-set-header-only",
          extension: "tsv",
        },
        bareSet,
      }),
    });

    type Report = { key: string; rowCount: number; missingSequence: number; missingId: number };
    const state = (await awaitStableState(project.getBlockState(blockId), 200000)) as {
      outputs?: Record<string, unknown>;
    };
    const wrapped = state.outputs?.rowReport as { value?: Report } | Report | undefined;
    const report = (wrapped && "key" in wrapped ? wrapped : wrapped?.value) as Report | undefined;
    expect(report?.key).toBe(rowReportKey(bareSet));
    expect(report?.rowCount).toBe(0);
    expect(report?.missingSequence).toBe(0);
    expect(report?.missingId).toBe(0);
  },
);

// Ids holding a tab, a newline or a quote come back intact through the report TSVs.
blockTest(
  "names ids with a tab, newline or quote correctly",
  { timeout: 300000 },
  async ({ rawPrj: project, helpers, expect }) => {
    const blockId = await project.addBlock("Import V(D)J Data", ImportVdjBlockPointer);
    const handle = await helpers.getLocalFileHandle("./assets/bare-set-quoted-ids.csv");
    const bareSet = {
      identity: "mAb ID",
      chainSelection: "IG" as const,
      sequences: { IGHeavy: "VH", IGLight: "VL" },
      scheme: SCHEME,
    };
    await project.mutateBlockStorage(blockId, {
      operation: "update-block-data",
      value: blockData({
        subtitleLabel: "quoted-ids",
        customBlockLabel: "",
        format: "custom",
        chains: ["IGHeavy", "IGLight"],
        fileSource: {
          handle,
          datasetId: "SQUOTEDIDS00000000000001",
          label: "bare-set-quoted-ids",
          extension: "csv",
        },
        bareSet,
      }),
    });

    type Report = {
      key: string;
      missingIds: string[];
      collapsed: { id: string; rows: number }[];
    };
    const state = (await awaitStableState(project.getBlockState(blockId), 200000)) as {
      outputs?: Record<string, unknown>;
    };
    const wrapped = state.outputs?.rowReport as { value?: Report } | Report | undefined;
    const report = (wrapped && "key" in wrapped ? wrapped : wrapped?.value) as Report | undefined;
    expect(report?.key).toBe(rowReportKey(bareSet));
    expect(report?.missingIds).toEqual(["AB\n2"]);
    expect(report?.collapsed).toEqual([{ id: 'AB "1"\tX', rows: 2 }]);
  },
);

// Each file drops one contig for a different flag: high_confidence before 6.0, is_cell after
for (const [label, asset] of [
  ["pre-6.0", "cellranger-legacy-contigs.csv"],
  ["6.0+", "cellranger-contigs.csv"],
]) {
  blockTest(
    `imports a ${label} Cell Ranger contig file, cells only`,
    { timeout: 600000 },
    async ({ rawPrj: project, helpers, expect, ml }) => {
      const sndBlockId = await project.addBlock("Samples & Data", SamplesAndDataBlockPointer);
      const sampleId = uniquePlId();
      const fileHandle = await helpers.getLocalFileHandle(`./assets/${asset}`);
      await project.mutateBlockStorage(sndBlockId, {
        operation: "update-block-data",
        value: {
          suggestedImport: false,
          h5adFilesToPreprocess: [],
          seuratFilesToPreprocess: [],
          metadata: [],
          sampleIds: [sampleId],
          sampleLabelColumnLabel: "Sample Name",
          sampleLabels: { [sampleId]: "cellranger" },
          datasets: [
            {
              id: uniquePlId(),
              label: "Cell Ranger",
              content: { type: "Xsv", xsvType: "csv", data: { [sampleId]: fileHandle } },
            },
          ],
        },
      });
      await project.runBlock(sndBlockId);
      await helpers.awaitBlockDoneAndGetStableBlockState(sndBlockId, 200000);

      const blockId = await project.addBlock("Import V(D)J Data", ImportVdjBlockPointer);
      const beforePick = (await awaitStableState(project.getBlockState(blockId), 100000)) as {
        outputs?: { datasetOptions?: { value?: { ref: unknown }[] } };
      };
      const [option] = beforePick.outputs?.datasetOptions?.value ?? [];
      expect(option).toBeDefined();
      const datasetRef = option.ref as PlRef;

      await project.mutateBlockStorage(blockId, {
        operation: "update-block-data",
        value: blockData({
          defaultBlockLabel: "cellranger",
          customBlockLabel: "",
          datasetRef,
          format: "cellranger",
          chains: ["IGHeavy", "IGLight"],
          prerunCheck: {
            check: "dataset",
            subject: datasetCheckKey({ datasetRef, format: "cellranger" }),
            columnsPresent: true,
          },
        }),
      });
      await project.runBlock(blockId);
      await helpers.awaitBlockDoneAndGetStableBlockState(blockId, 600000);

      const state = (await awaitStableState(project.getBlockState(blockId), 100000)) as {
        outputs?: Record<string, unknown>;
      };
      const handleStats = (state.outputs?.stats as { value?: { fullTableHandle?: PTableHandle } })
        ?.value?.fullTableHandle;
      expect(handleStats, "statistics table handle").toBeDefined();

      const specs = await ml.driverKit.pFrameDriver.getSpec(handleStats!);
      const counts: Record<string, unknown> = {};
      for (const [i, s] of specs.entries()) {
        if (s.type !== "column") continue;
        const [vector] = await ml.driverKit.pFrameDriver.getData(handleStats!, [i]);
        if (s.spec.name === "pl7.app/vdj/stat/clonotypeCount") {
          counts[s.spec.domain?.["pl7.app/vdj/chain"] ?? ""] = Number(vector.data[0]);
        } else if (s.spec.name === "pl7.app/vdj/stat/recordsNotCell") {
          counts.notCell = Number(vector.data[0]);
        }
      }
      expect(counts).toEqual({ IGHeavy: 1, IGLight: 1, notCell: 1 });
    },
  );
}

// MiXCR marks a region its clone does not reach as region_not_covered and leaves a zero-length one
// empty. Two IGHV1-69 clones with an empty CDR1 differ only in FR1, one clone misses FR1, one
// misses CDR3 and one has a stop codon in it.
blockTest(
  "imports a MiXCR export by its widest region, or by CDR3 when asked",
  { timeout: 600000 },
  async ({ rawPrj: project, helpers, expect, ml }) => {
    const sndBlockId = await project.addBlock("Samples & Data", SamplesAndDataBlockPointer);
    const sampleId = uniquePlId();
    await project.mutateBlockStorage(sndBlockId, {
      operation: "update-block-data",
      value: {
        suggestedImport: false,
        h5adFilesToPreprocess: [],
        seuratFilesToPreprocess: [],
        metadata: [],
        sampleIds: [sampleId],
        sampleLabelColumnLabel: "Sample Name",
        sampleLabels: { [sampleId]: "mixcr" },
        datasets: [
          {
            id: uniquePlId(),
            label: "MiXCR",
            content: {
              type: "Xsv",
              xsvType: "tsv",
              data: { [sampleId]: await helpers.getLocalFileHandle("./assets/mixcr-regions.tsv") },
            },
          },
        ],
      },
    });
    await project.runBlock(sndBlockId);
    await helpers.awaitBlockDoneAndGetStableBlockState(sndBlockId, 200000);

    const counts = async (assemblingFeature?: string) => {
      const blockId = await project.addBlock("Import V(D)J Data", ImportVdjBlockPointer);
      const beforePick = (await awaitStableState(project.getBlockState(blockId), 100000)) as {
        outputs?: { datasetOptions?: { value?: { ref: unknown }[] } };
      };
      const [option] = beforePick.outputs?.datasetOptions?.value ?? [];
      const datasetRef = option.ref as PlRef;
      await project.mutateBlockStorage(blockId, {
        operation: "update-block-data",
        value: blockData({
          datasetRef,
          format: "mixcr",
          chains: ["IGHeavy"],
          assemblingFeature,
          prerunCheck: {
            check: "dataset",
            subject: datasetCheckKey({ datasetRef, format: "mixcr" }),
            columnsPresent: true,
          },
        }),
      });
      await project.runBlock(blockId);
      await helpers.awaitBlockDoneAndGetStableBlockState(blockId, 600000);

      return statCounts(project, blockId, ml);
    };

    // The empty CDR1 is a region of zero length: both clones stay, rather than meeting on a blank key
    expect(await counts()).toMatchObject({
      recordCount: 6,
      recordsWithoutCdr3: 1,
      recordsNotCoveringAssemblingFeature: 1,
      recordsNotProductive: 1,
      clonotypeCount: 3,
    });
    // Keyed on CDR3 the FR1-less clone is kept and joins its CDR3, as do the two FR1 variants
    const byCdr3 = await counts("CDR3");
    expect(byCdr3).toMatchObject({ recordCount: 6, recordsWithoutCdr3: 1, clonotypeCount: 2 });
    expect(byCdr3.recordsNotCoveringAssemblingFeature).toBeUndefined();
  },
);

// Adaptive v2: templates filled and reads written as null; a V gene unresolved among ties keeps its
// family; an out-of-frame rearrangement has no amino acids; one row resolves no V at all.
blockTest(
  "imports an immunoSEQ export, unresolved genes by their family",
  { timeout: 600000 },
  async ({ rawPrj: project, helpers, expect, ml }) => {
    const sndBlockId = await project.addBlock("Samples & Data", SamplesAndDataBlockPointer);
    const sampleId = uniquePlId();
    await project.mutateBlockStorage(sndBlockId, {
      operation: "update-block-data",
      value: {
        suggestedImport: false,
        h5adFilesToPreprocess: [],
        seuratFilesToPreprocess: [],
        metadata: [],
        sampleIds: [sampleId],
        sampleLabelColumnLabel: "Sample Name",
        sampleLabels: { [sampleId]: "immunoseq" },
        datasets: [
          {
            id: uniquePlId(),
            label: "immunoSEQ",
            content: {
              type: "Xsv",
              xsvType: "tsv",
              data: { [sampleId]: await helpers.getLocalFileHandle("./assets/immunoseq-v2.tsv") },
            },
          },
        ],
      },
    });
    await project.runBlock(sndBlockId);
    await helpers.awaitBlockDoneAndGetStableBlockState(sndBlockId, 200000);

    const blockId = await project.addBlock("Import V(D)J Data", ImportVdjBlockPointer);
    const beforePick = (await awaitStableState(project.getBlockState(blockId), 100000)) as {
      outputs?: { datasetOptions?: { value?: { ref: unknown }[] } };
    };
    const [option] = beforePick.outputs?.datasetOptions?.value ?? [];
    const datasetRef = option.ref as PlRef;
    await project.mutateBlockStorage(blockId, {
      operation: "update-block-data",
      value: blockData({
        datasetRef,
        format: "immunoSeq",
        chains: ["TCRBeta"],
        prerunCheck: {
          check: "dataset",
          subject: datasetCheckKey({ datasetRef, format: "immunoSeq" }),
          columnsPresent: true,
        },
      }),
    });
    await project.runBlock(blockId);
    await helpers.awaitBlockDoneAndGetStableBlockState(blockId, 600000);

    expect(await statCounts(project, blockId, ml)).toMatchObject({
      recordCount: 4,
      recordsWithoutVGene: 1,
      recordsNotProductive: 1,
      clonotypeCount: 2,
      readCount: 15,
    });
  },
);

// QIAseq's clonotypes table without its analytical-threshold column: the least strict UMI threshold
// is the count. One beta row, one alpha row with a stop codon and one with no V call.
blockTest(
  "imports a QIAseq clonotypes table, counting UMIs at the least strict threshold",
  { timeout: 600000 },
  async ({ rawPrj: project, helpers, expect, ml }) => {
    const sndBlockId = await project.addBlock("Samples & Data", SamplesAndDataBlockPointer);
    const sampleId = uniquePlId();
    await project.mutateBlockStorage(sndBlockId, {
      operation: "update-block-data",
      value: {
        suggestedImport: false,
        h5adFilesToPreprocess: [],
        seuratFilesToPreprocess: [],
        metadata: [],
        sampleIds: [sampleId],
        sampleLabelColumnLabel: "Sample Name",
        sampleLabels: { [sampleId]: "qiaseq" },
        datasets: [
          {
            id: uniquePlId(),
            label: "QIAseq",
            content: {
              type: "Xsv",
              xsvType: "tsv",
              data: {
                [sampleId]: await helpers.getLocalFileHandle("./assets/qiaseq-clonotypes.tsv"),
              },
            },
          },
        ],
      },
    });
    await project.runBlock(sndBlockId);
    await helpers.awaitBlockDoneAndGetStableBlockState(sndBlockId, 200000);

    const blockId = await project.addBlock("Import V(D)J Data", ImportVdjBlockPointer);
    const beforePick = (await awaitStableState(project.getBlockState(blockId), 100000)) as {
      outputs?: { datasetOptions?: { value?: { ref: unknown }[] } };
    };
    const [option] = beforePick.outputs?.datasetOptions?.value ?? [];
    const datasetRef = option.ref as PlRef;
    await project.mutateBlockStorage(blockId, {
      operation: "update-block-data",
      value: blockData({
        datasetRef,
        format: "qiagen",
        chains: ["TCRAlpha"],
        prerunCheck: {
          check: "dataset",
          subject: datasetCheckKey({ datasetRef, format: "qiagen" }),
          columnsPresent: true,
        },
      }),
    });
    await project.runBlock(blockId);
    await helpers.awaitBlockDoneAndGetStableBlockState(blockId, 600000);

    expect(await statCounts(project, blockId, ml)).toMatchObject({
      recordCount: 5,
      recordsWithoutVGene: 1,
      recordsNotProductive: 1,
      clonotypeCount: 2,
      umiCount: 15,
    });
  },
);

// A custom mapping of a MiXCR-style file whose regions are separate columns. Two IGHV1-69 rows have
// an empty (zero-length) CDR1, one of them FR1 not covered; one row has a stop codon, one no V call.
blockTest(
  "imports a custom mapping keyed on assembled regions, or on regions and CDR3 aa",
  { timeout: 600000 },
  async ({ rawPrj: project, helpers, expect, ml }) => {
    const sndBlockId = await project.addBlock("Samples & Data", SamplesAndDataBlockPointer);
    const sampleId = uniquePlId();
    await project.mutateBlockStorage(sndBlockId, {
      operation: "update-block-data",
      value: {
        suggestedImport: false,
        h5adFilesToPreprocess: [],
        seuratFilesToPreprocess: [],
        metadata: [],
        sampleIds: [sampleId],
        sampleLabelColumnLabel: "Sample Name",
        sampleLabels: { [sampleId]: "custom" },
        datasets: [
          {
            id: uniquePlId(),
            label: "Custom",
            content: {
              type: "Xsv",
              xsvType: "tsv",
              data: { [sampleId]: await helpers.getLocalFileHandle("./assets/custom-regions.tsv") },
            },
          },
        ],
      },
    });
    await project.runBlock(sndBlockId);
    await helpers.awaitBlockDoneAndGetStableBlockState(sndBlockId, 200000);

    const counts = async (customMapping: Record<string, string>) => {
      const blockId = await project.addBlock("Import V(D)J Data", ImportVdjBlockPointer);
      const beforePick = (await awaitStableState(project.getBlockState(blockId), 100000)) as {
        outputs?: { datasetOptions?: { value?: { ref: unknown }[] } };
      };
      const [option] = beforePick.outputs?.datasetOptions?.value ?? [];
      const datasetRef = option.ref as PlRef;
      await project.mutateBlockStorage(blockId, {
        operation: "update-block-data",
        value: blockData({
          datasetRef,
          format: "custom",
          chains: ["IGHeavy"],
          customMapping: { "v-gene": "v", "j-gene": "j", "read-count": "count", ...customMapping },
          primaryCountType: "read",
        }),
      });
      await project.runBlock(blockId);
      await helpers.awaitBlockDoneAndGetStableBlockState(blockId, 600000);

      return statCounts(project, blockId, ml);
    };

    const regions = {
      "fr1-nt": "fr1",
      "cdr1-nt": "cdr1",
      "fr2-nt": "fr2",
      "cdr2-nt": "cdr2",
      "fr3-nt": "fr3",
    };
    // The empty CDR1 is zero length and keyed; the uncovered FR1 is counted, not keyed on a blank
    expect(await counts({ ...regions, "cdr3-nt": "cdr3", "cdr3-aa": "cdr3_aa" })).toMatchObject({
      recordCount: 5,
      recordsWithoutVGene: 1,
      recordsNotCoveringAssemblingFeature: 1,
      recordsNotProductive: 1,
      clonotypeCount: 2,
    });
    // Without CDR3 nt the regions and CDR3 aa are keyed as they are; this mapping used to fail the run
    expect(await counts({ ...regions, "cdr3-aa": "cdr3_aa" })).toMatchObject({
      recordCount: 5,
      recordsWithoutVGene: 1,
      recordsNotProductive: 1,
      clonotypeCount: 3,
    });
  },
);
