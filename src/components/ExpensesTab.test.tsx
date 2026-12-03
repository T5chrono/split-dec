import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../test/utils";
import ExpensesTab from "./ExpensesTab";
import type { Expense, ExpenseList, GroupDetail } from "../lib/types";
import { api, ApiError } from "../lib/api";

vi.mock("../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api")>();
  return { ...actual, api: { get: vi.fn(), delete: vi.fn(), patch: vi.fn(), post: vi.fn() } };
});

const alice = { id: "alice-id", email: "alice@test.dev", full_name: "Alice", avatar_url: null };
const bob = { id: "bob-id", email: "bob@test.dev", full_name: "Bob", avatar_url: null };
const group: GroupDetail = {
  id: "group-id",
  name: "Trip",
  mode: "SPLIT",
  created_by: alice.id,
  created_at: "2026-01-01T00:00:00Z",
  members: [alice],
};

function expense(id: string, description: string, payer = alice.id): Expense {
  return {
    id,
    group_id: group.id,
    description,
    category: "General",
    split_type: "EQUAL",
    total_amount: "10.0000",
    currency: "PLN",
    paid_by_user_id: payer,
    expense_date: "2026-06-01",
    created_at: "2026-06-01T00:00:00Z",
    created_by: null,
    updated_by: null,
    updated_at: null,
    splits: [{ user_id: alice.id, owed_amount: "10.0000" }],
  };
}

/** A promise plus its resolve/reject, so a test can assert on the
 *  optimistic UI state before choosing how the "network" responds. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** New deletion flow: click the row (opens the edit view), click the red
 *  "Delete expense" button, then confirm in the dialog. */
async function deleteViaEditView(description: string) {
  const user = userEvent.setup();
  await user.click(screen.getByText(description)); // row click -> edit modal
  await user.click(screen.getByRole("button", { name: /delete expense/i }));
  await user.click(screen.getByRole("button", { name: "Delete" })); // confirm dialog
  return user;
}

describe("ExpensesTab — edit attribution", () => {
  const shared = { ...group, members: [alice, bob] };

  function render(overrides: Partial<Expense>) {
    const item = { ...expense("e1", "Groceries"), ...overrides };
    vi.mocked(api.get).mockImplementation(
      async () => ({ items: [item], limit: 20, offset: 0 }) satisfies ExpenseList,
    );
    renderWithProviders(<ExpensesTab group={shared} />);
  }

  it("keeps the list free of it, even on an edited expense", async () => {
    // The list is scanned, not read, and most edits are somebody fixing a
    // typo. "Who changed this?" gets asked of one expense after a balance
    // looks wrong, so the answer lives in that expense's own view instead.
    render({ created_by: alice.id, updated_by: bob.id, updated_at: "2026-06-02T00:00:00Z" });
    expect(await screen.findByText("Groceries")).toBeInTheDocument();
    expect(screen.getByText(/Alice paid/)).toBeInTheDocument();
    expect(screen.queryByText(/edited by/)).not.toBeInTheDocument();
  });

  it("shows it once the expense is opened", async () => {
    render({ created_by: alice.id, updated_by: bob.id, updated_at: "2026-06-02T00:00:00Z" });
    await userEvent.click(await screen.findByText("Groceries"));
    expect(await screen.findByText(/edited by Bob/)).toBeInTheDocument();
  });

  it("stays quiet when the author edited their own expense", async () => {
    // Stored either way — the column records the truth and the UI decides what
    // is worth saying. An author fixing their own typo is not.
    render({ created_by: alice.id, updated_by: alice.id, updated_at: "2026-06-02T00:00:00Z" });
    await userEvent.click(await screen.findByText("Groceries"));
    expect(await screen.findByRole("button", { name: /delete expense/i })).toBeInTheDocument();
    expect(screen.queryByText(/edited by/)).not.toBeInTheDocument();
  });

  it("stays quiet on an expense nobody has touched", async () => {
    render({ created_by: alice.id, updated_by: null, updated_at: null });
    await userEvent.click(await screen.findByText("Groceries"));
    expect(await screen.findByRole("button", { name: /delete expense/i })).toBeInTheDocument();
    expect(screen.queryByText(/edited by/)).not.toBeInTheDocument();
  });

  it("still reports an edit on a row that predates the columns", async () => {
    // ~90 production rows have no author and are deliberately not backfilled.
    // The edit is known even though the authorship is not, and that is worth
    // showing rather than suppressing.
    render({ created_by: null, updated_by: bob.id, updated_at: "2026-06-02T00:00:00Z" });
    await userEvent.click(await screen.findByText("Groceries"));
    expect(await screen.findByText(/edited by Bob/)).toBeInTheDocument();
  });
});

