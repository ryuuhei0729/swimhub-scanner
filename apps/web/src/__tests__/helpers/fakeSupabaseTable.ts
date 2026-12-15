/**
 * user_subscriptions など1テーブル分の Supabase クエリのフェイク (stripe/checkout・stripe/portal・user/delete のテストで共用)。
 *
 * 書き込みの引数を捨てない: update / delete に渡した値と、それに続く eq の (列, 値) を `writes` に残す。
 * 書き込み (update / delete) の結果は本物の supabase-js (PostgREST) に合わせる:
 * - `.select(...)` を続けたときだけ、当たった行を data に返す (`.single()` / `.maybeSingle()` もこのときだけ行を見る)
 * - `.select()` が無ければ data は null。`{ count: "exact" }` などを渡したときだけ count に行数を入れる
 * select 無しでも行を返していた版では、実装から `.select("id")` を消しても「0行ならエラー」のテストが緑のままだった
 * (本番では data が null になり、保存のたびに 500 になる。2026-12-11 reviewer の指摘)。
 *
 * - selectRow: `.select().eq()...` が返す行 (null なら行が無い)
 * - updateRows: update が当たった行数 (0 なら0行)
 * - updateError: update が返すエラー
 */
import { vi } from "vitest";

export type FakeTableOptions = {
  selectRow?: Record<string, unknown> | null;
  selectError?: unknown;
  updateRows?: number;
  updateError?: unknown;
};

export type RecordedWrite = {
  op: "update" | "delete" | "insert" | "upsert";
  values: unknown;
  options: unknown;
  filters: Array<[string, unknown]>;
};

type Result = { data: unknown; error: unknown; count?: number | null };

/**
 * await できて、さらに select / single / maybeSingle / eq を続けられる結果。
 * resolveList(selected) は `.select()` が呼ばれたかどうかを受け取って結果を返す。
 * 読み取り (table.select) は最初から selected、書き込みは `.select()` を続けたときだけ selected になる
 */
function chainable(
  resolveList: (selected: boolean) => Result,
  filters: Array<[string, unknown]>,
  initiallySelected: boolean,
): Record<string, unknown> {
  let selected = initiallySelected;
  const toSingle = (): Result => {
    const r = resolveList(selected);
    if (r.error) return { data: null, error: r.error };
    if (!selected) return { data: null, error: null };
    if (r.error) return { data: null, error: r.error };
    const rows = Array.isArray(r.data) ? r.data : [];
    if (rows.length === 1) return { data: rows[0], error: null };
    return { data: null, error: { code: "PGRST116", message: `JSON object requested, ${rows.length} rows returned` } };
  };
  const toMaybeSingle = (): Result => {
    const r = resolveList(selected);
    if (r.error) return { data: null, error: r.error };
    if (!selected) return { data: null, error: null };
    const rows = Array.isArray(r.data) ? r.data : [];
    return { data: rows[0] ?? null, error: null };
  };
  const self: Record<string, unknown> = {
    eq: (col: string, val: unknown) => {
      filters.push([col, val]);
      return self;
    },
    select: () => {
      selected = true;
      return self;
    },
    single: () => Promise.resolve(toSingle()),
    maybeSingle: () => Promise.resolve(toMaybeSingle()),
    then: (onFulfilled: (v: Result) => unknown, onRejected?: (e: unknown) => unknown) =>
      Promise.resolve(resolveList(selected)).then(onFulfilled, onRejected),
  };
  return self;
}

/** update / delete の第2引数で count を求めたか (`{ count: "exact" | "planned" | "estimated" }`) */
function wantsCount(options: unknown): boolean {
  return typeof options === "object" && options !== null && "count" in options && options.count != null;
}

export function createFakeTable(opts: FakeTableOptions = {}) {
  const state = {
    selectRow: opts.selectRow === undefined ? null : opts.selectRow,
    selectError: opts.selectError ?? null,
    updateRows: opts.updateRows ?? 1,
    updateError: opts.updateError ?? null,
  };
  const writes: RecordedWrite[] = [];
  const selects: Array<{ columns: unknown; filters: Array<[string, unknown]> }> = [];

  const table = {
    select: vi.fn((columns?: unknown) => {
      const filters: Array<[string, unknown]> = [];
      selects.push({ columns, filters });
      return chainable(
        () => ({
          data: state.selectError ? null : state.selectRow ? [state.selectRow] : [],
          error: state.selectError,
        }),
        filters,
        true,
      );
    }),
    update: vi.fn((values: unknown, options?: unknown) => {
      const w: RecordedWrite = { op: "update", values, options, filters: [] };
      writes.push(w);
      return chainable(
        (selected) =>
          state.updateError
            ? { data: null, error: state.updateError, count: null }
            : {
                data: selected ? Array.from({ length: state.updateRows }, () => ({ id: "row" })) : null,
                error: null,
                count: wantsCount(options) ? state.updateRows : null,
              },
        w.filters,
        false,
      );
    }),
    delete: vi.fn((options?: unknown) => {
      const w: RecordedWrite = { op: "delete", values: null, options, filters: [] };
      writes.push(w);
      return chainable(
        (selected) => ({ data: selected ? [] : null, error: null, count: wantsCount(options) ? 0 : null }),
        w.filters,
        false,
      );
    }),
  };

  return { table, writes, selects, state };
}
