import type { Db } from './db.js';

export const USAGE_HARNESSES = ['claude', 'codex'] as const;
export type UsageRow = { harness: (typeof USAGE_HARNESSES)[number]; model: string; input: number; output: number; cache_read: number; cache_write: number; requests: number };
export type UsageDay = { day: string; rows: UsageRow[] };

const COLUMNS = ['input', 'output', 'cache_read', 'cache_write', 'requests'] as const;
// bigint dari Postgres datang sebagai teks. float8 tetap tepat sampai 9e15, jauh di atas angka token yang wajar.
const sums = (filter = '') => COLUMNS.map((c) => `coalesce(sum(${c})${filter},0)::float8 as ${c}`).join(', ');
const SINCE = `day > (now() at time zone 'Asia/Jakarta')::date - $1::int`;

export function createUsage(db: Db) {
  return {
    /**
     * Mesin mengirim ulang hari-hari terakhir berkali-kali, jadi tiap baris ditimpa, bukan ditambah.
     * Nilai yang tersimpan tidak pernah turun: log lama bisa dihapus harness, dan hitungan yang sudah
     * lengkap tidak boleh tergantikan hitungan yang tinggal sebagian.
     */
    async ingest(machine: string, days: UsageDay[]): Promise<{ days: number; rows: number }> {
      const rows = days.flatMap((d) => d.rows.map((r) => ({ ...r, day: d.day })));
      if (rows.length) {
        await db.query(
          `insert into usage_daily (machine, day, harness, model, input, output, cache_read, cache_write, requests)
           select $1, r.day, r.harness, r.model, max(r.input), max(r.output), max(r.cache_read), max(r.cache_write), max(r.requests)
           from jsonb_to_recordset($2::jsonb) as r(day date, harness text, model text, input bigint, output bigint, cache_read bigint, cache_write bigint, requests int)
           group by r.day, r.harness, r.model
           on conflict (machine, day, harness, model) do update set
             input = greatest(usage_daily.input, excluded.input), output = greatest(usage_daily.output, excluded.output),
             cache_read = greatest(usage_daily.cache_read, excluded.cache_read), cache_write = greatest(usage_daily.cache_write, excluded.cache_write),
             requests = greatest(usage_daily.requests, excluded.requests), updated_at = now()`,
          [machine, JSON.stringify(rows)],
        );
      }
      return { days: days.length, rows: rows.length };
    },

    async summary(days: number) {
      const [total, byDay, byModel, byMachine] = await Promise.all([
        db.query(`select ${sums()} from usage_daily where ${SINCE}`, [days]),
        // Hari tanpa data tetap muncul sebagai nol, supaya grafik tidak menyembunyikan jeda.
        db.query(`select to_char(g.day, 'YYYY-MM-DD') as day, ${sums()} from generate_series((now() at time zone 'Asia/Jakarta')::date - $1::int + 1, (now() at time zone 'Asia/Jakarta')::date, interval '1 day') g(day)
                  left join usage_daily u on u.day = g.day::date group by g.day order by g.day`, [days]),
        db.query(`select harness, model, ${sums()} from usage_daily where ${SINCE} group by harness, model order by sum(output) desc, harness, model`, [days]),
        // updated_at diambil dari semua waktu, supaya mesin yang berhenti mengirim tetap terlihat.
        db.query(`select machine, max(updated_at) as last_seen, ${sums(` filter (where ${SINCE})`)} from usage_daily group by machine order by machine`, [days]),
      ]);
      return { days, totals: total.rows[0], by_day: byDay.rows, by_model: byModel.rows, by_machine: byMachine.rows };
    },
  };
}
export type Usage = ReturnType<typeof createUsage>;
