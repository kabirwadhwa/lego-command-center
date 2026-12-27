/**
 * What the words of a listing give away: accessories, rentals, bundles, used
 * or damaged goods. Pure functions over titles and seller descriptions in
 * Dutch, German, French and English.
 */

/** Things sold FOR a set: they carry its number but are not the set. */
const ACCESSORY =
  /\b(?:light(?:ing)?\s?(?:kit|set)s?|led[\s-]?(?:light|licht|lamp|verlichting|beleuchtung|kit|set|strip)\w*|licht(?:set|kit)s?|\w*beleuchtung(?:s\w*)?|\w*verlichting(?:s\w*)?|kit d['’]éclairage|display\s?(?:case|box|stand|frame|plaque)s?|showcase|vitrine|acryl(?:ic)?\w*|plexiglas\w*|dust\s?cover|stofkap|staubschutz\w*|wandhalter\w*|wall\s?mount|sticker\s?sheet|stickervel|aufkleber(?:bogen)?|bauanleitung|bouwinstructies?|instructions? (?:only|booklet)|minifig(?:ure)?s? only)\b/i;
const FOR_LEGO = /\b(?:compatible (?:with|avec)|compatibel met|kompatibel mit|passend (?:für|voor)|geschikt voor|geeignet für|(?:for|für|voor|pour) (?:the |de |het |das )?lego)\b/i;

export function isAccessory(texts: Array<string | null | undefined>, setName?: string | null): boolean {
  const t = texts.filter(Boolean).join(" · ");
  if (setName && ACCESSORY.test(setName)) return false;
  return ACCESSORY.test(t) || FOR_LEGO.test(t);
}

const RENTAL_TEXT = /\b(?:te huur|huren|huur|verhuur|mieten|vermietung|leihen|for rent|rental|à louer|louer|en location)\b|\|\s*location\b/i;
const RENTAL_URL = /verhuur|huren|huurje|mieten|\brental\b|\blouer\b/i;

export function isRental(title: string | null | undefined, url?: string | null): boolean {
  return RENTAL_TEXT.test(title ?? "") || RENTAL_URL.test(url ?? "");
}

/** "LEGO 10335 + 10294": one price for several sets. */
export function isBundle(name: string | null | undefined, setNumber: string): boolean {
  const joined = [...(name ?? "").matchAll(/\b(\d{4,6})\s*(?:\+|&|,|\/|en|und|et|and)\s*(?:lego\s*)?(\d{4,6})\b/gi)];
  return joined.some((m) => (m[1] === setNumber) !== (m[2] === setNumber));
}

const USED = /\b(?:gebruikt|tweedehands|2e?\s?hands|gebraucht|d'occasion|used|pre-?owned|refurbished|onvolledig|unvollständig|incomplet|incomplete|zonder doos|ohne (?:ovp|karton)|without (?:the )?box|no box|sans boîte)\b/i;

export function conditionHint(text: string | null | undefined): "USED" | null {
  return USED.test(text ?? "") ? "USED" : null;
}

const NOT_DAMAGED = /\b(?:no|not|without|minimal|geen|zonder|keine?|ohne|sans)\s+(?:significant |visible |major |zichtbare )?(?:damages?|damaged|dents?|creases?|schade|beschadigingen|schäden|dellen|dommages?)\b/gi;
const DAMAGED = /\b(?:damaged?|dent(?:s|ed|ing)?|crush(?:ed)?|creas(?:e|es|ed|ing)|torn|beschadigd\w*|schade|beschädigt\w*|dellen?|b-?ware|abîmée?)\b/i;
const OPENED = /\b(?:box (?:has been |is |was )?opened|opened (?:box|to (?:check|verify|confirm))|open box|geopende? doos|doos geopend|geöffnet|ouverte?)\b/i;
const SHIPPING_BOX = /\b(?:outer|original|lego|brown)?\s*(?:outer |original )?shipping box\b[^.]*\bopened\b/i;
const COLLECT = /\b(?:pick[\s-]?up only|only pick[\s-]?up|local (?:pick[\s-]?up|meet)|meet-?up only|by hand|nur (?:selbst)?abholung|alleen (?:afhalen|ophalen))\b/i;
const DOMESTIC = /\b(?:ship(?:s|ping)?|sell(?:s|ing)?|versand|verzending) (?:only )?(?:to|within|in|on|nach|innerhalb|naar|binnen) [^.\n]{0,30}\bonly\b|\bonly ship(?:s|ping)? (?:to|within)\b|\bselling only (?:on|in|to)\b|\bno international shipping\b|\bversand nur (?:nach|innerhalb)\b/i;
const EU_WIDE = /\b(?:EU|Europe|European Union|Europa)\b[^.\n]{0,12}\bonly\b|\bonly\b[^.\n]{0,25}\b(?:EU|Europe|European Union|Europa|Belgium|België|Belgien|BE)\b/i;

/** Things a buyer must know before trusting a lot's price, from the seller's own description. */
export function lotWarnings(description: string | null | undefined): string[] {
  const d = description ?? "";
  const out: string[] = [];
  if (DAMAGED.test(d.replace(NOT_DAMAGED, " "))) out.push("Seller mentions box damage");
  if (OPENED.test(d) && !SHIPPING_BOX.test(d)) out.push("Seller says the box was opened");
  if (COLLECT.test(d)) out.push("Pick-up only");
  else if (DOMESTIC.test(d) && !EU_WIDE.test(d)) out.push("Seller may not ship to Belgium");
  return out;
}
