<script setup lang="ts">
import type { Modality } from "@platforma-open/milaboratories.import-vdj.model";
import {
  CHAIN_SLOT_LABELS,
  CHAIN_SLOTS,
  forgetMappedColumns,
  forgetPeptideColumns,
  modalityOf,
} from "@platforma-open/milaboratories.import-vdj.model";
import type { ImportFileHandle, PlRef } from "@platforma-sdk/model";
import { getFileNameFromHandle, uniquePlId } from "@platforma-sdk/model";
import canonicalize from "canonicalize";
import { plRefsEqual } from "@platforma-sdk/model";
import {
  PlAccordion,
  PlAccordionSection,
  PlAgDataTableV2,
  PlAlert,
  PlBlockDependencies,
  PlBlockPage,
  PlBtnGhost,
  PlBtnGroup,
  PlBtnSecondary,
  PlDropdown,
  PlDropdownMulti,
  PlFileDialog,
  PlElementList,
  PlMaskIcon24,
  PlSectionSeparator,
  PlSlideModal,
  PlTooltip,
  usePlDataTableSettingsV2,
} from "@platforma-sdk/ui-vue";
import type { ImportedFiles } from "@platforma-sdk/ui-vue";
import { computed, ref, watch } from "vue";
import { useApp } from "../app";
import {
  assemblingFeatureOptions,
  chainsOptions,
  countTypeOptions,
  formatOptionsByModality,
  headerAliases,
  LOAD_FROM_FILE,
  modalityOptions,
  optionalCanonical,
  optionalMutations,
  optionalSequence,
  receptorOptions,
  requiredCanonicalBase,
} from "./constants";
import {
  emptySamplesMessage as buildEmptySamplesMessage,
  featureDropMessage,
  formatLabel,
  missingColumnsMessage,
} from "./messages";
import BareSetForm from "./components/BareSetForm.vue";
import PeptideForm from "./components/PeptideForm.vue";

const app = useApp();

const secondaryTypeOptions = computed(() => {
  const p = app.model.data.primaryCountType;
  if (p === "read") return [{ label: "UMIs", value: "umi" }];
  if (p === "umi") return [{ label: "Reads", value: "read" }];
  return countTypeOptions;
});

// AIRR, bulk or single-cell
const isAirr = computed(
  () => app.model.data.format === "airr" || app.model.data.format === "airr-sc",
);
const isMixcr = computed(
  () => app.model.data.format === "mixcr" || app.model.data.format === "mixcr-sc",
);

const modality = computed(() => modalityOf(app.model.data));

const features = computed(() => app.model.outputs.assemblingFeatures);
const featureLabel = (f?: string) => assemblingFeatureOptions.find((o) => o.value === f)?.label;
const featureOptions = computed(() =>
  assemblingFeatureOptions.filter((o) => features.value?.exported.includes(o.value) ?? true),
);
/** A chosen region the file lacks, or the clones the region drops once prerun has measured the choice. */
const featureWarning = computed(() => {
  const chosen = app.model.data.assemblingFeature ?? undefined;
  const f = features.value;
  if (!f) return "";
  if (chosen && !f.exported.includes(chosen)) {
    return `${featureLabel(chosen)} is not in the file, so clonotypes are keyed on ${featureLabel(f.used)}.`;
  }
  return f.requested === chosen ? featureDropMessage(f.coverage, featureLabel(f.used)) : "";
});
const emptySamplesMessage = computed(() =>
  buildEmptySamplesMessage(app.model.outputs.emptyChainSamples),
);
// Closed alerts reopen when what they say changes
const featureWarningOpen = ref(true);
const emptySamplesOpen = ref(true);
watch(featureWarning, () => (featureWarningOpen.value = true));
watch(emptySamplesMessage, () => (emptySamplesOpen.value = true));

/** Peptide count tables: no chains, their own mapping panel. */
const isPeptide = computed(() => modality.value === "peptide");

/** The format to start from: the data type's only one, or none for the scientist to pick. */
function soleFormat(m: Modality) {
  const options = formatOptionsByModality[m];
  return options.length === 1 ? options[0].value : undefined;
}

