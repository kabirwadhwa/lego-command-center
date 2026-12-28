// Every date the tool shows is dd/mm/yyyy, in Belgian time, whatever the language of the
// browser or the server. Dates that go to an API or are stored stay ISO.

type DateLike = Date | string | number;

const DATE = { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Brussels" } as const;
const TIME = { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Europe/Brussels" } as const;
const dateFormat = new Intl.DateTimeFormat("en-GB", DATE);
const timeFormat = new Intl.DateTimeFormat("en-GB", TIME);

/** 28/12/2026 */
export const formatDate = (d: DateLike) => dateFormat.format(new Date(d));

/** 21:05 */
export const formatTime = (d: DateLike) => timeFormat.format(new Date(d));

/** 28/12/2026 21:05 */
export const formatDateTime = (d: DateLike) => `${formatDate(d)} ${formatTime(d)}`;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_FIRST =
  /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.? (\d{1,2}), (\d{4})\b/g;

/**
 * Rewrites the dates in a text we got from elsewhere: "2026-12-31" and "December 31, 2026" both
 * become "31/12/2026". A month without a day ("February 2024") stays as it is.
 */
export const datesInText = (text: string) =>
  text
    .replace(/\b(\d{4})-(\d{2})-(\d{2})(?!\d)/g, "$3/$2/$1")
    .replace(MONTH_FIRST, (_, month: string, day: string, year: string) => {
      const m = MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1;
      return `${day.padStart(2, "0")}/${String(m).padStart(2, "0")}/${year}`;
    });

/** Reads a typed dd/mm/yyyy (also with - or .) as midnight UTC. Null when it is not a real date. */
export function parseTypedDate(text: string): Date | null {
  const m = text.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (!m) return null;
  const [day, month, year] = [+m[1], +m[2], +m[3]];
  const d = new Date(Date.UTC(year, month - 1, day));
  return year >= 1990 && d.getUTCDate() === day && d.getUTCMonth() === month - 1 ? d : null;
}