describe("ExpensesTab — optimistic delete", () => {
  let serverItems: Expense[];

  beforeEach(() => {
    serverItems = [expense("e1", "Groceries"), expense("e2", "Cinema")];
    vi.mocked(api.get).mockImplementation(
      async () =>
        ({ items: serverItems, limit: 20, offset: 0 }) satisfies ExpenseList,
    );
  });

  it("removes the row immediately, before the delete request resolves", async () => {
    const pending = deferred<void>();
    vi.mocked(api.delete).mockReturnValue(pending.promise);

    renderWithProviders(<ExpensesTab group={group} />);
    await screen.findByText("Groceries");

    await deleteViaEditView("Groceries");

    // Optimistic: gone from the DOM even though the mocked request is still
    // in flight (we haven't resolved `pending` yet).
    expect(screen.queryByText("Groceries")).not.toBeInTheDocument();
    expect(screen.getByText("Cinema")).toBeInTheDocument();

    serverItems = serverItems.filter((e) => e.id !== "e1");
    pending.resolve();
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2)); // onSettled refetch
    expect(screen.queryByText("Groceries")).not.toBeInTheDocument();
  });

  it("restores the row and shows an error if the delete request fails", async () => {
    const pending = deferred<void>();
    vi.mocked(api.delete).mockReturnValue(pending.promise);

    renderWithProviders(<ExpensesTab group={group} />);
    await screen.findByText("Groceries");

    await deleteViaEditView("Groceries");
    expect(screen.queryByText("Groceries")).not.toBeInTheDocument();

    pending.reject(new ApiError(400, "Cannot delete: group is settled elsewhere"));

    // Rolled back: the row reappears and the mutation error is surfaced.
    await screen.findByText("Groceries");
    expect(
      await screen.findByText("Cannot delete: group is settled elsewhere"),
    ).toBeInTheDocument();
  });

  it("disables the confirm button while a delete is already in flight", async () => {
    // The one shared mutation's `isPending` drives ConfirmDialog's `busy`
    // prop, so a second row's confirm button can't be clicked while an
    // earlier delete hasn't settled — this is what actually prevents the
    // two-concurrent-deletes race a reviewer might otherwise worry about.
    const pending = deferred<void>();
    vi.mocked(api.delete).mockReturnValue(pending.promise);

    renderWithProviders(<ExpensesTab group={group} />);
    await screen.findByText("Groceries");

    await deleteViaEditView("Groceries");
    expect(screen.queryByText("Groceries")).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByText("Cinema")); // row click -> edit modal
    await user.click(screen.getByRole("button", { name: /delete expense/i }));
    // Once busy, the confirm button's own accessible name changes ("…"), so
    // locate it via its stable sibling (Cancel) rather than by name.
    const cancelButton = await screen.findByRole("button", { name: "Cancel" });
    const confirmButton = cancelButton.parentElement!.querySelectorAll("button")[1];
    await waitFor(() => expect(confirmButton).toBeDisabled());

    pending.resolve();
    await waitFor(() => expect(vi.mocked(api.get).mock.calls.length).toBeGreaterThanOrEqual(2), {
      timeout: 3000,
    });
  });
});

