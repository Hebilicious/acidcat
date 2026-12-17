import { CAPNP_MAX_TIMESTAMP_MS, CAPNP_MIN_TIMESTAMP_MS } from "@acid-cat/spec-ts";

const DAY_MS = 86_400_000;
const ERA_DAYS = 146_097;
const EPOCH_DAY = 719_468;

export function timestampMs(text: string): number | undefined {
  if (text.length !== 24 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(text)) return undefined;
  const pair = (start: number) => Number(text.slice(start, start + 2));
  let year = Number(text.slice(0, 4));
  let month = pair(5);
  const day = pair(8);
  const hour = pair(11);
  const minute = pair(14);
  const second = pair(17);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const last = month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
  if (month < 1 || month > 12 || day < 1 || day > last || hour > 23 || minute > 59 || second > 59) return undefined;
  if (month <= 2) {
    year -= 1;
    month += 12;
  }
  const days = 365 * year + Math.floor(year / 4) - Math.floor(year / 100) + Math.floor(year / 400)
    + Math.floor((153 * (month - 3) + 2) / 5) + day - 1 - EPOCH_DAY;
  return days * DAY_MS + ((hour * 60 + minute) * 60 + second) * 1000 + Number(text.slice(20, 23));
}

export function timestampText(ms: number): string {
  if (ms < CAPNP_MIN_TIMESTAMP_MS || ms > CAPNP_MAX_TIMESTAMP_MS) throw new RangeError("Invalid timestampMs.");
  const days = Math.floor(ms / DAY_MS);
  const clock = ms - days * DAY_MS;
  const era = Math.floor((days + EPOCH_DAY) / ERA_DAYS);
  const day = days + EPOCH_DAY - era * ERA_DAYS;
  const year = Math.floor((day - Math.floor(day / 1460) + Math.floor(day / 36524) - Math.floor(day / 146096)) / 365);
  const ordinal = day - (365 * year + Math.floor(year / 4) - Math.floor(year / 100));
  const month = Math.floor((5 * ordinal + 2) / 153);
  const dd = ordinal - Math.floor((153 * month + 2) / 5) + 1;
  const yyyy = year + era * 400 + (month >= 10 ? 1 : 0);
  const mm = month < 10 ? month + 3 : month - 9;
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  const time = [Math.floor(clock / 3600000), Math.floor(clock / 60000) % 60, Math.floor(clock / 1000) % 60];
  return `${pad(yyyy, 4)}-${pad(mm)}-${pad(dd)}T${time.map((v) => pad(v)).join(":")}.${pad(clock % 1000, 3)}Z`;
}
