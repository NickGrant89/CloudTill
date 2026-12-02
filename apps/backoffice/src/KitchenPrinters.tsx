import { useEffect, useState } from "react";
import {
  DELIVERY_AREA_DEFAULTS,
  newDeliveryAreaId,
  sanitizeDeliveryArea,
  upgradeBillingHint,
  type DeliveryArea,
} from "@cloudtill/shared";
import { api, money } from "./api";

type DeliveryChannelId = "justeat" | "deliveroo" | "ubereats" | "hungrypanda" | "foodhub" | "generic";

type DeliveryConfig = {
  store: { id: string; slug: string; name: string };
  enabledChannels: DeliveryChannelId[];
  channels: {
    id: DeliveryChannelId;
    label: string;
    enabled: boolean;
    webhookUrl: string;
    partnerRestaurantId: string;
    hasClientSecret: boolean;
  }[];
  normalizedIngestUrl: string;
  webhookSecretSet: boolean;
  credentialsNeeded: Record<string, string[]>;
};

type OrderingSettings = {
  pickupEnabled: boolean;
  dineInEnabled: boolean;
  deliveryEnabled: boolean;
  prepMinutes: number;
  deliveryMinutes: number;
  deliveryFeeCents: number;
  freeDeliveryAboveCents: number;
  pausedUntil: string;
  paused: boolean;
  logoUrl: string;
  bannerUrl: string;
  deliveryAreas: DeliveryArea[];
};

