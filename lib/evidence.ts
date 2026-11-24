function focusTerms(focus: string): string[] {
  const stop = new Set(["ve", "veya", "ile", "için", "bir", "bu", "şu", "olan", "olarak", "nedir", "nasıl"]);
  return [...new Set(focus.toLocaleLowerCase("tr-TR").match(/[a-zçğıöşü0-9]{4,}/giu) ?? [])]
    .filter((term) => !stop.has(term))
    .sort((a, b) => b.length - a.length)
    .slice(0, 10);
}

const configuredPageChars = Number(process.env.MCP_PAGE_CHARS);
export const PAGE_CHARS = Number.isFinite(configuredPageChars) && configuredPageChars > 0
  ? Math.min(60_000, Math.max(2000, Math.floor(configuredPageChars)))
  : 25_000;

/**
 * Odak temelli kesit uzun bir kararın tamamını asla göstermez ve kalanını
 * isteyecek bir yol bırakmaz. Sayfalama bu boşluğu kapatır: metin, satır
 * sonlarına yaslanan sabit boyutlu sayfalara bölünür; böylece cümleler
 * ortadan kesilmez ve istemci tüm belgeyi sırayla okuyabilir.
 */
export function paginateText(body: string, pageSize = PAGE_CHARS): string[] {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new Error("Sayfa boyutu pozitif bir tam sayı olmalı");
  if (body.length <= pageSize) return [body];

  const pages: string[] = [];
  let cursor = 0;
  while (cursor < body.length) {
    const target = cursor + pageSize;
    if (target >= body.length) {
      pages.push(body.slice(cursor));
      break;
    }
    // Sayfanın son %40'lık diliminde bir satır sonu varsa oradan böl.
    const earliest = cursor + Math.floor(pageSize * 0.6);
    const boundary = body.lastIndexOf("\n", target - 1);
    let cut = boundary >= earliest ? boundary + 1 : target;
    // UTF-16 çiftini tek sayfada tut. Tek birimlik sayfada çiftin tamamı sığmaz.
    if (body.charCodeAt(cut - 1) >= 0xd800 && body.charCodeAt(cut - 1) <= 0xdbff &&
        body.charCodeAt(cut) >= 0xdc00 && body.charCodeAt(cut) <= 0xdfff) {
      cut += cut - cursor === 1 ? 1 : -1;
    }
    pages.push(body.slice(cursor, cut));
    cursor = cut;
  }
  return pages;
}

export function selectEvidence(body: string, focus: string, maxChars = 60_000): { text: string; complete: boolean } {
  if (body.length <= maxChars) return { text: body, complete: true };

  const separator = maxChars >= 500 ? "\n\n--- [aynı belgenin başka bölümü] ---\n\n" : "…";
  // Küçük bütçede bile belgenin başlangıcı, sonu ve odak için yer ayır.
  if (maxChars < 8) return { text: body.slice(0, maxChars), complete: false };
  const contextSize = Math.floor(maxChars / 5);
  const focusBudget = maxChars - 2 * (contextSize + separator.length);
  const windowSize = Math.min(10_000, Math.max(1, Math.floor(focusBudget / 4) - separator.length));
  const tailStart = body.length - contextSize;
  const lower = body.toLocaleLowerCase("tr-TR");
  const terms = focusTerms(focus).map((term) => ({ term, offset: contextSize }));
  const ranges: Array<{ start: number; end: number }> = [];
  let spent = 0;

  // Önce her terimin bir eşleşmesini al, ardından aynı terimin sonraki
  // yerlerine bak. Önceki kesitlerle çakışan yerleri yeniden ekleme.
  for (let round = 0; round < 4; round += 1) {
    for (const term of terms) {
      const size = Math.min(windowSize, focusBudget - spent - separator.length);
      if (size < term.term.length) continue;
      const index = lower.indexOf(term.term, term.offset);
      if (index < 0 || index + term.term.length > tailStart) continue;
      term.offset = index + term.term.length;
      if (ranges.some(({ start, end }) => start < term.offset && end > index)) continue;

      const start = Math.max(contextSize, index - Math.floor((size - term.term.length) / 2));
      const end = Math.min(tailStart, start + size);
      if (ranges.some((range) => range.start < end && range.end > start)) continue;
      ranges.push({ start, end });
      spent += end - start + separator.length;
    }
  }

  const remaining = maxChars - spent - separator.length;
  const firstMatch = Math.min(...ranges.map(({ start }) => start), tailStart);
  const lastMatch = Math.max(...ranges.map(({ end }) => end), contextSize);
  const headSize = Math.min(firstMatch, Math.floor(remaining / 2));
  const tailSize = Math.min(body.length - lastMatch, remaining - headSize);
  ranges.push({ start: 0, end: headSize }, { start: body.length - tailSize, end: body.length });

  return {
    text: ranges.sort((a, b) => a.start - b.start).map(({ start, end }) => body.slice(start, end)).join(separator),
    complete: false,
  };
}
