import { useId, useState } from "react";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Plus,
  ReceiptText,
  Sheet,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import type { Expense, ExpenseList, GroupDetail } from "../lib/types";
import { formatMoney } from "../lib/currency";
import { parseLocalISO, shiftMonthISO, toMonthISO } from "../lib/dates";
import { expensesQuery, PAGE_SIZE } from "../lib/queries";
import { useI18n } from "../lib/i18n";
import { useAuth } from "../hooks/useAuth";
import ExpenseFormModal from "./ExpenseFormModal";
import ConfirmDialog from "./ConfirmDialog";
import CategoryIconButton from "./CategoryIconButton";
import ListSkeleton from "./ListSkeleton";
import EmptyState from "./EmptyState";
import CategorySummaryModal from "./CategorySummaryModal";

export default function ExpensesTab({ group }: { group: GroupDetail }) {
  const queryClient = useQueryClient();
  const { t, dateLocale } = useI18n();
  const { session } = useAuth();
  const myId = session?.user.id;
  const payerFilterId = useId();
  const [offset, setOffset] = useState(0);
  const [paidBy, setPaidBy] = useState<string | null>(null);
  // "YYYY-MM", or null for every month.
  const [month, setMonth] = useState<string | null>(null);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [adding, setAdding] = useState(false);
  // The expense a "Repeat" was started from; the create form opens filled
  // with it and dated today.
  const [repeating, setRepeating] = useState<Expense | null>(null);
  const [categoryError, setCategoryError] = useState<Error | null>(null);
  const [deleting, setDeleting] = useState<Expense | null>(null);
  const [summarizing, setSummarizing] = useState(false);

  const membersById = new Map(group.members.map((m) => [m.id, m]));
  const nameOf = (id: string) =>
    membersById.get(id)?.full_name ?? membersById.get(id)?.email ?? t("formerMember");

  const monthFmt = new Intl.DateTimeFormat(dateLocale, { month: "short" });
  const monthYearFmt = new Intl.DateTimeFormat(dateLocale, { month: "long", year: "numeric" });
  const monthLabel = (m: string) => {
    const s = monthYearFmt.format(parseLocalISO(`${m}-01`));
    return s.charAt(0).toUpperCase() + s.slice(1);
  };

  // Any filter change is a different result set — the current page index
  // would point into the wrong list.
  const changeMonth = (m: string | null) => {
    setMonth(m);
    setOffset(0);
  };

  const { data, isLoading, error } = useQuery({
    ...expensesQuery(group.id, offset, paidBy, month),
    // Keep showing the current page while the next one loads.
    placeholderData: keepPreviousData,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["expenses", group.id] });
    queryClient.invalidateQueries({ queryKey: ["balances", group.id] });
    // Group-header total: expense writes are the only thing that moves it
    // (settlements shuffle money between members, they aren't spending).
    queryClient.invalidateQueries({ queryKey: ["totals", group.id] });
  };

  const deleteExpense = useMutation({
    mutationFn: (id: string) => api.delete<void>(`/expenses/${id}`),
    // Optimistic: the row disappears immediately; restored if the server says no.
    onMutate: async (id: string) => {
      setDeleting(null);
      await queryClient.cancelQueries({ queryKey: ["expenses", group.id] });
      const previous = queryClient.getQueriesData<ExpenseList>({
        queryKey: ["expenses", group.id],
      });
      queryClient.setQueriesData<ExpenseList>(
        { queryKey: ["expenses", group.id] },
        (old) => (old ? { ...old, items: old.items.filter((e) => e.id !== id) } : old),
      );
      return { previous };
    },
    onError: (_err, _id, ctx) => {
      ctx?.previous.forEach(([key, value]) => queryClient.setQueryData(key, value));
    },
    onSettled: invalidate,
  });

  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <label
            htmlFor={payerFilterId}
            className="shrink-0 text-sm text-slate-500 dark:text-slate-400"
          >
            {t("filterByPayer")}
          </label>
          <select
            id={payerFilterId}
            value={paidBy ?? ""}
            onChange={(ev) => {
              // A different payer means a different result set — the current
              // page index would point into the wrong list.
              setPaidBy(ev.target.value || null);
              setOffset(0);
            }}
            className="min-w-0 max-w-[45vw] rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm outline-none focus:border-teal-500 sm:max-w-none dark:border-slate-600 dark:bg-slate-800"
          >
            <option value="">{t("everyone")}</option>
            {group.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id === myId ? t("you") : (m.full_name ?? m.email)}
              </option>
            ))}
          </select>
        </div>
        <button
          onClick={() => setAdding(true)}
          className="flex shrink-0 items-center gap-2 rounded-lg bg-teal-600 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700"
        >
          <Plus className="h-4 w-4" /> {t("addExpense")}
        </button>
      </div>

      <div className="mb-4 flex items-center gap-2">
        {month === null ? (
          <button
            onClick={() => changeMonth(toMonthISO(new Date()))}
            className="flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-600 hover:border-teal-400 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-teal-500"
          >
            <CalendarDays className="h-4 w-4" /> {t("filterByMonth")}
          </button>
        ) : (
          <div
            role="group"
            aria-label={t("filterByMonth")}
            className="flex items-center gap-1 rounded-lg border border-teal-500 bg-white px-1 py-0.5 dark:bg-slate-800"
          >
            <button
              onClick={() => changeMonth(shiftMonthISO(month, -1))}
              title={t("prevMonth")}
              aria-label={t("prevMonth")}
              className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-700"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="min-w-[9.5rem] text-center text-sm font-medium" aria-live="polite">
              {monthLabel(month)}
            </span>
            <button
              onClick={() => changeMonth(shiftMonthISO(month, 1))}
              title={t("nextMonth")}
              aria-label={t("nextMonth")}
              className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-700"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            <button
              onClick={() => changeMonth(null)}
              title={t("showAllMonths")}
              aria-label={t("showAllMonths")}
              className="ml-1 rounded-md border-l border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-400 dark:hover:bg-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {/* Always offered: with no month picked it sums the whole group.
            Icon-only below `sm`: next to the stepper there is no room for
            the label on a 375px screen. */}
        <button
          onClick={() => setSummarizing(true)}
          title={t("monthSummary")}
          aria-label={t("monthSummary")}
          className="flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-600 hover:border-teal-400 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-teal-500"
        >
          <Sheet className="h-4 w-4" />
          <span className="hidden sm:inline">{t("monthSummary")}</span>
        </button>
      </div>

      {isLoading && <ListSkeleton rows={4} />}
      {error && <p className="text-red-600 dark:text-red-400">{(error as Error).message}</p>}
      {deleteExpense.error && (
        <p className="mb-2 text-sm text-red-600 dark:text-red-400">
          {(deleteExpense.error as Error).message}
        </p>
      )}
      {categoryError && (
        <p className="mb-2 text-sm text-red-600 dark:text-red-400">{categoryError.message}</p>
      )}

      {data && data.items.length === 0 && offset === 0 && (
        <EmptyState
          icon={ReceiptText}
          message={
            paidBy && month
              ? t("noExpensesForFilters")
              : paidBy
                ? t("noExpensesForMember")
                : month
                  ? t("noExpensesInMonth")
                  : t("noExpenses")
          }
          // No CTA while a filter is on: the list is empty because of the
          // filter, so "add an expense" answers a question nobody asked.
          action={
            paidBy || month
              ? undefined
              : { label: t("addExpense"), onClick: () => setAdding(true) }
          }
        />
      )}

      <ul className="space-y-2">
        {data?.items.map((e) => {
          const date = parseLocalISO(e.expense_date);
          return (
            <li
              key={e.id}
              role="button"
              tabIndex={0}
              aria-label={`${t("editExpense")}: ${e.description}`}
              onClick={() => setEditing(e)}
              onKeyDown={(ev) => {
                if (ev.key === "Enter" && ev.target === ev.currentTarget) setEditing(e);
              }}
              className="flex cursor-pointer items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-3 shadow-sm transition hover:border-teal-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-500 dark:border-slate-700 dark:bg-slate-900 dark:hover:border-teal-500"
            >
              <div className="w-10 shrink-0 text-center">
                <div className="text-base font-semibold leading-tight">{date.getDate()}</div>
                <div className="text-[10px] uppercase leading-tight text-slate-400 dark:text-slate-500">
                  {monthFmt.format(date).replace(".", "")}
                </div>
              </div>
              <CategoryIconButton expense={e} groupId={group.id} onError={setCategoryError} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{e.description}</div>
                {/* Deliberately only the payer. Who last *edited* the row is
                    in the expense's own view (ExpenseFormModal), not here: this
                    list is scanned rather than read, most edits are somebody
                    fixing a typo, and a permanent badge on every one of them
                    gives ordinary collaborative behaviour an auditing tone. The
                    question "who changed this?" is asked after a balance looks
                    wrong, and it is asked of one expense — which is where the
                    answer now lives. */}
                <div className="truncate text-xs text-slate-500 dark:text-slate-400">
                  {nameOf(e.paid_by_user_id)} {t("paidVerb")}
                </div>
              </div>
              <span className="shrink-0 font-semibold">
                {formatMoney(e.total_amount, e.currency)}
              </span>
            </li>
          );
        })}
      </ul>

      {data && (data.items.length === PAGE_SIZE || offset > 0) && (
        <div className="mt-4 flex items-center justify-between text-sm">
          <button
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            className="flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 disabled:opacity-40 dark:border-slate-600 dark:bg-slate-900"
          >
            <ChevronLeft className="h-4 w-4" /> {t("newer")}
          </button>
          <span className="text-slate-500 dark:text-slate-400">
            {offset + 1}–{offset + data.items.length}
          </span>
          <button
            disabled={data.items.length < PAGE_SIZE}
            onClick={() => setOffset(offset + PAGE_SIZE)}
            className="flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 disabled:opacity-40 dark:border-slate-600 dark:bg-slate-900"
          >
            {t("older")} <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      )}

      {(adding || editing || repeating) && (
        <ExpenseFormModal
          // Edit -> repeat swaps the props in a single render; without a new
          // key the form would keep the edited row's state (and its
          // idempotency key) instead of starting fresh.
          key={editing ? `edit-${editing.id}` : repeating ? `repeat-${repeating.id}` : "new"}
          group={group}
          expense={editing}
          template={repeating}
          onClose={() => {
            setAdding(false);
            setEditing(null);
            setRepeating(null);
          }}
          onSaved={(saved) => {
            // Repeating usually starts from an older month picked in the
            // filter; follow the new row there so it does not seem to vanish.
            if (repeating && month !== null && saved.expense_date.slice(0, 7) !== month) {
              changeMonth(saved.expense_date.slice(0, 7));
            }
            setAdding(false);
            setEditing(null);
            setRepeating(null);
            invalidate();
          }}
          onDelete={
            editing
              ? () => {
                  setDeleting(editing);
                  setEditing(null);
                }
              : undefined
          }
          onRepeat={
            editing
              ? () => {
                  setRepeating(editing);
                  setEditing(null);
                }
              : undefined
          }
        />
      )}

      {summarizing && (
        <CategorySummaryModal
          groupId={group.id}
          month={month}
          monthLabel={month ? monthLabel(month) : undefined}
          onClose={() => setSummarizing(false)}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title={t("deleteExpenseTitle")}
          message={`„${deleting.description}” — ${t("deleteExpenseMsg")}`}
          busy={deleteExpense.isPending}
          onConfirm={() => deleteExpense.mutate(deleting.id)}
          onCancel={() => setDeleting(null)}
        />
      )}
    </div>
  );
}
