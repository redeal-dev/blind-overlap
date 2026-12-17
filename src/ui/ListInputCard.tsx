import { useEffect, useMemo, useRef, useState } from "react";
import { generatePreviewKey, previewTag } from "../crypto/blind";
import { detectCsvHeader, extractColumn, parsePastedText, readCsvFile } from "../protocol/csv";
import { normalizeList, PRESET_LABELS, SAMPLE_LISTS, type NormalizedList, type PresetId } from "../protocol/normalize";

const PLACEHOLDERS: Record<PresetId, string> = {
  domains: "Paste one domain per line, or drop a CSV file here\n\nacme.com\nnorthwind.io\ncontoso.com",
  emails: "Paste one email per line, or drop a CSV file here\n\nsales@contoso.com\npartners@fabrikam.com",
  exact: "Paste one item per line, or drop a CSV file here\n\nContoso Ltd\nFabrikam Inc",
};

const EMPTY: NormalizedList = { entries: [], valid: 0, skipped: 0, duplicates: 0 };

export interface ListInputController {
  text: string;
  setText: (value: string) => void;
  csv: { name: string; rows: string[][] } | null;
  removeCsv: () => void;
  loadFile: (file: File) => Promise<void>;
  dragOver: boolean;
  setDragOver: (v: boolean) => void;
  fileError: string | null;
  analysis: NormalizedList;
  preview: { raw: string; norm: string; code: string | null } | null;
  isTable: boolean;
  columns: number;
  headerRow: string[];
  rowCount: number;
  headers: boolean;
  column: number;
  setHeaders: (v: boolean) => void;
  setColumn: (v: number) => void;
  loadSample: () => void;
}