describe("ExpensesTab — filter by payer", () => {
  const twoMemberGroup: GroupDetail = { ...group, members: [alice, bob] };
  const all = [
    expense("e1", "Groceries", alice.id),
    expense("e2", "Cinema", bob.id),
  ];

  /** Serves the filtered page the server would: `paid_by` is applied before
   *  limit/offset, so the client never filters a page itself. */
  function serve(items: Expense[] = all) {
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      const params = new URLSearchParams(url.split("?")[1] ?? "");
      const payer = params.get("paid_by");
      const offset = Number(params.get("offset") ?? 0);
      const matching = payer ? items.filter((e) => e.paid_by_user_id === payer) : items;
      return {
        items: matching.slice(offset, offset + 20),
        limit: 20,
        offset,
      } satisfies ExpenseList;
    });
  }

  const lastGetUrl = () =>
    vi.mocked(api.get).mock.calls[vi.mocked(api.get).mock.calls.length - 1][0] as string;

  beforeEach(() => {
    vi.mocked(api.get).mockReset();
  });

  it("defaults to every member and sends no paid_by", async () => {
    serve();
    renderWithProviders(<ExpensesTab group={twoMemberGroup} />);
    await screen.findByText("Groceries");

    expect(screen.getByText("Cinema")).toBeInTheDocument();
    expect(screen.getByLabelText("Paid by")).toHaveValue("");
    expect(lastGetUrl()).not.toContain("paid_by");
  });

  it("requests only the selected member's expenses", async () => {
    serve();
    const user = userEvent.setup();
    renderWithProviders(<ExpensesTab group={twoMemberGroup} />);
    await screen.findByText("Groceries");

    await user.selectOptions(screen.getByLabelText("Paid by"), bob.id);

    await waitFor(() => expect(lastGetUrl()).toContain(`paid_by=${bob.id}`));
    await waitFor(() => expect(screen.queryByText("Groceries")).not.toBeInTheDocument());
    expect(screen.getByText("Cinema")).toBeInTheDocument();
  });

  it("goes back to the first page when the filter changes", async () => {
    // A full page so the "Older" button is enabled and offset can advance.
    const page = Array.from({ length: 25 }, (_, i) =>
      expense(`e${i}`, `Item ${i}`, i === 24 ? bob.id : alice.id),
    );
    serve(page);
    const user = userEvent.setup();
    renderWithProviders(<ExpensesTab group={twoMemberGroup} />);
    await screen.findByText("Item 0");

    await user.click(screen.getByRole("button", { name: /older/i }));
    await waitFor(() => expect(lastGetUrl()).toContain("offset=20"));

    await user.selectOptions(screen.getByLabelText("Paid by"), bob.id);

    // Page 2 of everyone's expenses is not page 2 of Bob's — offset resets.
    await waitFor(() => expect(lastGetUrl()).toContain("offset=0"));
    expect(lastGetUrl()).toContain(`paid_by=${bob.id}`);
    expect(await screen.findByText("Item 24")).toBeInTheDocument();
  });

  it("shows a filter-specific empty state instead of the onboarding one", async () => {
    serve([expense("e1", "Groceries", alice.id)]);
    const user = userEvent.setup();
    renderWithProviders(<ExpensesTab group={twoMemberGroup} />);
    await screen.findByText("Groceries");

    await user.selectOptions(screen.getByLabelText("Paid by"), bob.id);

    expect(await screen.findByText("No expenses paid by this member.")).toBeInTheDocument();
    expect(screen.queryByText(/Add the first one/)).not.toBeInTheDocument();
  });
});

