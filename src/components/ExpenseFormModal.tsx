import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { api } from "../lib/api";
import type {
  Expense,
  ExpensePayload,
  GroupDetail,
  SplitInput,
  SplitType,
} from "../lib/types";
import { Repeat2, Trash2 } from "lucide-react";
import {
  AMOUNT_PATTERN,
  COMMON_CURRENCIES,
  formatMoney,
  fromMinorUnits,
  normalizeAmountInput,
  toMinorUnits,
  trimAmount,
} from "../lib/currency";
import { useAuth } from "../hooks/useAuth";
import { useAmountError } from "../hooks/useAmountError";
import { resolveAmountInput } from "../lib/amountExpression";
import { useIdempotencyKey } from "../hooks/useIdempotencyKey";
import { useI18n } from "../lib/i18n";
import { todayLocalISO } from "../lib/dates";
import { guessCategory } from "../lib/categoryGuess";
import Modal from "./Modal";
import DatePicker from "./DatePicker";
import CategorySelect from "./CategorySelect";

const inputCls =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 outline-none focus:border-teal-500 dark:border-slate-600 dark:bg-slate-800";

/** Initial percentage fields when editing a PERCENTAGE expense: derived from
 *  the stored owed amounts — all but the last, which the autofill
 *  reconstructs so the total is exactly 100 despite rounding. Money strings
 *  never pass through floats: both amounts have exactly 4 decimals from the
 *  API, so stripping the dot yields exact integer minor units. */
function derivePercentages(expense: Expense): Record<string, string> {
  if (expense.split_type !== "PERCENTAGE") return {};
  const toUnits = (s: string) => BigInt(s.replace(".", ""));
  const total = toUnits(expense.total_amount);
  return Object.fromEntries(
    expense.splits.slice(0, -1).map((s) => {
      // Percentage in hundredths, rounded half-up: owed / total * 100_00
      const hundredths = (toUnits(s.owed_amount) * 10000n + total / 2n) / total;
      return [s.user_id, String(Number(hundredths) / 100)];
    }),
  );
}