function OnlineOrderingPanel() {
  const [s, setS] = useState<OrderingSettings | null>(null);
  const [draft, setDraft] = useState({ prep: "", delivery: "", fee: "", free: "" });
  const [msg, setMsg] = useState("");

  function fill(next: OrderingSettings) {
    setS({ ...next, deliveryAreas: next.deliveryAreas ?? [] });
    setDraft({
      prep: String(next.prepMinutes),
      delivery: String(next.deliveryMinutes),
      fee: (next.deliveryFeeCents / 100).toFixed(2),
      free: (next.freeDeliveryAboveCents / 100).toFixed(2),
    });
  }

  useEffect(() => {
    api<OrderingSettings>("/kitchen/settings")
      .then(fill)
      .catch((e) => setMsg(upgradeBillingHint(e instanceof Error ? e.message : "Could not load")));
  }, []);

  async function uploadImage(kind: "logo" | "banner", file: File) {
    setMsg("");
    const limit = kind === "logo" ? 500_000 : 900_000;
    if (file.size > limit) {
      setMsg(kind === "logo" ? "Logo must be under 500 KB." : "Banner must be under 900 KB.");
      return;
    }
    const image = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error("Could not read that image"));
      reader.readAsDataURL(file);
    });
    try {
      fill(await api<OrderingSettings>("/kitchen/ordering-image", { method: "POST", body: JSON.stringify({ kind, image }) }));
      setMsg(kind === "logo" ? "Logo saved" : "Banner saved");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Could not save that image");
    }
  }

  async function save(patch: Partial<OrderingSettings>, done = "Saved") {
    setMsg("");
    try {
      fill(await api<OrderingSettings>("/kitchen/settings", { method: "PATCH", body: JSON.stringify(patch) }));
      setMsg(done);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Save failed");
    }
  }

  if (!s) return msg ? <p className="error">{msg}</p> : null;
  const pausedText = s.paused
    ? s.pausedUntil === "off"
      ? "Paused until someone resumes"
      : `Paused until ${new Date(s.pausedUntil).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`
    : "Taking orders";

  return (
    <div className="panel-box" style={{ marginBottom: 18 }}>
      <div className="toolbar" style={{ justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
        <h3 style={{ margin: 0 }}>Online ordering</h3>
        <span className={`badge${s.paused ? " warn" : ""}`}>{pausedText}</span>
      </div>
      <p style={{ color: "var(--muted)", marginTop: 0 }}>
        Choose what customers can order online and how long it takes. The kitchen screen can also pause orders and
        change the prep time when it gets busy.
      </p>
      <div className="toolbar" style={{ gap: 18, marginBottom: 12 }}>
        {(
          [
            ["pickupEnabled", "Collection"],
            ["dineInEnabled", "Eat in"],
            ["deliveryEnabled", "Delivery"],
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="check-row">
            <input type="checkbox" checked={s[key]} onChange={(e) => void save({ [key]: e.target.checked })} />
            {label}
          </label>
        ))}
      </div>
      <form
        className="toolbar"
        style={{ alignItems: "flex-end" }}
        onSubmit={(e) => {
          e.preventDefault();
          const prep = parseInt(draft.prep, 10);
          const delivery = parseInt(draft.delivery, 10);
          const fee = Math.round(parseFloat(draft.fee) * 100);
          const free = Math.round(parseFloat(draft.free) * 100);
          if (![prep, delivery, fee, free].every(Number.isFinite)) {
            setMsg("Check the numbers");
            return;
          }
          void save({ prepMinutes: prep, deliveryMinutes: delivery, deliveryFeeCents: fee, freeDeliveryAboveCents: free });
        }}
      >
        <div className="field" style={{ margin: 0 }}>
          <label htmlFor="oo-prep">Prep time (min)</label>
          <input id="oo-prep" inputMode="numeric" style={{ width: 90 }} value={draft.prep} onChange={(e) => setDraft({ ...draft, prep: e.target.value })} />
        </div>
        <div className="field" style={{ margin: 0 }}>
          <label htmlFor="oo-del">Delivery travel (min)</label>
          <input id="oo-del" inputMode="numeric" style={{ width: 90 }} value={draft.delivery} onChange={(e) => setDraft({ ...draft, delivery: e.target.value })} />
        </div>
        <div className="field" style={{ margin: 0 }}>
          <label htmlFor="oo-fee">Delivery fee (£)</label>
          <input id="oo-fee" inputMode="decimal" style={{ width: 90 }} value={draft.fee} onChange={(e) => setDraft({ ...draft, fee: e.target.value })} />
        </div>
        <div className="field" style={{ margin: 0 }}>
          <label htmlFor="oo-free">Free delivery over (£)</label>
          <input id="oo-free" inputMode="decimal" style={{ width: 90 }} value={draft.free} onChange={(e) => setDraft({ ...draft, free: e.target.value })} />
        </div>
        <button type="submit">Save</button>
        {s.paused ? (
          <button type="button" className="secondary" onClick={() => void save({ pausedUntil: "" }, "Online orders resumed")}>
            Resume online orders
          </button>
        ) : (
          <button type="button" className="secondary" onClick={() => void save({ pausedUntil: "off" }, "Online orders paused")}>
            Pause online orders
          </button>
        )}
      </form>
      <p style={{ color: "var(--muted)", fontSize: "0.9rem" }}>
        Customers see collection and eat-in ready in {s.prepMinutes}–{s.prepMinutes + 10} min, delivery in{" "}
        {s.prepMinutes + s.deliveryMinutes}–{s.prepMinutes + s.deliveryMinutes + 10} min.
        {msg && <strong style={{ marginLeft: 8, color: "var(--ink, inherit)" }}>{msg}</strong>}
      </p>
      <DeliveryAreasEditor
        areas={s.deliveryAreas ?? []}
        fallbackFeeCents={s.deliveryFeeCents}
        onSave={(deliveryAreas) => void save({ deliveryAreas }, "Delivery areas saved")}
      />
      <h4 style={{ margin: "18px 0 6px" }}>Order page look</h4>
      <p style={{ color: "var(--muted)", marginTop: 0 }}>
        The logo sits beside the shop name. The banner is the wide photo across the top of the order page.
      </p>
      <div className="grid-2">
        <OrderImageField
          label="Logo"
          hint="Square PNG or JPEG, under 500 KB."
          src={s.logoUrl}
          onFile={(file) => void uploadImage("logo", file)}
          onClear={() => void save({ logoUrl: "" }, "Logo removed")}
        />
        <OrderImageField
          label="Banner"
          hint="Wide photo, under 900 KB."
          src={s.bannerUrl}
          wide
          onFile={(file) => void uploadImage("banner", file)}
          onClear={() => void save({ bannerUrl: "" }, "Banner removed")}
        />
      </div>
    </div>
  );
}

function DeliveryAreasEditor({
  areas,
  fallbackFeeCents,
  onSave,
}: {
  areas: DeliveryArea[];
  fallbackFeeCents: number;
  onSave: (areas: DeliveryArea[]) => void;
}) {
  const [draft, setDraft] = useState<DeliveryArea[]>(areas);
  useEffect(() => setDraft(areas), [areas]);

  function update(id: string, patch: Partial<DeliveryArea>) {
    setDraft((prev) => prev.map((area) => (area.id === id ? { ...area, ...patch } : area)));
  }

  function addArea() {
    setDraft((prev) => [
      ...prev,
      {
        id: newDeliveryAreaId(),
        name: `Area ${prev.length + 1}`,
        ...DELIVERY_AREA_DEFAULTS,
        feeCents: fallbackFeeCents,
      },
    ]);
  }

  return (
    <div style={{ marginTop: 18 }}>
      <h4 style={{ margin: "0 0 6px" }}>Delivery areas</h4>
      <p style={{ color: "var(--muted)", marginTop: 0 }}>
        Add the areas you deliver to. Customers must pick Delivery, Eat in, or Collection before the menu. Delivery
        only works inside an enabled area (postcode prefixes or a radius with postcodes). Leave empty to allow any
        address at the default delivery fee above.
      </p>
      <div style={{ display: "grid", gap: 12 }}>
        {draft.map((area) => (
          <div key={area.id} className="panel-box" style={{ margin: 0, padding: 14 }}>
            <div className="toolbar" style={{ marginBottom: 8, alignItems: "center" }}>
              <input
                aria-label="Area name"
                value={area.name}
                onChange={(e) => update(area.id, { name: e.target.value })}
                style={{ flex: 1, minWidth: 140, fontWeight: 700 }}
              />
              <label className="check-row" style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  checked={area.enabled}
                  onChange={(e) => update(area.id, { enabled: e.target.checked })}
                />
                On
              </label>
              <button
                type="button"
                className="secondary"
                onClick={() => setDraft((prev) => prev.filter((row) => row.id !== area.id))}
              >
                Remove
              </button>
            </div>
            <div className="toolbar" style={{ alignItems: "flex-end", marginBottom: 8 }}>
              <div className="field" style={{ margin: 0 }}>
                <label>Rule</label>
                <select
                  value={area.ruleType}
                  onChange={(e) =>
                    update(area.id, { ruleType: e.target.value === "radius" ? "radius" : "postcode" })
                  }
                >
                  <option value="postcode">Postcodes</option>
                  <option value="radius">Radius + postcodes</option>
                </select>
              </div>
              <div className="field" style={{ margin: 0 }}>
                <label>Charge (£)</label>
                <input
                  inputMode="decimal"
                  style={{ width: 90 }}
                  value={(area.feeCents / 100).toFixed(2)}
                  onChange={(e) =>
                    update(area.id, { feeCents: Math.round((parseFloat(e.target.value) || 0) * 100) })
                  }
                />
              </div>
              <div className="field" style={{ margin: 0 }}>
                <label>Minimum (£)</label>
                <input
                  inputMode="decimal"
                  style={{ width: 90 }}
                  value={(area.minimumCents / 100).toFixed(2)}
                  onChange={(e) =>
                    update(area.id, { minimumCents: Math.round((parseFloat(e.target.value) || 0) * 100) })
                  }
                />
              </div>
              {area.ruleType === "radius" && (
                <>
                  <div className="field" style={{ margin: 0 }}>
                    <label>Miles</label>
                    <input
                      inputMode="decimal"
                      style={{ width: 70 }}
                      value={String(area.radiusMiles)}
                      onChange={(e) => update(area.id, { radiusMiles: parseFloat(e.target.value) || 3 })}
                    />
                  </div>
                  <div className="field" style={{ margin: 0 }}>
                    <label>Centre postcode</label>
                    <input
                      style={{ width: 110 }}
                      value={area.centerPostcode}
                      placeholder="LU1 1AA"
                      onChange={(e) => update(area.id, { centerPostcode: e.target.value })}
                    />
                  </div>
                </>
              )}
            </div>
            <div className="field" style={{ margin: 0 }}>
              <label>Postcodes / outcodes</label>
              <textarea
                rows={2}
                value={area.postcodes.join(", ")}
                placeholder="LU1, LU2, LU3"
                onChange={(e) =>
                  update(area.id, {
                    postcodes: e.target.value
                      .split(/[\n,]+/)
                      .map((part) => part.trim())
                      .filter(Boolean),
                  })
                }
              />
              <span style={{ color: "var(--muted)", fontSize: "0.85rem" }}>
                {area.ruleType === "radius"
                  ? `Shown as within ${area.radiusMiles} miles of ${area.centerPostcode || "the shop"}. Matching still uses the postcodes listed (add every outcode you cover).`
                  : "Customers whose postcode starts with one of these can order delivery here."}
              </span>
            </div>
          </div>
        ))}
      </div>
      <div className="toolbar" style={{ marginTop: 10 }}>
        <button type="button" className="secondary" onClick={addArea}>
          Add area
        </button>
        <button
          type="button"
          onClick={() => {
            const cleaned = draft
              .map((row) => sanitizeDeliveryArea(row))
              .filter((row): row is DeliveryArea => Boolean(row));
            onSave(cleaned);
          }}
        >
          Save areas
        </button>
      </div>
    </div>
  );
}

function OrderImageField({
  label,
  hint,
  src,
  wide,
  onFile,
  onClear,
}: {
  label: string;
  hint: string;
  src: string;
  wide?: boolean;
  onFile: (file: File) => void;
  onClear: () => void;
}) {
  return (
    <div className="field">
      <label>{label}</label>
      <div
        style={{
          minHeight: wide ? 120 : 88,
          borderRadius: 14,
          border: "1px dashed var(--line)",
          background: "var(--bg, #f6f4f1)",
          display: "grid",
          placeItems: "center",
          overflow: "hidden",
        }}
      >
        {src ? (
          <img src={src} alt="" style={{ width: "100%", height: wide ? 120 : 88, objectFit: "cover", display: "block" }} />
        ) : (
          <span style={{ color: "var(--muted)" }}>No {label.toLowerCase()} yet</span>
        )}
      </div>
      <p style={{ color: "var(--muted)", margin: "6px 0" }}>{hint}</p>
      <div style={{ display: "flex", gap: 8 }}>
        <label className="secondary" style={{ display: "inline-flex", alignItems: "center", minHeight: 40, padding: "0 14px", borderRadius: 10, border: "1px solid var(--line)", cursor: "pointer" }}>
          {src ? "Replace" : "Upload"}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) onFile(file);
            }}
          />
        </label>
        {src && (
          <button type="button" className="secondary" onClick={onClear}>
            Remove
          </button>
        )}
      </div>
    </div>
  );
}