describe("ExpensesTab — filter by month", () => {
  const lastGetUrl = () =>
    vi.mocked(api.get).mock.calls[vi.mocked(api.get).mock.calls.length - 1][0] as string;

  /** Serves what the server would: the date range applied before the page. */
  function serve(items: Expense[]) {
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      const params = new URLSearchParams(url.split("?")[1] ?? "");
      const from = params.get("date_from");
      const to = params.get("date_to");
      const offset = Number(params.get("offset") ?? 0);
      const matching = items.filter(
        (e) => (!from || e.expense_date >= from) && (!to || e.expense_date <= to),
      );
      return { items: matching.slice(offset, offset + 20), limit: 20, offset } satisfies ExpenseList;
    });
  }

  const dated = (id: string, description: string, day: string) => ({
    ...expense(id, description),
    expense_date: day,
  });

  beforeEach(() => {
    vi.mocked(api.get).mockReset();
    // Only Date is faked, so userEvent's own timers keep running.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 5, 12, 0)); // 5 November 2026
  });
  afterEach(() => vi.useRealTimers());

  it("starts unfiltered and sends no date range", async () => {
    serve([dated("e1", "Groceries", "2026-11-02")]);
    renderWithProviders(<ExpensesTab group={group} />);
    await screen.findByText("Groceries");
    expect(lastGetUrl()).not.toContain("date_from");
    expect(screen.getByRole("button", { name: "Filter by month" })).toBeInTheDocument();
  });

  it("opens on the current month and steps back and forth", async () => {
    serve([
      dated("e1", "November rent", "2026-11-02"),
      dated("e2", "October rent", "2026-10-31"),
    ]);
    const user = userEvent.setup();
    renderWithProviders(<ExpensesTab group={group} />);
    await screen.findByText("October rent");

    await user.click(screen.getByRole("button", { name: "Filter by month" }));
    expect(screen.getByText("November 2026")).toBeInTheDocument();
    await waitFor(() =>
      expect(lastGetUrl()).toContain("date_from=2026-11-01&date_to=2026-11-30"),
    );
    await waitFor(() => expect(screen.queryByText("October rent")).not.toBeInTheDocument());
    expect(screen.getByText("November rent")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Previous month" }));
    expect(screen.getByText("October 2026")).toBeInTheDocument();
    await waitFor(() =>
      expect(lastGetUrl()).toContain("date_from=2026-10-01&date_to=2026-10-31"),
    );
    expect(await screen.findByText("October rent")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("November rent")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Show all months" }));
    await waitFor(() => expect(lastGetUrl()).not.toContain("date_from"));
    expect(await screen.findByText("November rent")).toBeInTheDocument();
    expect(screen.getByText("October rent")).toBeInTheDocument();
  });

  it("repeats an older expense dated today and follows it to this month", async () => {
    serve([dated("e2", "October rent", "2026-10-01")]);
    vi.mocked(api.post).mockReset();
    vi.mocked(api.post).mockImplementation(async (_url, body) => ({
      ...dated("e3", "October rent", (body as { expense_date: string }).expense_date),
    }));
    const user = userEvent.setup();
    renderWithProviders(<ExpensesTab group={group} />);
    await user.click(screen.getByRole("button", { name: "Filter by month" }));
    await user.click(screen.getByRole("button", { name: "Previous month" }));
    await user.click(await screen.findByText("October rent"));

    await user.click(screen.getByRole("button", { name: /repeat with today/i }));
    expect(screen.getByText("Repeat expense")).toBeInTheDocument();
    // The toolbar's own "Add expense" is still behind the modal; submit the form's.
    const submit = screen
      .getAllByRole("button", { name: /add expense/i })
      .find((el) => el.getAttribute("type") === "submit")!;
    await user.click(submit);

    const [path, body] = vi.mocked(api.post).mock.calls[0];
    expect(path).toBe(`/groups/${group.id}/expenses`);
    expect(body).toMatchObject({ description: "October rent", expense_date: "2026-11-05" });
    expect(await screen.findByText("November 2026")).toBeInTheDocument();
    await waitFor(() =>
      expect(lastGetUrl()).toContain("date_from=2026-11-01&date_to=2026-11-30"),
    );
  });

  it("goes back to the first page when the month changes", async () => {
    serve(Array.from({ length: 25 }, (_, i) => dated(`e${i}`, `Item ${i}`, "2026-11-01")));
    const user = userEvent.setup();
    renderWithProviders(<ExpensesTab group={group} />);
    await screen.findByText("Item 0");

    await user.click(screen.getByRole("button", { name: /older/i }));
    await waitFor(() => expect(lastGetUrl()).toContain("offset=20"));

    await user.click(screen.getByRole("button", { name: "Filter by month" }));
    await waitFor(() => expect(lastGetUrl()).toContain("offset=0"));
    expect(lastGetUrl()).toContain("date_from=2026-11-01");
  });

  it("shows a month-specific empty state without the call to action", async () => {
    serve([dated("e1", "Groceries", "2026-11-02")]);
    const user = userEvent.setup();
    renderWithProviders(<ExpensesTab group={group} />);
    await screen.findByText("Groceries");

    await user.click(screen.getByRole("button", { name: "Filter by month" }));
    await user.click(screen.getByRole("button", { name: "Previous month" }));

    expect(await screen.findByText("No expenses in this month.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /add expense/i })).toHaveLength(1);
  });

  it("offers the category summary for the whole group, then for the picked month", async () => {
    serve([dated("e1", "Groceries", "2026-11-02")]);
    const listing = vi.mocked(api.get).getMockImplementation()!;
    vi.mocked(api.get).mockImplementation(async (url: string) =>
      url.includes("/by-category")
        ? [{ category: "Groceries", currency: "PLN", total: "10.0000" }]
        : listing(url),
    );
    const user = userEvent.setup();
    renderWithProviders(<ExpensesTab group={group} />);
    await screen.findByText("Groceries");

    // No month picked: the summary covers every expense the group has.
    await user.click(screen.getByRole("button", { name: "Summary" }));
    expect(await screen.findByText("Summary · All time")).toBeInTheDocument();
    expect(lastGetUrl()).toBe("/groups/group-id/expenses/by-category");
    await user.click(screen.getByRole("button", { name: /close/i }));

    await user.click(screen.getByRole("button", { name: "Filter by month" }));
    await user.click(screen.getByRole("button", { name: "Summary" }));

    expect(await screen.findByText("Summary · November 2026")).toBeInTheDocument();
    expect(lastGetUrl()).toBe(
      "/groups/group-id/expenses/by-category?date_from=2026-11-01&date_to=2026-11-30",
    );
  });
});

describe("ExpensesTab — row interactions", () => {
  beforeEach(() => {
    vi.mocked(api.get).mockResolvedValue({
      items: [
        {
          ...(() => expense("e1", "Groceries"))(),
        },
      ],
      limit: 20,
      offset: 0,
    } satisfies ExpenseList);
    vi.mocked(api.patch).mockReset();
  });

  it("clicking the row opens the edit view", async () => {
    const user = userEvent.setup();
    renderWithProviders(<ExpensesTab group={group} />);
    await user.click(await screen.findByText("Groceries"));
    expect(screen.getByText("Edit expense")).toBeInTheDocument();
    // The delete action lives inside the edit view now, styled as a button.
    expect(screen.getByRole("button", { name: /delete expense/i })).toBeInTheDocument();
  });

  it("clicking the category icon opens the quick picker without the edit view", async () => {
    const user = userEvent.setup();
    renderWithProviders(<ExpensesTab group={group} />);
    await screen.findByText("Groceries");

    const row = screen.getByText("Groceries").closest("li")!;
    await user.click(within(row).getByRole("button", { name: /category/i }));

    // Quick picker open, edit view NOT open.
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(screen.queryByText("Edit expense")).not.toBeInTheDocument();
    // The list follows the category document: Food and drink first. Scoped to
    // the picker: the payer filter is a native <select> and contributes options too.
    const options = within(screen.getByRole("listbox")).getAllByRole("option");
    expect(options[0]).toHaveTextContent("Dining out");
  });

  it("picking a category from the quick picker PATCHes only the category", async () => {
    vi.mocked(api.patch).mockResolvedValue(expense("e1", "Groceries"));
    const user = userEvent.setup();
    renderWithProviders(<ExpensesTab group={group} />);
    await screen.findByText("Groceries");

    const row = screen.getByText("Groceries").closest("li")!;
    await user.click(within(row).getByRole("button", { name: /category/i }));
    await user.click(screen.getByRole("option", { name: "Climbing" }));

    expect(api.patch).toHaveBeenCalledWith("/expenses/e1", { category: "Climbing" });
    expect(screen.queryByText("Edit expense")).not.toBeInTheDocument();
  });

  it("says so when a quick category change is refused, and rolls it back", async () => {
    // Used to roll back in silence: the icon just flipped back, so a 429
    // from the edit quota or an expired session looked like nothing at all.
    const pending = deferred<Expense>();
    vi.mocked(api.patch).mockReturnValue(pending.promise);
    const user = userEvent.setup();
    renderWithProviders(<ExpensesTab group={group} />);
    await screen.findByText("Groceries");

    const row = screen.getByText("Groceries").closest("li")!;
    const icon = within(row).getByRole("button", { name: /category/i });
    expect(icon).toHaveAttribute("title", "Category: General");
    await user.click(icon);
    await user.click(screen.getByRole("option", { name: "Climbing" }));
    expect(icon).toHaveAttribute("title", "Category: Climbing"); // optimistic

    pending.reject(new ApiError(429, "Too many changes today"));

    expect(await screen.findByText("Too many changes today")).toBeInTheDocument();
    await waitFor(() => expect(icon).toHaveAttribute("title", "Category: General"));
  });
});

describe("ExpensesTab — empty state", () => {
  beforeEach(() => {
    vi.mocked(api.get).mockResolvedValue({
      items: [],
      limit: 20,
      offset: 0,
    } satisfies ExpenseList);
  });

  it("offers 'Add expense' from the empty state as well as the toolbar", async () => {
    renderWithProviders(<ExpensesTab group={group} />);

    expect(await screen.findByText(/no expenses yet/i)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /add expense/i })).toHaveLength(2);
  });

  it("drops the call to action when the list is empty because of the payer filter", async () => {
    const user = userEvent.setup();
    renderWithProviders(<ExpensesTab group={group} />);
    await screen.findByText(/no expenses yet/i);

    await user.selectOptions(screen.getByLabelText(/paid by/i), alice.id);

    // "Add an expense" answers a question nobody asked when the emptiness is
    // the filter's doing — only the toolbar button survives.
    expect(await screen.findByText(/no expenses paid by this member/i)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /add expense/i })).toHaveLength(1);
  });
});