export function useListInput(presetId: PresetId, sampleParty: "a" | "b" = "a"): ListInputController {
  const [text, setTextState] = useState("");
  const [csv, setCsv] = useState<{ name: string; rows: string[][] } | null>(null);
  const [headerOverride, setHeaderOverride] = useState<boolean | null>(null);
  const [columnOverride, setColumnOverride] = useState<number | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [previewKey, setPreviewKey] = useState<CryptoKey | null>(null);
  const [previewCode, setPreviewCode] = useState<string | null>(null);

  const parsed = useMemo(() => (csv ? { rows: csv.rows, isTable: true } : parsePastedText(text, presetId)), [
    csv,
    text,
    presetId,
  ]);
  const columns = useMemo(() => parsed.rows.reduce((max, row) => Math.max(max, row.length), 0), [parsed.rows]);
  const headerRow = useMemo(() => parsed.rows.find((row) => row.some((c) => c.trim() !== "")) ?? [], [parsed.rows]);
  const rowCount = useMemo(
    () => parsed.rows.filter((row) => row.some((c) => c.trim() !== "")).length,
    [parsed.rows],
  );
  const detected = useMemo(() => detectCsvHeader(parsed.rows, presetId), [parsed.rows, presetId]);
  const headers = parsed.isTable ? (headerOverride ?? detected.header) : false;
  const column = parsed.isTable ? Math.min(columnOverride ?? detected.column, Math.max(0, columns - 1)) : 0;

  const rawItems = useMemo(() => {
    if (parsed.rows.length === 0) return [];
    return parsed.isTable ? extractColumn(parsed.rows, headers, column) : parsed.rows.map((row) => row[0] ?? "");
  }, [parsed, headers, column]);

  const analysis = useMemo(
    () => (rawItems.length === 0 ? EMPTY : normalizeList(presetId, rawItems)),
    [presetId, rawItems],
  );
  const first = analysis.entries[0] ?? null;

  useEffect(() => {
    let alive = true;
    generatePreviewKey()
      .then((key) => {
        if (alive) setPreviewKey(key);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    if (!previewKey || !first) {
      setPreviewCode(null);
      return;
    }
    previewTag(previewKey, presetId, first.norm)
      .then((tag) => {
        if (alive) setPreviewCode(tag);
      })
      .catch(() => {
        if (alive) setPreviewCode(null);
      });
    return () => {
      alive = false;
    };
  }, [previewKey, presetId, first]);

  const resetOverrides = () => {
    setHeaderOverride(null);
    setColumnOverride(null);
    setFileError(null);
  };

  const setText = (value: string) => {
    setTextState(value);
    resetOverrides();
  };

  const loadFile = async (file: File) => {
    setFileError(null);
    try {
      const result = await readCsvFile(file);
      if (result.rows.length === 0) {
        setFileError("That CSV file is empty.");
        return;
      }
      setCsv(result);
      setHeaderOverride(null);
      setColumnOverride(null);
    } catch (err) {
      setFileError(err instanceof Error ? err.message : "Could not read that CSV file.");
    }
  };

  const removeCsv = () => {
    setCsv(null);
    resetOverrides();
  };

  const loadSample = () => {
    setCsv(null);
    setTextState(SAMPLE_LISTS[presetId][sampleParty].join("\n"));
    resetOverrides();
  };

  return {
    text,
    setText,
    csv,
    removeCsv,
    loadFile,
    dragOver,
    setDragOver,
    fileError,
    analysis,
    preview: first ? { raw: first.raw, norm: first.norm, code: previewCode } : null,
    isTable: parsed.isTable,
    columns,
    headerRow,
    rowCount,
    headers,
    column,
    setHeaders: setHeaderOverride,
    setColumn: setColumnOverride,
    loadSample,
  };
}

function columnLabel(index: number, headers: boolean, headerRow: string[]): string {
  const base = `Column ${index + 1}`;
  if (!headers) return base;
  const name = (headerRow[index] ?? "").trim().replace(/\s+/g, " ");
  if (name === "") return base;
  const clipped = name.length > 32 ? name.slice(0, 31) + "…" : name;
  return `${base}: ${clipped}`;
}

export function ListInputCard({
  presetId,
  maxItems,
  controller,
  title = "Your list",
  subtitle,
  titleId,
}: {
  presetId: PresetId;
  maxItems: number;
  controller: ListInputController;
  title?: string;
  subtitle?: string;
  titleId?: string;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const { analysis, preview } = controller;
  const codeText = preview?.code ? `${preview.code.slice(0, 6)}…${preview.code.slice(-4)}` : "…";

  return (
    <div className="list-input">
      <div className="list-input-head">
        <div>
          {controller.csv ? (
            <span id={titleId} className="list-title">
              {title}
            </span>
          ) : (
            <label id={titleId} htmlFor="list-textarea" className="list-title">
              {title}
            </label>
          )}
          {subtitle && <p className="card-sub">{subtitle}</p>}
        </div>
        <div className="list-actions">
          <button type="button" className="btn btn-ghost btn-small" onClick={() => controller.loadSample()}>
            Load sample
          </button>
          <button type="button" className="btn btn-ghost btn-small" onClick={() => fileInput.current?.click()}>
            Upload CSV
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".csv,text/csv"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void controller.loadFile(file);
            }}
          />
        </div>
      </div>

      {controller.csv ? (
        <div className="file-chip">
          <div className="file-chip-info">
            <span className="file-name">{controller.csv.name}</span>
            <span className="file-meta">
              {controller.rowCount} {controller.rowCount === 1 ? "row" : "rows"}
              {controller.columns >= 2 ? `, ${controller.columns} columns` : ""}
            </span>
          </div>
          <button type="button" className="btn btn-secondary btn-small" onClick={() => controller.removeCsv()}>
            Remove CSV
          </button>
        </div>
      ) : (
        <textarea
          id="list-textarea"
          className={`textarea${controller.dragOver ? " textarea-drop" : ""}`}
          rows={6}
          value={controller.text}
          onChange={(e) => controller.setText(e.target.value)}
          onDragOver={(e) => {
            e.preventDefault();
            controller.setDragOver(true);
          }}
          onDragLeave={() => controller.setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            controller.setDragOver(false);
            const file = e.dataTransfer.files?.[0];
            if (file) void controller.loadFile(file);
          }}
          placeholder={PLACEHOLDERS[presetId]}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
      )}

      {controller.fileError && (
        <p className="inline-error" role="alert">
          {controller.fileError}
        </p>
      )}

      {controller.isTable && (
        <div className="table-controls">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={controller.headers}
              onChange={(e) => controller.setHeaders(e.target.checked)}
            />
            <span>First row is a header</span>
          </label>
          {controller.columns >= 2 && (
            <label className="select-label">
              <span>Column</span>
              <select
                className="select"
                value={controller.column}
                onChange={(e) => controller.setColumn(Number(e.target.value))}
                aria-label="Column to import"
              >
                {Array.from({ length: controller.columns }, (_, i) => (
                  <option key={i} value={i}>
                    {columnLabel(i, controller.headers, controller.headerRow)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}

      <div className="list-meta-bar">
        <p className="audit-line" aria-live="polite">
          <strong>{analysis.valid} valid</strong>, {analysis.skipped} skipped, {analysis.duplicates} duplicate
          {analysis.duplicates === 1 ? "" : "s"}
        </p>
        {analysis.skipped > 0 && (
          <p className="field-hint">Skipped rows did not match the {PRESET_LABELS[presetId]} format.</p>
        )}
        {preview && (
          <div className="wire-preview">
            <span className="wire-label">Scrambled locally:</span>
            <span className="wire-step">
              <code className="wire-chip" title={preview.raw}>
                {preview.raw}
              </code>
            </span>
            {preview.norm !== preview.raw && (
              <span className="wire-step">
                <span aria-hidden="true">→</span>
                <code className="wire-chip" title={preview.norm}>
                  {preview.norm}
                </code>
              </span>
            )}
            <span className="wire-step">
              <span aria-hidden="true">→</span>
              <code className="wire-chip wire-code" title="One-way scrambled code sent to the server">
                {codeText}
              </code>
            </span>
            <span className="wire-note">
              Sent to server, padded with decoys to {maxItems.toLocaleString("en-US")} items so your list size stays
              hidden.
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