export default function ExpenseFormModal({
  group,
  expense,
  template = null,
  onClose,
  onSaved,
  onDelete,
  onRepeat,
}: {
  group: GroupDetail;
  expense: Expense | null; // null = create
  /** Create mode only: start from a copy of this expense, dated today
   *  ("Repeat" — a monthly rent entered once and re-entered in one tap). */
  template?: Expense | null;
  onClose: () => void;
  onSaved: (saved: Expense) => void;
  onDelete?: () => void; // present only when editing
  onRepeat?: () => void; // present only when editing
}) {
  const { session } = useAuth();
  const { t } = useI18n();
  const myId = session?.user.id;
  // A shared budget records every expense as the payer's alone; the server
  // enforces that whatever is sent, so the form neither offers a split nor
  // compares one.
  const shared = group.mode === "SHARED";

  // What the fields start from: the expense being edited, or the one being
  // repeated. A repeat is an ordinary create — new row, new idempotency key —
  // that merely starts filled in, so nothing below branches on it except the
  // initial values.
  const source = expense ?? template;
  const repeating = expense == null && template != null;
  const memberIds = new Set(group.members.map((m) => m.id));
  // Splits may name only current members, so a repeat leaves out anybody who
  // has since left — and says so, since the split it shows is then not the
  // one it was copied from.
  const copiedSplits = repeating
    ? template.splits.filter((s) => memberIds.has(s.user_id))
    : (source?.splits ?? []);
  const repeatLostSomeone =
    repeating &&
    (!memberIds.has(template.paid_by_user_id) ||
      (!shared && copiedSplits.length !== template.splits.length));

  const [description, setDescription] = useState(source?.description ?? "");
  const [category, setCategory] = useState(source?.category ?? "General");
  // Once the category is deliberately set — picked here, or carried in on an
  // already-categorized expense — the description stops driving it. Guessing
  // over someone's explicit choice would be worse than not guessing at all.
  const [categoryPinned, setCategoryPinned] = useState(
    source != null && source.category !== "General",
  );
  const [totalAmount, setTotalAmount] = useState(
    source ? trimAmount(source.total_amount, source.currency) : "",
  );
  const [currency, setCurrency] = useState(source?.currency ?? "PLN");
  const [paidBy, setPaidBy] = useState(
    repeating && !memberIds.has(template.paid_by_user_id)
      ? (myId ?? "")
      : (source?.paid_by_user_id ?? myId ?? ""),
  );
  const [expenseDate, setExpenseDate] = useState(
    expense?.expense_date ?? todayLocalISO(),
  );
  // A repeated PERCENTAGE expense is copied as the exact amounts it came to:
  // the percentages can only be reconstructed rounded (derivePercentages), so
  // resubmitting them could shift a minor unit between members, while the
  // stored amounts are what was actually owed.
  const [splitType, setSplitType] = useState<SplitType>(
    repeating && template.split_type === "PERCENTAGE"
      ? "EXACT"
      : (source?.split_type ?? "EQUAL"),
  );
  const [participants, setParticipants] = useState<Set<string>>(
    new Set(source ? copiedSplits.map((s) => s.user_id) : group.members.map((m) => m.id)),
  );
  const [exactAmounts, setExactAmounts] = useState<Record<string, string>>(
    Object.fromEntries(
      copiedSplits.map((s) => [s.user_id, trimAmount(s.owed_amount, source?.currency ?? "PLN")]),
    ),
  );
  const [percentages, setPercentages] = useState<Record<string, string>>(() =>
    expense ? derivePercentages(expense) : {},
  );

  // Re-guessed on every keystroke rather than only on the first match, so the
  // category keeps up as the description is refined ("park" → "party food").
  const onDescriptionChange = (value: string) => {
    setDescription(value);
    if (!categoryPinned) setCategory(guessCategory(value) ?? "General");
  };

  const onCategoryChange = (value: string) => {
    setCategory(value);
    setCategoryPinned(true);
  };

  const toggleParticipant = (id: string) => {
    const next = new Set(participants);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setParticipants(next);
  };

  const parseNum = (s: string) => parseFloat(normalizeAmountInput(s)) || 0;
  const selected = group.members.filter((m) => participants.has(m.id));
  /** Mirrors ExpensesTab: an editor who has since left the group is not in
   *  `members`, so fall back to the same placeholder rather than a blank. */
  const nameOf = (id: string) => {
    const m = group.members.find((x) => x.id === id);
    return m?.full_name ?? m?.email ?? t("formerMember");
  };
  const amountError = useAmountError(totalAmount, currency, { allowExpression: true });
  // The field may hold arithmetic ("20.45 + 16,78"). Everything downstream —
  // autofill, the edit comparison, the payload — reads `effectiveAmount`: the
  // raw text for a plain number, exactly as before, and the computed result
  // (or nothing, while it cannot be computed) for an expression.
  const resolvedAmount = resolveAmountInput(totalAmount, currency);
  const effectiveAmount = resolvedAmount.isExpression
    ? (resolvedAmount.amount ?? "")
    : totalAmount;
  // Swap the expression for its result once the user is done with it, so what
  // is saved is what the field shows. Left alone while it has no result, so
  // the user can fix what they typed.
  const commitExpression = () => {
    if (resolvedAmount.isExpression && resolvedAmount.amount !== null) {
      setTotalAmount(resolvedAmount.amount);
    }
  };

  // Percentage autofill: when exactly one selected member has no percentage,
  // it is obviously 100 minus the rest — fill it in automatically.
  const emptyPctIds = selected
    .map((m) => m.id)
    .filter((id) => !(percentages[id] ?? "").trim());
  const filledPctSum =
    Math.round(
      selected.reduce((acc, m) => acc + parseNum(percentages[m.id] ?? ""), 0) * 100,
    ) / 100;
  const autoPct =
    splitType === "PERCENTAGE" && emptyPctIds.length === 1 && 100 - filledPctSum > 0
      ? Math.round((100 - filledPctSum) * 100) / 100
      : null;

  // Same idea for EXACT amounts: one empty field gets total minus the rest.
  // Integer minor-unit math (no floats); disabled while any filled entry or
  // the total is unparseable.
  const emptyExactIds = selected
    .map((m) => m.id)
    .filter((id) => !(exactAmounts[id] ?? "").trim());
  const totalUnits = toMinorUnits(effectiveAmount, currency);
  const filledExactUnits = selected
    .filter((m) => (exactAmounts[m.id] ?? "").trim())
    .map((m) => toMinorUnits(exactAmounts[m.id], currency));
  const filledExactSum = filledExactUnits.every((u): u is number => u !== null)
    ? filledExactUnits.reduce((a: number, b) => a + (b as number), 0)
    : null;
  const autoExact =
    splitType === "EXACT" &&
    emptyExactIds.length === 1 &&
    totalUnits !== null &&
    filledExactSum !== null &&
    totalUnits - filledExactSum > 0
      ? fromMinorUnits(totalUnits - filledExactSum, currency)
      : null;

  const buildSplits = (): SplitInput[] =>
    selected.map((m) => {
      if (splitType === "EXACT") {
        const raw = (exactAmounts[m.id] ?? "").trim();
        const amount =
          raw !== ""
            ? normalizeAmountInput(raw)
            : autoExact !== null && emptyExactIds[0] === m.id
              ? autoExact
              : "0";
        return { user_id: m.id, amount };
      }
      if (splitType === "PERCENTAGE") {
        const raw = (percentages[m.id] ?? "").trim();
        const pct =
          raw !== ""
            ? normalizeAmountInput(raw)
            : autoPct !== null && emptyPctIds[0] === m.id
              ? String(autoPct)
              : "0";
        return { user_id: m.id, percentage: pct };
      }
      return { user_id: m.id };
    });

  // True when none of the financial inputs differ from the expense being
  // edited. Matters for PERCENTAGE splits especially: the form's percentages
  // are *reconstructed* (rounded) from stored owed amounts, so resubmitting
  // them on a metadata-only edit could silently shift money between members.
  const financialsUnchanged = (): boolean => {
    if (!expense) return false;
    if (shared) {
      // The split is not the user's to change here. Comparing it anyway would
      // turn a description edit on a row from before the group became shared
      // into a payer-only rewrite, which moves money and is refused.
      return (
        currency === expense.currency &&
        paidBy === expense.paid_by_user_id &&
        normalizeAmountInput(effectiveAmount) === trimAmount(expense.total_amount, expense.currency)
      );
    }
    if (
      splitType !== expense.split_type ||
      currency !== expense.currency ||
      paidBy !== expense.paid_by_user_id ||
      normalizeAmountInput(effectiveAmount) !== trimAmount(expense.total_amount, expense.currency)
    ) {
      return false;
    }
    const initialIds = new Set(expense.splits.map((s) => s.user_id));
    if (participants.size !== initialIds.size) return false;
    for (const id of participants) if (!initialIds.has(id)) return false;
    if (splitType === "EXACT") {
      return expense.splits.every(
        (s) =>
          normalizeAmountInput(exactAmounts[s.user_id] ?? "") ===
          trimAmount(s.owed_amount, expense.currency),
      );
    }
    if (splitType === "PERCENTAGE") {
      const initial = derivePercentages(expense);
      return [...participants].every(
        (id) => (percentages[id] ?? "").trim() === (initial[id] ?? ""),
      );
    }
    return true; // EQUAL with same participants and total
  };

  const idempotencyKey = useIdempotencyKey();
  const showAmountResult = resolvedAmount.isExpression && resolvedAmount.amount !== null;

  const save = useMutation({
    mutationFn: async () => {
      if (expense && financialsUnchanged()) {
        // Metadata-only PATCH: the backend leaves splits untouched, so a
        // description/category/date edit can never move money.
        return api.patch<Expense>(`/expenses/${expense.id}`, {
          description: description.trim(),
          category,
          expense_date: expenseDate,
        });
      }
      const payload: ExpensePayload = {
        description: description.trim(),
        category,
        split_type: shared ? "EXACT" : splitType,
        total_amount: normalizeAmountInput(effectiveAmount),
        currency,
        paid_by_user_id: paidBy,
        expense_date: expenseDate,
        splits: shared
          ? [{ user_id: paidBy, amount: normalizeAmountInput(effectiveAmount) }]
          : buildSplits(),
      };
      if (expense) {
        return api.patch<Expense>(`/expenses/${expense.id}`, payload);
      }
      // The same key on every attempt — see useIdempotencyKey.
      return api.post<Expense>(`/groups/${group.id}/expenses`, payload, idempotencyKey);
    },
    onSuccess: onSaved,
  });

  const exactSum =
    filledExactSum !== null
      ? fromMinorUnits(
          filledExactSum + (autoExact !== null ? toMinorUnits(autoExact, currency)! : 0),
          currency,
        )
      : selected.reduce((acc, m) => acc + parseNum(exactAmounts[m.id] || "0"), 0).toFixed(2);
  const pctSum = Math.round((filledPctSum + (autoPct ?? 0)) * 100) / 100;

  return (
    <Modal
      title={expense ? t("editExpense") : repeating ? t("repeatExpense") : t("addExpense")}
      onClose={onClose}
      dismissOnBackdrop={false}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          commitExpression();
          save.mutate();
        }}
        className="space-y-4"
      >
        <div>
          <label className="mb-1 block text-sm font-medium">{t("description")}</label>
          <input
            autoFocus
            required
            value={description}
            onChange={(e) => onDescriptionChange(e.target.value)}
            placeholder={t("descriptionPlaceholder")}
            className={inputCls}
          />
        </div>

        <div>
          <label className="mb-1 block text-sm font-medium">{t("date")}</label>
          <DatePicker value={expenseDate} onChange={setExpenseDate} />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block text-sm font-medium">{t("amount")}</label>
            <input
              required
              inputMode="decimal"
              // The native pattern only knows plain numbers; an expression is
              // checked by resolveAmountInput instead, which also holds submit.
              pattern={resolvedAmount.isExpression ? undefined : AMOUNT_PATTERN}
              value={totalAmount}
              onChange={(e) => setTotalAmount(e.target.value)}
              onBlur={commitExpression}
              placeholder="120,50"
              aria-invalid={amountError !== null}
              aria-describedby={
                amountError
                  ? "expense-amount-error"
                  : showAmountResult
                    ? "expense-amount-result"
                    : undefined
              }
              className={`${inputCls} ${
                amountError ? "border-red-500 focus:border-red-500 dark:border-red-500" : ""
              }`}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium">{t("currency")}</label>
            <select
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              className={inputCls}
            >
              {COMMON_CURRENCIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </div>
        </div>
        {showAmountResult && (
          <p
            id="expense-amount-result"
            className="-mt-2 text-sm text-slate-500 dark:text-slate-400"
          >
            {t("amountExprResult", { value: formatMoney(resolvedAmount.amount!, currency) })}
          </p>
        )}
        {amountError && (
          <p
            id="expense-amount-error"
            className="-mt-2 text-sm text-red-600 dark:text-red-400"
          >
            {amountError}
          </p>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block text-sm font-medium">{t("category")}</label>
            <CategorySelect value={category} onChange={onCategoryChange} />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium">{t("paidBy")}</label>
            <select value={paidBy} onChange={(e) => setPaidBy(e.target.value)} className={inputCls}>
              {group.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id === myId ? t("you") : (m.full_name ?? m.email)}
                </option>
              ))}
            </select>
          </div>
        </div>

        {!shared && (
          <div>
            <label className="mb-1 block text-sm font-medium">{t("split")}</label>
            <div className="mb-2 flex gap-1 rounded-lg bg-slate-200/60 p-1 dark:bg-slate-800">
              {(
                [
                  ["EQUAL", t("splitEqually")],
                  ["EXACT", t("splitExact")],
                  ["PERCENTAGE", t("splitPercent")],
                ] as const
              ).map(([type, label]) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => setSplitType(type)}
                  className={`flex-1 rounded-md px-2 py-1 text-xs font-medium ${
                    splitType === type
                      ? "bg-white shadow-sm dark:bg-slate-700"
                      : "text-slate-600 dark:text-slate-400"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <ul className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-2 dark:border-slate-700">
              {group.members.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-2 px-1 py-1">
                  <label className="flex flex-1 cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={participants.has(m.id)}
                      onChange={() => toggleParticipant(m.id)}
                      className="h-4 w-4 accent-teal-600"
                    />
                    {m.id === myId ? t("you") : (m.full_name ?? m.email)}
                  </label>
                  {splitType === "EXACT" && participants.has(m.id) && (
                    <input
                      inputMode="decimal"
                      pattern={AMOUNT_PATTERN}
                      value={exactAmounts[m.id] ?? ""}
                      onChange={(e) => setExactAmounts({ ...exactAmounts, [m.id]: e.target.value })}
                      placeholder={
                        autoExact !== null && emptyExactIds[0] === m.id ? autoExact : "0,00"
                      }
                      className={`w-24 rounded-md border px-2 py-1 text-right text-sm dark:bg-slate-800 ${
                        autoExact !== null && emptyExactIds[0] === m.id
                          ? "border-teal-400 placeholder:text-teal-600 dark:border-teal-600 dark:placeholder:text-teal-400"
                          : "border-slate-300 bg-white dark:border-slate-600"
                      }`}
                    />
                  )}
                  {splitType === "PERCENTAGE" && participants.has(m.id) && (
                    <div className="flex items-center gap-1">
                      <input
                        inputMode="decimal"
                        pattern={AMOUNT_PATTERN}
                        value={percentages[m.id] ?? ""}
                        onChange={(e) => setPercentages({ ...percentages, [m.id]: e.target.value })}
                        placeholder={
                          autoPct !== null && emptyPctIds[0] === m.id ? String(autoPct) : "0"
                        }
                        className={`w-16 rounded-md border px-2 py-1 text-right text-sm dark:bg-slate-800 ${
                          autoPct !== null && emptyPctIds[0] === m.id
                            ? "border-teal-400 placeholder:text-teal-600 dark:border-teal-600 dark:placeholder:text-teal-400"
                            : "border-slate-300 bg-white dark:border-slate-600"
                        }`}
                      />
                      <span className="text-xs text-slate-500 dark:text-slate-400">%</span>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {splitType === "EXACT" && (
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {t("sumOfAmounts")}: {exactSum} ({t("mustEqual")}{" "}
                {effectiveAmount || t("theTotal")})
              </p>
            )}
            {splitType === "PERCENTAGE" && (
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {t("sumOfPercentages")}: {pctSum} ({t("mustBe100")})
              </p>
            )}
          </div>
        )}

        {repeatLostSomeone && (
          <p className="text-sm text-amber-700 dark:text-amber-400">{t("repeatMembersLeft")}</p>
        )}

        {save.error && (
          <p className="text-sm text-red-600 dark:text-red-400">{(save.error as Error).message}</p>
        )}

        <button
          type="submit"
          disabled={
            save.isPending || (!shared && participants.size === 0) || amountError !== null
          }
          className="w-full rounded-lg bg-teal-600 py-2 font-medium text-white hover:bg-teal-700 disabled:opacity-50"
        >
          {save.isPending ? t("saving") : expense ? t("saveChanges") : t("addExpense")}
        </button>

        {/* Who last changed this, and only when it was not the person who
            entered it — an author fixing their own wording says nothing. Shown
            here rather than in the list because this is where somebody arrives
            once a balance has made them ask. Above the delete button, never
            below it: the last thing before the danger zone should not be a
            sentence somebody is still reading. */}
        {expense?.updated_by && expense.updated_by !== expense.created_by && (
          <p className="text-center text-xs text-slate-500 dark:text-slate-400">
            {t("editedBy", { name: nameOf(expense.updated_by) })}
          </p>
        )}

        {/* Repeat sits above delete and is drawn as the quiet option: it opens
            a new form rather than writing anything, so a stray tap costs
            nothing, but it still must not look like the primary action. */}
        {expense && onRepeat && (
          <button
            type="button"
            onClick={onRepeat}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 py-2 text-sm font-medium text-slate-700 hover:border-teal-400 hover:text-teal-700 dark:border-slate-600 dark:text-slate-200 dark:hover:border-teal-500 dark:hover:text-teal-300"
          >
            <Repeat2 className="h-4 w-4" /> {t("repeatWithToday")}
          </button>
        )}

        {expense && onDelete && (
          <button
            type="button"
            onClick={onDelete}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-red-600 py-2 text-sm font-medium text-white hover:bg-red-700"
          >
            <Trash2 className="h-4 w-4" /> {t("deleteExpense")}
          </button>
        )}
      </form>
    </Modal>
  );
}
