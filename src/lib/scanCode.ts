/** Trims, uppercases and drops whitespace. */
export function plainCode(raw: string): string {
  return (raw || "").replace(/\s+/g, "").toUpperCase();
}

// What a scanner set to a US keyboard types on a computer set to Belgian AZERTY.
const AZERTY_TO_US: Record<string, string> = {
  "&": "1", "é": "2", '"': "3", "'": "4", "(": "5", "§": "6", "è": "7", "!": "8", "ç": "9", "à": "0",
  ")": "-", ",": "M", "?": "M", A: "Q", Q: "A", Z: "W", W: "Z",
};

/**
 * Normalizes scanner input. Most USB scanners act as a US keyboard, so on a Belgian AZERTY computer
 * the digits arrive as symbols ("&é" instead of "12"). When a code holds such symbols and no real
 * digits, it is translated back.
 */
export function normalizeScanCode(raw: string): string {
  const compact = (raw || "").replace(/\s+/g, "");
  if (!/[&é"'(§è!çà]/.test(compact) || /[0-9]/.test(compact)) return compact.toUpperCase();
  return [...compact].map((c) => AZERTY_TO_US[c] ?? AZERTY_TO_US[c.toUpperCase()] ?? c.toUpperCase()).join("");
}
