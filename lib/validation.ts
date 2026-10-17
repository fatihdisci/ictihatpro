/** Takvimde gerçekten var olan, saat diliminden bağımsız ISO günü. */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validateDateRange(start?: string, end?: string): void {
  for (const date of [start, end]) {
    if (date && !isCalendarDate(date)) throw new Error("Tarih YYYY-AA-GG biçiminde geçerli bir takvim günü olmalı");
  }
  if (start && end && start > end) throw new Error("Başlangıç tarihi bitiş tarihinden sonra olamaz");
}