export function KitchenPage() {
  const [orders, setOrders] = useState<
    {
      id: string;
      orderNumber: string;
      customerName: string;
      fulfillment: string;
      status: string;
      channel?: string;
      totalCents: number;
      note: string | null;
      deliveryAddress?: string | null;
      lines: { name: string; quantity: number }[];
      createdAt: string;
    }[]
  >([]);
  const [delivery, setDelivery] = useState<DeliveryConfig | null>(null);
  const [secretDraft, setSecretDraft] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [simChannel, setSimChannel] = useState<DeliveryChannelId>("deliveroo");

  async function loadOrders() {
    setOrders(await api("/kitchen/orders"));
  }

  async function loadDelivery() {
    try {
      setDelivery(await api<DeliveryConfig>("/delivery/config"));
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Could not load delivery config");
    }
  }

  useEffect(() => {
    void loadOrders();
    void loadDelivery();
    const t = setInterval(() => void loadOrders(), 8000);
    return () => clearInterval(t);
  }, []);

  async function advance(id: string, status: string) {
    const next =
      status === "pending" || status === "accepted"
        ? "preparing"
        : status === "preparing"
          ? "ready"
          : "completed";
    await api(`/kitchen/orders/${id}`, { method: "PATCH", body: JSON.stringify({ status: next }) });
    await loadOrders();
  }

  function channelLabel(channel?: string) {
    if (!channel || channel === "web") return "Website";
    if (channel === "till") return "Till";
    const hit = delivery?.channels.find((c) => c.id === channel);
    return hit?.label ?? channel;
  }

  async function saveDelivery(partial: {
    enabledChannels?: DeliveryChannelId[];
    webhookSecret?: string | null;
    restaurantIds?: Record<string, string>;
    clientSecrets?: Record<string, string>;
  }) {
    setBusy(true);
    setMsg("");
    try {
      await api("/delivery/config", { method: "PUT", body: JSON.stringify(partial) });
      setSecretDraft("");
      await loadDelivery();
      setMsg("Delivery settings saved");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function simulate() {
    setBusy(true);
    setMsg("");
    try {
      const r = await api<{ message: string; order: { orderNumber: string } }>("/delivery/simulate", {
        method: "POST",
        body: JSON.stringify({ channel: simChannel }),
      });
      setMsg(r.message + ` · ${r.order.orderNumber}`);
      await loadOrders();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Simulate failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>Kitchen / online orders</h2>
          <p>Orders from the till, your website and delivery apps (Just Eat, Deliveroo, Uber Eats, HungryPanda, Foodhub)</p>
        </div>
        <div className="toolbar">
          <a className="ghost-link" href="/pos/kitchen" target="_blank" rel="noreferrer">
            Open kitchen screen
          </a>
          <button type="button" className="secondary" onClick={() => void loadOrders()}>
            Refresh
          </button>
        </div>
      </div>
      <OnlineOrderingPanel />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Order</th>
              <th>Channel</th>
              <th>Customer</th>
              <th>Items</th>
              <th>Total</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.id}>
                <td>
                  <strong>{o.orderNumber}</strong>
                  <div style={{ color: "var(--muted)", fontSize: "0.85rem" }}>
                    {o.fulfillment === "dine_in" ? "Eat in" : o.fulfillment === "delivery" ? "Delivery" : "Collection"} ·{" "}
                    {new Date(o.createdAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}
                  </div>
                </td>
                <td>
                  <span className="badge">{channelLabel(o.channel)}</span>
                </td>
                <td>
                  {o.customerName}
                  {o.deliveryAddress ? (
                    <div style={{ color: "var(--muted)", fontSize: "0.85rem" }}>{o.deliveryAddress}</div>
                  ) : null}
                  {o.note ? <div style={{ color: "var(--muted)" }}>{o.note}</div> : null}
                </td>
                <td>{o.lines.map((l) => `${l.quantity}× ${l.name}`).join(", ")}</td>
                <td>{money(o.totalCents)}</td>
                <td>
                  <span className="badge warn">
                    {{ pending: "New", accepted: "New", preparing: "Making", ready: "Ready" }[o.status] ?? o.status}
                  </span>
                </td>
                <td>
                  <button type="button" onClick={() => void advance(o.id, o.status)}>
                    {o.status === "preparing" ? "Mark ready" : o.status === "ready" ? "Done" : "Start"}
                  </button>
                </td>
              </tr>
            ))}
            {!orders.length && (
              <tr>
                <td colSpan={7} style={{ color: "var(--muted)" }}>
                  No open kitchen orders. Place a web order, or simulate a delivery app below.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="panel-box" style={{ marginTop: 18 }}>
        <h3>UK delivery apps</h3>
        <p style={{ color: "var(--muted)", marginTop: 0 }}>
          Tick the apps you use, then give each app (or your Deliverect account) its order link below and your
          shared password. Their orders then appear on the till and kitchen screen. Use <strong>Send test order</strong>{" "}
          to try it before you go live.
        </p>

        {delivery && (
          <>
            <div className="field" style={{ maxWidth: 420 }}>
              <label>Shared password for delivery apps</label>
              <input
                type="password"
                placeholder={delivery.webhookSecretSet ? "•••••••• (saved, type a new one to replace it)" : "At least 8 characters"}
                value={secretDraft}
                onChange={(e) => setSecretDraft(e.target.value)}
              />
            </div>
            <div className="toolbar" style={{ marginBottom: 12 }}>
              <button
                type="button"
                className="secondary"
                disabled={busy || secretDraft.trim().length < 8}
                onClick={() => void saveDelivery({ webhookSecret: secretDraft.trim() })}
              >
                Save password
              </button>
              {delivery.webhookSecretSet && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => {
                    if (!confirm("Remove the delivery app password? Orders from the apps will stop until you set a new one.")) return;
                    void saveDelivery({ webhookSecret: null });
                  }}
                >
                  Remove password
                </button>
              )}
            </div>

            <div className="table-wrap" style={{ marginBottom: 12 }}>
              <table>
                <thead>
                  <tr>
                    <th>App</th>
                    <th>On</th>
                    <th>Order link to give the app</th>
                    <th>Your store ID on the app</th>
                  </tr>
                </thead>
                <tbody>
                  {delivery.channels.map((c) => (
                    <tr key={c.id}>
                      <td>
                        <strong>{c.label}</strong>
                        {c.hasClientSecret ? (
                          <div style={{ color: "var(--muted)", fontSize: "0.8rem" }}>Connected</div>
                        ) : null}
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          checked={c.enabled}
                          onChange={(e) => {
                            const next = e.target.checked
                              ? Array.from(new Set([...delivery.enabledChannels, c.id]))
                              : delivery.enabledChannels.filter((id) => id !== c.id);
                            void saveDelivery({ enabledChannels: next });
                          }}
                        />
                      </td>
                      <td style={{ fontSize: "0.78rem", wordBreak: "break-all" }}>
                        <code>{c.webhookUrl}</code>
                      </td>
                      <td>
                        <input
                          defaultValue={c.partnerRestaurantId}
                          placeholder="Site / Shop ID"
                          style={{ minWidth: 120 }}
                          onBlur={(e) => {
                            const v = e.target.value.trim();
                            if (v === (c.partnerRestaurantId || "")) return;
                            void saveDelivery({ restaurantIds: { [c.id]: v } });
                          }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <p style={{ fontSize: "0.88rem", color: "var(--muted)" }}>
              Link for Deliverect or other order hubs: <code>{delivery.normalizedIngestUrl}</code>
            </p>

            <div className="toolbar" style={{ marginTop: 10 }}>
              <select value={simChannel} onChange={(e) => setSimChannel(e.target.value as DeliveryChannelId)}>
                {delivery.channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
              <button type="button" disabled={busy} onClick={() => void simulate()}>
                {busy ? "Working…" : "Send test order"}
              </button>
            </div>
          </>
        )}
        {msg && (
          <p className="badge" style={{ marginTop: 10 }}>
            {msg}
          </p>
        )}
      </div>
    </div>
  );
}

export function PrintersPage() {
  const [printers, setPrinters] = useState<
    { id: string; name: string; driver: string; host: string | null; port: number | null; isDefault: boolean; enabled: boolean }[]
  >([]);
  const [jobs, setJobs] = useState<
    { id: string; type: string; status: string; preview: string | null; error: string | null; createdAt: string; printer: { name: string } | null }[]
  >([]);
  const [mockLog, setMockLog] = useState<{ at: string; bytes: number; type?: string; hexPreview: string }[]>([]);
  const [form, setForm] = useState({ name: "New printer", driver: "mock", host: "127.0.0.1", port: "9100" });

  async function load() {
    const [p, j, m] = await Promise.all([
      api<typeof printers>("/printers"),
      api<typeof jobs>("/printers/jobs"),
      api<{ jobs: typeof mockLog }>("/printers/mock/log"),
    ]);
    setPrinters(p);
    setJobs(j);
    setMockLog(m.jobs);
  }

  useEffect(() => {
    void load();
  }, []);

  async function addPrinter(e: React.FormEvent) {
    e.preventDefault();
    await api("/printers", {
      method: "POST",
      body: JSON.stringify({
        name: form.name,
        driver: form.driver,
        host: form.driver === "network" ? form.host : undefined,
        port: form.driver === "network" ? parseInt(form.port, 10) : undefined,
      }),
    });
    await load();
  }

  async function processQueue() {
    await api("/printers/process-queue", { method: "POST", body: "{}" });
    await load();
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>Printers</h2>
          <p>Receipt &amp; kitchen printers — network ESC/POS, USB printer bridge, and test printer queue</p>
        </div>
        <button type="button" onClick={() => void processQueue()}>
          Process queue
        </button>
      </div>

      <form className="panel-box" onSubmit={(e) => void addPrinter(e)}>
        <h3>Add printer</h3>
        <div className="grid-2">
          <div className="field">
            <label>Name</label>
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div className="field">
            <label>Driver</label>
            <select value={form.driver} onChange={(e) => setForm({ ...form, driver: e.target.value })}>
              <option value="mock">Test printer (demo)</option>
              <option value="network">Network TCP :9100</option>
              <option value="usb_bridge">USB printer bridge</option>
            </select>
          </div>
          {form.driver === "network" && (
            <>
              <div className="field">
                <label>Host</label>
                <input value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value })} />
              </div>
              <div className="field">
                <label>Port</label>
                <input value={form.port} onChange={(e) => setForm({ ...form, port: e.target.value })} />
              </div>
            </>
          )}
        </div>
        <button type="submit">Save</button>
      </form>

      <div className="table-wrap" style={{ marginBottom: 16 }}>
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Connection</th>
              <th>Address</th>
              <th>Default</th>
            </tr>
          </thead>
          <tbody>
            {printers.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td>{p.driver}</td>
                <td>{p.driver === "network" ? `${p.host}:${p.port}` : "—"}</td>
                <td>{p.isDefault ? "Yes" : "No"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid-2">
        <div className="panel-box">
          <h3>Print jobs</h3>
          <table>
            <thead>
              <tr>
                <th>Type</th>
                <th>Status</th>
                <th>Printer</th>
                <th>When</th>
              </tr>
            </thead>
            <tbody>
              {jobs.slice(0, 15).map((j) => (
                <tr key={j.id}>
                  <td>{j.type}</td>
                  <td>
                    <span className={`badge ${j.status === "failed" ? "danger" : j.status === "queued" ? "warn" : ""}`}>
                      {j.status}
                    </span>
                  </td>
                  <td>{j.printer?.name ?? "mock"}</td>
                  <td>{new Date(j.createdAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="panel-box">
          <h3>Test print log</h3>
          <pre style={{ whiteSpace: "pre-wrap", fontSize: "0.85rem", margin: 0 }}>
            {mockLog.length
              ? mockLog
                  .slice()
                  .reverse()
                  .slice(0, 12)
                  .map((j) => `${j.at} · ${j.type ?? "print"} · ${j.bytes}b · ${j.hexPreview}`)
                  .join("\n")
              : "No test prints yet."}
          </pre>
        </div>
      </div>
    </div>
  );
}
