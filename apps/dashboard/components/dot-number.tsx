/* Angka titik 5x7 dari FounderOS tag v3-nextjs, components/g/. MIT License, Copyright (c) 2026 FounderOS. */
const GLYPHS: Record<string, string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'], '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'], '3': ['11111', '00010', '00100', '00010', '00001', '10001', '01110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'], '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'], '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'], '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '—': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
};
/** A whole number drawn in dots; null shows a dash, never 0. */
export function DotNumber({ value, label, className = 'h-10' }: { value: number | null | undefined; label: string; className?: string }) {
  const text = value == null ? '—' : String(Math.trunc(Math.abs(value)));
  return (
    <svg role="img" aria-label={value == null ? `${label}: belum diketahui` : `${label}: ${value}`} viewBox={`0 0 ${text.length * 7 - 2} 7`} className={`w-auto ${className}`} fill="currentColor">
      {[...text].flatMap((c, i) => GLYPHS[c]!.flatMap((row, y) => [...row].map((on, x) => on === '1' && <circle key={`${i}-${y}-${x}`} cx={i * 7 + x + .5} cy={y + .5} r=".4" />)))}
    </svg>
  );
}
