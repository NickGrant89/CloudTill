/** Shop-defined delivery coverage for online ordering. */

export type DeliveryAreaRuleType = "postcode" | "radius";

export type DeliveryArea = {
  id: string;
  name: string;
  /** When false the area is kept but does not accept orders. */
  enabled: boolean;
  ruleType: DeliveryAreaRuleType;
  /** UK postcode prefixes / outcodes, e.g. LU1, LU2, MK45. Used by postcode rules (and as a radius fallback list). */
  postcodes: string[];
  /** Miles from the shop / centre postcode for radius rules. */
  radiusMiles: number;
  /** Optional centre postcode for radius rules (shown to staff; matching still uses postcodes when set). */
  centerPostcode: string;
  /** Delivery charge for this area in pence. */
  feeCents: number;
  /** Minimum basket subtotal (ex delivery) in pence before this area accepts the order. */
  minimumCents: number;
};

export const DELIVERY_AREA_DEFAULTS: Omit<DeliveryArea, "id" | "name"> = {
  enabled: true,
  ruleType: "postcode",
  postcodes: [],
  radiusMiles: 3,
  centerPostcode: "",
  feeCents: 399,
  minimumCents: 0,
};

/** Strip spaces and punctuation; upper-case. */
export function normalizeUkPostcode(value: string): string {
  return value.replace(/[^a-z0-9]/gi, "").toUpperCase();
}

/** Outward code / district prefix used for area matching (LU15AB → LU1, MK451AA → MK45). */
export function ukPostcodePrefix(value: string): string {
  const compact = normalizeUkPostcode(value);
  if (!compact) return "";
  // Full postcode: outward is all but last 3 (inward).
  if (compact.length > 3) return compact.slice(0, -3);
  return compact;
}

export function normalizePostcodeList(raw: string[] | string): string[] {
  const parts = Array.isArray(raw) ? raw : String(raw).split(/[\n,]+/);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const prefix = ukPostcodePrefix(part) || normalizeUkPostcode(part);
    if (!prefix || seen.has(prefix)) continue;
    seen.add(prefix);
    out.push(prefix);
  }
  return out;
}

export function newDeliveryAreaId() {
  return `da_${Math.random().toString(36).slice(2, 10)}`;
}

export function sanitizeDeliveryArea(input: Partial<DeliveryArea> & { name?: string }): DeliveryArea | null {
  const name = String(input.name ?? "").trim().slice(0, 80);
  if (!name) return null;
  const ruleType: DeliveryAreaRuleType = input.ruleType === "radius" ? "radius" : "postcode";
  const postcodes = normalizePostcodeList(input.postcodes ?? []);
  const radiusMiles = Math.min(50, Math.max(0.5, Number(input.radiusMiles) || DELIVERY_AREA_DEFAULTS.radiusMiles));
  const feeCents = Math.min(5000, Math.max(0, Math.round(Number(input.feeCents) || 0)));
  const minimumCents = Math.min(100_000, Math.max(0, Math.round(Number(input.minimumCents) || 0)));
  return {
    id: String(input.id || newDeliveryAreaId()).slice(0, 40),
    name,
    enabled: input.enabled !== false,
    ruleType,
    postcodes,
    radiusMiles,
    centerPostcode: String(input.centerPostcode ?? "").trim().toUpperCase().slice(0, 12),
    feeCents,
    minimumCents,
  };
}

export function sanitizeDeliveryAreas(list: unknown): DeliveryArea[] {
  if (!Array.isArray(list)) return [];
  const out: DeliveryArea[] = [];
  const seen = new Set<string>();
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const area = sanitizeDeliveryArea(row as Partial<DeliveryArea>);
    if (!area || seen.has(area.id)) continue;
    seen.add(area.id);
    out.push(area);
    if (out.length >= 40) break;
  }
  return out;
}

export function areaPostcodePrefixes(area: DeliveryArea): string[] {
  if (area.ruleType === "postcode") return area.postcodes;
  // Radius areas: use listed postcodes when provided; otherwise centre outcode alone.
  if (area.postcodes.length) return area.postcodes;
  const center = ukPostcodePrefix(area.centerPostcode);
  return center ? [center] : [];
}

export function postcodeMatchesArea(postcode: string, area: DeliveryArea): boolean {
  if (!area.enabled) return false;
  const customer = normalizeUkPostcode(postcode);
  if (!customer) return false;
  const prefixes = areaPostcodePrefixes(area);
  if (!prefixes.length) return false;
  return prefixes.some((prefix) => customer === prefix || customer.startsWith(prefix));
}

export type DeliveryAreaCheck =
  | { ok: true; area: DeliveryArea; feeCents: number; minimumCents: number }
  | { ok: false; reason: "missing_postcode" | "out_of_area" | "below_minimum" | "no_areas"; message: string; area?: DeliveryArea };

/**
 * When the shop has configured areas, delivery is only allowed inside an enabled match.
 * With zero areas configured, delivery stays open (legacy fee from the caller).
 */
export function checkDeliveryArea(opts: {
  areas: DeliveryArea[];
  postcode: string;
  subtotalCents: number;
  fallbackFeeCents: number;
}): DeliveryAreaCheck {
  const areas = opts.areas.filter((area) => area.enabled);
  if (!opts.areas.length) {
    return { ok: true, area: {
      id: "legacy",
      name: "Delivery",
      enabled: true,
      ruleType: "postcode",
      postcodes: [],
      radiusMiles: 0,
      centerPostcode: "",
      feeCents: opts.fallbackFeeCents,
      minimumCents: 0,
    }, feeCents: opts.fallbackFeeCents, minimumCents: 0 };
  }
  if (!areas.length) {
    return { ok: false, reason: "no_areas", message: "Delivery isn't available to any areas right now." };
  }
  const postcode = opts.postcode.trim();
  if (!postcode) {
    return { ok: false, reason: "missing_postcode", message: "Enter your postcode so we can check delivery." };
  }
  const match = areas.find((area) => postcodeMatchesArea(postcode, area));
  if (!match) {
    return {
      ok: false,
      reason: "out_of_area",
      message: "Sorry — that postcode is outside our delivery areas.",
    };
  }
  if (opts.subtotalCents < match.minimumCents) {
    return {
      ok: false,
      reason: "below_minimum",
      message: `Minimum order for ${match.name} is £${(match.minimumCents / 100).toFixed(2)}.`,
      area: match,
    };
  }
  return { ok: true, area: match, feeCents: match.feeCents, minimumCents: match.minimumCents };
}

export function publicDeliveryAreas(areas: DeliveryArea[]) {
  return areas
    .filter((area) => area.enabled)
    .map((area) => ({
      id: area.id,
      name: area.name,
      ruleType: area.ruleType,
      postcodes: areaPostcodePrefixes(area),
      radiusMiles: area.ruleType === "radius" ? area.radiusMiles : undefined,
      centerPostcode: area.ruleType === "radius" ? area.centerPostcode || undefined : undefined,
      feeCents: area.feeCents,
      minimumCents: area.minimumCents,
    }));
}