/** The data type follows from the format, so switching it resets the format. */
function setModality(m: Modality) {
  const a = app.model.data;
  if (m === modalityOf(a)) return;
  a.format = soleFormat(m);
}

const isSingleCell = computed(
  () =>
    app.model.data.format === "mixcr-sc" ||
    app.model.data.format === "cellranger" ||
    app.model.data.format === "airr-sc",
);

/**
 * A bare set on the dataset door, which only init params can set up. It imports the chains its
 * columns are mapped to, so the chain picker and the custom mapping do not apply.
 */
const datasetBareChains = computed(() => {
  const bare = app.model.data.bareSet;
  if (loadFromFile.value || app.model.data.format !== "custom" || bare === undefined) return "";
  return (CHAIN_SLOTS[bare.chainSelection] ?? []).map((c) => CHAIN_SLOT_LABELS[c]).join(", ");
});

// Keyed on the set of stat columns: a saved layout fixes column order and visibility, so a run
// with different columns starts from their defaults instead of appending them unordered.
const statsSourceId = computed(() => {
  const columns = app.model.outputs.statColumns;
  if (columns === undefined) return undefined;
  return columns.map((c) => c.name + JSON.stringify(c.domain)).sort();
});

const tableSettings = usePlDataTableSettingsV2({
  sourceId: () => statsSourceId.value,
  model: () => app.model.outputs.stats,
});

const setDataset = (datasetRef: PlRef | undefined) => {
  app.model.data.datasetRef = datasetRef;
  // Exactly one door. Picking a dataset clears the file and the reverse, so the two can never
  // both be set and the block never has to guess which the scientist meant.
  if (datasetRef !== undefined) app.model.data.fileSource = undefined;
};

const fileSourceError = ref("");

/**
 * What the block is reading: a dataset from the pool, or a file this block loads itself.
 */
const datasetOptions = computed(() => app.model.outputs.datasetOptions ?? []);

const sourceOptions = computed(() => {
  const opts = datasetOptions.value.map((o) => ({
    label: o.label,
    value: canonicalize(o.ref) as string,
  }));
  // The loaded file appears as a selected entry of its own, so the dropdown always shows what
  // the block is actually reading rather than going blank on the file door.
  const file = app.model.data.fileSource;
  if (file) opts.push({ label: file.label, value: LOAD_FROM_FILE });
  return [...opts, { label: "Load from file…", value: LOAD_FROM_FILE }].filter(
    (o, i, all) => all.findIndex((x) => x.value === o.value) === i,
  );
});

const selectedSource = computed<string | undefined>(() => {
  if (app.model.data.fileSource !== undefined) return LOAD_FROM_FILE;
  const ref = app.model.data.datasetRef;
  return ref ? (canonicalize(ref) as string) : undefined;
});

const fileDialogOpen = ref(false);

function onFilesImported(imported: ImportedFiles) {
  // Cancelling emits nothing, and nothing was cleared on the way in, so the previous selection
  // simply stands.
  if (imported.files.length > 0) void setFile(imported.files[0]);
}

function setSource(value: string | undefined) {
  const a = app.model.data;

  if (value === LOAD_FROM_FILE) {
    // Re-selecting the entry for an already-loaded file reopens the dialog, which is how the
    // scientist swaps the file without first clearing it.
    fileDialogOpen.value = true;
    return;
  }

  fileSourceError.value = "";
  const previous = a.datasetRef;
  a.fileSource = undefined;
  a.bareSet = undefined;
  // The dataset door opens on a clean format choice rather than inheriting one. Without this a
  // block that had been on the file door shows the whole per-format mapping unfurled under a
  // format nobody picked. customMapping is deliberately kept: re-picking a format brings the
  // scientist's own mapping back with it. A data type with one format needs no choice.
  a.format = soleFormat(modalityOf(a));

  if (value === undefined) {
    a.datasetRef = undefined;
    return;
  }
  const picked = datasetOptions.value.find((o) => canonicalize(o.ref) === value);
  // Peptide column names belong to one dataset's files; left in place they would be checked
  // against the next dataset's, which may not have them.
  if (picked === undefined || previous === undefined || !plRefsEqual(previous, picked.ref)) {
    a.peptide = forgetPeptideColumns(a.peptide);
  }
  setDataset(picked?.ref);
}

