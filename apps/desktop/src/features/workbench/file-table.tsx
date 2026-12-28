import { Check, X } from "lucide-react";
import { useState } from "react";
import { Dialog } from "../../components/dialog.js";
import type { Labels } from "../../i18n/index.js";
import type { CsvCell, CsvRow } from "./file-format.js";

type Edit = { cell: CsvCell; row: number; column: number; value: string };

export function FileTable({
  rows,
  t,
  edit,
  selected,
  select,
  canSelect,
  limit,
  filter,
  setFilter,
}: {
  rows: CsvRow[];
  t: Labels;
  edit: (cell: CsvCell, text: string) => void;
  selected: number[];
  select: (numbers: number[]) => void;
  canSelect: boolean;
  limit: number | undefined;
  filter: string;
  setFilter: (filter: string) => void;
}) {
  const [active, setActive] = useState<Edit>();
  const header = rows[0]!;
  const pattern = filter.trim().toLocaleLowerCase();
  const records = rows
    .slice(1)
    .filter(
      (row) =>
        !pattern || row.cells.some((cell) => cell.value.toLocaleLowerCase().includes(pattern)),
    );
  const columns = Math.max(...rows.map((r) => r.cells.length));
  const visible = new Set(records.map((row) => row.index));
  const hidden = selected.filter((index) => !visible.has(index)).length;
  function field(row: CsvRow, cell: CsvCell, column: number) {
    const name = header.cells[column]?.value || t.files.column(column + 1);
    const label = (row.index === 0 ? t.files.header : t.files.record(row.index)) + " · " + name;
    return (
      <button
        disabled={!!active}
        className="cell"
        aria-label={label}
        title={t.files.editCell + " · " + label}
        onClick={() => setActive({ cell, row: row.index, column, value: cell.value })}
      >
        {cell.value || " "}
      </button>
    );
  }
  return (
    <>
      <div className="table-tools">
        <input
          type="search"
          aria-label={t.files.filter}
          placeholder={t.files.filter}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <small>{t.files.records(records.length, rows.length - 1)}</small>
      </div>
      {active && (
        <Dialog
          title={t.files.editCell}
          closeLabel={t.close}
          compact
          close={() => setActive(undefined)}
        >
          <div className="cell-edit">
            <label>
              {active.row === 0 ? t.files.header : t.files.record(active.row)} ·{" "}
              {header.cells[active.column]?.value || t.files.column(active.column + 1)}
              <textarea
                aria-label={t.files.editCell}
                ref={(node) => {
                  if (node) node.focus();
                }}
                value={active.value}
                onChange={(e) => setActive({ ...active, value: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setActive(undefined);
                  }
                }}
              />
            </label>
            <button
              className="icon small"
              title={t.cancel}
              aria-label={t.cancel}
              onClick={() => setActive(undefined)}
            >
              <X />
            </button>
            <button
              className="icon small"
              title={t.files.keepCell}
              aria-label={t.files.keepCell}
              onClick={() => {
                edit(active.cell, active.value);
                setActive(undefined);
              }}
            >
              <Check />
            </button>
          </div>
        </Dialog>
      )}
      <div className="file-table">
        <table aria-label={t.files.table}>
          <thead>
            <tr>
              <th scope="col">#</th>
              {Array.from({ length: columns }, (_, i) => (
                <th key={i} scope="col">
                  {header.cells[i] ? field(header, header.cells[i], i) : t.files.column(i + 1)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {records.map((row) => (
              <tr key={row.index} data-selected={selected.includes(row.index)}>
                <th scope="row" title={t.files.lines(row.start, row.end)}>
                  <label>
                    <input
                      type="checkbox"
                      aria-label={t.files.record(row.index)}
                      checked={selected.includes(row.index)}
                      disabled={
                        !canSelect || (limit !== undefined && !selected.includes(row.index))
                      }
                      onChange={(e) =>
                        select(
                          e.target.checked
                            ? [...selected, row.index]
                            : selected.filter((id) => id !== row.index),
                        )
                      }
                    />
                    {row.index}
                  </label>
                </th>
                {row.cells.map((cell, i) => (
                  <td key={i}>{field(row, cell, i)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!records.length && <div className="file-empty">{t.files.noMatches}</div>}
      </div>
      <small className="file-foot" role="status">
        {limit !== undefined
          ? t.files.recordLimit(limit)
          : selected.length
            ? t.files.selectedRecords(selected.length)
            : t.files.tableHint}
        {hidden > 0 && (
          <button className="link" onClick={() => setFilter("")}>
            {t.files.hiddenRecords(hidden)}
          </button>
        )}
      </small>
    </>
  );
}
