import { DEMO_COMPANY } from "./company.js";
import { prisma } from "./db.js";
import { readBilling } from "./routes/billing.js";
import {
  commissionForCustomerInOwedMonth,
  COMMISSION_RATE,
  eachLondonMonth,
  londonMonthOf,
  monthKey,
  monthLabel,
  previousMonth,
  type CommissionAuditEvent,
  type CustomerCommissionInput,
} from "./salesCommission.js";

/** How far back the payout history looks, inclusive of the current owed month. */
const HISTORY_MONTHS = 24;

export type CommissionPayoutRow = {
  salesPersonId: string;
  salesPersonName: string;
  owedMonth: string;
  owedMonthLabel: string;
  amountPence: number;
  paid: boolean;
  paidAt: string | null;
};

export async function loadCommissionReport(now = new Date()) {
  const owed = londonMonthOf(now);
  const paid = previousMonth(owed.year, owed.month);
  const owedMonth = monthKey(owed.year, owed.month);
  const paidMonth = monthKey(paid.year, paid.month);
  const owedMonthLabel = monthLabel(owed.year, owed.month);
  const paidMonthLabel = monthLabel(paid.year, paid.month);

  const historyStart = (() => {
    let year = owed.year;
    let month = owed.month;
    for (let i = 1; i < HISTORY_MONTHS; i += 1) {
      const prev = previousMonth(year, month);
      year = prev.year;
      month = prev.month;
    }
    return { year, month };
  })();
  const historyMonths = eachLondonMonth(historyStart.year, historyStart.month, owed.year, owed.month);

  const [people, stores, owners, payoutRows] = await Promise.all([
    prisma.salesPerson.findMany({
      orderBy: { name: "asc" },
      include: { attributions: true },
    }),
    prisma.store.findMany({
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, companyKey: true, createdAt: true },
    }),
    prisma.employee.findMany({
      where: { role: "owner" },
      select: { storeId: true, email: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.salesCommissionPayout.findMany(),
  ]);

  const groups = new Map<string, typeof stores>();
  for (const store of stores) {
    const key = store.companyKey || store.id;
    const list = groups.get(key) ?? [];
    list.push(store);
    groups.set(key, list);
  }

  const ownerByStore = new Map<string, string>();
  for (const owner of owners) {
    if (owner.email && !ownerByStore.has(owner.storeId)) ownerByStore.set(owner.storeId, owner.email);
  }

  const billingCache = new Map<string, Awaited<ReturnType<typeof readBilling>>>();

  async function customerInput(companyKey: string): Promise<{
    input: CustomerCommissionInput;
    name: string;
    storeId: string;
    ownerEmail: string | null;
  } | null> {
    const group = groups.get(companyKey);
    if (!group?.length) return null;
    const hq = group[0];
    let billing = billingCache.get(hq.id);
    if (!billing) {
      billing = await readBilling(hq.id);
      billingCache.set(hq.id, billing);
    }
    const ownerEmail = group.map((store) => ownerByStore.get(store.id)).find(Boolean) ?? null;
    return {
      name: hq.name,
      storeId: hq.id,
      ownerEmail,
      input: {
        createdAt: hq.createdAt,
        storedStatus: billing.status === "expired" ? "trialing" : billing.status,
        planId: billing.planId,
        trialEndsAt: billing.trialEndsAt,
        audit: (Array.isArray(billing.audit) ? billing.audit : []) as CommissionAuditEvent[],
        isDemo: hq.companyKey === DEMO_COMPANY,
      },
    };
  }

  const payoutByKey = new Map<string, (typeof payoutRows)[number]>();
  for (const row of payoutRows) {
    payoutByKey.set(`${row.salesPersonId}:${row.owedMonth}`, row);
  }

  const salesPeople = [];
  let totalCommissionPence = 0;
  let unpaidBalancePence = 0;
  const payouts: CommissionPayoutRow[] = [];

  for (const person of people) {
    const attributions = [...person.attributions].sort((a, b) => a.companyKey.localeCompare(b.companyKey));
    const customers = [];
    for (const attribution of attributions) {
      const customer = await customerInput(attribution.companyKey);
      if (!customer) {
        customers.push({
          companyKey: attribution.companyKey,
          storeId: attribution.storeId,
          customerName: "Removed business",
          ownerEmail: null as string | null,
          input: null as CustomerCommissionInput | null,
        });
        continue;
      }
      customers.push({
        companyKey: attribution.companyKey,
        storeId: customer.storeId,
        customerName: customer.name,
        ownerEmail: customer.ownerEmail,
        input: customer.input,
      });
    }

    const lines = [];
    let personTotal = 0;
    for (const customer of customers) {
      if (!customer.input) {
        lines.push({
          companyKey: customer.companyKey,
          storeId: customer.storeId,
          customerName: customer.customerName,
          ownerEmail: null,
          planId: null,
          planName: "—",
          planAmountPence: 0,
          commissionPence: 0,
          owed: false,
          reason: "This business was deleted. Nothing is owed.",
        });
        continue;
      }
      const commission = commissionForCustomerInOwedMonth(customer.input, owed.year, owed.month, now);
      personTotal += commission.commissionPence;
      lines.push({
        companyKey: customer.companyKey,
        storeId: customer.storeId,
        customerName: customer.customerName,
        ownerEmail: customer.ownerEmail,
        planId: commission.planId,
        planName: commission.planName,
        planAmountPence: commission.planAmountPence,
        commissionPence: commission.commissionPence,
        owed: commission.owed,
        reason: commission.reason,
      });
    }
    lines.sort(
      (a, b) => Number(b.owed) - Number(a.owed) || a.customerName.localeCompare(b.customerName, "en-GB")
    );

    let personUnpaid = 0;
    const personPayouts: CommissionPayoutRow[] = [];
    for (const month of historyMonths) {
      const key = monthKey(month.year, month.month);
      let amountPence = 0;
      for (const customer of customers) {
        if (!customer.input) continue;
        amountPence += commissionForCustomerInOwedMonth(customer.input, month.year, month.month, now)
          .commissionPence;
      }
      const recorded = payoutByKey.get(`${person.id}:${key}`);
      const paidFlag = Boolean(recorded?.paidAt);
      const isCurrent = key === owedMonth;
      if (!amountPence && !paidFlag && !isCurrent) continue;
      const row: CommissionPayoutRow = {
        salesPersonId: person.id,
        salesPersonName: person.name,
        owedMonth: key,
        owedMonthLabel: monthLabel(month.year, month.month),
        amountPence,
        paid: paidFlag,
        paidAt: recorded?.paidAt ? recorded.paidAt.toISOString() : null,
      };
      personPayouts.push(row);
      payouts.push(row);
      if (!paidFlag) personUnpaid += amountPence;
    }
    personPayouts.reverse();
    unpaidBalancePence += personUnpaid;
    totalCommissionPence += personTotal;

    const currentPayout = personPayouts.find((row) => row.owedMonth === owedMonth) || null;
    salesPeople.push({
      id: person.id,
      name: person.name,
      email: person.email,
      phone: person.phone,
      totalCommissionPence: personTotal,
      unpaidBalancePence: personUnpaid,
      currentMonthPaid: Boolean(currentPayout?.paid),
      currentMonthPaidAt: currentPayout?.paidAt || null,
      lines,
      payouts: personPayouts,
    });
  }

  payouts.sort((a, b) => {
    if (a.owedMonth !== b.owedMonth) return b.owedMonth.localeCompare(a.owedMonth);
    return a.salesPersonName.localeCompare(b.salesPersonName, "en-GB");
  });

  return {
    rate: COMMISSION_RATE,
    owedMonth,
    owedMonthLabel,
    paidMonth,
    paidMonthLabel,
    rule: `Owed in ${owedMonthLabel} is 10% of each business that was paid in ${paidMonthLabel}. A sales person earns that 10% every month the customer keeps paying. It is owed the following month, it stops when the customer cancels, and there is no first-year bonus.`,
    totalCommissionPence,
    unpaidBalancePence,
    payouts,
    salesPeople,
  };
}

export async function setSalesPersonMonthPaid(salesPersonId: string, owedMonth: string, paid: boolean, now = new Date()) {
  const person = await prisma.salesPerson.findUnique({
    where: { id: salesPersonId },
    include: { attributions: true },
  });
  if (!person) return { ok: false as const, error: "Sales person not found", status: 404 };

  const parsed = owedMonth.match(/^(\d{4})-(\d{2})$/);
  if (!parsed) return { ok: false as const, error: "Use a month like 2026-11.", status: 400 };
  const year = Number(parsed[1]);
  const month = Number(parsed[2]);
  if (month < 1 || month > 12) return { ok: false as const, error: "Use a month like 2026-11.", status: 400 };

  const current = londonMonthOf(now);
  const currentKey = monthKey(current.year, current.month);
  if (owedMonth > currentKey) {
    return { ok: false as const, error: "You can't mark a future month as paid.", status: 400 };
  }

  const report = await loadCommissionReport(now);
  const personReport = report.salesPeople.find((row) => row.id === salesPersonId);
  const monthRow = personReport?.payouts.find((row) => row.owedMonth === owedMonth);
  const amountPence = monthRow?.amountPence ?? 0;

  if (paid) {
    const payout = await prisma.salesCommissionPayout.upsert({
      where: { salesPersonId_owedMonth: { salesPersonId, owedMonth } },
      create: {
        salesPersonId,
        owedMonth,
        amountPence,
        paidAt: now,
      },
      update: {
        amountPence,
        paidAt: now,
      },
    });
    return {
      ok: true as const,
      payout: {
        salesPersonId,
        owedMonth,
        amountPence: payout.amountPence,
        paid: true,
        paidAt: payout.paidAt?.toISOString() || null,
      },
    };
  }

  await prisma.salesCommissionPayout.deleteMany({ where: { salesPersonId, owedMonth } });
  return {
    ok: true as const,
    payout: {
      salesPersonId,
      owedMonth,
      amountPence,
      paid: false,
      paidAt: null,
    },
  };
}