/** The file door is showing exactly when a file is loaded. No stored flag decides it. */
const loadFromFile = computed(() => app.model.data.fileSource !== undefined);

/**
 * The loaded file is still being profiled — the columns on offer are the previous file's, since
 * the profile outputs are retentive. True between picking a file and its scan finishing.
 */
const fileScanning = computed(() => {
  const file = app.model.data.fileSource;
  if (file === undefined) return false;
  const stamp = app.model.outputs.prerunDatasetValidationInfo;
  return !(stamp?.door === "file" && stamp.datasetId === file.datasetId);
});

/**
 * The selected dataset's columns are still being inferred — {@link fileScanning} for the other
 * door. `datasetColumns` and `validationResult` are retentive, so until then the panel would offer
 * the previous dataset's headers and verdict.
 *
 * Needs a format, which is what the inference is asked about. Not raised on the bare-set path,
 * where prerun answers with collisions and never produces columns, nor for peptides, whose panel
 * waits for their own profile.
 */
const datasetScanning = computed(() => {
  if (loadFromFile.value || isPeptide.value) return false;
  const ref = app.model.data.datasetRef;
  if (ref === undefined || app.model.data.format === undefined) return false;
  if (app.model.data.bareSet !== undefined) return false;
  const stamp = app.model.outputs.prerunDatasetValidationInfo;
  if (stamp?.door !== "dataset" || stamp.datasetRef === undefined) return true;
  return !plRefsEqual(stamp.datasetRef, ref) || stamp.format !== app.model.data.format;
});

/**
 * The columns the import will emit, once known for what is selected now. Only the dataset door
 * produces them, only under a chosen format, and the output is retentive — drop any guard and the
 * list shows the previous dataset's columns, or a heading with nothing under it.
 */
const columnDescriptions = computed(() => {
  if (loadFromFile.value || isPeptide.value || app.model.data.format === undefined) return [];
  if (datasetScanning.value) return [];
  return app.model.outputs.columnDescriptions ?? [];
});

async function setFile(handle: ImportFileHandle | undefined) {
  fileSourceError.value = "";
  const a = app.model.data;
  if (handle === undefined) {
    a.fileSource = undefined;
    return;
  }

  const previous = a.fileSource;
  const name = getFileNameFromHandle(handle);
  // A workbook is identified by its name — there is no first line to read, and the workflow
  // converts it to csv before anything else looks at it. For text files the delimiter is
  // decided from the content workflow-side, so the name only has to distinguish the two kinds.
  const extension: "csv" | "tsv" | "xlsx" = name.toLowerCase().endsWith(".xlsx")
    ? "xlsx"
    : name.toLowerCase().endsWith(".csv")
      ? "csv"
      : "tsv";

  // Re-picking the same file is not a swap: the dialog is also how a file gets re-read, and the
  // handle is derived from the path, so an unchanged handle means the same file.
  const isSwap = previous?.handle !== handle;

  a.fileSource = {
    handle,
    datasetId: isSwap ? uniquePlId() : previous.datasetId,
    label: name.replace(/\.[^.]+$/, ""),
    extension,
  };
  a.datasetRef = undefined;

  // This is what disables Run: a mapping that passed against the last file still satisfies
  // `bareSetValid`.
  if (isSwap) a.bareSet = forgetMappedColumns(a.bareSet);
}

function setReceptors(selected: string[]) {
  const chains: string[] = [];
  if (selected.includes("IG")) {
    chains.push("IGHeavy", "IGLight");
  }
  if (selected.includes("TCRAB")) {
    chains.push("TCRBeta", "TCRAlpha");
  }
  if (selected.includes("TCRGD")) {
    chains.push("TCRDelta", "TCRGamma");
  }
  app.model.data.chains = chains;
}

const selectedReceptors = computed<string[]>({
  get: () => {
    const c = app.model.data.chains ?? [];
    const sel: string[] = [];
    if (c.includes("IGHeavy") || c.includes("IGLight")) sel.push("IG");
    if (c.includes("TCRAlpha") || c.includes("TCRBeta")) sel.push("TCRAB");
    if (c.includes("TCRDelta") || c.includes("TCRGamma")) sel.push("TCRGD");
    return sel;
  },
  set: (val) => setReceptors(val),
});

