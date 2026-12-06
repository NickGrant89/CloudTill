import {
  consolidatedPizzaFromPriceCents,
  groupPizzaTicketForDisplay,
  isConsolidatedPizzaItem,
  isDealPizzaItem,
  prepareHalfAndHalfLineModifiers,
  priceModifierPicks,
  sortDealOrSpecialModifierGroups,
} from "@cloudtill/shared";
import { useEffect, useMemo, useState } from "react";
import { BogoDeal } from "./BogoDeal";
import { PizzaCustomize } from "./PizzaCustomize";

const CART_KEY = "purepos.order.cart.v1";
const TRACK_KEY = "purepos.order.track.v1";
const MODE_KEY = "purepos.order.mode.v1";

function resolveExplicitStoreSlug(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = params.get("store") || params.get("slug");
    if (fromQuery?.trim()) return fromQuery.trim().toLowerCase();
    const parts = window.location.pathname.split("/").filter(Boolean);
    // /order/<slug> or /order/?store=
    if (parts[0] === "order" && parts[1] && parts[1] !== "index.html") {
      return parts[1].toLowerCase();
    }
  } catch {
    /* ignore */
  }
  return null;
}

function friendlyMenuItemName(name: string): string {
  const n = name.trim();
  if (n === "Pizza — Single") return "Classic Pizza";
  if (n === "Pizza — Create your own") return "Create Your Own Pizza";
  if (n === "Pizza — Half & half") return "Half & Half Pizza";
  return name;
}

function itemDisplayPrice(item: Item): string {
  const fromCents = consolidatedPizzaFromPriceCents(item);
  if (isConsolidatedPizzaItem(item.name) && (item.variants[0]?.priceCents ?? 0) === 0 && fromCents > 0) {
    return `from ${money(fromCents)}`;
  }
  return money(item.variants[0]?.priceCents ?? 0);
}

interface Modifier {
  id: string;
  name: string;
  priceCents: number;
}

interface ModGroup {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  freeSelect?: number;
  modifiers: Modifier[];
}

interface PaymentsInfo {
  onlineReady: boolean;
  stripeConfigured: boolean;
  demoMode: boolean;
}

interface PublicStoreEntry {
  id: string;
  slug: string;
  name: string;
  address: string | null;
  phone: string | null;
}

interface Item {
  id: string;
  name: string;
  description?: string | null;
  color: string;
  categoryId: string | null;
  variants: { id: string; priceCents: number }[];
  modifierGroups: ModGroup[];
  soldOut?: boolean;
}

interface Category {
  id: string;
  name: string;
}

interface CartLine {
  key: string;
  variantId: string;
  name: string;
  quantity: number;
  unitPriceCents: number;
  modifiers: { id?: string; name: string; priceCents: number; groupName?: string }[];
  note?: string;
}

function orderCartModifiers<T extends { name?: string; groupName?: string }>(itemName: string, mods: T[]): T[] {
  return prepareHalfAndHalfLineModifiers(itemName, mods).mods;
}

