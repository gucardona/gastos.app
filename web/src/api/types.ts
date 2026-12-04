// Mirrors the API v2 contract (docs/superpowers/specs/2026-10-09-backend-foundation-design.md). Money is always in cents.

export type Kind = "expense" | "income";
export type Role = "owner" | "editor" | "reader";

export interface User {
  id: number;
  name: string;
  email: string;
}

export interface Wallet {
  id: number;
  name: string;
  role: Role;
  splittingEnabled: boolean;
  ownerName: string;
  /** The month (YYYY-MM) the balance starts carrying into the next one, "first" for the first month with data, null when it does not carry. */
  carryFrom?: string | null;
  /** The month of the wallet's first transaction, null when it has none. */
  firstMonth?: string | null;
}

export interface Me {
  user: User;
  wallets: Wallet[];
  assistantEnabled: boolean;
}

export interface Member {
  userId: number;
  name: string;
  email: string;
  role: Role;
  splitsByDefault: boolean;
  /** Basis points; 0 = not set. */
  defaultShareBp: number;
  /** The method this member's new transactions start with; null = the first one. */
  defaultPaymentMethodId: number | null;
}

export interface Category {
  id: number;
  kind: Kind;
  name: string;
  icon: string;
  color: string;
  essentiality: "essential" | "nonessential" | "investment" | null;
  sortOrder: number;
  archived: boolean;
}

export interface PaymentMethod {
  id: number;
  name: string;
  icon: string;
  sortOrder: number;
  archived: boolean;
  /** Set when it is a credit card: its purchases count in the month their invoice is due. */
  card: Card | null;
}

export interface Card {
  /** Purchases up to this day (inclusive) fall in the invoice that closes on it. */
  closingDay: number;
  dueDay: number;
  issuer: string;
  cardForm: "" | "physical" | "virtual";
  /** Only the last 4 digits, never the card number. */
  last4: string;
  bestPurchaseDay: number;
}

export interface Split {
  userId: number;
  shareBp: number;
  amountCents: number;
}

export interface Transaction {
  id: number;
  kind: Kind;
  amountCents: number;
  description: string;
  categoryId: number;
  paymentMethodId: number | null;
  date: string;
  paidByUserId: number;
  createdBy: number;
  recurrenceId: number | null;
  source: "manual" | "recurring" | "bank";
  /** Due date of the card invoice it falls in (its month is the month it counts in); null when not on a card. */
  invoiceDue: string | null;
  splits: Split[];
}

export interface TransactionInput {
  kind: Kind;
  amountCents: number;
  description: string;
  categoryId: number;
  paymentMethodId: number | null;
  date: string;
  paidByUserId: number;
  splits?: { userId: number; shareBp: number }[];
}

export interface Transfer {
  fromUserId: number;
  toUserId: number;
  amountCents: number;
}

export interface Summary {
  month: string;
  incomeCents: number;
  expenseCents: number;
  balanceCents: number;
  dailyAverageCents: number;
  byCategory: { categoryId: number; kind: Kind; cents: number; budgetCents: number | null }[];
  byEssentiality: Record<string, number>;
  previous: { incomeCents: number; expenseCents: number };
  /** The balance carried from the months before; null when the wallet does not carry or the month is before the start. */
  carriedCents?: number | null;
  memberBalances?: { userId: number; netCents: number }[];
  suggestedSettlements?: Transfer[];
  /** Projection of the month's recurring entries still to come; the totals above are realized only. */
  upcomingIncomeCents: number;
  upcomingExpenseCents: number;
  upcoming: Upcoming[];
}

/** An entry expected later this month: a projected recurring occurrence, or a transaction dated after today (transactionId). */
export interface Upcoming {
  recurrenceId: number;
  transactionId?: number | null;
  date: string;
  kind: Kind;
  amountCents: number;
  description: string;
  categoryId: number | null;
  paymentMethodId: number | null;
}

export interface Recurrence {
  id: number;
  kind: Kind | "settlement";
  amountCents: number;
  description: string;
  categoryId: number | null;
  paymentMethodId: number | null;
  paidByUserId: number;
  toUserId: number | null;
  dayOfMonth: number;
  startDate: string;
  endDate: string | null;
  enabled: boolean;
  nextDate: string | null;
  splits: Split[];
}

export interface Budget {
  categoryId: number;
  limitCents: number;
}

export interface Settlement {
  id: number;
  fromUserId: number;
  toUserId: number;
  amountCents: number;
  date: string;
  note: string;
  recurrenceId: number | null;
  createdBy: number;
}

export interface BankAccount {
  id: number;
  name: string;
  paymentMethodId: number | null;
  paidByUserId: number;
  enabled: boolean;
  pendingCount: number;
}

export interface InboxItem {
  id: number;
  bankAccountId: number;
  accountName: string;
  date: string;
  /** Signed as in the statement: negative is money out. */
  amountCents: number;
  description: string;
  status: "pending" | "accepted" | "matched" | "ignored";
  suggestedCategoryId: number | null;
  suggestedDescription: string | null;
  suggestedMatch: { id: number; description: string; date: string } | null;
}

export interface Rule {
  id: number;
  pattern: string;
  categoryId: number;
  renameTo: string | null;
  priority: number;
}

export interface AISettings {
  available: boolean;
  configured: boolean;
  keyHint: string;
  model: string;
  enabled: boolean;
  retentionDays: number;
  dailyLimitCents: number; // 0 = no limit
  monthlyLimitCents: number;
  usedTodayCents: number;
  usedMonthCents: number;
  usdBrl: number | null;
  usdBrlAt: string | null;
  warning?: string;
}

export interface ChartData {
  kind: "bars" | "line" | "pie";
  title: string;
  /** value is in cents */
  points: { label: string; value: number }[];
}

/** A message of the assistant chat (GET /chat also sends walletIds and createdAt, unused by the screen). */
export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  charts: ChartData[];
}