/**
 * The columns of whatever this block is reading. Each door has its own output — the file door
 * profiles a file we hold, the dataset door takes the pool's inference — so a door never offers
 * columns discovered for the other one. A long table's sample column is not offered: it says which
 * sample a row belongs to.
 */
const headerOptions = computed(() => {
  const columns = loadFromFile.value
    ? app.model.outputs.fileColumns
    : app.model.outputs.datasetColumns;
  const sampleColumn = loadFromFile.value ? undefined : app.model.outputs.sampleColumn;
  return (columns ?? []).filter((h) => h !== sampleColumn).map((h) => ({ label: h, value: h }));
});

function getMapping(key: string): string | undefined {
  const a = app.model.data as unknown as { customMapping?: Record<string, string | undefined> };
  return a.customMapping?.[key];
}
function setMapping(key: string, value: string | undefined) {
  const a = app.model.data as unknown as { customMapping?: Record<string, string> };
  if (!a.customMapping) a.customMapping = {};
  if (value === undefined || value === "") delete a.customMapping[key];
  else a.customMapping[key] = value;
}

/** Map each unmapped column whose header matches a known tool's name. Runs on click only, so block data is never written from an output. */
function suggestColumns() {
  const headers = headerOptions.value.map((o) => o.value);
  const byLower = new Map(headers.map((h) => [h.toLowerCase(), h]));
  let umiFound = false;
  for (const [key, aliases] of Object.entries(headerAliases)) {
    if (getMapping(key)) continue;
    const found = aliases.map((a) => byLower.get(a.toLowerCase())).find((h) => h !== undefined);
    if (found === undefined) continue;
    setMapping(key, found);
    if (key === "umi-count") umiFound = true;
  }
  // A found UMI column is primary, as in the peptide panel; with both counts the other is secondary
  const a = app.model.data;
  if (umiFound || (!getMapping("read-count") && getMapping("umi-count")))
    a.primaryCountType = "umi";
  if (getMapping("read-count") && getMapping("umi-count")) {
    a.secondaryCountType = a.primaryCountType === "umi" ? "read" : "umi";
  }
}

const validationResult = computed(() => app.model.outputs.validationResult);

const validationMessage = computed(() => missingColumnsMessage(validationResult.value));

watch(
  () => app.model.data,
  (args) => {
    if (args.format === "custom") {
      const a = app.model.data as unknown as {
        customMapping?: Record<string, string>;
        primaryCountType?: "read" | "umi";
        secondaryCountType?: "read" | "umi";
      };
      if (!a.customMapping) a.customMapping = {};
      if (!a.primaryCountType) a.primaryCountType = "read";
      if (a.secondaryCountType && a.secondaryCountType === a.primaryCountType)
        a.secondaryCountType = undefined;
      // don't allow same column for read-count and umi
      if (
        a.customMapping["read-count"] !== undefined &&
        a.customMapping["read-count"] === a.customMapping?.["umi-count"]
      ) {
        if (a.primaryCountType === "read") {
          delete a.customMapping["umi-count"];
        } else {
          delete a.customMapping["read-count"];
        }
      }
      // clear not used count type from customMapping
      if (a.primaryCountType === "read" && !a.secondaryCountType) {
        delete a.customMapping["umi-count"];
      }
      if (a.primaryCountType === "umi" && !a.secondaryCountType) {
        delete a.customMapping["read-count"];
      }
    }
  },
  { immediate: true },
);
</script>