/** Cart / tracking display — same First/Second · Left/Right · Base→Remove order as the till. */
function ModifierLines({
  itemName,
  mods,
}: {
  itemName: string;
  mods: { name?: string; groupName?: string }[];
}) {
  const pizzaRows = groupPizzaTicketForDisplay(itemName, mods);
  if (pizzaRows?.length) {
    let lastSlot: string | null = null;
    return (
      <div className="mod-ticket">
        {pizzaRows.map((row, index) => {
          const showSlot = Boolean(row.slotLabel && row.slotLabel !== lastSlot);
          if (row.slotLabel) lastSlot = row.slotLabel;
          return (
            <div key={`${row.slotLabel}-${row.label}-${index}`} className="mod-ticket-row">
              {showSlot && <div className="mod-ticket-slot">{row.slotLabel}</div>}
              <div className="mod-ticket-label">{row.label}</div>
              {row.names.map((name, nameIndex) => (
                <div key={`${name}-${nameIndex}`} className="mod-ticket-name">
                  {name}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    );
  }

  const { mods: ordered } = prepareHalfAndHalfLineModifiers(itemName, mods);
  const blocks: { groupName?: string; names: string[] }[] = [];
  for (const mod of ordered) {
    const name = mod.name?.trim();
    if (!name) continue;
    const groupName = mod.groupName?.trim() || undefined;
    const last = blocks[blocks.length - 1];
    if (last && last.groupName === groupName) last.names.push(name);
    else blocks.push({ groupName, names: [name] });
  }
  if (!blocks.length) return null;
  return (
    <ul className="mod-list">
      {blocks.map((block, index) => (
        <li key={`${block.groupName ?? "mods"}-${index}`}>
          {block.groupName && <div className="mod-group">{block.groupName}</div>}
          {block.names.map((name, nameIndex) => (
            <div key={`${name}-${nameIndex}`}>{name}</div>
          ))}
        </li>
      ))}
    </ul>
  );
}

interface StoreInfo {
  id: string;
  slug: string;
  name: string;
  address: string | null;
  phone: string | null;
}

type Fulfillment = "pickup" | "dine_in" | "delivery";
type View = "menu" | "item" | "cart" | "details" | "pay";

interface OrderingInfo {
  open: boolean;
  paused: boolean;
  pausedUntil: string | null;
  fulfillments: Fulfillment[];
  estimates: Record<Fulfillment, string>;
  logoUrl: string;
  bannerUrl: string;
  deliveryAreasConfigured?: boolean;
}

const DEFAULT_ORDERING: OrderingInfo = {
  open: true,
  paused: false,
  pausedUntil: null,
  fulfillments: ["pickup", "dine_in", "delivery"],
  estimates: { pickup: "15–25 min", dine_in: "15–25 min", delivery: "45–55 min" },
  logoUrl: "",
  bannerUrl: "",
};

interface DeliveryAreaPublic {
  id: string;
  name: string;
  ruleType: "postcode" | "radius";
  postcodes: string[];
  radiusMiles?: number;
  centerPostcode?: string;
  feeCents: number;
  minimumCents: number;
}

interface DeliveryQuote {
  feeCents: number;
  freeAboveCents: number;
  estimateMinutes: string;
  areasConfigured?: boolean;
  areas?: DeliveryAreaPublic[];
}

interface OrderLine {
  name: string;
  quantity: number;
  unitPriceCents: number;
  modifiersJson: string;
}

interface PlacedOrder {
  orderNumber: string;
  trackingToken: string;
  createdAt?: string;
  estimate?: string;
  totalCents: number;
  fulfillment: Fulfillment;
  customerName: string;
  deliveryAddress?: string;
  deliveryFeeCents?: number;
  lines: OrderLine[];
  cardBrand?: string | null;
  cardLast4?: string | null;
  receiptNumber?: string | null;
}

interface OrderStatus {
  orderNumber: string;
  status: string;
  createdAt?: string;
  estimate?: string;
  fulfillment: string;
  customerName: string;
  totalCents: number;
  deliveryAddress?: string | null;
  store: { name: string; address?: string | null; phone?: string | null };
  lines: OrderLine[];
  cardBrand?: string | null;
  cardLast4?: string | null;
  receiptNumber?: string | null;
}

const STATUS_STEPS = ["pending", "preparing", "ready"] as const;

function money(cents: number) {
  return `£${(cents / 100).toFixed(2)}`;
}

function lineTotal(line: CartLine) {
  const mods = line.modifiers.reduce((sum, mod) => sum + mod.priceCents, 0);
  return (line.unitPriceCents + mods) * line.quantity;
}

function statusIndex(status: string) {
  if (status === "completed") return STATUS_STEPS.length;
  if (status === "cancelled") return -1;
  if (status === "accepted") return 0;
  const idx = STATUS_STEPS.indexOf(status as (typeof STATUS_STEPS)[number]);
  return idx >= 0 ? idx : 0;
}

function fulfillmentLabel(fulfillment: string) {
  if (fulfillment === "dine_in") return "Eat in";
  if (fulfillment === "delivery") return "Delivery";
  return "Collection";
}

function readMode(slug: string): Fulfillment | null {
  try {
    const raw = sessionStorage.getItem(`${MODE_KEY}:${slug}`);
    if (raw === "pickup" || raw === "dine_in" || raw === "delivery") return raw;
  } catch {
    /* ignore */
  }
  return null;
}

function writeMode(slug: string, value: Fulfillment | null) {
  try {
    if (!value) sessionStorage.removeItem(`${MODE_KEY}:${slug}`);
    else sessionStorage.setItem(`${MODE_KEY}:${slug}`, value);
  } catch {
    /* ignore */
  }
}

function readyAround(createdAt: string | undefined, estimate: string | undefined) {
  const minutes = Number(estimate?.match(/\d+/)?.[0]);
  if (!createdAt || !Number.isFinite(minutes)) return "";
  return new Date(Date.parse(createdAt) + minutes * 60000).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function pausedMessage(info: OrderingInfo) {
  if (info.pausedUntil) {
    const at = new Date(info.pausedUntil).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    return `Not taking online orders until ${at}`;
  }
  return info.paused ? "Not taking online orders right now" : "Online ordering is closed";
}

function readTracked(slug: string): PlacedOrder | null {
  try {
    const raw = localStorage.getItem(`${TRACK_KEY}:${slug}`);
    return raw ? (JSON.parse(raw) as PlacedOrder) : null;
  } catch {
    return null;
  }
}

function statusTitle(status: string, fulfillment: string) {
  switch (status) {
    case "pending":
      return "Order received";
    case "accepted":
      return "Order accepted";
    case "preparing":
      return "In the kitchen";
    case "ready":
      if (fulfillment === "delivery") return "Out for delivery";
      if (fulfillment === "dine_in") return "Ready at the counter";
      return "Ready for pickup";
    case "completed":
      return "All done";
    case "cancelled":
      return "Order cancelled";
    default:
      return "Tracking your order";
  }
}

function statusCopy(status: string, fulfillment: string) {
  switch (status) {
    case "pending":
      return "We’ve got it and paid. The kitchen will start on it shortly.";
    case "accepted":
      return "Accepted. The kitchen is about to start.";
    case "preparing":
      return fulfillment === "delivery" ? "Being made for delivery." : "Being made now.";
    case "ready":
      if (fulfillment === "delivery") return "A driver is on the way.";
      if (fulfillment === "dine_in") return "Come to the counter and we’ll bring it over.";
      return "Come to the counter and say your name.";
    case "completed":
      return "Thanks for ordering.";
    case "cancelled":
      return "This order was cancelled. You can start another whenever you like.";
    default:
      return "Checking order status…";
  }
}

function quoteDeliveryFee(
  subtotal: number,
  quote: DeliveryQuote | null,
  fulfillment: Fulfillment,
  matchedFeeCents?: number | null
) {
  if (fulfillment !== "delivery" || !quote) return 0;
  if (subtotal >= quote.freeAboveCents && quote.freeAboveCents > 0) return 0;
  if (typeof matchedFeeCents === "number") return matchedFeeCents;
  return quote.feeCents;
}

function parseMods(json: string) {
  try {
    const parsed = JSON.parse(json) as { name?: string; priceCents?: number; groupName?: string }[];
    return {
      mods: parsed.filter((mod) => mod.name),
      priceCents: parsed.reduce((sum, mod) => sum + (mod.priceCents ?? 0), 0),
    };
  } catch {
    return { mods: [] as { name?: string; groupName?: string }[], priceCents: 0 };
  }
}

export function App() {
  const [explicitSlug] = useState(() => resolveExplicitStoreSlug());
  const slug = explicitSlug ?? "";
  const [publicStores, setPublicStores] = useState<PublicStoreEntry[] | null>(null);
  const [store, setStore] = useState<StoreInfo | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [taxRateBps, setTaxRateBps] = useState(0);
  const [taxInclusive, setTaxInclusive] = useState(true);
  const [ordering, setOrdering] = useState<OrderingInfo>(DEFAULT_ORDERING);
  const [payments, setPayments] = useState<PaymentsInfo>({
    onlineReady: false,
    stripeConfigured: false,
    demoMode: false,
  });
  const [popularIds, setPopularIds] = useState<string[]>([]);
  const [categoryId, setCategoryId] = useState<string | "all">("all");
  const [query, setQuery] = useState("");
  const [cart, setCart] = useState<CartLine[]>(() => {
    if (!explicitSlug) return [];
    try {
      const raw = sessionStorage.getItem(`${CART_KEY}:${explicitSlug}`);
      return raw ? (JSON.parse(raw) as CartLine[]) : [];
    } catch {
      return [];
    }
  });
  const [view, setView] = useState<View>("menu");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const savedMode = explicitSlug ? readMode(explicitSlug) : null;
  const [modeChosen, setModeChosen] = useState(() => Boolean(savedMode));
  const [fulfillment, setFulfillment] = useState<Fulfillment>(() => savedMode ?? "pickup");
  /** Delivery must clear postcode before the menu; eat in / collection skip this. */
  const [deliveryCleared, setDeliveryCleared] = useState(() => savedMode !== "delivery");
  const [deliveryChecking, setDeliveryChecking] = useState(false);
  const [deliveryQuote, setDeliveryQuote] = useState<DeliveryQuote | null>(null);
  const [address, setAddress] = useState("");
  const [postcode, setPostcode] = useState("");
  const [matchedDeliveryFee, setMatchedDeliveryFee] = useState<number | null>(null);
  const [deliveryAreaName, setDeliveryAreaName] = useState("");
  const [deliveryCheckMsg, setDeliveryCheckMsg] = useState("");
  const [unit, setUnit] = useState("");
  const [deliveryInstructions, setDeliveryInstructions] = useState("");
  const [note, setNote] = useState("");
  const menuUnlocked = modeChosen && (fulfillment !== "delivery" || deliveryCleared);
  const [cardName, setCardName] = useState("");
  const [cardNumber, setCardNumber] = useState("");
  const [cardExp, setCardExp] = useState("");
  const [cardCvc, setCardCvc] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [menuError, setMenuError] = useState("");
  const [loading, setLoading] = useState(true);
  const [placed, setPlaced] = useState<PlacedOrder | null>(() => (explicitSlug ? readTracked(explicitSlug) : null));
  const [liveOrder, setLiveOrder] = useState<OrderStatus | null>(null);
  const [toast, setToast] = useState("");

  const [modItem, setModItem] = useState<Item | null>(null);
  const [pickedMods, setPickedMods] = useState<Record<string, Modifier[]>>({});
  const [modQty, setModQty] = useState(1);
  const [modNote, setModNote] = useState("");
  const [modError, setModError] = useState("");

  useEffect(() => {
    if (!slug) return;
    try {
      sessionStorage.setItem(`${CART_KEY}:${slug}`, JSON.stringify(cart));
    } catch {
      /* ignore quota */
    }
  }, [cart, slug]);

  useEffect(() => {
    if (!slug) {
      document.title = "Choose a shop · PurePOS";
      void fetch("/api/public/stores")
        .then((r) => r.json())
        .then((rows) => setPublicStores(Array.isArray(rows) ? rows : []))
        .catch(() => setPublicStores([]))
        .finally(() => setLoading(false));
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const checkoutState = params.get("checkout");
    const checkoutToken = params.get("token");
    const sessionId = params.get("session_id");

    const confirmPromise =
      checkoutState === "success" && checkoutToken
        ? fetch(`/api/public/stores/${encodeURIComponent(slug)}/orders/${encodeURIComponent(checkoutToken)}/confirm`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId: sessionId || undefined }),
          })
            .then(async (res) => {
              const data = await res.json();
              if (!res.ok) throw new Error(data.error || "Could not verify card payment.");
              const next: PlacedOrder = {
                orderNumber: data.order.orderNumber,
                trackingToken: data.trackingToken,
                createdAt: data.order.createdAt,
                estimate: data.order.estimate,
                totalCents: data.order.totalCents,
                fulfillment: data.order.fulfillment,
                customerName: data.order.customerName,
                deliveryAddress: data.order.deliveryAddress ?? undefined,
                deliveryFeeCents: data.order.deliveryFeeCents ?? 0,
                lines: data.order.lines ?? [],
                cardBrand: data.order.cardBrand,
                cardLast4: data.order.cardLast4,
                receiptNumber: data.order.receiptNumber,
              };
              setPlaced(next);
              try {
                localStorage.setItem(`${TRACK_KEY}:${slug}`, JSON.stringify(next));
              } catch {
                /* private mode */
              }
              setLiveOrder(data.order);
              setCart([]);
              setView("menu");
            })
            .catch((err) => {
              setError(err instanceof Error ? err.message : "Could not confirm payment.");
            })
            .finally(() => {
              window.history.replaceState({}, "", `/order/${encodeURIComponent(slug)}`);
            })
        : Promise.resolve().then(() => {
            if (checkoutState === "cancelled") {
              setError("Checkout cancelled — your basket is still saved.");
              setView("pay");
              window.history.replaceState({}, "", `/order/${encodeURIComponent(slug)}`);
            }
          });

    void Promise.all([
      confirmPromise,
      fetch(`/api/public/stores/${encodeURIComponent(slug)}/menu`).then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Could not load menu");
        setStore(data.store);
        setCategories(data.categories);
        setItems(
          (data.items as Item[]).map((item) => ({
            ...item,
            modifierGroups: item.modifierGroups ?? [],
          }))
        );
        setTaxRateBps(data.tax?.rateBps ?? 0);
        setTaxInclusive(data.tax?.inclusive ?? true);
        if (data.delivery) setDeliveryQuote(data.delivery);
        if (data.payments) setPayments(data.payments as PaymentsInfo);
        if (data.ordering) {
          const info = data.ordering as OrderingInfo;
          setOrdering(info);
          setFulfillment((current) => {
            const next = info.fulfillments.includes(current) ? current : info.fulfillments[0] ?? current;
            if (modeChosen) writeMode(slug, next);
            return next;
          });
        }
        setPopularIds(data.popularItemIds ?? []);
        document.title = `Order · ${data.store?.name || "PurePOS"}`;
      }),
    ])
      .catch((err) => setMenuError(err instanceof Error ? err.message : "Could not load menu"))
      .finally(() => setLoading(false));
  }, [slug]);

  useEffect(() => {
    if (!placed) return;
    let cancelled = false;

    async function poll() {
      try {
        const res = await fetch(`/api/public/orders/${encodeURIComponent(placed!.trackingToken)}`);
        if (res.status === 404) {
          localStorage.removeItem(`${TRACK_KEY}:${slug}`);
          if (!cancelled) setPlaced(null);
          return;
        }
        const data = await res.json();
        if (!res.ok) return;
        if (!cancelled) setLiveOrder(data);
        if (data.status === "completed" || data.status === "cancelled") window.clearInterval(id);
      } catch {
        /* keep last known status */
      }
    }

    void poll();
    const id = window.setInterval(() => void poll(), 4000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [placed, slug]);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(""), 1800);
    return () => window.clearTimeout(id);
  }, [toast]);

  const sections = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q) {
      return [
        {
          id: "search",
          name: "Matches",
          items: items.filter((item) => item.name.toLowerCase().includes(q)),
        },
      ];
    }
    if (categoryId !== "all") {
      const category = categories.find((entry) => entry.id === categoryId);
      return [
        {
          id: categoryId,
          name: category?.name ?? "Menu",
          items: items.filter((item) => item.categoryId === categoryId),
        },
      ];
    }
    const grouped = categories
      .map((category) => ({
        id: category.id,
        name: category.name,
        items: items.filter((item) => item.categoryId === category.id),
      }))
      .filter((section) => section.items.length > 0);
    const loose = items.filter((item) => !item.categoryId);
    if (loose.length) grouped.push({ id: "other", name: "Other", items: loose });
    return grouped;
  }, [items, categories, categoryId, query]);

  const cartCount = cart.reduce((sum, line) => sum + line.quantity, 0);
  const subtotal = cart.reduce((sum, line) => sum + lineTotal(line), 0);
  const tax = taxInclusive
    ? subtotal - Math.round(subtotal / (1 + taxRateBps / 10000))
    : Math.round((subtotal * taxRateBps) / 10000);
  const deliveryFee = quoteDeliveryFee(subtotal, deliveryQuote, fulfillment, matchedDeliveryFee);
  const total = subtotal + (taxInclusive ? 0 : tax) + deliveryFee;
  const estimateLabel = (f: Fulfillment) => ordering.estimates[f] ?? "";

  function chooseMode(next: Fulfillment) {
    setError("");
    setDeliveryCheckMsg("");
    setFulfillment(next);
    setModeChosen(true);
    setView("menu");
    setModItem(null);
    if (next === "delivery") {
      setDeliveryCleared(false);
      setMatchedDeliveryFee(null);
      setDeliveryAreaName("");
      writeMode(slug, null);
      return;
    }
    setDeliveryCleared(true);
    setMatchedDeliveryFee(null);
    setDeliveryAreaName("");
    writeMode(slug, next);
  }

  async function verifyDeliveryArea(
    nextSubtotal = subtotal,
    postcodeOverride?: string
  ): Promise<{ ok: boolean; message: string; feeCents?: number; areaName?: string; minimumCents?: number }> {
    const code = (postcodeOverride ?? postcode).trim();
    if (!(deliveryQuote?.areasConfigured || (deliveryQuote?.areas?.length ?? 0) > 0)) {
      // No areas configured — still require a postcode, then allow delivery at the default fee.
      if (!code) {
        const message = "Enter your postcode so we can check delivery.";
        setDeliveryCheckMsg(message);
        return { ok: false, message };
      }
      setMatchedDeliveryFee(null);
      setDeliveryAreaName("");
      setDeliveryCheckMsg("");
      return { ok: true, message: "", feeCents: deliveryQuote?.feeCents };
    }
    if (!code) {
      const message = "Enter your postcode so we can check delivery.";
      setDeliveryCheckMsg(message);
      setMatchedDeliveryFee(null);
      return { ok: false, message };
    }
    try {
      const res = await fetch(`/api/public/stores/${slug}/delivery-check`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ postcode: code, subtotalCents: nextSubtotal }),
      });
      const data = await res.json();
      if (!data.ok) {
        const message = data.message || "Sorry — that postcode is outside our delivery areas.";
        setDeliveryCheckMsg(message);
        setMatchedDeliveryFee(null);
        setDeliveryAreaName("");
        return { ok: false, message };
      }
      const feeCents = typeof data.feeCents === "number" ? data.feeCents : undefined;
      const areaName = data.areaName || "";
      setMatchedDeliveryFee(feeCents ?? null);
      setDeliveryAreaName(areaName);
      const message = areaName ? `Delivering to ${areaName}` : "We can deliver to that postcode.";
      setDeliveryCheckMsg(message);
      return {
        ok: true,
        message,
        feeCents,
        areaName,
        minimumCents: typeof data.minimumCents === "number" ? data.minimumCents : undefined,
      };
    } catch {
      const message = "Could not check that postcode. Try again.";
      setDeliveryCheckMsg(message);
      return { ok: false, message };
    }
  }

  async function confirmDeliveryPostcode() {
    setDeliveryChecking(true);
    setError("");
    const check = await verifyDeliveryArea(0);
    setDeliveryChecking(false);
    if (!check.ok) {
      setDeliveryCleared(false);
      writeMode(slug, null);
      return;
    }
    setDeliveryCleared(true);
    writeMode(slug, "delivery");
  }

  useEffect(() => {
    if (!menuUnlocked || fulfillment !== "delivery" || !deliveryCleared) return;
    if (!postcode.trim()) return;
    const id = window.setTimeout(() => {
      void verifyDeliveryArea();
    }, 400);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- debounce basket minimum re-check only
  }, [subtotal, fulfillment, menuUnlocked, deliveryCleared, slug]);

  function openItem(item: Item) {
    const initial: Record<string, Modifier[]> = {};
    for (const group of item.modifierGroups) {
      initial[group.id] = [];
    }
    setPickedMods(initial);
    setModQty(1);
    setModNote("");
    setModError("");
    setModItem(item);
    setView("item");
  }

  function chooseMod(group: ModGroup, modifier: Modifier) {
    setModError("");
    setPickedMods((prev) => {
      const current = prev[group.id] ?? [];
      if (group.maxSelect <= 1) return { ...prev, [group.id]: [modifier] };
      if (current.some((entry) => entry.id === modifier.id)) {
        return { ...prev, [group.id]: current.filter((entry) => entry.id !== modifier.id) };
      }
      if (current.length >= group.maxSelect) return prev;
      return { ...prev, [group.id]: [...current, modifier] };
    });
  }

  function pushCartLine(
    item: Item,
    modifiers: { id?: string; name: string; priceCents: number; groupName?: string }[],
    quantity: number,
    lineNote?: string
  ) {
    const variant = item.variants[0];
    if (!variant) return;
    const orderedMods = orderCartModifiers(item.name, modifiers);
    const signature = [
      ...orderedMods.map((mod) => `${mod.groupName ?? ""}:${mod.name}:${mod.priceCents}`),
      lineNote ?? "",
    ].join("|");
    const key = `${variant.id}::${signature}`;
    setCart((prev) => {
      const existing = prev.find((line) => line.key === key);
      if (existing) {
        return prev.map((line) =>
          line.key === key ? { ...line, quantity: line.quantity + quantity } : line
        );
      }
      return [
        ...prev,
        {
          key,
          variantId: variant.id,
          name: item.name,
          quantity,
          unitPriceCents: variant.priceCents,
          modifiers: orderedMods,
          note: lineNote || undefined,
        },
      ];
    });
    setToast(`Added ${item.name}`);
  }

  function addItem(item: Item) {
    if (!menuUnlocked) {
      setToast(
        fulfillment === "delivery" && modeChosen
          ? "Check your postcode before ordering"
          : "Choose Delivery, Eat in, or Collection first"
      );
      return;
    }
    if (item.soldOut) {
      setToast(`${item.name} is sold out`);
      return;
    }
    if (item.modifierGroups.length > 0) {
      openItem(item);
      return;
    }
    pushCartLine(item, [], 1);
  }

  function confirmModifiers() {
    if (!modItem) return;
    for (const group of orderedModGroups) {
      const selected = pickedMods[group.id] ?? [];
      if (selected.length < group.minSelect) {
        setModError(`Choose ${group.name} to continue.`);
        return;
      }
    }
    const modifiers = modPricedPicks.map((pick) => ({
      id: pick.modifierId,
      name: pick.name,
      priceCents: pick.priceCents,
      groupName: pick.groupName,
    }));
    pushCartLine(modItem, modifiers, modQty, modNote.trim());
    setModItem(null);
    setView("menu");
  }

  function setQty(key: string, next: number) {
    setCart((prev) => {
      if (next <= 0) return prev.filter((line) => line.key !== key);
      return prev.map((line) => (line.key === key ? { ...line, quantity: next } : line));
    });
  }

  async function placeOrder(e: React.FormEvent) {
    e.preventDefault();
    if (!ordering.open) {
      setError(`${pausedMessage(ordering)}. Your basket is saved.`);
      return;
    }
    if (!cart.length) {
      setError("Add something from the menu first.");
      setView("cart");
      return;
    }
    if (!name.trim()) {
      setError("Add a name for the order.");
      setView("details");
      return;
    }
    if (fulfillment === "delivery") {
      if (!address.trim()) {
        setError("Add a delivery address.");
        setView("details");
        return;
      }
      if (!postcode.trim()) {
        setError("Add your postcode.");
        setView("details");
        return;
      }
      if (!phone.trim()) {
        setError("Add a phone number so the driver can reach you.");
        setView("details");
        return;
      }
      const check = await verifyDeliveryArea();
      if (!check.ok) {
        setError(check.message || "We can't deliver to that postcode.");
        setView("details");
        return;
      }
    }
    if (!payments.onlineReady) {
      setError("Online card payments aren't set up for this shop yet. Please contact the shop.");
      setView("pay");
      return;
    }

    let cardPayload:
      | { name: string; number: string; expMonth: number; expYear: number; cvc: string }
      | undefined;
    if (!payments.stripeConfigured && payments.demoMode) {
      const exp = cardExp.match(/^(\d{2})\/(\d{2})$/);
      const expMonth = exp ? Number(exp[1]) : 0;
      if (!cardName.trim() || !cardNumber.trim() || !exp || expMonth < 1 || expMonth > 12 || cardCvc.trim().length < 3) {
        setError("Enter the demo card details to place this test order.");
        setView("pay");
        return;
      }
      cardPayload = {
        name: cardName.trim(),
        number: cardNumber,
        expMonth,
        expYear: 2000 + Number(exp[2]),
        cvc: cardCvc.trim(),
      };
    }

    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/public/stores/${encodeURIComponent(slug)}/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customerName: name.trim(),
          customerPhone: phone || undefined,
          fulfillment,
          ...(cardPayload ? { card: cardPayload } : {}),
          deliveryAddress: fulfillment === "delivery" ? address.trim() : undefined,
          deliveryPostcode: fulfillment === "delivery" ? postcode.trim() : undefined,
          deliveryUnit: fulfillment === "delivery" ? unit.trim() || undefined : undefined,
          deliveryInstructions:
            fulfillment === "delivery" ? deliveryInstructions.trim() || undefined : undefined,
          note: note || undefined,
          lines: cart.map((line) => ({
            variantId: line.variantId,
            quantity: line.quantity,
            modifiers: line.modifiers,
            note: line.note,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Order failed");
      if (data.awaitingPayment && data.checkoutUrl) {
        window.location.href = data.checkoutUrl;
        return;
      }
      const next: PlacedOrder = {
        orderNumber: data.order.orderNumber,
        trackingToken: data.trackingToken,
        createdAt: data.order.createdAt,
        estimate: data.order.estimate,
        totalCents: data.order.totalCents,
        fulfillment,
        customerName: name.trim(),
        deliveryAddress: data.order.deliveryAddress ?? undefined,
        deliveryFeeCents: data.deliveryFeeCents ?? data.order.deliveryFeeCents ?? 0,
        lines: data.order.lines ?? [],
        cardBrand: data.order.cardBrand,
        cardLast4: data.order.cardLast4,
        receiptNumber: data.order.receiptNumber,
      };
      setPlaced(next);
      try {
        localStorage.setItem(`${TRACK_KEY}:${slug}`, JSON.stringify(next));
      } catch {
        /* private mode */
      }
      setLiveOrder(data.order);
      setCart([]);
      setView("menu");
      setNote("");
      setDeliveryInstructions("");
      setCardNumber("");
      setCardCvc("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Order failed");
    } finally {
      setBusy(false);
    }
  }

  function resetToMenu() {
    localStorage.removeItem(`${TRACK_KEY}:${slug}`);
    setPlaced(null);
    setLiveOrder(null);
    setError("");
    setView("menu");
  }

  const orderedModGroups = useMemo(
    () => (modItem ? sortDealOrSpecialModifierGroups(modItem.name, modItem.modifierGroups) : []),
    [modItem]
  );

  const modPricedPicks = useMemo(() => {
    if (!modItem) return [];
    const picks = orderedModGroups.flatMap((group) =>
      (pickedMods[group.id] ?? []).map((mod) => ({
        modifierId: mod.id,
        name: mod.name,
        groupId: group.id,
        groupName: group.name,
      }))
    );
    return priceModifierPicks(
      modItem.name,
      orderedModGroups.map((g) => ({
        id: g.id,
        name: g.name,
        freeSelect: g.freeSelect ?? 0,
        modifiers: g.modifiers,
      })),
      picks
    );
  }, [modItem, orderedModGroups, pickedMods]);

  const modExtra = modPricedPicks.reduce((sum, mod) => sum + mod.priceCents, 0);
  const modEach = (modItem?.variants[0]?.priceCents ?? 0) + modExtra;
  const modTotal = modEach * modQty;

  const popular = useMemo(
    () =>
      popularIds
        .map((id) => items.find((item) => item.id === id))
        .filter((item): item is Item => Boolean(item && !item.soldOut)),
    [items, popularIds]
  );

  if (loading) {
    return (
      <div className="loading">
        <div className="pulse-ring" aria-hidden="true" />
        <p className="eyebrow">PurePOS</p>
        <h1>Opening the menu…</h1>
        <p className="muted">Fast, fair, and ready when you are.</p>
      </div>
    );
  }

  if (!slug) {
    return (
      <div className="status-shell">
        <div className="status-card">
          <p className="eyebrow">PurePOS</p>
          <h1>Choose a shop</h1>
          <p className="status-note">Pick a shop below to open its online menu.</p>
          <div style={{ display: "grid", gap: 10, marginTop: 18 }}>
            {(publicStores ?? []).map((s) => (
              <a
                key={s.slug}
                href={`/order/${encodeURIComponent(s.slug)}`}
                className="place-btn"
                style={{ textDecoration: "none", display: "block", textAlign: "center" }}
              >
                {s.name}
                {s.address ? ` · ${s.address}` : ""}
              </a>
            ))}
            {publicStores && publicStores.length === 0 && (
              <a
                href="/order/demo-cafe"
                className="place-btn"
                style={{ textDecoration: "none", display: "block", textAlign: "center" }}
              >
                Open demo shop
              </a>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (placed) {
    const status = liveOrder?.status ?? "pending";
    const idx = statusIndex(status);
    const lines = liveOrder?.lines?.length ? liveOrder.lines : placed.lines;
    const stepLabels = ["Received", "Being made", "Ready"];
    return (
      <div className="status-shell">
        <div className="status-card">
          <p className="eyebrow">{store?.name ?? "PurePOS"}</p>
          <h1>{statusTitle(status, placed.fulfillment)}</h1>
          <p className="order-no">{placed.orderNumber}</p>
          <p className="status-note">{statusCopy(status, placed.fulfillment)}</p>
          {(status === "pending" || status === "accepted" || status === "preparing") &&
            readyAround(liveOrder?.createdAt ?? placed.createdAt, liveOrder?.estimate ?? placed.estimate) && (
              <p className="ready-at">
                {placed.fulfillment === "delivery" ? "Arriving around " : "Ready around "}
                <strong>
                  {readyAround(liveOrder?.createdAt ?? placed.createdAt, liveOrder?.estimate ?? placed.estimate)}
                </strong>
              </p>
            )}
          {status !== "cancelled" && (
            <div className="steps" aria-label="Order progress">
              {STATUS_STEPS.map((step, i) => {
                const done = idx > i || status === "completed";
                const active = idx === i;
                return (
                  <div key={step} className={`step${done ? " done" : ""}${active ? " active" : ""}`}>
                    <div className="dot" />
                    {stepLabels[i]}
                  </div>
                );
              })}
            </div>
          )}
          <ul className="status-lines">
            {lines.map((line, index) => {
              const mods = parseMods(line.modifiersJson);
              return (
                <li key={`${line.name}-${index}`}>
                  <span>
                    <strong>
                      {line.quantity} × {line.name}
                    </strong>
                    {mods.mods.length > 0 && <ModifierLines itemName={line.name} mods={mods.mods} />}
                  </span>
                  <span>{money((line.unitPriceCents + mods.priceCents) * line.quantity)}</span>
                </li>
              );
            })}
          </ul>
          <p className="status-total">{money(liveOrder?.totalCents ?? placed.totalCents)}</p>
          <p className="muted">
            {fulfillmentLabel(placed.fulfillment)} · {placed.customerName}
          </p>
          {placed.fulfillment === "delivery" && placed.deliveryAddress && (
            <p className="muted">{placed.deliveryAddress}</p>
          )}
          {store?.address && <p className="muted">{store.address}</p>}
          {liveOrder?.store?.phone && (
            <p className="muted">
              Questions? Call <a href={`tel:${liveOrder.store.phone.replace(/\s/g, "")}`}>{liveOrder.store.phone}</a>
            </p>
          )}
          <p className="pay-note">
            Paid with {liveOrder?.cardBrand ?? placed.cardBrand ?? "card"}
            {(liveOrder?.cardLast4 ?? placed.cardLast4) ? ` •••• ${liveOrder?.cardLast4 ?? placed.cardLast4}` : ""}
            {(liveOrder?.receiptNumber ?? placed.receiptNumber)
              ? ` · ${liveOrder?.receiptNumber ?? placed.receiptNumber}`
              : ""}
          </p>
          <button type="button" onClick={resetToMenu}>
            {status === "completed" || status === "cancelled" ? "Start a new order" : "Order something else"}
          </button>
          {status !== "completed" && status !== "cancelled" && (
            <p className="muted" style={{ fontSize: "0.85rem" }}>
              You can close this page. Open the menu again on this phone to see your order.
            </p>
          )}
        </div>
      </div>
    );
  }

  const inCheckout = view === "cart" || view === "details" || view === "pay";
  const stepIndex = view === "cart" ? 0 : view === "details" ? 1 : view === "pay" ? 2 : -1;

  return (
    <div className={`shell view-${view}${inCheckout ? " view-checkout" : ""}${cartCount > 0 && view === "menu" ? " has-dock" : ""}`}>
      <div className="menu-col">
        {view === "menu" && (
          <section className="hero" aria-label={store?.name ?? "Store"}>
            {ordering.bannerUrl && (
              <img className="store-banner" src={ordering.bannerUrl} alt="" />
            )}
            <div className="hero-row">
              <div className="hero-id">
                {ordering.logoUrl ? (
                  <img className="mark logo" src={ordering.logoUrl} alt="" />
                ) : (
                  <span className="mark" aria-hidden="true">
                    {(store?.name || "Menu").trim().charAt(0).toUpperCase()}
                  </span>
                )}
                <div>
                  <p className="eyebrow">Order online</p>
                  <h1 className="hero-brand">{store?.name ?? "Menu"}</h1>
                </div>
              </div>
              <button type="button" className="cart-jump hero-cart" onClick={() => setView("cart")}>
                Cart
                {cartCount > 0 && <span>{cartCount}</span>}
              </button>
            </div>
            <p className="hero-address">
              <span className={`open-pill${ordering.open ? "" : " is-closed"}`}>
                <span className="dot" aria-hidden="true" />
                {ordering.open ? "Open" : "Closed"}
              </span>
              <span className="hero-place">
                {[store?.address, ordering.open && estimateLabel(fulfillment) ? `About ${estimateLabel(fulfillment)}` : ""]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </p>
          </section>
        )}

        {view !== "menu" && (
        <header className="topbar">
          <div>
            <p className="store-mini">{store?.name ?? "Order"}</p>
            <p className="muted" style={{ margin: 0, fontSize: "0.85rem" }}>
              {fulfillmentLabel(fulfillment)} · ~{estimateLabel(fulfillment)}
            </p>
          </div>
          <button type="button" className="cart-jump" onClick={() => setView("cart")}>
            Cart
            {cartCount > 0 && <span>{cartCount}</span>}
          </button>
        </header>
        )}

        {!ordering.open && view === "menu" && menuUnlocked && (
          <p className="closed-banner" role="status">
            {pausedMessage(ordering)}. You can still look at the menu and fill your basket.
          </p>
        )}

        {!modeChosen ? (
          <section className="mode-gate" aria-label="How do you want your order">
            <h2>How do you want it?</h2>
            <p className="muted">Choose before you browse the menu. You can change this any time before checkout.</p>
            <div className="mode-choices">
              {ordering.fulfillments.map((option) => (
                <button key={option} type="button" className="mode-choice" onClick={() => chooseMode(option)}>
                  <strong>{fulfillmentLabel(option)}</strong>
                  <span>
                    {option === "delivery"
                      ? "We’ll check your postcode before the menu"
                      : `About ${estimateLabel(option)}`}
                  </span>
                </button>
              ))}
            </div>
          </section>
        ) : fulfillment === "delivery" && !deliveryCleared ? (
          <section className="mode-gate delivery-postcode-gate" aria-label="Check delivery postcode">
            <button type="button" className="back" onClick={() => { setModeChosen(false); writeMode(slug, null); }}>
              ← Change order type
            </button>
            <h2>Delivery postcode</h2>
            <p className="muted">
              Enter your postcode so we can check our delivery areas before you start ordering.
              {deliveryQuote?.areas?.length
                ? ` We deliver to: ${deliveryQuote.areas.map((area) => area.name).join(", ")}.`
                : ""}
            </p>
            <label className="field">
              <span>Postcode</span>
              <input
                value={postcode}
                autoComplete="postal-code"
                autoFocus
                placeholder="e.g. LU1 1AA"
                onChange={(e) => {
                  setPostcode(e.target.value.toUpperCase());
                  setDeliveryCheckMsg("");
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void confirmDeliveryPostcode();
                  }
                }}
              />
            </label>
            {deliveryCheckMsg && (
              <p className={`delivery-area-msg${deliveryCheckMsg.startsWith("Delivering") || deliveryCheckMsg.startsWith("We can") ? " ok" : ""}`}>
                {deliveryCheckMsg}
              </p>
            )}
            <button
              type="button"
              className="place-btn"
              disabled={deliveryChecking || !postcode.trim()}
              onClick={() => void confirmDeliveryPostcode()}
            >
              {deliveryChecking ? "Checking…" : "Check delivery"}
            </button>
          </section>
        ) : (
          <>
        <div className="header-fulfillment fulfillment" role="group" aria-label="How do you want it">
          {ordering.fulfillments.map((option) => (
            <button
              key={option}
              type="button"
              className={fulfillment === option ? "active" : ""}
              onClick={() => chooseMode(option)}
            >
              {fulfillmentLabel(option)}
            </button>
          ))}
        </div>
        {fulfillment === "delivery" && view === "menu" && (
          <div className="delivery-area-bar">
            <p className={`delivery-area-msg${deliveryAreaName || matchedDeliveryFee !== null ? " ok" : ""}`}>
              {deliveryAreaName
                ? `Delivering to ${deliveryAreaName}${typeof matchedDeliveryFee === "number" ? ` · ${matchedDeliveryFee ? money(matchedDeliveryFee) : "free delivery fee"}` : ""}`
                : deliveryCheckMsg || (postcode ? `Postcode ${postcode}` : "Delivery")}
              {" · "}
              <button
                type="button"
                className="linkish"
                style={{ minHeight: 0, padding: 0, background: "transparent", color: "var(--accent)", fontWeight: 800 }}
                onClick={() => {
                  setDeliveryCleared(false);
                  writeMode(slug, null);
                }}
              >
                Change postcode
              </button>
            </p>
          </div>
        )}

        {view === "item" && modItem && isDealPizzaItem(modItem.name) ? (
          <BogoDeal
            item={modItem}
            catalog={items}
            onCancel={() => {
              setModItem(null);
              setView("menu");
            }}
            onAdd={(mods, quantity, note) => {
              pushCartLine(modItem, mods, quantity, note);
              setModItem(null);
              setView("menu");
            }}
          />
        ) : view === "item" && modItem && isConsolidatedPizzaItem(modItem.name) ? (
          <PizzaCustomize
            item={modItem}
            onCancel={() => {
              setModItem(null);
              setView("menu");
            }}
            onAdd={(mods, quantity, note) => {
              pushCartLine(modItem, mods, quantity, note);
              setModItem(null);
              setView("menu");
            }}
          />
        ) : view === "item" && modItem ? (
          <section className="customize" aria-label={`Customize ${friendlyMenuItemName(modItem.name)}`}>
            <button type="button" className="back" onClick={() => { setModItem(null); setView("menu"); }}>
              ← Menu
            </button>
            <div className="customize-head">
              <span className="swatch lg" style={{ background: modItem.color || "#2f6b4f" }} />
              <div>
                <h2>{friendlyMenuItemName(modItem.name)}</h2>
                {modItem.description && <p className="muted">{modItem.description}</p>}
                <p className="price-lg">{itemDisplayPrice(modItem)}</p>
              </div>
            </div>
            {orderedModGroups.map((group) => (
              <div key={group.id} className="mod-group">
                <h3>
                  {group.name}
                  <span>
                    {group.minSelect > 0 ? "Required" : "Optional"}
                    {(group.freeSelect ?? 0) > 0 ? ` · ${group.freeSelect} free` : ""}
                    {group.maxSelect > 1 ? " · pick multiple" : ""}
                  </span>
                </h3>
                <div className="mod-options">
                  {group.modifiers.map((option) => {
                    const active = (pickedMods[group.id] ?? []).some((entry) => entry.id === option.id);
                    return (
                      <button
                        key={option.id}
                        type="button"
                        className={`choice${active ? " active" : ""}`}
                        onClick={() => chooseMod(group, option)}
                      >
                        <span>{option.name}</span>
                        <span>{option.priceCents ? `+${money(option.priceCents)}` : "Included"}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            <label className="field">
              <span>Special request</span>
              <input
                value={modNote}
                onChange={(e) => setModNote(e.target.value)}
                placeholder="No onions, extra sauce…"
              />
            </label>
            <div className="qty-row">
              <span>Quantity</span>
              <div className="qty">
                <button type="button" aria-label="Decrease quantity" onClick={() => setModQty((qty) => Math.max(1, qty - 1))}>
                  −
                </button>
                <strong>{modQty}</strong>
                <button type="button" aria-label="Increase quantity" onClick={() => setModQty((qty) => qty + 1)}>
                  +
                </button>
              </div>
            </div>
            {modError && <p className="error">{modError}</p>}
            <button type="button" className="place-btn" onClick={confirmModifiers}>
              Add to order · {money(modTotal)}
            </button>
          </section>
        ) : (
          <section className="menu" aria-label="Menu">
            <p className="trust">{taxInclusive ? "Prices include VAT" : "VAT is added at checkout"}</p>
            <label className="search">
              <span className="sr">Search the menu</span>
              <input
                type="search"
                value={query}
                placeholder="Search the menu"
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            {!query && (
              <div className="chips" role="tablist" aria-label="Categories">
                <button
                  type="button"
                  className={`chip ${categoryId === "all" ? "active" : ""}`}
                  onClick={() => setCategoryId("all")}
                >
                  All
                </button>
                {categories.map((category) => (
                  <button
                    key={category.id}
                    type="button"
                    className={`chip ${categoryId === category.id ? "active" : ""}`}
                    onClick={() => setCategoryId(category.id)}
                  >
                    {category.name}
                  </button>
                ))}
              </div>
            )}
            {!query && categoryId === "all" && popular.length > 0 && (
              <div className="popular">
                <div className="popular-head">
                  <h2>Popular right now</h2>
                  <span className="muted">Tap to add</span>
                </div>
                <div className="popular-rail">
                  {popular.map((item) => (
                    <button
                      key={`pop-${item.id}`}
                      type="button"
                      className="popular-card"
                      onClick={() => addItem(item)}
                    >
                      <span className="swatch" style={{ background: item.color || "#0d9488" }} />
                      <strong>{friendlyMenuItemName(item.name)}</strong>
                      <span className="price">{itemDisplayPrice(item)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            {menuError && <p className="error">{menuError}</p>}
            {sections.map((section) => (
              <div key={section.id} className="section">
                <h2>{section.name}</h2>
                {section.items.length === 0 && <p className="empty">Nothing matches that search.</p>}
                <div className="dishes">
                  {section.items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`dish${item.soldOut ? " is-soldout" : ""}`}
                      disabled={item.soldOut}
                      onClick={() => addItem(item)}
                    >
                      <span className="swatch" style={{ background: item.color || "#0d9488" }} />
                      <span className="dish-copy">
                        <span className="dish-name">{friendlyMenuItemName(item.name)}</span>
                        {item.description && <span className="dish-desc">{item.description}</span>}
                        <span className="dish-hint">
                          {item.soldOut
                            ? "Sold out"
                            : item.modifierGroups.length > 0
                              ? "Customise"
                              : "Add to order"}
                        </span>
                      </span>
                      <span className="dish-side">
                        <span className="dish-price">{itemDisplayPrice(item)}</span>
                        {!item.soldOut && (
                          <span className="add-chip" aria-hidden="true">
                            +
                          </span>
                        )}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </section>
        )}
          </>
        )}
      </div>

      <aside className="cart-panel">
        <Checkout
          step={inCheckout ? view : "cart"}
          stepIndex={Math.max(stepIndex, 0)}
          cart={cart}
          subtotal={subtotal}
          tax={tax}
          deliveryFee={deliveryFee}
          deliveryQuote={deliveryQuote}
          total={total}
          taxInclusive={taxInclusive}
          fulfillments={ordering.fulfillments}
          estimate={estimateLabel(fulfillment)}
          closedMessage={ordering.open ? "" : pausedMessage(ordering)}
          name={name}
          phone={phone}
          fulfillment={fulfillment}
          address={address}
          postcode={postcode}
          deliveryAreaName={deliveryAreaName}
          deliveryCheckMsg={deliveryCheckMsg}
          unit={unit}
          deliveryInstructions={deliveryInstructions}
          note={note}
          busy={busy}
          error={error}
          showBack={inCheckout}
          onBack={() => {
            const phoneLayout = window.matchMedia("(max-width: 959px)").matches;
            if (view === "pay") setView("details");
            else if (view === "details" && phoneLayout) setView("cart");
            else setView("menu");
          }}
          onContinue={() => {
            void (async () => {
              setError("");
              if (!menuUnlocked) {
                setError(
                  fulfillment === "delivery" && modeChosen
                    ? "Check your postcode before checkout."
                    : "Choose Delivery, Eat in, or Collection first."
                );
                return;
              }
              if (view !== "details" && view !== "pay") {
                if (!cart.length) {
                  setError("Add something from the menu first.");
                  return;
                }
                setView("details");
                return;
              }
              if (view === "details") {
                if (!name.trim()) {
                  setError("Add a name for the order.");
                  return;
                }
                if (fulfillment === "delivery") {
                  if (!address.trim()) {
                    setError("Add a delivery address.");
                    return;
                  }
                  if (!postcode.trim()) {
                    setError("Add your postcode.");
                    return;
                  }
                  if (!phone.trim()) {
                    setError("Add a phone number so the driver can reach you.");
                    return;
                  }
                  const check = await verifyDeliveryArea();
                  if (!check.ok) {
                    setError(check.message || "We can't deliver to that postcode.");
                    return;
                  }
                }
                setView("pay");
              }
            })();
          }}
          onName={setName}
          onPhone={setPhone}
          onNote={setNote}
          onAddress={setAddress}
          onPostcode={setPostcode}
          onUnit={setUnit}
          onDeliveryInstructions={setDeliveryInstructions}
          onFulfillment={chooseMode}
          onQty={setQty}
          onSubmit={(e) => void placeOrder(e)}
          cardName={cardName}
          cardNumber={cardNumber}
          cardExp={cardExp}
          cardCvc={cardCvc}
          onCardName={setCardName}
          onCardNumber={setCardNumber}
          onCardExp={setCardExp}
          onCardCvc={setCardCvc}
          payments={payments}
        />
      </aside>

      {toast && <div className="toast" role="status">{toast}</div>}

      {menuUnlocked && cartCount > 0 && view === "menu" && (
        <div className="dock">
          <div>
            <strong>{money(total)}</strong>
            <span>
              {cartCount} item{cartCount === 1 ? "" : "s"} · {fulfillmentLabel(fulfillment)}
            </span>
          </div>
          <button type="button" onClick={() => setView("cart")}>
            View cart
          </button>
        </div>
      )}
    </div>
  );
}

function Checkout({
  step,
  stepIndex,
  cart,
  subtotal,
  tax,
  deliveryFee,
  deliveryQuote,
  total,
  taxInclusive,
  fulfillments,
  estimate,
  closedMessage,
  name,
  phone,
  fulfillment,
  address,
  postcode,
  deliveryAreaName,
  deliveryCheckMsg,
  unit,
  deliveryInstructions,
  note,
  busy,
  error,
  showBack,
  onBack,
  onContinue,
  onName,
  onPhone,
  onNote,
  onAddress,
  onPostcode,
  onUnit,
  onDeliveryInstructions,
  onFulfillment,
  onQty,
  onSubmit,
  cardName,
  cardNumber,
  cardExp,
  cardCvc,
  onCardName,
  onCardNumber,
  onCardExp,
  onCardCvc,
  payments,
}: {
  step: "cart" | "details" | "pay";
  stepIndex: number;
  cart: CartLine[];
  subtotal: number;
  tax: number;
  deliveryFee: number;
  deliveryQuote: DeliveryQuote | null;
  total: number;
  taxInclusive: boolean;
  fulfillments: Fulfillment[];
  estimate: string;
  closedMessage: string;
  name: string;
  phone: string;
  fulfillment: Fulfillment;
  address: string;
  postcode: string;
  deliveryAreaName: string;
  deliveryCheckMsg: string;
  unit: string;
  deliveryInstructions: string;
  note: string;
  busy: boolean;
  error: string;
  showBack: boolean;
  onBack: () => void;
  onContinue: () => void;
  onName: (value: string) => void;
  onPhone: (value: string) => void;
  onNote: (value: string) => void;
  onAddress: (value: string) => void;
  onPostcode: (value: string) => void;
  onUnit: (value: string) => void;
  onDeliveryInstructions: (value: string) => void;
  onFulfillment: (value: Fulfillment) => void;
  onQty: (key: string, next: number) => void;
  onSubmit: (e: React.FormEvent) => void;
  cardName: string;
  cardNumber: string;
  cardExp: string;
  cardCvc: string;
  onCardName: (value: string) => void;
  onCardNumber: (value: string) => void;
  onCardExp: (value: string) => void;
  onCardCvc: (value: string) => void;
  payments: PaymentsInfo;
}) {
  const freeDelivery = Boolean(
    deliveryQuote && fulfillment === "delivery" && subtotal >= deliveryQuote.freeAboveCents
  );
  const count = cart.reduce((sum, line) => sum + line.quantity, 0);
  const steps = ["Cart", "Details", "Pay"] as const;
  const phoneLayout = window.matchMedia("(max-width: 959px)").matches;

  return (
    <form className={`checkout step-${step}`} onSubmit={onSubmit}>
      {showBack && (
        <button type="button" className="back mobile-only" onClick={onBack}>
          ← {step === "pay" ? "Details" : step === "details" && phoneLayout ? "Cart" : "Menu"}
        </button>
      )}

      <ol className="flow-steps mobile-only" aria-label="Checkout steps">
        {steps.map((label, index) => (
          <li
            key={label}
            className={`flow-step${index < stepIndex ? " done" : ""}${index === stepIndex ? " active" : ""}`}
          >
            <span className="flow-dot">{index + 1}</span>
            {label}
          </li>
        ))}
      </ol>

      <div className="cart-head">
        <h2>{step === "cart" ? "Your order" : step === "details" ? "Checkout" : "Pay"}</h2>
        <span>{count ? `${count} item${count === 1 ? "" : "s"}` : "Empty"}</span>
      </div>

      <section className={`step-panel${step === "cart" ? " active" : ""}`} data-step="cart">
        <div className="cart-fulfillment fulfillment" role="group" aria-label="How do you want it">
          {fulfillments.map((option) => (
            <button
              key={option}
              type="button"
              className={fulfillment === option ? "active" : ""}
              onClick={() => onFulfillment(option)}
            >
              {fulfillmentLabel(option)}
            </button>
          ))}
        </div>
        <p className="eta">
          About {estimate}
          {fulfillment === "delivery" && deliveryQuote
            ? freeDelivery
              ? " · free delivery"
              : ` · ${money(deliveryQuote.feeCents)} delivery, free over ${money(deliveryQuote.freeAboveCents)}`
            : ""}
        </p>

        {cart.length === 0 && <p className="empty">Your cart is empty. Add something from the menu.</p>}
        {cart.map((line) => (
          <div key={line.key} className="line">
            <div>
              <div className="line-title">{line.name}</div>
              {line.modifiers.length > 0 && <ModifierLines itemName={line.name} mods={line.modifiers} />}
              {line.note && <div className="line-mods">{line.note}</div>}
              <div className="qty">
                <button type="button" aria-label={`Decrease ${line.name}`} onClick={() => onQty(line.key, line.quantity - 1)}>
                  −
                </button>
                <strong>{line.quantity}</strong>
                <button type="button" aria-label={`Increase ${line.name}`} onClick={() => onQty(line.key, line.quantity + 1)}>
                  +
                </button>
              </div>
            </div>
            <div className="line-price">{money(lineTotal(line))}</div>
          </div>
        ))}

        <div className="totals">
          <div className="row">
            <span>Subtotal</span>
            <span>{money(subtotal)}</span>
          </div>
          {!taxInclusive && (
            <div className="row">
              <span>VAT</span>
              <span>{money(tax)}</span>
            </div>
          )}
          {fulfillment === "delivery" && (
            <div className="row">
              <span>Delivery</span>
              <span>{freeDelivery ? "Free" : money(deliveryFee)}</span>
            </div>
          )}
          <div className="row grand">
            <span>Total</span>
            <span>{money(total)}</span>
          </div>
          {taxInclusive && tax > 0 && (
            <div className="row vat-note">
              <span>Includes VAT</span>
              <span>{money(tax)}</span>
            </div>
          )}
        </div>

        {step === "cart" && error && <p className="error">{error}</p>}
        <button type="button" className="place-btn" disabled={!cart.length} onClick={onContinue}>
          Checkout
        </button>
      </section>

      <section className={`step-panel${step === "details" ? " active" : ""}`} data-step="details">
        <div className="cart-fulfillment fulfillment" role="group" aria-label="How do you want it">
          {fulfillments.map((option) => (
            <button
              key={option}
              type="button"
              className={fulfillment === option ? "active" : ""}
              onClick={() => onFulfillment(option)}
            >
              {fulfillmentLabel(option)}
            </button>
          ))}
        </div>
        <p className="eta">About {estimate}</p>
        <label className="field">
          <span>Name</span>
          <input required value={name} autoComplete="name" placeholder="Name for the order" onChange={(e) => onName(e.target.value)} />
        </label>
        <label className="field">
          <span>Phone{fulfillment === "delivery" ? "" : " · optional"}</span>
          <input
            required={fulfillment === "delivery"}
            value={phone}
            autoComplete="tel"
            inputMode="tel"
            placeholder={fulfillment === "delivery" ? "So the driver can reach you" : "If we need to reach you"}
            onChange={(e) => onPhone(e.target.value)}
          />
        </label>
        {fulfillment === "delivery" && (
          <>
            <label className="field">
              <span>Address</span>
              <input
                required
                value={address}
                autoComplete="street-address"
                placeholder="Street and number"
                onChange={(e) => onAddress(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Postcode</span>
              <input
                required
                value={postcode}
                autoComplete="postal-code"
                placeholder="e.g. LU1 1AA"
                onChange={(e) => onPostcode(e.target.value.toUpperCase())}
              />
            </label>
            {deliveryCheckMsg && (
              <p className={`delivery-area-msg${deliveryAreaName ? " ok" : ""}`}>{deliveryCheckMsg}</p>
            )}
            <label className="field">
              <span>Apt / unit</span>
              <input value={unit} placeholder="Optional" onChange={(e) => onUnit(e.target.value)} />
            </label>
            <label className="field">
              <span>Delivery notes</span>
              <textarea
                value={deliveryInstructions}
                placeholder="Buzzer, gate code, leave at the door…"
                onChange={(e) => onDeliveryInstructions(e.target.value)}
              />
            </label>
          </>
        )}
        <label className="field">
          <span>Note for the kitchen</span>
          <textarea value={note} placeholder="Allergy, extra napkins…" onChange={(e) => onNote(e.target.value)} />
        </label>
        {step === "details" && error && <p className="error">{error}</p>}
        <button type="button" className="place-btn" onClick={onContinue}>
          Continue to pay · {money(total)}
        </button>
      </section>

      <section className={`step-panel${step === "pay" ? " active" : ""}`} data-step="pay">
        <div className="pay-summary mobile-only">
          <div>
            <strong>{fulfillmentLabel(fulfillment)}</strong>
            <span className="muted"> · {count} item{count === 1 ? "" : "s"} · {money(total)}</span>
          </div>
          <p className="muted" style={{ marginTop: 6 }}>
            {name || "Guest"}
            {fulfillment === "delivery" && address ? ` · ${address}` : ""}
          </p>
        </div>
        <h3 className="card-title">Payment</h3>
        {!payments.onlineReady ? (
          <p className="error">
            Online card payments aren&apos;t set up for this shop yet — please contact the shop directly.
          </p>
        ) : payments.stripeConfigured ? (
          <p className="pay-note">
            You&apos;ll complete payment securely on Stripe Checkout and return straight here for live order tracking.
          </p>
        ) : (
          <>
            <p className="pay-note">
              Demo checkout: no real money is taken. Use <strong>4242 4242 4242 4242</strong>, any future expiry and any
              3-digit code.
            </p>
            <label className="field">
              <span>Name on card</span>
              <input
                required
                value={cardName}
                autoComplete="cc-name"
                placeholder="Name on card"
                onChange={(e) => onCardName(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Card number</span>
              <input
                required
                inputMode="numeric"
                autoComplete="cc-number"
                placeholder="4242 4242 4242 4242"
                value={cardNumber}
                onChange={(e) => onCardNumber(e.target.value.replace(/\D/g, "").slice(0, 19).replace(/(.{4})/g, "$1 ").trim())}
              />
            </label>
            <div className="card-row">
              <label className="field">
                <span>Expiry</span>
                <input
                  required
                  inputMode="numeric"
                  autoComplete="cc-exp"
                  placeholder="MM/YY"
                  value={cardExp}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, "").slice(0, 4);
                    onCardExp(digits.length < 3 ? digits : `${digits.slice(0, 2)}/${digits.slice(2)}`);
                  }}
                />
              </label>
              <label className="field">
                <span>CVC</span>
                <input
                  required
                  inputMode="numeric"
                  autoComplete="cc-csc"
                  placeholder="123"
                  value={cardCvc}
                  onChange={(e) => onCardCvc(e.target.value.replace(/\D/g, "").slice(0, 4))}
                />
              </label>
            </div>
          </>
        )}
        {step === "pay" && error && <p className="error">{error}</p>}
        {closedMessage && <p className="error">{closedMessage}.</p>}
        <button
          className="place-btn"
          type="submit"
          disabled={busy || !cart.length || Boolean(closedMessage) || !payments.onlineReady}
        >
          {busy
            ? payments.stripeConfigured
              ? "Opening Stripe Checkout…"
              : "Taking payment…"
            : !payments.onlineReady
            ? "Online payment unavailable"
            : cart.length
            ? payments.stripeConfigured
              ? `Pay with Stripe · ${money(total)}`
              : `Place demo order · ${money(total)}`
            : "Add items to order"}
        </button>
      </section>
    </form>
  );
}
