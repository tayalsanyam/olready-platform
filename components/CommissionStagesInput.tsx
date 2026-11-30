import type { CommissionStage } from '@/lib/desks';

/** Commission stages as rows: name, share of the commission, days to pay after the receipt. Blank rows are ignored. */
export function CommissionStagesInput({ stages }: { stages: CommissionStage[] }) {
  const rows = [...stages, ...Array.from({ length: Math.max(0, 6 - stages.length) }, () => null)].slice(0, 6);
  return (
    <div>
      <div className="grid grid-cols-[minmax(0,1fr)_4.5rem_4.5rem] items-end gap-2 text-xs font-semibold text-[var(--color-muted)]">
        <span>Stage</span>
        <span>Share, %</span>
        <span>Days to pay</span>
      </div>
      {rows.map((s, i) => (
        <div key={i} className="mt-2 grid grid-cols-[minmax(0,1fr)_4.5rem_4.5rem] gap-2">
          <input name={`cs_label_${i}`} defaultValue={s?.label ?? ''} className="input py-1.5" aria-label={`Stage ${i + 1} name`} placeholder={i < stages.length ? '' : 'Add a stage'} />
          <input name={`cs_share_${i}`} defaultValue={s?.share_pct ?? ''} className="input py-1.5" inputMode="decimal" aria-label={`Stage ${i + 1} share`} />
          <input name={`cs_days_${i}`} defaultValue={s?.within_days ?? ''} className="input py-1.5" inputMode="numeric" aria-label={`Stage ${i + 1} days to pay`} />
        </div>
      ))}
      <p className="hint mt-1">Shares of the commission must add up to 100%. Days to pay count from the receipt. Leave a row empty to drop it.</p>
    </div>
  );
}

/** Reads the rows above back into "name | share | days" lines for the parser. */
export function stagesFromForm(fd: FormData) {
  const lines: string[] = [];
  for (let i = 0; i < 6; i++) {
    const label = String(fd.get(`cs_label_${i}`) ?? '').trim();
    if (!label) continue;
    lines.push(`${label} | ${String(fd.get(`cs_share_${i}`) ?? '').trim()} | ${String(fd.get(`cs_days_${i}`) ?? '').trim() || '7'}`);
  }
  return lines.join('\n');
}