<template>
  <PlBlockPage title="Import V(D)J & Peptide Data">
    <PlBlockDependencies />
    <template #append>
      <PlBtnGhost @click.stop="() => (app.model.data.settingsOpen = true)">
        Settings
        <template #append>
          <PlMaskIcon24 name="settings" />
        </template>
      </PlBtnGhost>
    </template>

    <PlSlideModal v-model="app.model.data.settingsOpen">
      <template #title>Settings</template>

      <PlDropdown
        :model-value="selectedSource"
        :options="sourceOptions"
        label="Select dataset"
        clearable
        required
        @update:model-value="(v: string | undefined) => setSource(v)"
      />

      <PlFileDialog
        v-model="fileDialogOpen"
        :extensions="['csv', 'tsv', 'txt', 'xlsx']"
        title="Load sequences from file"
        @import:files="onFilesImported"
      />

      <template v-if="loadFromFile">
        <PlAlert v-if="fileSourceError" type="warn" :style="{ width: '100%' }">
          {{ fileSourceError }}
        </PlAlert>

        <PlAlert v-if="fileScanning" type="info" :style="{ width: '100%' }">
          Checking the file's columns. This can take a moment, please wait...
        </PlAlert>

        <BareSetForm
          v-if="!fileScanning && headerOptions.length > 0"
          :header-options="headerOptions"
        />
      </template>

      <template v-else>
        <PlBtnGroup
          :model-value="modality"
          :options="modalityOptions"
          label="Data type"
          @update:model-value="(v: Modality) => setModality(v)"
        />

        <PlDropdown
          v-model="app.model.data.format"
          :options="formatOptionsByModality[modality]"
          label="Data format"
          required
        />

        <PlDropdown
          v-if="isAirr || isMixcr"
          v-model="app.model.data.assemblingFeature"
          :options="featureOptions"
          label="Assemble clonotypes by"
          :placeholder="
            featureLabel(features?.used) ??
            (isMixcr ? 'Widest region, if under 1% of clones miss it' : 'CDR3')
          "
          clearable
        >
          <template #tooltip>
            Which regions of the receptor the sequencing covers. Rearrangements not covering it are
            discarded and counted.
            <template v-if="isMixcr">
              Left empty, MiXCR clones are keyed on the widest of VDJRegion and FR1 - CDR3, and the
              clones that miss it are discarded. If those are over 1% of the clones with a CDR3, a
              narrower region is used, down to CDR3.
            </template>
          </template>
        </PlDropdown>
        <PlAlert
          v-if="(isAirr || isMixcr) && featureWarning"
          v-model="featureWarningOpen"
          type="warn"
          closeable
          :style="{ width: '100%' }"
        >
          {{ featureWarning }}
        </PlAlert>

        <PlAlert v-if="datasetBareChains" type="info" :style="{ width: '100%' }">
          This block imports a sequence set mapped to {{ datasetBareChains }}. Its chains and
          columns were set when the block was created.
        </PlAlert>
        <template v-else-if="!isPeptide">
          <PlDropdownMulti
            v-if="!isSingleCell"
            v-model="app.model.data.chains"
            :options="chainsOptions"
            label="Chains to import"
            required
          />
          <PlDropdownMulti
            v-else
            v-model="selectedReceptors"
            :options="receptorOptions"
            label="Immune receptors"
            required
          />
        </template>

        <PlAlert v-if="datasetScanning" type="info" :style="{ width: '100%' }">
          Validating the selected columns. This can take a moment, please wait...
        </PlAlert>

        <PlAlert
          v-if="!isPeptide && !datasetScanning && validationMessage"
          type="warn"
          :label="`Invalid ${formatLabel(validationResult?.format)} dataset`"
          :style="{ width: '100%' }"
        >
          {{ validationMessage }}
        </PlAlert>

        <PeptideForm v-if="app.model.data.format === 'peptide-custom'" />

        <template
          v-if="app.model.data.format === 'custom' && !datasetScanning && !datasetBareChains"
        >
          <PlSectionSeparator>Required columns</PlSectionSeparator>
          <PlTooltip v-if="headerOptions.length > 0" class="suggest-columns" position="top">
            <PlBtnSecondary size="small" justify-center @click="suggestColumns"
              >Suggest columns</PlBtnSecondary
            >
            <template #tooltip>
              Fills the empty fields with columns whose names it recognises. Check the choices
              before running.
            </template>
          </PlTooltip>
          <div class="field-col">
            <PlDropdown
              v-for="f in requiredCanonicalBase"
              :key="f.key"
              :model-value="getMapping(f.key)"
              :options="headerOptions"
              :label="f.label"
              clearable
              :required="f.required"
              @update:model-value="
                (v: string | undefined) => setMapping(f.key, v as string | undefined)
              "
            />

            <PlDropdown
              v-model="(app.model.data as any).primaryCountType"
              :options="countTypeOptions"
              label="Primary count type"
              required
            />

            <PlDropdown
              v-if="(app.model.data as any).primaryCountType === 'read'"
              :model-value="getMapping('read-count')"
              :options="headerOptions"
              label="Read count column (primary)"
              clearable
              required
              @update:model-value="
                (v: string | undefined) => setMapping('read-count', v as string | undefined)
              "
            />
            <PlDropdown
              v-if="(app.model.data as any).primaryCountType === 'umi'"
              :model-value="getMapping('umi-count')"
              :options="headerOptions"
              label="UMI count column (primary)"
              clearable
              required
              @update:model-value="
                (v: string | undefined) => setMapping('umi-count', v as string | undefined)
              "
            />
          </div>

          <PlSectionSeparator>Optional columns</PlSectionSeparator>
          <PlAccordion>
            <PlAccordionSection label="Canonical">
              <div class="field-col">
                <PlDropdown
                  v-model="(app.model.data as any).secondaryCountType"
                  :options="secondaryTypeOptions"
                  label="Secondary count type"
                  clearable
                />
                <PlDropdown
                  v-if="(app.model.data as any).secondaryCountType === 'umi'"
                  :model-value="getMapping('umi-count')"
                  :options="headerOptions"
                  label="UMI count column (secondary, optional)"
                  clearable
                  @update:model-value="
                    (v: string | undefined) => setMapping('umi-count', v as string | undefined)
                  "
                />
                <PlDropdown
                  v-if="(app.model.data as any).secondaryCountType === 'read'"
                  :model-value="getMapping('read-count')"
                  :options="headerOptions"
                  label="Read count column (secondary, optional)"
                  clearable
                  @update:model-value="
                    (v: string | undefined) => setMapping('read-count', v as string | undefined)
                  "
                />
                <PlDropdown
                  v-for="f in optionalCanonical"
                  :key="f.key"
                  :model-value="getMapping(f.key)"
                  :options="headerOptions"
                  :label="f.label"
                  clearable
                  @update:model-value="(v: string | undefined) => setMapping(f.key, v)"
                />
              </div>
            </PlAccordionSection>
            <PlAccordionSection label="Sequence">
              <div class="field-col">
                <PlDropdown
                  v-for="f in optionalSequence"
                  :key="f.key"
                  :model-value="getMapping(f.key)"
                  :options="headerOptions"
                  :label="f.label"
                  clearable
                  @update:model-value="
                    (v: string | undefined) => setMapping(f.key, v as string | undefined)
                  "
                />
              </div>
            </PlAccordionSection>
            <PlAccordionSection label="Mutations">
              <div class="field-col">
                <PlDropdown
                  v-for="f in optionalMutations"
                  :key="f.key"
                  :model-value="getMapping(f.key)"
                  :options="headerOptions"
                  :label="f.label"
                  clearable
                  @update:model-value="
                    (v: string | undefined) => setMapping(f.key, v as string | undefined)
                  "
                />
              </div>
            </PlAccordionSection>
          </PlAccordion>
        </template>
      </template>

      <template v-if="columnDescriptions.length > 0">
        <PlSectionSeparator>Columns</PlSectionSeparator>
        The following columns will be imported:
        <PlElementList
          :items="columnDescriptions"
          disable-removing
          disable-dragging
          disable-pinning
          disable-expanding
          disable-collapsing
          disable-toggling
        >
          <template #item-title="{ item }">
            {{ item.label }}
          </template>
          <template #item-content="{ item }">
            {{ item.description }}
          </template>
        </PlElementList>
      </template>
    </PlSlideModal>

    <PlAlert
      v-if="emptySamplesMessage"
      v-model="emptySamplesOpen"
      type="warn"
      label="No clonotypes imported"
      closeable
      :style="{ width: '100%', whiteSpace: 'pre-line' }"
    >
      {{ emptySamplesMessage }}
    </PlAlert>

    <PlAgDataTableV2
      v-model="app.model.data.tableState"
      :settings="tableSettings"
      show-export-button
    />
  </PlBlockPage>
</template>

<style scoped>
.suggest-columns {
  align-self: flex-start;
  width: fit-content;
}
.field-col {
  display: grid;
  grid-template-columns: 1fr;
  gap: 12px;
}
</style>
